/**
 * Gestión comercial: etapas, motivos, tipos de nota y de cita.
 * Sin imports de servidor: lo usan las páginas, los formularios y las
 * pruebas. Las mismas listas están en supabase/schema.sql (sección
 * GESTIÓN COMERCIAL), que es quien las hace cumplir.
 */

export type Etapa =
  | "nuevo"
  | "contactado"
  | "agendado"
  | "presentacion_hecha"
  | "en_activacion"
  | "activado"
  | "capacitado"
  | "perdido"
  | "ya_cliente";

/** Etapas que pone el módulo de activaciones (comercial_etapa_automatica en la base). */
export type EtapaAutomatica = "activado" | "ya_cliente";

export const ETAPAS: { id: Etapa; titulo: string; detalle: string }[] = [
  { id: "nuevo", titulo: "Nuevo", detalle: "Se registró; nadie lo ha contactado" },
  { id: "contactado", titulo: "Contactado", detalle: "Ya hablamos con él o le escribimos" },
  { id: "agendado", titulo: "Agendado", detalle: "Tiene cita de presentación" },
  { id: "presentacion_hecha", titulo: "Presentación hecha", detalle: "Ya conoce ATOM y sus planes" },
  { id: "en_activacion", titulo: "En activación", detalle: "Está creando o pagando su cuenta" },
  { id: "activado", titulo: "Activado", detalle: "Su activación está registrada (automático)" },
  { id: "capacitado", titulo: "Capacitado", detalle: "Recibió la capacitación" },
  { id: "perdido", titulo: "Perdido", detalle: "No siguió (con motivo)" },
  { id: "ya_cliente", titulo: "Ya era cliente", detalle: "Ya era cliente de ATOM (automático): no se le llama" },
];

/**
 * El embudo comercial. «Ya era cliente» queda FUERA: no se cuenta en la
 * lista general, en las alertas ni en las métricas de conversión.
 */
export const ETAPAS_EMBUDO: Etapa[] = [
  "nuevo", "contactado", "agendado", "presentacion_hecha", "en_activacion", "activado", "capacitado", "perdido",
];

export function enEmbudo(e: Etapa) {
  return e !== "ya_cliente";
}

export function esEtapa(v: unknown): v is Etapa {
  return ETAPAS.some((e) => e.id === v);
}

export function tituloEtapa(e: string | null | undefined) {
  return ETAPAS.find((x) => x.id === e)?.titulo ?? "—";
}

/**
 * Etapas a las que el equipo puede mover un referido (igual que
 * comercial_cambiar_etapa en la base):
 *   • «Activado» y «Ya era cliente» los pone el sistema (módulo de activaciones).
 *   • Con activación registrada: solo «Activado» o «Capacitado».
 *   • «Ya era cliente»: fuera del embudo, no se cambia a mano.
 */
export function etapasDisponibles(actual: Etapa, automatica: EtapaAutomatica | null): Etapa[] {
  if (automatica === "ya_cliente") return [];
  return ETAPAS.map((e) => e.id).filter((e) => {
    if (e === actual || e === "ya_cliente") return false;
    if (automatica) return e === "activado" || e === "capacitado";
    return e !== "activado" && e !== "capacitado";
  });
}

/** ¿Se le puede llamar, escribir por WhatsApp o agendar citas? (no si pidió «No contactar» o ya era cliente) */
export function sePuedeContactar(f: { etapa: Etapa; no_contactar: boolean }) {
  return !f.no_contactar && f.etapa !== "ya_cliente";
}

export type MotivoPerdida = "no_contesta" | "no_le_interesa" | "precio" | "otra_solucion" | "otro";

export const MOTIVOS_PERDIDA: { id: MotivoPerdida; titulo: string }[] = [
  { id: "no_contesta", titulo: "No contesta" },
  { id: "no_le_interesa", titulo: "No le interesa" },
  { id: "precio", titulo: "Precio" },
  { id: "otra_solucion", titulo: "Ya tiene otra solución" },
  { id: "otro", titulo: "Otro" },
];

export function tituloMotivo(m: string | null | undefined) {
  return MOTIVOS_PERDIDA.find((x) => x.id === m)?.titulo ?? "—";
}

export type TipoNota = "llamada" | "whatsapp" | "reunion" | "correo";
export const TIPOS_NOTA: { id: TipoNota; titulo: string }[] = [
  { id: "llamada", titulo: "Llamada" },
  { id: "whatsapp", titulo: "WhatsApp" },
  { id: "reunion", titulo: "Reunión" },
  { id: "correo", titulo: "Correo" },
];

export type ResultadoNota =
  | "contesto"
  | "no_contesto"
  | "mensaje_enviado"
  | "interesado"
  | "objecion"
  | "no_interesado"
  | "otro";
export const RESULTADOS_NOTA: { id: ResultadoNota; titulo: string }[] = [
  { id: "contesto", titulo: "Contestó" },
  { id: "no_contesto", titulo: "No contestó" },
  { id: "mensaje_enviado", titulo: "Mensaje enviado" },
  { id: "interesado", titulo: "Interesado" },
  { id: "objecion", titulo: "Tiene una objeción" },
  { id: "no_interesado", titulo: "No le interesa" },
  { id: "otro", titulo: "Otro" },
];

export type TipoCita = "presentacion" | "capacitacion";
export const TIPOS_CITA: { id: TipoCita; titulo: string }[] = [
  { id: "presentacion", titulo: "Presentación" },
  { id: "capacitacion", titulo: "Capacitación" },
];

export type EstadoCita = "agendada" | "realizada" | "cancelada" | "no_asistio";
export const ESTADOS_CITA: { id: EstadoCita; titulo: string }[] = [
  { id: "agendada", titulo: "Agendada" },
  { id: "realizada", titulo: "Realizada" },
  { id: "cancelada", titulo: "Cancelada" },
  { id: "no_asistio", titulo: "No asistió" },
];

export const titulo = <T extends string>(lista: { id: T; titulo: string }[], id: string | null | undefined) =>
  lista.find((x) => x.id === id)?.titulo ?? "—";

/** Días sin ninguna gestión a partir de los cuales el referido se marca en rojo. */
export const DIAS_SIN_GESTION = 3;

/**
 * ¿Se marca en rojo? Próxima acción vencida, o más de 3 días sin gestión
 * (cuenta desde la última acción del equipo, o desde que se registró).
 * Los capacitados, los perdidos y los que ya eran clientes no piden gestión.
 */
export function alertaFicha(
  f: { etapa: Etapa; proxima_accion_en: string | null; ultima_gestion_en: string | null; creado_en: string },
  ahora = Date.now(),
) {
  const cerrada = f.etapa === "capacitado" || f.etapa === "perdido" || f.etapa === "ya_cliente";
  const vencida = !cerrada && Boolean(f.proxima_accion_en) && new Date(f.proxima_accion_en!).getTime() < ahora;
  const desde = new Date(f.ultima_gestion_en ?? f.creado_en).getTime();
  const sinGestion = !cerrada && ahora - desde > DIAS_SIN_GESTION * 86_400_000;
  return { vencida, sinGestion, roja: vencida || sinGestion };
}
