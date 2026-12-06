import "server-only";
import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { crearClienteAdmin } from "@/lib/supabase/admin";
import { crearClienteServidor } from "@/lib/supabase/server";
import type { EstadoBono } from "@/lib/estados";
import { logError } from "@/lib/registro";

export type ReferidoAdmin = {
  id: string;
  referente_id: string;
  nombre: string | null;
  correo: string;
  telefono: string; // formato estándar (E.164 sin "+")
  telefono_pais: string | null;
  cuenta_dropi: string;
  tipo: "proveedor" | "marca";
  plan_solicitado: string | null;
  plan_hoja: string | null;
  plan_afiliado_id: string | null;
  afiliado_atom: boolean | null;
  cruce_por: "correo" | "telefono" | null;
  bono: number | string | null;
  estado_bono: EstadoBono;
  editado_manual: boolean;
  cruce_actualizado_en: string | null;
  autorizado_en: string;
  version_politica: string;
  requiere_confirmacion: boolean;
  confirmado_en: string | null;
  vence_en: string | null;
  vencido_en: string | null;
  en_hoja: boolean | null;
  cliente_previo: boolean | null;
  fecha_activacion: string | null;
  fecha_activacion_origen: "hoja" | "cruce" | "modulo" | null;
  activo_desde: string | null;
  bono_fijado_en: string | null;
  fecha_por_pagar: string | null;
  por_pagar_desde: string | null;
  es_referente: boolean;
  revision: "posible_auto_referido" | "afiliado_duplicado" | "revision_manual" | null;
  /** Pagado y dejó de estar ACTIVE antes de 30 días desde la activación (alerta, no descuenta nada) */
  pagado_con_riesgo_en: string | null;
  riesgo_revisado_en: string | null;
  created_at: string;
  referente: { nombre: string; correo: string; codigo: string; suspendido: boolean } | null;
  pago: { id: string; fecha_pago: string; valor_pagado: number | string } | null;
};

export type ReferenteAdmin = {
  id: string;
  nombre: string;
  correo: string;
  telefono: string; // formato estándar (E.164 sin "+")
  telefono_pais: string | null;
  cuenta_dropi: string;
  codigo: string;
  activo: boolean;
  suspendido: boolean;
  suspendido_en: string | null;
  motivo_suspension: string | null;
  autorizado_en: string | null;
  version_politica: string | null;
  terminos_aceptados_en: string | null;
  version_terminos: string | null;
  created_at: string;
};

/** Totales en pesos. "estimado" incluye los pendientes de confirmación. */
export type Totales = { estimado: number; en_verificacion: number; por_pagar: number; pagado: number };

export type ResumenReferente = ReferenteAdmin & {
  referidos: number;
  activos: number;
  totales: Totales;
};

export type PagoAdmin = {
  id: string;
  referente_id: string;
  fecha_pago: string;
  valor_pagado: number | string;
  nota: string | null;
  soporte_path: string;
  created_at: string;
};

export type HistorialItem = {
  id: string;
  usuario_correo: string | null;
  accion: string;
  motivo: string | null;
  cambios: Record<string, { antes: unknown; despues: unknown }>;
  created_at: string;
};

export type HistorialReferente = {
  id: string;
  usuario_correo: string | null;
  accion: string;
  motivo: string | null;
  created_at: string;
};

/**
 * Cliente para LEER los datos de contacto de los referidos (correo,
 * celular, cuenta Dropi). La base de datos no se los entrega a ningún
 * usuario con sesión (así un referente nunca puede leerlos), por eso el
 * panel del super_admin los lee con la clave secreta. Este tipo solo lo
 * produce verificarSuperAdmin() DESPUÉS de comprobar el rol: TypeScript
 * no deja pasar aquí el cliente de un usuario cualquiera.
 */
export type ClienteSuperAdmin = SupabaseClient & { readonly __verificadoSuperAdmin: true };

/**
 * ¿Hay sesión y es super_admin? Devuelve:
 *   supabase = cliente CON la sesión del usuario (RLS). Las acciones
 *              (editar, pagar, suspender) van por aquí: la base vuelve a
 *              verificar el rol dentro de cada función.
 *   datos    = cliente de lectura con la clave secreta, SOLO si es
 *              super_admin (null en cualquier otro caso).
 */
export async function verificarSuperAdmin() {
  const supabase = await crearClienteServidor();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return { supabase, usuario: null, esSuperAdmin: false, datos: null };
  const { data: es } = await supabase.rpc("es_super_admin");
  const esSuperAdmin = es === true;
  const datos = esSuperAdmin ? (crearClienteAdmin() as ClienteSuperAdmin) : null;
  return { supabase, usuario: data.user, esSuperAdmin, datos };
}

/**
 * Para páginas: manda a /ingresar si no hay sesión; si no es super_admin,
 * al rol comercial a /admin/comercial (lo único que puede ver) y a los
 * demás a /panel.
 */
export async function exigirSuperAdmin() {
  const r = await verificarSuperAdmin();
  if (!r.usuario) redirect("/ingresar");
  if (!r.esSuperAdmin || !r.datos) {
    const { data: comercial } = await r.supabase.rpc("es_comercial");
    redirect(comercial === true ? "/admin/comercial" : "/panel");
  }
  return { ...r, usuario: r.usuario, datos: r.datos };
}

const PAGINA = 1000;

/** Trae todas las filas, de a 1000 (el máximo de Supabase por consulta). */
export async function traerTodo<T>(
  consulta: (desde: number, hasta: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const filas: T[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await consulta(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    filas.push(...(data ?? []));
    if (!data || data.length < PAGINA) return filas;
  }
}

const COLUMNAS_REFERIDO =
  "id, referente_id, nombre, correo, telefono, telefono_pais, cuenta_dropi, tipo, plan_solicitado, plan_hoja, plan_afiliado_id, " +
  "afiliado_atom, cruce_por, bono, estado_bono, editado_manual, cruce_actualizado_en, autorizado_en, " +
  "version_politica, requiere_confirmacion, confirmado_en, vence_en, vencido_en, en_hoja, cliente_previo, " +
  "fecha_activacion, fecha_activacion_origen, activo_desde, bono_fijado_en, fecha_por_pagar, por_pagar_desde, " +
  "es_referente, revision, pagado_con_riesgo_en, riesgo_revisado_en, " +
  "created_at, referente:referentes(nombre, correo, codigo, suspendido), pago:pagos(id, fecha_pago, valor_pagado)";

/** Filtro de la vista de referidos: un estado del bono, "sin_cruce" (sin activación) o "pagado_con_riesgo". */
export type FiltroReferidos = EstadoBono | "sin_cruce" | "pagado_con_riesgo" | "todos";

/** ¿Tiene la alerta «pagado con riesgo» sin revisar? */
export function conRiesgoPendiente(r: Pick<ReferidoAdmin, "pagado_con_riesgo_en" | "riesgo_revisado_en">) {
  return Boolean(r.pagado_con_riesgo_en) && !r.riesgo_revisado_en;
}

export function traerReferidos(
  supabase: ClienteSuperAdmin,
  opciones: { filtro?: FiltroReferidos; referenteId?: string } = {},
) {
  return traerTodo<ReferidoAdmin>((desde, hasta) => {
    let q = supabase
      .from("referidos")
      .select(COLUMNAS_REFERIDO)
      .order("created_at", { ascending: false })
      .range(desde, hasta);
    const filtro = opciones.filtro ?? "todos";
    // "Sin activación" = todavía no aparece como cliente activo de ATOM
    if (filtro === "sin_cruce") q = q.or("afiliado_atom.is.null,afiliado_atom.eq.false");
    else if (filtro === "pagado_con_riesgo") q = q.not("pagado_con_riesgo_en", "is", null).is("riesgo_revisado_en", null);
    else if (filtro !== "todos") q = q.eq("estado_bono", filtro);
    if (opciones.referenteId) q = q.eq("referente_id", opciones.referenteId);
    return q.returns<ReferidoAdmin[]>();
  });
}

export async function traerReferido(supabase: ClienteSuperAdmin, id: string) {
  const { data, error } = await supabase
    .from("referidos")
    .select(COLUMNAS_REFERIDO)
    .eq("id", id)
    .maybeSingle<ReferidoAdmin>();
  if (error) throw new Error(error.message);
  return data;
}

export function calcularTotales(referidos: Pick<ReferidoAdmin, "estado_bono" | "bono">[]): Totales {
  const t: Totales = { estimado: 0, en_verificacion: 0, por_pagar: 0, pagado: 0 };
  for (const r of referidos) {
    const valor = Number(r.bono) || 0;
    if (r.estado_bono === "estimado" || r.estado_bono === "pendiente_confirmacion") t.estimado += valor;
    else if (r.estado_bono === "en_verificacion" || r.estado_bono === "por_pagar" || r.estado_bono === "pagado")
      t[r.estado_bono] += valor;
  }
  return t;
}

/** Cuántos referidos en ese estado se registraron en los últimos `dias` días. */
export function contarRecientes(referidos: ReferidoAdmin[], estado: EstadoBono, dias: number) {
  const desde = Date.now() - dias * 86_400_000;
  return referidos.filter((r) => r.estado_bono === estado && new Date(r.created_at).getTime() >= desde).length;
}

export const COLUMNAS_REFERENTE =
  "id, nombre, correo, telefono, telefono_pais, cuenta_dropi, codigo, activo, suspendido, suspendido_en, motivo_suspension, " +
  "autorizado_en, version_politica, terminos_aceptados_en, version_terminos, created_at";

export async function traerReferentes(supabase: SupabaseClient) {
  return traerTodo<ReferenteAdmin>((desde, hasta) =>
    supabase
      .from("referentes")
      .select(COLUMNAS_REFERENTE)
      .order("created_at", { ascending: false })
      .range(desde, hasta)
      .returns<ReferenteAdmin[]>(),
  );
}

export async function traerResumenReferentes(
  supabase: ClienteSuperAdmin,
  referidos?: ReferidoAdmin[],
): Promise<ResumenReferente[]> {
  const [referentes, todos] = await Promise.all([
    traerReferentes(supabase),
    referidos ?? traerReferidos(supabase),
  ]);

  const porReferente = new Map<string, ReferidoAdmin[]>();
  for (const r of todos) {
    const lista = porReferente.get(r.referente_id) ?? [];
    lista.push(r);
    porReferente.set(r.referente_id, lista);
  }

  return referentes.map((f) => {
    const suyos = porReferente.get(f.id) ?? [];
    return {
      ...f,
      referidos: suyos.length,
      activos: suyos.filter((r) => r.afiliado_atom === true).length,
      totales: calcularTotales(suyos),
    };
  });
}

export async function traerPagos(supabase: SupabaseClient, referenteId?: string) {
  return traerTodo<PagoAdmin>((desde, hasta) => {
    let q = supabase
      .from("pagos")
      .select("id, referente_id, fecha_pago, valor_pagado, nota, soporte_path, created_at")
      .order("fecha_pago", { ascending: false })
      .range(desde, hasta);
    if (referenteId) q = q.eq("referente_id", referenteId);
    return q.returns<PagoAdmin[]>();
  });
}

export async function traerHistorial(supabase: SupabaseClient, referidoId: string) {
  const { data, error } = await supabase
    .from("referidos_historial")
    .select("id, usuario_correo, accion, motivo, cambios, created_at")
    .eq("referido_id", referidoId)
    .order("created_at", { ascending: false })
    .limit(200)
    .returns<HistorialItem[]>();
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function traerHistorialReferente(supabase: SupabaseClient, referenteId: string) {
  const { data, error } = await supabase
    .from("referentes_historial")
    .select("id, usuario_correo, accion, motivo, created_at")
    .eq("referente_id", referenteId)
    .order("created_at", { ascending: false })
    .limit(100)
    .returns<HistorialReferente[]>();
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Un celular que aparece en 3 o más registros (posible fraude: se revisa, no se bloquea). */
export type TelefonoSospechoso = {
  telefono: string;
  registros: number;
  referentes: string[];
  referidos: string[];
};

export async function traerTelefonosSospechosos(supabase: SupabaseClient): Promise<TelefonoSospechoso[]> {
  const { data, error } = await supabase.rpc("telefonos_sospechosos");
  if (error) {
    logError("[admin] teléfonos sospechosos:", error.message);
    return [];
  }
  return (data ?? []) as TelefonoSospechoso[];
}

export type EjecucionCruce = {
  estado: "en_curso" | "ok" | "error" | "omitido";
  origen: "cron" | "admin";
  iniciado_en: string;
  error: string | null;
};
export type ErrorSistema = { origen: string; mensaje: string; created_at: string };

/** Última revisión diaria y fallas de servicios externos de los últimos 7 días (para /admin). */
export async function traerSaludSistema(supabase: SupabaseClient) {
  const hace7Dias = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [{ data: ultimo }, { data: errores, count }] = await Promise.all([
    supabase
      .from("ejecuciones_cruce")
      .select("estado, origen, iniciado_en, error")
      .neq("estado", "omitido")
      .order("iniciado_en", { ascending: false })
      .limit(1)
      .maybeSingle<EjecucionCruce>(),
    supabase
      .from("errores_sistema")
      .select("origen, mensaje, created_at", { count: "exact" })
      .gte("created_at", hace7Dias)
      .order("created_at", { ascending: false })
      .limit(5)
      .returns<ErrorSistema[]>(),
  ]);
  return {
    ultimo: ultimo ?? null,
    errores: errores ?? [],
    totalErrores: count ?? 0,
    // Sin revisión en más de 36 horas: el cron diario probablemente no corrió
    atrasado: !ultimo || Date.now() - new Date(ultimo.iniciado_en).getTime() > 36 * 3_600_000,
  };
}
