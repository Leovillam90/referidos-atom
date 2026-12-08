"use server";

import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import { z } from "zod";
import { after } from "next/server";
import { correoPagoRegistrado, enviarCorreo } from "@/lib/correo";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { tipoRealSoporte } from "@/lib/archivos";
import { formatoFecha } from "@/lib/formato";
import { crearClienteAdmin } from "@/lib/supabase/admin";
import { ejemploCelular, esPaisPermitido, formatoEstandarPosible, formatoTelefono } from "@/lib/telefono";
import { logError, ocultarDatos, registrarError, textoError } from "@/lib/registro";
import { enviarResumenPrueba } from "@/lib/resumen-admin";
import { esquemaReglasComercial } from "@/lib/comercial/validaciones";
import {
  erroresPorCampo,
  esquemaEdicionReferido,
  esquemaMotivo,
  esquemaPago,
  esquemaReglas,
  MAX_SOPORTE_BYTES,
  TIPOS_SOPORTE,
} from "@/lib/validaciones";

const BUCKET = "soportes-pagos";
const SIN_PERMISO = "No tienes permiso para hacer esto.";

// Todas las acciones se pueden llamar directamente desde fuera de la
// página, por eso cada una vuelve a verificar que quien llama es
// super_admin. Además, las funciones de la base de datos lo verifican
// otra vez por su cuenta.

/** Mensaje entendible a partir de un error de las funciones de la base de datos. */
function mensajeBD(error: { message?: string; code?: string }) {
  if (error.code === "42501") return SIN_PERMISO;
  if (error.code === "22023" || error.code === "P0002") return error.message ?? "Datos no válidos.";
  return "No se pudo guardar. Intenta de nuevo.";
}

/** Respuesta de las acciones con un botón (ej. el resumen de prueba). */
export type EstadoAccion = { ok: boolean; mensaje?: string };

// ---------------------------------------------------------------------
// Correo diario de pagos pendientes
// ---------------------------------------------------------------------

/** Cada super_admin activa o desactiva SU resumen diario. */
export async function cambiarResumenAdmin(formData: FormData): Promise<void> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return;
  const activo = formData.get("activo") === "si";
  const { error } = await supabase.rpc("cambiar_resumen_admin", { p_activo: activo });
  if (error) logError("[admin] resumen diario:", error.code, error.message);
  refresh();
}

/** Modo prueba: envía el resumen de hoy solo a quien lo pide (aunque no haya pendientes). */
export async function probarResumenAdmin(): Promise<EstadoAccion> {
  const { usuario, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin || !usuario?.email) return { ok: false, mensaje: SIN_PERMISO };
  try {
    const r = await enviarResumenPrueba(usuario.email);
    refresh();
    if (r.estado === "enviado") return { ok: true, mensaje: `Listo: te enviamos la prueba a ${usuario.email}.` };
    return { ok: false, mensaje: r.estado === "error" ? r.mensaje : "No se envió." };
  } catch (e) {
    await registrarError("resumen diario (prueba)", e, { guardar: true });
    return { ok: false, mensaje: `No se pudo enviar la prueba. ${ocultarDatos(textoError(e))}` };
  }
}

// ---------------------------------------------------------------------
// Edición manual de un referido
// ---------------------------------------------------------------------
export type EstadoEdicion = { ok: boolean; mensaje?: string; errores?: Record<string, string> };

function leer(formData: FormData, campo: string) {
  const v = formData.get(campo);
  return typeof v === "string" ? v : "";
}

export async function editarReferido(_anterior: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };

  const resultado = esquemaEdicionReferido.safeParse({
    id: leer(formData, "id"),
    plan_afiliado_id: leer(formData, "plan_afiliado_id"),
    afiliado_atom: leer(formData, "afiliado_atom"),
    bono: leer(formData, "bono"),
    estado_bono: leer(formData, "estado_bono"),
    vence_en: leer(formData, "vence_en"),
    motivo: leer(formData, "motivo"),
  });
  if (!resultado.success) return { ok: false, errores: erroresPorCampo(resultado.error) };
  const d = resultado.data;

  // La función de la base de datos marca editado_manual = true y deja
  // historial con el motivo
  const { error } = await supabase.rpc("editar_referido", {
    p_id: d.id,
    p_plan_afiliado_id: d.plan_afiliado_id,
    p_afiliado_atom: d.afiliado_atom,
    p_bono: d.bono,
    p_estado: d.estado_bono,
    p_vence_en: d.vence_en,
    p_motivo: d.motivo,
  });
  if (error) {
    logError("[admin] editar referido:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }

  refresh();
  return { ok: true, mensaje: "Excepción guardada. Las reglas automáticas ya no cambian este referido." };
}

export async function volverAReglas(_anterior: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };

  const resultado = esquemaMotivo.safeParse({ id: leer(formData, "id"), motivo: leer(formData, "motivo") });
  if (!resultado.success) return { ok: false, errores: erroresPorCampo(resultado.error) };
  const { id, motivo } = resultado.data;
  const { error } = await supabase.rpc("volver_a_usar_hoja", { p_id: id, p_motivo: motivo });
  if (error) {
    logError("[admin] volver a las reglas automáticas:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  refresh();
  return { ok: true, mensaje: "Listo: el referido volvió a seguir las reglas automáticas (con sus activaciones)." };
}

/** Marca como revisada la alerta «pagado con riesgo» (con lo que se decidió). */
export async function revisarRiesgoPago(_anterior: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };

  const resultado = esquemaMotivo.safeParse({ id: leer(formData, "id"), motivo: leer(formData, "motivo") });
  if (!resultado.success) return { ok: false, errores: erroresPorCampo(resultado.error) };
  const { id, motivo } = resultado.data;
  const { error } = await supabase.rpc("revisar_riesgo_pago", { p_id: id, p_motivo: motivo });
  if (error) {
    logError("[admin] revisar riesgo de pago:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  refresh();
  return { ok: true, mensaje: "Alerta revisada. La decisión quedó en el historial." };
}

// ---------------------------------------------------------------------
// Suspensión de referentes
// ---------------------------------------------------------------------
export async function cambiarSuspension(_anterior: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };

  const resultado = esquemaMotivo.safeParse({ id: leer(formData, "id"), motivo: leer(formData, "motivo") });
  if (!resultado.success) return { ok: false, errores: erroresPorCampo(resultado.error) };
  const { id, motivo } = resultado.data;
  const suspender = leer(formData, "accion") === "suspender";

  const { error } = await supabase.rpc(suspender ? "suspender_referente" : "reactivar_referente", {
    p_id: id,
    p_motivo: motivo,
  });
  if (error) {
    logError("[admin] suspensión:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }

  refresh();
  return {
    ok: true,
    mensaje: suspender
      ? "Referente suspendido. Sus bonos no pagados pasaron a «no aplica» y su link ya no recibe referidos."
      : "Referente reactivado. Sus referidos volvieron a seguir las reglas.",
  };
}

// ---------------------------------------------------------------------
// Reglas del programa
// ---------------------------------------------------------------------
export async function guardarReglas(_anterior: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };

  const resultado = esquemaReglas.safeParse({
    dias_vigencia_registro: leer(formData, "dias_vigencia_registro"),
    dias_permanencia_para_pagar: leer(formData, "dias_permanencia_para_pagar"),
    confirmacion_referido_por_correo: leer(formData, "confirmacion_referido_por_correo"),
    dominios_excluidos: leer(formData, "dominios_excluidos"),
    max_registros_por_link_por_hora: leer(formData, "max_registros_por_link_por_hora"),
    valor_smmlv: leer(formData, "valor_smmlv").replace(/[$.s]/g, ""),
  });
  if (!resultado.success) return { ok: false, errores: erroresPorCampo(resultado.error) };
  const d = resultado.data;

  const { error } = await supabase.rpc("actualizar_reglas", {
    p_dias_vigencia: d.dias_vigencia_registro,
    p_dias_permanencia: d.dias_permanencia_para_pagar,
    p_confirmacion: d.confirmacion_referido_por_correo,
    p_dominios: d.dominios_excluidos,
    p_max_por_hora: d.max_registros_por_link_por_hora,
    p_smmlv: d.valor_smmlv,
  });
  if (error) {
    logError("[admin] reglas:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }

  refresh();
  return { ok: true, mensaje: "Reglas guardadas. Los referidos en curso se recalcularon con los valores nuevos." };
}

/** Gestión comercial (/admin/reglas): comercial por defecto y plazos. No recalcula bonos. */
export async function guardarReglasComercial(_anterior: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  const r = esquemaReglasComercial.safeParse({
    por_defecto: leer(formData, "comercial_por_defecto"),
    horas_contactar: leer(formData, "comercial_horas_contactar"),
    dias_agendar: leer(formData, "comercial_dias_agendar"),
    horas_presentacion: leer(formData, "comercial_horas_presentacion"),
    dias_activacion: leer(formData, "comercial_dias_activacion"),
    intentos_no_contesta: leer(formData, "comercial_intentos_no_contesta"),
  });
  if (!r.success) {
    const e = erroresPorCampo(r.error);
    return {
      ok: false,
      errores: {
        comercial_por_defecto: e.por_defecto, comercial_horas_contactar: e.horas_contactar,
        comercial_dias_agendar: e.dias_agendar, comercial_horas_presentacion: e.horas_presentacion,
        comercial_dias_activacion: e.dias_activacion, comercial_intentos_no_contesta: e.intentos_no_contesta,
      },
    };
  }
  const { data, error } = await supabase.rpc("actualizar_reglas_comercial", {
    p_por_defecto: r.data.por_defecto,
    p_horas_contactar: r.data.horas_contactar,
    p_dias_agendar: r.data.dias_agendar,
    p_horas_presentacion: r.data.horas_presentacion,
    p_dias_activacion: r.data.dias_activacion,
    p_intentos_no_contesta: r.data.intentos_no_contesta,
  });
  if (error) {
    logError("[admin] reglas comerciales:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  refresh();
  const asignados = (data as { asignados?: number } | null)?.asignados ?? 0;
  return {
    ok: true,
    mensaje: asignados > 0
      ? `Guardado. ${asignados === 1 ? "1 referido sin asignar pasó" : `${asignados} referidos sin asignar pasaron`} al comercial por defecto.`
      : "Guardado.",
  };
}

// ---------------------------------------------------------------------
// Números de celular bloqueados (/admin/reglas)
// ---------------------------------------------------------------------
export async function agregarTelefonoBloqueado(_anterior: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, usuario, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin || !usuario) return { ok: false, mensaje: SIN_PERMISO };

  const pais = leer(formData, "telefono_pais");
  const telefono = formatoEstandarPosible(leer(formData, "telefono"), pais);
  if (!telefono) {
    return { ok: false, errores: { telefono: `Escribe el número completo (ej. ${ejemploCelular(esPaisPermitido(pais) ? pais : "CO")})` } };
  }
  const nota = leer(formData, "nota").trim().slice(0, 200) || null;

  const { error } = await supabase.from("telefonos_bloqueados").insert({ telefono, nota, creado_por: usuario.id });
  if (error) {
    if (error.code === "23505") return { ok: false, errores: { telefono: "Ese número ya está bloqueado" } };
    logError("[admin] bloquear teléfono:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  refresh();
  return { ok: true, mensaje: `Listo: ${formatoTelefono(telefono)} ya no se puede usar en ningún registro nuevo.` };
}

export async function quitarTelefonoBloqueado(formData: FormData): Promise<void> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return;
  const telefono = leer(formData, "telefono");
  const { error } = await supabase.from("telefonos_bloqueados").delete().eq("telefono", telefono);
  if (error) logError("[admin] quitar teléfono bloqueado:", error.code, error.message);
  refresh();
}

// ---------------------------------------------------------------------
// Dominios de correos temporales (/admin/reglas): no se aceptan en las
// activaciones (formulario, carga masiva y base de datos)
// ---------------------------------------------------------------------
export async function agregarDominioTemporal(_anterior: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, usuario, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin || !usuario) return { ok: false, mensaje: SIN_PERMISO };

  const dominio = leer(formData, "dominio").trim().toLowerCase().replace(/^.*@/, "").replace(/^www\./, "");
  if (dominio.length > 120 || !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}$/.test(dominio)) {
    return { ok: false, errores: { dominio: "Escribe solo el dominio, ej. yopmail.com" } };
  }
  const nota = leer(formData, "nota").trim().slice(0, 200) || null;
  const { error } = await supabase.from("dominios_correo_temporales").insert({ dominio, nota, creado_por: usuario.id });
  if (error) {
    if (error.code === "23505") return { ok: false, errores: { dominio: "Ese dominio ya está en la lista" } };
    logError("[admin] agregar dominio temporal:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  refresh();
  return { ok: true, mensaje: `Listo: los correos de ${dominio} ya no se aceptan en las activaciones.` };
}

export async function quitarDominioTemporal(formData: FormData): Promise<void> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return;
  const { error } = await supabase.from("dominios_correo_temporales").delete().eq("dominio", leer(formData, "dominio"));
  if (error) logError("[admin] quitar dominio temporal:", error.code, error.message);
  refresh();
}

// ---------------------------------------------------------------------
// Pagos
// ---------------------------------------------------------------------

/**
 * Paso 1 del pago: permiso de un solo uso para que el NAVEGADOR suba el
 * soporte directo al bucket privado (así el archivo no pasa por el
 * servidor de la app, que en Vercel tiene un límite de 4,5 MB).
 * El bucket mismo rechaza archivos de más de 5 MB o de otro tipo.
 */
export async function prepararSoporte(datos: {
  referenteId: string;
  tipo: string;
  tamano: number;
}): Promise<{ ok: true; path: string; token: string } | { ok: false; mensaje: string }> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };

  const extension = TIPOS_SOPORTE[datos.tipo as keyof typeof TIPOS_SOPORTE];
  if (!extension) return { ok: false, mensaje: "El soporte debe ser una imagen (JPG, PNG o WEBP) o un PDF." };
  if (!(datos.tamano > 0 && datos.tamano <= MAX_SOPORTE_BYTES)) {
    return { ok: false, mensaje: "El soporte no puede pesar más de 5 MB." };
  }

  const { data: referente } = await supabase
    .from("referentes")
    .select("id")
    .eq("id", datos.referenteId)
    .maybeSingle();
  if (!referente) return { ok: false, mensaje: "El referente no existe." };

  const path = `${datos.referenteId}/${randomUUID()}.${extension}`;
  const { data, error } = await crearClienteAdmin().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    logError("[admin] permiso de subida:", error?.message);
    return { ok: false, mensaje: "No se pudo preparar la subida del soporte. ¿Ejecutaste de nuevo schema.sql?" };
  }
  return { ok: true, path: data.path, token: data.token };
}

export type DatosPago = {
  referenteId: string;
  referidoIds: string[];
  fecha: string;
  valor: string;
  nota?: string;
  soportePath: string;
};

/** Paso 2 del pago: con el soporte ya subido, registra el pago. */
export async function registrarPago(
  datos: DatosPago,
): Promise<{ ok: boolean; mensaje: string; errores?: Record<string, string> }> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };

  const resultado = esquemaPago.safeParse(datos);
  if (!resultado.success) {
    return { ok: false, mensaje: "Revisa los datos del pago.", errores: erroresPorCampo(resultado.error) };
  }
  const d = resultado.data;
  const almacen = crearClienteAdmin().storage.from(BUCKET);

  // El soporte debe existir y estar en la carpeta de este referente
  if (!d.soportePath.startsWith(`${d.referenteId}/`)) {
    return { ok: false, mensaje: "El soporte no corresponde a este referente." };
  }
  // El archivo debe existir, pesar máximo 5 MB y SER de verdad una imagen o
  // un PDF (se revisa su contenido, no la extensión ni lo que dijo el navegador)
  const { data: archivo, error: errorArchivo } = await almacen.download(d.soportePath);
  if (errorArchivo || !archivo) return { ok: false, mensaje: "No encontramos el soporte. Vuelve a adjuntarlo." };
  const inicio = new Uint8Array(await archivo.slice(0, 16).arrayBuffer());
  const tipoReal = tipoRealSoporte(inicio);
  const extension = d.soportePath.split(".").pop();
  if (
    archivo.size > MAX_SOPORTE_BYTES ||
    !tipoReal ||
    TIPOS_SOPORTE[tipoReal] !== extension
  ) {
    await almacen.remove([d.soportePath]);
    return { ok: false, mensaje: "El soporte no es una imagen (JPG, PNG o WEBP) o un PDF válido. Vuelve a adjuntarlo." };
  }

  const { error } = await supabase.rpc("registrar_pago", {
    p_referente_id: d.referenteId,
    p_referidos: d.referidoIds,
    p_fecha: d.fecha,
    p_valor: d.valor,
    p_nota: d.nota ?? null,
    p_soporte_path: d.soportePath,
  });
  if (error) {
    logError("[admin] registrar pago:", error.code, error.message);
    await almacen.remove([d.soportePath]); // no dejar archivos sueltos
    return { ok: false, mensaje: mensajeBD(error) };
  }

  // Correo al referente después de responder
  const { data: referente } = await supabase
    .from("referentes")
    .select("nombre, correo")
    .eq("id", d.referenteId)
    .maybeSingle<{ nombre: string; correo: string }>();
  if (referente) {
    after(async () => {
      try {
        const correo = correoPagoRegistrado({
          referenteNombre: referente.nombre,
          valor: d.valor,
          fecha: formatoFecha(`${d.fecha}T12:00:00`),
          referidos: d.referidoIds.length,
        });
        await enviarCorreo({ para: referente.correo, ...correo });
      } catch (e) {
        await registrarError("correo de pago", e, { guardar: true });
      }
    });
  }

  refresh();
  return { ok: true, mensaje: "Pago registrado. Le enviamos un correo al referente." };
}

// ---------------------------------------------------------------------
// Equipo comercial (rol "comercial": solo entra a /admin/comercial)
// ---------------------------------------------------------------------
const esquemaComercial = z.object({
  correo: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: "Escribe un correo válido" }).max(254, { error: "Correo demasiado largo" })),
  ve_todos: z.boolean(),
});

/**
 * Da el rol comercial a un correo. Si esa persona nunca ha entrado, se le
 * crea el usuario (sin contraseña ni perfil de referente): entra en
 * /ingresar con el código que le llega al correo. La base revisa que no
 * sea referente ni super_admin y deja el historial.
 */
export async function asignarComercial(_a: EstadoEdicion, formData: FormData): Promise<EstadoEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  const r = esquemaComercial.safeParse({ correo: leer(formData, "correo"), ve_todos: formData.get("ve_todos") === "si" });
  if (!r.success) return { ok: false, errores: erroresPorCampo(r.error) };

  const asignar = () => supabase.rpc("asignar_comercial", { p_correo: r.data.correo, p_ve_todos: r.data.ve_todos });
  let { data, error } = await asignar();
  if (!error && (data as { resultado?: string } | null)?.resultado === "no_existe") {
    const { error: errorCrear } = await crearClienteAdmin().auth.admin.createUser({
      email: r.data.correo,
      email_confirm: true,
      user_metadata: { rol: "comercial" },
    });
    if (errorCrear && errorCrear.code !== "email_exists") {
      logError("[admin] crear usuario comercial:", errorCrear.status, errorCrear.code);
      return { ok: false, mensaje: "No se pudo crear el usuario. Intenta de nuevo." };
    }
    ({ data, error } = await asignar());
  }
  if (error) {
    logError("[admin] asignar comercial:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  if ((data as { resultado?: string } | null)?.resultado !== "ok") {
    return { ok: false, mensaje: "No se pudo asignar el rol. Intenta de nuevo." };
  }
  refresh();
  return {
    ok: true,
    mensaje: `Listo: ${r.data.correo} ya es del equipo comercial. Debe entrar en /ingresar con ese correo (le llega un código). Si es el comercial por defecto (/admin/reglas), recibe solo los referidos nuevos y los que estaban sin asignar.`,
  };
}

/**
 * Cambia «ve todos», quita/reactiva el rol comercial o activa/desactiva
 * sus correos (resumen diario y recordatorio 1 hora antes de cada cita).
 */
export async function cambiarComercial(_a: EstadoAccion, formData: FormData): Promise<EstadoAccion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  const usuario = z.uuid().safeParse(leer(formData, "usuario"));
  const accion = leer(formData, "accion");
  const cambios: Record<string, { p_activo: boolean | null; p_ve_todos: boolean | null }> = {
    quitar: { p_activo: false, p_ve_todos: null },
    reactivar: { p_activo: true, p_ve_todos: null },
    ver_todos: { p_activo: null, p_ve_todos: true },
    solo_asignados: { p_activo: null, p_ve_todos: false },
  };
  const correos: Record<string, { p_resumen: boolean | null; p_recordatorio: boolean | null }> = {
    resumen_si: { p_resumen: true, p_recordatorio: null },
    resumen_no: { p_resumen: false, p_recordatorio: null },
    recordatorio_si: { p_resumen: null, p_recordatorio: true },
    recordatorio_no: { p_resumen: null, p_recordatorio: false },
  };
  if (!usuario.success || !(cambios[accion] || correos[accion])) return { ok: false, mensaje: "Datos no válidos." };
  const { error } = correos[accion]
    ? await supabase.rpc("cambiar_correos_comercial", { p_usuario: usuario.data, ...correos[accion] })
    : await supabase.rpc("cambiar_comercial", { p_usuario: usuario.data, ...cambios[accion] });
  if (error) {
    logError("[admin] cambiar comercial:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  refresh();
  return { ok: true, mensaje: "Guardado." };
}

/**
 * Nombre con que se muestra un comercial (embudo, ficha, filtros, historial
 * y encabezado), ej. «Consultor ATOM». Vacío = se muestra su correo.
 */
export async function cambiarNombreComercial(_a: EstadoAccion, formData: FormData): Promise<EstadoAccion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  const usuario = z.uuid().safeParse(leer(formData, "usuario"));
  const nombre = leer(formData, "nombre_visible").replace(/\s+/g, " ").trim();
  if (!usuario.success) return { ok: false, mensaje: "Datos no válidos." };
  if (nombre && (nombre.length < 2 || nombre.length > 60)) {
    return { ok: false, mensaje: "El nombre visible debe tener entre 2 y 60 caracteres." };
  }
  const { error } = await supabase.rpc("cambiar_nombre_comercial", { p_usuario: usuario.data, p_nombre: nombre || null });
  if (error) {
    logError("[admin] nombre visible del comercial:", error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  refresh();
  return { ok: true, mensaje: nombre ? `Guardado: se verá como «${nombre}».` : "Guardado: se verá su correo." };
}
