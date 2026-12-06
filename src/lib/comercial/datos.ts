import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { traerTodo, type ClienteSuperAdmin } from "@/lib/datos-admin";
import type { EstadoBono } from "@/lib/estados";
import type { EstadoCita, Etapa, MotivoPerdida, ResultadoNota, TipoCita, TipoNota } from "./etapas";
import type { CitaResumen, FilaComercial } from "./filtros";
import type { Plantilla } from "./plantillas";

// Todas estas lecturas reciben el cliente de super_admin (clave secreta),
// que solo existe DESPUÉS de verificar el rol (exigirSuperAdmin /
// verificarSuperAdmin). Además, RLS solo deja leer estas tablas al super_admin.

export type MiembroEquipo = { user_id: string; correo: string };

/** Los super_admin (para elegir responsable). Va con la sesión del usuario: la función verifica el rol. */
export async function traerEquipo(supabase: SupabaseClient): Promise<MiembroEquipo[]> {
  const { data, error } = await supabase.rpc("comercial_equipo");
  if (error) throw new Error(error.message);
  return (data ?? []) as MiembroEquipo[];
}

/** "ana.perez@atom.co" → "ana.perez" (para mostrar el responsable corto). */
export function nombreCorto(correo: string | null | undefined) {
  return correo ? correo.split("@")[0] : "—";
}

type FilaBD = {
  referido_id: string;
  etapa: Etapa;
  etapa_desde: string;
  motivo_perdida: string | null;
  responsable_id: string | null;
  proxima_accion: string | null;
  proxima_accion_en: string | null;
  no_contactar: boolean;
  ultimo_contacto_en: string | null;
  ultima_gestion_en: string | null;
  creado_en: string;
  referido: {
    nombre: string | null;
    correo: string;
    telefono: string;
    plan_solicitado: string | null;
    estado_bono: EstadoBono;
    created_at: string;
    referente_id: string;
    referente: { nombre: string } | null;
  } | null;
};

/** Todas las fichas con los datos del referido y sus citas agendadas. */
export async function traerFilasComerciales(datos: ClienteSuperAdmin): Promise<FilaComercial[]> {
  const [fichas, citas] = await Promise.all([
    traerTodo<FilaBD>((desde, hasta) =>
      datos
        .from("comercial_referidos")
        .select(
          "referido_id, etapa, etapa_desde, motivo_perdida, responsable_id, proxima_accion, proxima_accion_en, no_contactar, " +
            "ultimo_contacto_en, ultima_gestion_en, creado_en, " +
            "referido:referidos!comercial_referidos_referido_id_fkey(nombre, correo, telefono, plan_solicitado, estado_bono, created_at, " +
            "referente_id, referente:referentes(nombre))",
        )
        .order("creado_en", { ascending: false })
        .range(desde, hasta)
        .returns<FilaBD[]>(),
    ),
    traerTodo<CitaResumen & { referido_id: string }>((desde, hasta) =>
      datos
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

  return fichas
    .filter((f) => f.referido)
    .map((f) => ({
      referido_id: f.referido_id,
      nombre: f.referido!.nombre,
      correo: f.referido!.correo,
      telefono: f.referido!.telefono,
      plan_solicitado: f.referido!.plan_solicitado,
      estado_bono: f.referido!.estado_bono,
      registrado_en: f.referido!.created_at,
      referente_id: f.referido!.referente_id,
      referente_nombre: f.referido!.referente?.nombre ?? null,
      etapa: f.etapa,
      etapa_desde: f.etapa_desde,
      motivo_perdida: f.motivo_perdida,
      responsable_id: f.responsable_id,
      proxima_accion: f.proxima_accion,
      proxima_accion_en: f.proxima_accion_en,
      no_contactar: f.no_contactar,
      ultimo_contacto_en: f.ultimo_contacto_en,
      ultima_gestion_en: f.ultima_gestion_en,
      creado_en: f.creado_en,
      citas: citasPorReferido.get(f.referido_id) ?? [],
    }));
}

export type FichaComercial = {
  referido_id: string;
  etapa: Etapa;
  etapa_desde: string;
  etapa_antes_activacion: Etapa | null;
  motivo_perdida: MotivoPerdida | null;
  motivo_perdida_detalle: string | null;
  responsable_id: string | null;
  proxima_accion: string | null;
  proxima_accion_en: string | null;
  no_contactar: boolean;
  no_contactar_desde: string | null;
  no_contactar_motivo: string | null;
  ultimo_contacto_en: string | null;
  ultima_gestion_en: string | null;
  creado_en: string;
};

export type NotaComercial = {
  id: string;
  tipo: TipoNota;
  resultado: ResultadoNota;
  texto: string | null;
  creado_por_correo: string | null;
  creado_en: string;
};

export type CitaComercial = {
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

/** Todo lo de un referido para su ficha. null si no existe. */
export async function traerFichaComercial(datos: ClienteSuperAdmin, referidoId: string) {
  const [ficha, notas, citas, historial, tieneActivacion] = await Promise.all([
    datos
      .from("comercial_referidos")
      .select(
        "referido_id, etapa, etapa_desde, etapa_antes_activacion, motivo_perdida, motivo_perdida_detalle, responsable_id, " +
          "proxima_accion, proxima_accion_en, no_contactar, no_contactar_desde, no_contactar_motivo, ultimo_contacto_en, " +
          "ultima_gestion_en, creado_en",
      )
      .eq("referido_id", referidoId)
      .maybeSingle<FichaComercial>(),
    datos
      .from("comercial_notas")
      .select("id, tipo, resultado, texto, creado_por_correo, creado_en")
      .eq("referido_id", referidoId)
      .order("creado_en", { ascending: false })
      .limit(200)
      .returns<NotaComercial[]>(),
    datos
      .from("comercial_citas")
      .select("id, tipo, inicio, duracion_min, responsable_id, enlace, notas, estado, realizada_en, realizada_por, creado_en")
      .eq("referido_id", referidoId)
      .order("inicio", { ascending: false })
      .limit(100)
      .returns<CitaComercial[]>(),
    datos
      .from("comercial_historial")
      .select("id, usuario_correo, accion, detalle, creado_en")
      .eq("referido_id", referidoId)
      .order("orden", { ascending: false })
      .limit(300)
      .returns<EntradaHistorialComercial[]>(),
    datos.from("activaciones_vinculos").select("activacion_id").eq("referido_id", referidoId).returns<{ activacion_id: string }[]>(),
  ]);
  for (const r of [ficha, notas, citas, historial, tieneActivacion]) {
    if (r.error) throw new Error(r.error.message);
  }
  // ¿Alguna de sus activaciones sigue vigente (no anulada)? Igual que comercial_tiene_activacion en la base.
  const idsActivacion = (tieneActivacion.data ?? []).map((v) => v.activacion_id);
  let activa = false;
  if (idsActivacion.length > 0) {
    const { count, error } = await datos
      .from("activaciones")
      .select("id", { count: "exact", head: true })
      .in("id", idsActivacion)
      .neq("estado", "anulado");
    if (error) throw new Error(error.message);
    activa = (count ?? 0) > 0;
  }
  if (!ficha.data) return null;
  return {
    ficha: ficha.data,
    notas: notas.data ?? [],
    citas: citas.data ?? [],
    historial: historial.data ?? [],
    tieneActivacion: activa,
  };
}

export async function traerPlantillas(datos: ClienteSuperAdmin): Promise<Plantilla[]> {
  const { data, error } = await datos
    .from("comercial_plantillas")
    .select("clave, titulo, texto")
    .order("clave")
    .returns<Plantilla[]>();
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function traerCita(datos: ClienteSuperAdmin, id: string) {
  const { data, error } = await datos
    .from("comercial_citas")
    .select("id, referido_id, tipo, inicio, duracion_min, enlace, notas, estado, creado_en, " +
        "referido:referidos!comercial_citas_referido_id_fkey(nombre)")
    .eq("id", id)
    .maybeSingle<CitaComercial & { referido_id: string; referido: { nombre: string | null } | null }>();
  if (error) throw new Error(error.message);
  return data;
}
