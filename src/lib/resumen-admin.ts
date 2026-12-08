import "server-only";
import { crearClienteAdmin } from "@/lib/supabase/admin";
import { enviarCorreo } from "@/lib/correo";
import { diaColombia } from "@/lib/dias-habiles";
import { leerReglas } from "@/lib/reglas";
import { ocultarDatos, textoError } from "@/lib/registro";
import {
  type ActividadActivaciones,
  armarResumen,
  cifrasResumen,
  correoResumenAdmin,
  hayPendientes,
  type BonoPendiente,
  type ComercialResumenEntrada,
  type PagoInformadoResumen,
  type Resumen,
} from "@/lib/resumen-admin-correo";

/**
 * Correo diario de pagos pendientes para los super_admin (9:00 a. m. hora
 * Colombia, ver vercel.json → /api/resumen-admin).
 *   • Solo se envía si hay bonos «por pagar», alertas, o plazos comerciales
 *     vencidos / referidos sin asignar.
 *   • A cada super_admin que lo tenga activado (/admin).
 *   • Cada envío queda en la tabla resumenes_admin; la base impide dos
 *     envíos el mismo día.
 *   • Modo prueba (RESUMEN_ADMIN_MODO_PRUEBA=true): el botón de /admin lo
 *     envía al super_admin que lo pide, aunque no haya pendientes.
 */

const PAGINA = 1000;
const SIETE_DIAS = 7 * 86_400_000;

type FilaPorPagar = {
  id: string;
  referente_id: string;
  nombre: string | null;
  bono: number | string | null;
  por_pagar_desde: string | null;
  fecha_por_pagar: string | null;
  updated_at: string;
  referente: { nombre: string; dropi_normalizada: string | null } | null;
};

export function modoPruebaResumen() {
  return process.env.RESUMEN_ADMIN_MODO_PRUEBA?.trim().toLowerCase() === "true";
}

/** Reúne las cifras del día (con la clave secreta: solo el servidor). */
export async function calcularResumenAdmin(ahora = new Date()): Promise<Resumen> {
  const supabase = crearClienteAdmin();
  const hoy = diaColombia(ahora);
  const inicioMes = `${hoy.slice(0, 7)}-01`;
  const hace7Dias = new Date(ahora.getTime() - SIETE_DIAS).toISOString();
  const contar = { count: "exact" as const, head: true };

  const filas: FilaPorPagar[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await supabase
      .from("referidos")
      .select(
        "id, referente_id, nombre, bono, por_pagar_desde, fecha_por_pagar, updated_at, " +
          "referente:referentes(nombre, dropi_normalizada)",
      )
      .eq("estado_bono", "por_pagar")
      .order("created_at", { ascending: true })
      .range(desde, desde + PAGINA - 1)
      .returns<FilaPorPagar[]>();
    if (error) throw new Error(`No se pudieron leer los bonos por pagar: ${error.message}`);
    filas.push(...(data ?? []));
    if (!data || data.length < PAGINA) break;
  }

  const referentesConPendientes = [...new Set(filas.map((f) => f.referente_id))];
  const [reglas, pagosMes, autoReferidos, sinCruce, conRiesgo, sospechosos] = await Promise.all([
    leerReglas(supabase),
    referentesConPendientes.length
      ? supabase
          .from("pagos")
          .select("referente_id, valor_pagado")
          .gte("fecha_pago", inicioMes)
          .in("referente_id", referentesConPendientes)
          .returns<{ referente_id: string; valor_pagado: number | string }[]>()
      : Promise.resolve({ data: [], error: null }),
    supabase.from("referidos").select("id", contar).eq("estado_bono", "posible_auto_referido"),
    // Registrados hace más de 7 días, vigentes y todavía sin activación en el módulo
    supabase
      .from("referidos")
      .select("id", contar)
      .eq("estado_bono", "estimado")
      .lt("created_at", hace7Dias)
      .or("afiliado_atom.is.null,afiliado_atom.eq.false"),
    supabase.from("referidos").select("id", contar).not("pagado_con_riesgo_en", "is", null).is("riesgo_revisado_en", null),
    supabase.rpc("telefonos_sospechosos"),
  ]);
  for (const [nombre, r] of [
    ["pagos del mes", pagosMes],
    ["auto-referidos", autoReferidos],
    ["sin cruce", sinCruce],
    ["pagados con riesgo", conRiesgo],
    ["celulares sospechosos", sospechosos],
  ] as const) {
    if (r.error) throw new Error(`No se pudo leer ${nombre}: ${r.error.message}`);
  }

  const pagadoEsteMes: Record<string, number> = {};
  for (const p of pagosMes.data ?? []) {
    pagadoEsteMes[p.referente_id] = (pagadoEsteMes[p.referente_id] ?? 0) + (Number(p.valor_pagado) || 0);
  }

  const bonos: BonoPendiente[] = filas.map((f) => ({
    id: f.id,
    referenteId: f.referente_id,
    referenteNombre: f.referente?.nombre ?? "",
    referenteWallet: Boolean(f.referente?.dropi_normalizada),
    referidoNombre: f.nombre,
    bono: Number(f.bono) || 0,
    // Las excepciones manuales a «por pagar» no tienen por_pagar_desde
    porPagarDesde: f.por_pagar_desde ?? f.fecha_por_pagar ?? f.updated_at,
  }));

  return armarResumen(
    {
      activaciones: await actividadActivaciones(ahora),
      pagosInformados: await pagosInformadosPendientes(),
      comercial: await alertasComerciales(),
      bonos,
      pagadoEsteMes,
      smmlv: reglas.valor_smmlv,
      alertas: {
        autoReferidos: autoReferidos.count ?? 0,
        telefonosSospechosos: ((sospechosos.data as unknown[] | null) ?? []).length,
        sinCruce7Dias: sinCruce.count ?? 0,
        pagadosConRiesgo: conRiesgo.count ?? 0,
      },
    },
    ahora,
  );
}

/** Pagos que informó el equipo comercial y esperan que un super_admin registre la activación. */
async function pagosInformadosPendientes(): Promise<PagoInformadoResumen[]> {
  const { data, error } = await crearClienteAdmin()
    .from("comercial_pagos_informados")
    .select("informado_en, referido:referidos!comercial_pagos_informados_referido_id_fkey(nombre)")
    .eq("estado", "pendiente")
    .order("informado_en", { ascending: true })
    .limit(200)
    .returns<{ informado_en: string; referido: { nombre: string | null } | null }[]>();
  if (error) throw new Error(`No se pudieron leer los pagos informados: ${error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);
  return (data ?? []).map((p) => ({ referidoNombre: p.referido?.nombre ?? null, informadoEn: p.informado_en }));
}

/** Gestión comercial: plazos vencidos y referidos sin asignar (comercial_alertas_resumen, solo el servidor). */
async function alertasComerciales(): Promise<ComercialResumenEntrada> {
  const { data, error } = await crearClienteAdmin().rpc("comercial_alertas_resumen");
  if (error) {
    throw new Error(`No se pudieron leer las alertas comerciales: ${error.message}. ¿Ejecutaste supabase/migracion-comercial-embudo.sql?`);
  }
  const d = data as {
    vencidos: { nombre: string | null; etapa: string; vence_en: string; responsable: string | null }[];
    vencidos_por_comercial?: { responsable: string | null; n: number }[];
    sin_asignar: number;
    citas_hoy?: { nombre: string | null; tipo: string; inicio: string; responsable: string | null }[];
    por_defecto: string | null;
    por_defecto_activo: boolean;
  };
  return {
    vencidos: (d.vencidos ?? []).map((v) => ({ nombre: v.nombre, etapa: v.etapa, venceEn: v.vence_en, responsable: v.responsable })),
    vencidosPorComercial: (d.vencidos_por_comercial ?? []).map((v) => ({ responsable: v.responsable, n: Number(v.n) || 0 })),
    sinAsignar: Number(d.sin_asignar) || 0,
    citasHoy: (d.citas_hoy ?? []).map((c) => ({ nombre: c.nombre, tipo: c.tipo, inicio: c.inicio, responsable: c.responsable })),
    porDefecto: d.por_defecto,
    porDefectoActivo: d.por_defecto_activo,
  };
}

/** Cifras del módulo de activaciones para el resumen (ayer = el día anterior en Colombia). */
async function actividadActivaciones(ahora: Date): Promise<ActividadActivaciones> {
  const supabase = crearClienteAdmin();
  const ayer = diaColombia(new Date(ahora.getTime() - 86_400_000));
  const desde = `${ayer}T00:00:00-05:00`;
  const hasta = `${ayer}T23:59:59.999-05:00`;
  const contar = { count: "exact" as const, head: true };
  const [cargados, conReferente, lotes, pendientes, revision] = await Promise.all([
    supabase.from("activaciones").select("id", contar).gte("creado_en", desde).lte("creado_en", hasta),
    // Clientes que llegaron por un referente (tienen un referido vinculado)
    supabase.from("activaciones").select("id", contar).gte("creado_en", desde).lte("creado_en", hasta).not("referido_id", "is", null),
    supabase
      .from("lotes_activaciones")
      .select("archivo_nombre, estado, resumen, filas_guardadas")
      .gte("creado_en", desde)
      .lte("creado_en", hasta)
      .neq("estado", "subiendo")
      .order("creado_en", { ascending: true })
      .returns<{ archivo_nombre: string; estado: string; resumen: { total?: number } | null; filas_guardadas: number }[]>(),
    supabase.from("lotes_activaciones").select("id", contar).eq("estado", "pendiente_aprobacion"),
    supabase
      .from("activaciones")
      .select("id", contar)
      .neq("estado", "anulado")
      .in("resultado_actual", ["revision_manual", "posible_auto_referido"]),
  ]);
  for (const [nombre, r] of [["activaciones", cargados], ["activaciones con referente", conReferente], ["lotes", lotes], ["lotes por aprobar", pendientes], ["revisión manual", revision]] as const) {
    if (r.error) throw new Error(`No se pudo leer ${nombre}: ${r.error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);
  }
  return {
    cargadosAyer: cargados.count ?? 0,
    conReferenteAyer: conReferente.count ?? 0,
    lotesAyer: (lotes.data ?? []).map((l) => ({
      archivo: l.archivo_nombre,
      estado: l.estado,
      filas: l.resumen?.total ?? 0,
      guardadas: l.filas_guardadas ?? 0,
    })),
    pendientesAprobacion: pendientes.count ?? 0,
    revisionManual: revision.count ?? 0,
  };
}

export type ResultadoResumen =
  | { estado: "enviado"; destinatarios: number; cifras: ReturnType<typeof cifrasResumen> }
  | { estado: "sin_pendientes" }
  | { estado: "ya_enviado" }
  | { estado: "error"; mensaje: string };

async function terminar(id: number, cambios: Record<string, unknown>) {
  await crearClienteAdmin()
    .from("resumenes_admin")
    .update({ ...cambios, terminado_en: new Date().toISOString() })
    .eq("id", id);
}

/** Envía el correo a cada destinatario; devuelve a quién llegó y cuántos fallaron. */
async function enviarATodos(destinatarios: string[], correo: { asunto: string; texto: string; html: string }) {
  const enviados: string[] = [];
  const fallas: string[] = [];
  for (const para of destinatarios) {
    try {
      await enviarCorreo({ para, ...correo });
      enviados.push(para);
    } catch (e) {
      fallas.push(ocultarDatos(textoError(e)).slice(0, 200));
    }
  }
  return { enviados, fallas };
}

/** El envío del día (cron). Nunca dos veces el mismo día. */
export async function enviarResumenDiario(ahora = new Date()): Promise<ResultadoResumen> {
  const supabase = crearClienteAdmin();

  // 1. Reservar el día: si ya hay un envío (o uno en curso), no se repite
  const { data: reserva, error: errorReserva } = await supabase
    .from("resumenes_admin")
    .insert({ fecha: diaColombia(ahora), estado: "enviando" })
    .select("id")
    .single<{ id: number }>();
  if (errorReserva) {
    if (errorReserva.code === "23505") return { estado: "ya_enviado" };
    throw new Error(`No se pudo registrar el resumen: ${errorReserva.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);
  }

  try {
    const resumen = await calcularResumenAdmin(ahora);
    const cifras = cifrasResumen(resumen);
    if (!hayPendientes(resumen)) {
      await terminar(reserva.id, { estado: "sin_pendientes", cifras });
      return { estado: "sin_pendientes" };
    }

    if (!process.env.SMTP_HOST?.trim()) throw new Error("SMTP_HOST no está configurado: no se puede enviar el correo");
    const { data: lista, error } = await supabase.rpc("destinatarios_resumen_admin");
    if (error) throw new Error(`No se pudo leer a quién enviarlo: ${error.message}`);
    const destinatarios = ((lista ?? []) as { correo: string }[]).map((d) => d.correo);
    if (destinatarios.length === 0) throw new Error("Ningún super_admin tiene activado el resumen diario");

    const { enviados, fallas } = await enviarATodos(destinatarios, correoResumenAdmin(resumen));
    if (enviados.length === 0) throw new Error(`No se pudo enviar a nadie: ${fallas[0] ?? "error desconocido"}`);
    await terminar(reserva.id, {
      estado: "enviado",
      destinatarios: enviados,
      cifras,
      error: fallas.length ? `Falló el envío a ${fallas.length}: ${fallas[0]}` : null,
    });
    return { estado: "enviado", destinatarios: enviados.length, cifras };
  } catch (e) {
    const mensaje = ocultarDatos(textoError(e)).slice(0, 1000);
    await terminar(reserva.id, { estado: "error", error: mensaje });
    return { estado: "error", mensaje };
  }
}

/** Modo prueba: solo al super_admin que lo pide, aunque no haya pendientes. No cuenta como el envío del día. */
export async function enviarResumenPrueba(correoSuperAdmin: string): Promise<ResultadoResumen> {
  if (!modoPruebaResumen()) return { estado: "error", mensaje: "El modo prueba no está activo (RESUMEN_ADMIN_MODO_PRUEBA)." };
  if (!process.env.SMTP_HOST?.trim()) return { estado: "error", mensaje: "SMTP_HOST no está configurado." };

  const supabase = crearClienteAdmin();
  const { data: reserva, error } = await supabase
    .from("resumenes_admin")
    .insert({ prueba: true, estado: "enviando" })
    .select("id")
    .single<{ id: number }>();
  if (error) throw new Error(`No se pudo registrar el resumen: ${error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);

  try {
    const resumen = await calcularResumenAdmin();
    const cifras = cifrasResumen(resumen);
    await enviarCorreo({ para: correoSuperAdmin, ...correoResumenAdmin(resumen, { prueba: true }) });
    await terminar(reserva.id, { estado: "enviado", destinatarios: [correoSuperAdmin], cifras });
    return { estado: "enviado", destinatarios: 1, cifras };
  } catch (e) {
    const mensaje = ocultarDatos(textoError(e)).slice(0, 1000);
    await terminar(reserva.id, { estado: "error", error: mensaje });
    return { estado: "error", mensaje };
  }
}
