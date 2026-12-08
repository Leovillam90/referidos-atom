import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { traerTodo } from "@/lib/datos-admin";
import type { EstadoBono } from "@/lib/estados";
import type { EstadoCita, Etapa, EtapaAutomatica, ResultadoNota, TipoCita, TipoNota } from "./etapas";
import type { CitaResumen, FilaComercial } from "./filtros";
import type { Plantilla } from "./plantillas";

// Todas estas lecturas van con la SESIÓN del usuario (super_admin o
// comercial). La base filtra por rol y asignación: comercial_lista y
// comercial_ficha solo devuelven lo que le corresponde, y RLS hace lo mismo
// en las tablas comercial_*. El comercial nunca recibe nada del bono.

export type MiembroEquipo = {
  user_id: string;
  correo: string;
  rol: "super_admin" | "comercial";
  /** Cómo se muestra el comercial (ej. «Consultor ATOM»); null = su correo */
  nombre_visible: string | null;
};

/** El equipo (super_admin y comerciales activos), para elegir responsable. */
export async function traerEquipo(supabase: SupabaseClient): Promise<MiembroEquipo[]> {
  const { data, error } = await supabase.rpc("comercial_equipo");
  if (error) throw new Error(error.message);
  return (data ?? []) as MiembroEquipo[];
}

/** "ana.perez@atom.co" → "ana.perez" (para mostrar el responsable corto). */
function nombreCorto(correo: string | null | undefined) {
  return correo ? correo.split("@")[0] : "—";
}

/**
 * Nombres cortos del equipo para mostrar quién es el responsable o quién
 * hizo algo (avatar, ficha, citas, historial): el nombre visible, o la parte
 * del correo antes de la @. El historial guarda correos: deCorreo los traduce.
 */
export function nombresEquipo(equipo: MiembroEquipo[]) {
  const porId = new Map(equipo.map((m) => [m.user_id, m]));
  const porCorreo = new Map(equipo.map((m) => [m.correo.toLowerCase(), m]));
  const corto = (m: MiembroEquipo | undefined, correo?: string | null) => m?.nombre_visible ?? nombreCorto(m?.correo ?? correo);
  return {
    /** user_id → nombre (null si no tiene responsable o ya no es del equipo) */
    deId: (id: string | null | undefined) => (id && porId.has(id) ? corto(porId.get(id)) : null),
    deCorreo: (correo: string | null | undefined) => corto(correo ? porCorreo.get(correo.toLowerCase()) : undefined, correo),
    /** user_id → nombre, para pasarlo a componentes del navegador */
    mapa: () => Object.fromEntries(equipo.map((m) => [m.user_id, corto(m)])),
  };
}

type FilaBD = Omit<FilaComercial, "citas"> & { estado_bono: EstadoBono | null };

/** Las fichas que le corresponden a quien consulta, con sus citas agendadas. */
export async function traerFilasComerciales(supabase: SupabaseClient): Promise<FilaComercial[]> {
  const [fichas, citas] = await Promise.all([
    traerTodo<FilaBD>(async (desde, hasta) => {
      const r = await supabase.rpc("comercial_lista").range(desde, hasta);
      return { data: r.data as FilaBD[] | null, error: r.error };
    }),
    traerTodo<CitaResumen & { referido_id: string }>((desde, hasta) =>
      supabase
        .from("comercial_citas")
        .select("id, referido_id, tipo, inicio, duracion_min, responsable_id")
        .eq("estado", "agendada")
        .order("inicio", { ascending: true })
        .range(desde, hasta)
        .returns<(CitaResumen & { referido_id: string })[]>(),
    ),
  ]);

  const citasPorReferido = new Map<string, CitaResumen[]>();
  for (const c of citas) {
    const lista = citasPorReferido.get(c.referido_id) ?? [];
    lista.push({ id: c.id, tipo: c.tipo, inicio: c.inicio, duracion_min: c.duracion_min, responsable_id: c.responsable_id });
    citasPorReferido.set(c.referido_id, lista);
  }
  return fichas.map((f) => ({ ...f, citas: citasPorReferido.get(f.referido_id) ?? [] }));
}

type FichaComercial = {
  referido_id: string;
  etapa: Etapa;
  etapa_desde: string;
  etapa_antes_activacion: Etapa | null;
  /** Etapa en que estaba al pasar a un no efectivo */
  etapa_previa: Etapa | null;
  /** Motivo de «No interesado» */
  no_efectivo_motivo: string | null;
  /** Nota del no efectivo (o del cierre sin capacitación) */
  no_efectivo_nota: string | null;
  responsable_id: string | null;
  ultimo_contacto_en: string | null;
  ultima_gestion_en: string | null;
  plazo_desde: string;
  /** Hasta cuándo hay plazo en la etapa actual (lo calcula la base; null = sin plazo) */
  plazo_vence_en: string | null;
  intentos_sin_respuesta: number;
  /** Intentos para sugerir «No contesta» (reglas) */
  intentos_limite: number;
  sugerir_no_contesta: boolean;
  creado_en: string;
};

/** Lo que el equipo ve del referido para contactarlo (sin nada del bono). */
type ReferidoComercial = {
  id: string;
  nombre: string | null;
  correo: string;
  telefono: string;
  tipo: "proveedor" | "marca";
  plan_solicitado: string | null;
  plan_nombre: string | null;
  registrado_en: string;
  referente_nombre: string | null;
  autorizado_en: string | null;
  version_politica: string | null;
  /** Solo para el super_admin (al comercial no le llega) */
  bono_estimado?: number | null;
};

type NotaComercial = {
  id: string;
  tipo: TipoNota;
  resultado: ResultadoNota;
  texto: string | null;
  creado_por_correo: string | null;
  creado_en: string;
};

type CitaComercial = {
  id: string;
  tipo: TipoCita;
  inicio: string;
  duracion_min: number;
  responsable_id: string | null;
  enlace: string | null;
  notas: string | null;
  estado: EstadoCita;
  realizada_en: string | null;
  realizada_por: string | null;
  creado_en: string;
};

export type EntradaHistorialComercial = {
  id: string;
  usuario_correo: string | null;
  accion: string;
  detalle: Record<string, unknown>;
  creado_en: string;
};

/** «El referido ya pagó»: aviso del equipo comercial, pendiente de que un super_admin registre la activación. */
type PagoInformado = {
  id: string;
  nota: string | null;
  informado_por_correo: string | null;
  informado_en: string;
};

export type FichaCompleta = {
  referido: ReferidoComercial;
  ficha: FichaComercial;
  notas: NotaComercial[];
  citas: CitaComercial[];
  historial: EntradaHistorialComercial[];
  /** Etapa que pone el módulo de activaciones (null = no tiene activación) */
  etapa_automatica: EtapaAutomatica | null;
  /** Pago informado pendiente (null = no hay) */
  pago_informado: PagoInformado | null;
};

/** Todo lo de un referido para su ficha. null si no existe o no le corresponde a quien consulta. */
export async function traerFichaComercial(supabase: SupabaseClient, referidoId: string): Promise<FichaCompleta | null> {
  const { data, error } = await supabase.rpc("comercial_ficha", { p_referido: referidoId });
  if (error) throw new Error(error.message);
  return (data as FichaCompleta | null) ?? null;
}

export async function traerPlantillas(supabase: SupabaseClient): Promise<Plantilla[]> {
  const { data, error } = await supabase
    .from("comercial_plantillas")
    .select("clave, titulo, texto")
    .order("clave")
    .returns<Plantilla[]>();
  if (error) throw new Error(error.message);
  return data ?? [];
}

export type CitaIcs = {
  id: string;
  tipo: TipoCita;
  inicio: string;
  duracion_min: number;
  enlace: string | null;
  notas: string | null;
  estado: EstadoCita;
  referido_nombre: string | null;
};

/** Una cita para el .ics. null si no existe o no le corresponde a quien consulta. */
export async function traerCita(supabase: SupabaseClient, id: string): Promise<CitaIcs | null> {
  const { data, error } = await supabase.rpc("comercial_cita_ics", { p_cita: id });
  if (error) throw new Error(error.message);
  return (data as CitaIcs | null) ?? null;
}

export type MetricasComercial = {
  total: number;
  por_etapa: Record<string, number>;
  alcanzaron: Record<string, number>;
  horas_promedio: Record<string, number>;
  no_efectivos: { estado: string; etapa_previa: string | null; motivo: string | null; n: number }[];
  activados: number;
  capacitados: number;
  sin_capacitacion: number;
};

/** Métricas del embudo (solo super_admin; la base lo verifica). */
export async function traerMetricas(
  supabase: SupabaseClient,
  desde: string,
  hasta: string,
  responsable: string | null,
): Promise<MetricasComercial> {
  const { data, error } = await supabase.rpc("comercial_metricas", { p_desde: desde, p_hasta: hasta, p_responsable: responsable });
  if (error) throw new Error(error.message);
  return data as MetricasComercial;
}
