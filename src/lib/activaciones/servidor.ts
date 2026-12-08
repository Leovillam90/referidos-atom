import "server-only";
import { headers } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClienteSuperAdmin } from "@/lib/datos-admin";
import { ipDelVisitante } from "@/lib/registro";
import type { ListasValidacion, PlanCarga } from "./filas";
import type { Previsto } from "./textos";

/**
 * Consultas del módulo de activaciones para las páginas de /admin.
 * Todas reciben el cliente de lectura que solo entrega
 * verificarSuperAdmin() DESPUÉS de comprobar el rol (ClienteSuperAdmin).
 */

export const BUCKET_CARGAS = "activaciones-cargas";

/** IP y navegador de quien hace la acción (quedan en la bitácora). */
export async function contextoBitacora() {
  const h = await headers();
  return { ip: ipDelVisitante(h), navegador: (h.get("user-agent") ?? "").slice(0, 500) || null };
}

/** Planes con sus alias (para reconocer el plan escrito en el archivo). */
export async function traerPlanesCarga(supabase: SupabaseClient): Promise<PlanCarga[]> {
  const { data, error } = await supabase
    .from("planes")
    .select("id, nombre, alias")
    .order("orden", { ascending: true })
    .returns<PlanCarga[]>();
  if (error) throw new Error(`No se pudieron leer los planes: ${error.message}`);
  return (data ?? []).map((p) => ({ ...p, alias: p.alias ?? [] }));
}

/**
 * Listas para validar correos y celulares: dominios de correos temporales
 * y números bloqueados (las dos se editan en /admin/reglas).
 */
export async function traerListasValidacion(supabase: SupabaseClient): Promise<Required<ListasValidacion>> {
  const [temporales, bloqueados] = await Promise.all([
    supabase.from("dominios_correo_temporales").select("dominio").returns<{ dominio: string }[]>(),
    supabase.from("telefonos_bloqueados").select("telefono").returns<{ telefono: string }[]>(),
  ]);
  if (temporales.error) {
    throw new Error(`No se pudo leer la lista de correos temporales: ${temporales.error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);
  }
  if (bloqueados.error) throw new Error(`No se pudo leer la lista de números bloqueados: ${bloqueados.error.message}`);
  return {
    temporales: (temporales.data ?? []).map((t) => t.dominio),
    bloqueados: new Set((bloqueados.data ?? []).map((t) => t.telefono)),
  };
}

export type Activacion = {
  id: string;
  tipo: "cliente_previo" | "activacion_nueva";
  nombre: string;
  buyer_email: string;
  celular: string | null;
  cuenta_dropi: string | null;
  plan_id: string;
  fecha_activacion: string | null;
  hora_activacion: string | null;
  estado: "activo" | "inactivo" | "cancelado" | "reembolsado" | "anulado";
  origen: "manual" | "carga_masiva";
  lote_id: string | null;
  referido_id: string | null;
  referido_elegido: boolean;
  /** Estado al cargar: resultado de las reglas la última vez que se aplicaron (copia, no cambia sola). */
  resultado: string | null;
  /** Resultado de HOY: public.resultado_actual() con el estado actual del bono del referido. */
  resultado_actual: string | null;
  detalle: (Previsto & { motivo?: string | null; marcados?: number }) | null;
  reactivado_en: string | null;
  notas: string | null;
  creado_por: string | null;
  creado_en: string;
  actualizado_en: string;
  referido: {
    id: string;
    nombre: string | null;
    correo: string;
    estado_bono: string;
    bono: number | string | null;
    fecha_por_pagar: string | null;
    pago: { fecha_pago: string } | null;
    referente: { id: string; nombre: string } | null;
  } | null;
};

const COLUMNAS_ACTIVACION =
  "id, tipo, nombre, buyer_email, celular, cuenta_dropi, plan_id, fecha_activacion, hora_activacion, estado, origen, " +
  "lote_id, referido_id, referido_elegido, resultado, resultado_actual, detalle, reactivado_en, notas, creado_por, creado_en, actualizado_en, " +
  "referido:referidos!activaciones_referido_id_fkey(id, nombre, correo, estado_bono, bono, fecha_por_pagar, " +
  "pago:pagos!referidos_pago_id_fkey(fecha_pago), referente:referentes(id, nombre))";

export type FiltroActivaciones = { tipo?: string; estado?: string; resultado?: string; q?: string; pagina?: number };
export const POR_PAGINA = 50;

/** Lista con filtros (búsqueda por nombre, correo o celular) y paginación. */
export async function traerActivaciones(datos: ClienteSuperAdmin, f: FiltroActivaciones) {
  let consulta = datos
    .from("activaciones")
    .select(COLUMNAS_ACTIVACION, { count: "exact" })
    .order("creado_en", { ascending: false });
  if (f.tipo) consulta = consulta.eq("tipo", f.tipo);
  if (f.estado) consulta = consulta.eq("estado", f.estado);
  // Se filtra por el resultado de HOY (columna calculada), no por la copia guardada
  if (f.resultado) consulta = consulta.eq("resultado_actual", f.resultado);
  const q = f.q?.trim().replace(/[%,()*\\]/g, " ").trim();
  if (q) {
    const digitos = q.replace(/\D/g, "");
    consulta = consulta.or(
      [`nombre.ilike.%${q}%`, `buyer_email.ilike.%${q.toLowerCase()}%`, digitos.length >= 4 ? `celular.ilike.%${digitos}%` : null]
        .filter(Boolean)
        .join(","),
    );
  }
  const desde = Math.max(0, (f.pagina ?? 1) - 1) * POR_PAGINA;
  const { data, error, count } = await consulta.range(desde, desde + POR_PAGINA - 1).returns<Activacion[]>();
  if (error) throw new Error(`No se pudieron leer las activaciones: ${error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);
  return { activaciones: data ?? [], total: count ?? 0 };
}

export async function traerActivacion(datos: ClienteSuperAdmin, id: string) {
  const { data, error } = await datos.from("activaciones").select(COLUMNAS_ACTIVACION).eq("id", id).maybeSingle<Activacion>();
  if (error) throw new Error(`No se pudo leer la activación: ${error.message}`);
  return data;
}

/** Cifras para el encabezado de /admin/activaciones. */
export async function contarActivaciones(datos: ClienteSuperAdmin) {
  const contar = { count: "exact" as const, head: true };
  const [total, previos, nuevas, revision, sinReferido, notas, porAprobar] = await Promise.all([
    datos.from("activaciones").select("id", contar).neq("estado", "anulado"),
    datos.from("activaciones").select("id", contar).neq("estado", "anulado").eq("tipo", "cliente_previo"),
    datos.from("activaciones").select("id", contar).neq("estado", "anulado").eq("tipo", "activacion_nueva"),
    datos.from("activaciones").select("id", contar).neq("estado", "anulado").in("resultado_actual", ["revision_manual", "posible_auto_referido", "afiliado_duplicado"]),
    datos.from("activaciones").select("id", contar).neq("estado", "anulado").eq("resultado_actual", "sin_referido"),
    datos.from("notas_ajuste_pago").select("id", contar).is("resuelta_en", null),
    datos.from("lotes_activaciones").select("id", contar).eq("estado", "pendiente_aprobacion"),
  ]);
  for (const r of [total, previos, nuevas, revision, sinReferido, notas, porAprobar]) {
    if (r.error) throw new Error(`No se pudo leer el módulo de activaciones: ${r.error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);
  }
  return {
    total: total.count ?? 0,
    previos: previos.count ?? 0,
    nuevas: nuevas.count ?? 0,
    revision: revision.count ?? 0,
    sinReferido: sinReferido.count ?? 0,
    notasPendientes: notas.count ?? 0,
    lotesPorAprobar: porAprobar.count ?? 0,
  };
}

export type Lote = {
  id: string;
  tipo: "cliente_previo" | "activacion_nueva";
  estado: string;
  archivo_nombre: string;
  archivo_tamano: number | null;
  archivo_sha256: string | null;
  archivo_repetido_de: string | null;
  archivo_borrado_en: string | null;
  resumen: Record<string, number> | null;
  error: string | null;
  requiere_aprobacion: boolean;
  bonos_previstos: number;
  valor_bonos_previsto: number | string;
  filas_guardadas: number;
  filas_fallidas: number;
  creado_por: string | null;
  creado_en: string;
  validado_en: string | null;
  aprobado_por: string | null;
  aprobado_en: string | null;
  confirmado_en: string | null;
  terminado_en: string | null;
  revertido_en: string | null;
  motivo_reversion: string | null;
};

const COLUMNAS_LOTE =
  "id, tipo, estado, archivo_nombre, archivo_tamano, archivo_sha256, archivo_repetido_de, archivo_borrado_en, resumen, error, " +
  "requiere_aprobacion, bonos_previstos, valor_bonos_previsto, filas_guardadas, filas_fallidas, creado_por, creado_en, " +
  "validado_en, aprobado_por, aprobado_en, confirmado_en, terminado_en, revertido_en, motivo_reversion";

export async function traerLotes(datos: ClienteSuperAdmin, limite = 20) {
  const { data, error } = await datos
    .from("lotes_activaciones")
    .select(COLUMNAS_LOTE)
    .neq("estado", "subiendo")
    .order("creado_en", { ascending: false })
    .limit(limite)
    .returns<Lote[]>();
  if (error) throw new Error(`No se pudieron leer los lotes: ${error.message}`);
  return data ?? [];
}

export async function traerLote(datos: ClienteSuperAdmin, id: string) {
  const { data, error } = await datos.from("lotes_activaciones").select(COLUMNAS_LOTE).eq("id", id).maybeSingle<Lote>();
  if (error) throw new Error(`No se pudo leer el lote: ${error.message}`);
  return data;
}

export type FilaLote = {
  id: number;
  orden: number;
  archivo: string | null;
  fila: number;
  datos: { nombre?: string; buyer_email?: string; celular?: string | null; plan_id?: string; fecha_texto?: string } | null;
  original: Record<string, string> | null;
  estado: "valida" | "error" | "duplicada" | "guardada" | "fallida";
  errores: string[];
  previsto: Previsto | null;
  activacion_id: string | null;
};

/** Filas de un lote (todas, de a 1000), en el orden del archivo. */
export async function traerFilasLote(datos: ClienteSuperAdmin, loteId: string, estados?: FilaLote["estado"][]) {
  const filas: FilaLote[] = [];
  for (let desde = 0; ; desde += 1000) {
    let consulta = datos
      .from("lotes_activaciones_filas")
      .select("id, orden, archivo, fila, datos, original, estado, errores, previsto, activacion_id")
      .eq("lote_id", loteId)
      .order("orden", { ascending: true })
      .range(desde, desde + 999);
    if (estados?.length) consulta = consulta.in("estado", estados);
    const { data, error } = await consulta.returns<FilaLote[]>();
    if (error) throw new Error(`No se pudieron leer las filas del lote: ${error.message}`);
    filas.push(...(data ?? []));
    if (!data || data.length < 1000) return filas;
  }
}

export type ResultadoActualActivacion = Pick<Activacion, "id" | "resultado" | "resultado_actual"> & {
  referido: Pick<NonNullable<Activacion["referido"]>, "estado_bono" | "fecha_por_pagar" | "pago"> | null;
};

/** Resultado de HOY de las activaciones que guardó un lote (por id de activación). */
export async function resultadosActualesLote(datos: ClienteSuperAdmin, loteId: string) {
  const mapa = new Map<string, ResultadoActualActivacion>();
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await datos
      .from("activaciones")
      .select(
        "id, resultado, resultado_actual, " +
          "referido:referidos!activaciones_referido_id_fkey(estado_bono, fecha_por_pagar, pago:pagos!referidos_pago_id_fkey(fecha_pago))",
      )
      .eq("lote_id", loteId)
      .order("id")
      .range(desde, desde + 999)
      .returns<ResultadoActualActivacion[]>();
    if (error) throw new Error(`No se pudo leer el resultado actual del lote: ${error.message}. ¿Ejecutaste supabase/migracion-resultado-actual.sql?`);
    for (const a of data ?? []) mapa.set(a.id, a);
    if (!data || data.length < 1000) return mapa;
  }
}

export type EntradaBitacora = {
  id: number;
  creado_en: string;
  usuario_id: string | null;
  usuario_correo: string | null;
  accion: string;
  activacion_id: string | null;
  lote_id: string | null;
  referido_id: string | null;
  antes: Record<string, unknown> | null;
  despues: Record<string, unknown> | null;
  justificacion: string | null;
  ip: string | null;
  navegador: string | null;
};

export type FiltroBitacora = {
  desde?: string; // AAAA-MM-DD (Colombia)
  hasta?: string;
  accion?: string;
  usuario?: string; // correo (parcial)
  lote?: string;
  activacion?: string;
};

const esDia = (v?: string) => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));
const esUuid = (v?: string) => Boolean(v && /^[0-9a-f-]{36}$/i.test(v));

/** Bitácora con filtros. `limite` null = todo (para exportar, de a 1000). */
export async function traerBitacora(datos: ClienteSuperAdmin, f: FiltroBitacora, limite: number | null = 200) {
  const filas: EntradaBitacora[] = [];
  const tope = limite ?? 100_000;
  for (let desde = 0; desde < tope; desde += 1000) {
    let consulta = datos
      .from("bitacora_activaciones")
      .select("*")
      .order("id", { ascending: false })
      .range(desde, Math.min(desde + 999, tope - 1));
    if (esDia(f.desde)) consulta = consulta.gte("creado_en", `${f.desde}T00:00:00-05:00`);
    if (esDia(f.hasta)) consulta = consulta.lte("creado_en", `${f.hasta}T23:59:59.999-05:00`);
    if (f.accion) consulta = consulta.eq("accion", f.accion);
    if (f.usuario?.trim()) consulta = consulta.ilike("usuario_correo", `%${f.usuario.trim().replace(/[%_\\]/g, "")}%`);
    if (esUuid(f.lote)) consulta = consulta.eq("lote_id", f.lote!);
    if (esUuid(f.activacion)) consulta = consulta.eq("activacion_id", f.activacion!);
    const { data, error } = await consulta.returns<EntradaBitacora[]>();
    if (error) throw new Error(`No se pudo leer la bitácora: ${error.message}`);
    filas.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return filas;
}

/** Referidos que todavía pueden asociarse a una activación (para el buscador). */
export type ReferidoPendiente = {
  id: string;
  nombre: string | null;
  correo: string;
  telefono: string;
  cuenta_dropi: string;
  estado_bono: string;
  created_at: string;
  vence_en: string | null;
  referente: { nombre: string } | null;
};

export async function traerReferidosPendientes(datos: ClienteSuperAdmin) {
  // Supabase entrega máximo 1.000 filas por consulta: se lee por páginas
  const porPaginas = async <T>(consulta: (desde: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) => {
    const filas: T[] = [];
    for (let desde = 0; desde < 50_000; desde += 1000) {
      const { data, error } = await consulta(desde);
      if (error) throw new Error(`No se pudieron leer los referidos: ${error.message}`);
      filas.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return filas;
  };
  const [referidos, vinculos] = await Promise.all([
    porPaginas((desde) =>
      datos
        .from("referidos")
        .select("id, nombre, correo, telefono, cuenta_dropi, estado_bono, created_at, vence_en, referente:referentes(nombre)")
        .in("estado_bono", ["pendiente_confirmacion", "estimado", "revision_manual"])
        .order("created_at", { ascending: false })
        .range(desde, desde + 999)
        .returns<ReferidoPendiente[]>(),
    ),
    porPaginas((desde) =>
      datos.from("activaciones_vinculos").select("referido_id").order("referido_id").range(desde, desde + 999).returns<{ referido_id: string }[]>(),
    ),
  ]);
  const asociados = new Set(vinculos.map((v) => v.referido_id));
  return referidos.filter((r) => !asociados.has(r.id));
}

export type NotaAjuste = {
  id: string;
  referente_id: string;
  referido_id: string | null;
  activacion_id: string | null;
  nota: string;
  creado_en: string;
  resuelta_en: string | null;
  resolucion: string | null;
};

export async function traerNotasAjuste(datos: ClienteSuperAdmin, filtro: { referenteId?: string; activacionId?: string }) {
  let consulta = datos
    .from("notas_ajuste_pago")
    .select("id, referente_id, referido_id, activacion_id, nota, creado_en, resuelta_en, resolucion")
    .order("creado_en", { ascending: false });
  if (filtro.referenteId) consulta = consulta.eq("referente_id", filtro.referenteId);
  if (filtro.activacionId) consulta = consulta.eq("activacion_id", filtro.activacionId);
  const { data, error } = await consulta.returns<NotaAjuste[]>();
  if (error) throw new Error(`No se pudieron leer las notas de ajuste: ${error.message}`);
  return data ?? [];
}

/** Correos de los usuarios (para mostrar quién subió o aprobó un lote). */
export async function correosUsuarios(datos: ClienteSuperAdmin, ids: (string | null)[]) {
  const unicos = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  const mapa = new Map<string, string>();
  await Promise.all(
    unicos.map(async (id) => {
      const { data } = await datos.auth.admin.getUserById(id);
      if (data.user?.email) mapa.set(id, data.user.email);
    }),
  );
  return mapa;
}
