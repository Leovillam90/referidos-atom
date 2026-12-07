/**
 * Gestión comercial: etapas, semáforo de plazos, botón principal por etapa,
 * pestañas, motivos, notas y citas.
 * Sin imports de servidor: lo usan las páginas, los formularios y las
 * pruebas. Las reglas las hace cumplir supabase/schema.sql (sección
 * GESTIÓN COMERCIAL); esto solo decide qué se muestra.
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
  { id: "nuevo", titulo: "Nuevo", detalle: "Hay que escribirle por WhatsApp" },
  { id: "contactado", titulo: "Contactado", detalle: "Ya respondió: hay que agendar la presentación" },
  { id: "agendado", titulo: "Agendado", detalle: "Tiene cita de presentación" },
  { id: "presentacion_hecha", titulo: "Presentación hecha", detalle: "Ya conoce ATOM y sus planes" },
  { id: "en_activacion", titulo: "En activación", detalle: "Está creando o pagando su cuenta" },
  { id: "activado", titulo: "Activado", detalle: "Su activación está registrada (automático): terminó la gestión" },
  { id: "capacitado", titulo: "Capacitado", detalle: "Etapa de la versión anterior (activado y capacitado)" },
  { id: "perdido", titulo: "Perdido", detalle: "No siguió (con motivo)" },
  { id: "ya_cliente", titulo: "Ya era cliente", detalle: "Ya era cliente de ATOM (automático): no se le escribe" },
];

/** Etapas en las que la gestión está activa (en orden). */
export const ETAPAS_ACTIVAS: Etapa[] = ["nuevo", "contactado", "agendado", "presentacion_hecha", "en_activacion"];

/**
 * El embudo comercial. «Ya era cliente» queda FUERA: no se cuenta en la
 * lista general, en las alertas ni en las métricas de conversión.
 */
export const ETAPAS_EMBUDO: Etapa[] = [...ETAPAS_ACTIVAS, "activado", "capacitado", "perdido"];

export function enEmbudo(e: Etapa) {
  return e !== "ya_cliente";
}

export function esEtapa(v: unknown): v is Etapa {
  return ETAPAS.some((e) => e.id === v);
}

export function tituloEtapa(e: string | null | undefined) {
  return ETAPAS.find((x) => x.id === e)?.titulo ?? "—";
}

/** ¿Ya terminó la gestión? (activado por el módulo de activaciones) */
export function gestionTerminada(e: Etapa) {
  return e === "activado" || e === "capacitado";
}

/** ¿Se le puede escribir por WhatsApp o agendar? (no si pidió «No contactar», terminó, está perdido o ya era cliente) */
export function sePuedeContactar(f: { etapa: Etapa; no_contactar: boolean }) {
  return !f.no_contactar && ETAPAS_ACTIVAS.includes(f.etapa);
}

// ---------------------------------------------------------------------
// Pestañas del panel del comercial
// ---------------------------------------------------------------------
export type Pestana = "pendientes" | "activados" | "perdidos";

export const PESTANAS: { id: Pestana; titulo: string }[] = [
  { id: "pendientes", titulo: "Pendientes" },
  { id: "activados", titulo: "Activados" },
  { id: "perdidos", titulo: "Perdidos" },
];

/** Pestaña de cada referido. «No contactar» va con los perdidos. «Ya era cliente»: ninguna. */
export function pestanaDe(f: { etapa: Etapa; no_contactar: boolean }): Pestana | null {
  if (f.etapa === "ya_cliente") return null;
  if (gestionTerminada(f.etapa)) return "activados";
  if (f.etapa === "perdido" || f.no_contactar) return "perdidos";
  return "pendientes";
}

// ---------------------------------------------------------------------
// Semáforo del plazo (lo calcula la base: plazo_vence_en)
// ---------------------------------------------------------------------
export type Semaforo = "verde" | "amarillo" | "rojo";

/** verde = a tiempo · amarillo = vence en menos de 24 h · rojo = vencido · null = sin plazo */
export function semaforo(venceEn: string | null | undefined, ahora = Date.now()): Semaforo | null {
  if (!venceEn) return null;
  const falta = new Date(venceEn).getTime() - ahora;
  if (falta < 0) return "rojo";
  if (falta < 24 * 3_600_000) return "amarillo";
  return "verde";
}

// ---------------------------------------------------------------------
// UN botón principal por etapa
// ---------------------------------------------------------------------
export type AccionPrincipal =
  | { tipo: "whatsapp"; titulo: string }
  | { tipo: "agendar"; titulo: string }
  | { tipo: "presentacion"; titulo: string; habilitada: boolean; ayuda: string | null }
  | { tipo: "en_activacion"; titulo: string }
  | { tipo: "esperando"; titulo: string; pagoInformado: boolean }
  | { tipo: "ninguna"; titulo: string };

/**
 *   Nuevo              → «Escribir por WhatsApp»
 *   Contactado         → «Agendar cita»
 *   Agendado           → «Marcar presentación hecha» (después de la hora de la cita)
 *   Presentación hecha → «Pasar a En activación»
 *   En activación      → «Esperando activación» (informativo)
 */
export function accionPrincipal(
  f: { etapa: Etapa; no_contactar: boolean; cita_inicio: string | null; pago_informado_en?: string | null },
  ahora = Date.now(),
): AccionPrincipal {
  if (f.etapa === "en_activacion") {
    return { tipo: "esperando", titulo: "Esperando activación", pagoInformado: Boolean(f.pago_informado_en) };
  }
  if (gestionTerminada(f.etapa)) return { tipo: "ninguna", titulo: "Activado: terminó la gestión" };
  if (f.etapa === "perdido") return { tipo: "ninguna", titulo: "Perdido" };
  if (f.etapa === "ya_cliente") return { tipo: "ninguna", titulo: "Ya era cliente" };
  if (f.no_contactar) return { tipo: "ninguna", titulo: "No contactar: WhatsApp y citas bloqueados" };
  switch (f.etapa) {
    case "nuevo":
      return { tipo: "whatsapp", titulo: "Escribir por WhatsApp" };
    case "contactado":
      return { tipo: "agendar", titulo: "Agendar cita" };
    case "agendado": {
      const habilitada = Boolean(f.cita_inicio) && new Date(f.cita_inicio!).getTime() <= ahora;
      return {
        tipo: "presentacion",
        titulo: "Marcar presentación hecha",
        habilitada,
        ayuda: habilitada ? null : "Se habilita después de la hora de la cita",
      };
    }
    default:
      return { tipo: "en_activacion", titulo: "Pasar a En activación" };
  }
}

// ---------------------------------------------------------------------
// Motivos, notas y citas
// ---------------------------------------------------------------------
export type MotivoPerdida = "no_contesta" | "no_le_interesa" | "precio" | "otra_solucion" | "otro";

export const MOTIVOS_PERDIDA: { id: MotivoPerdida; titulo: string }[] = [
  { id: "no_contesta", titulo: "No responde" },
  { id: "no_le_interesa", titulo: "No le interesa" },
  { id: "precio", titulo: "Precio" },
  { id: "otra_solucion", titulo: "Ya tiene otra solución" },
  { id: "otro", titulo: "Otro" },
];

export function tituloMotivo(m: string | null | undefined) {
  return MOTIVOS_PERDIDA.find((x) => x.id === m)?.titulo ?? "—";
}

/** Tipos de nota. Solo se registran «whatsapp» y «nota»; los demás son de la versión anterior. */
export type TipoNota = "whatsapp" | "nota" | "llamada" | "reunion" | "correo";
export const TIPOS_NOTA: { id: TipoNota; titulo: string }[] = [
  { id: "whatsapp", titulo: "WhatsApp" },
  { id: "nota", titulo: "Nota" },
  { id: "llamada", titulo: "Llamada" },
  { id: "reunion", titulo: "Reunión" },
  { id: "correo", titulo: "Correo" },
];

/** «¿Qué pasó?» después de escribir por WhatsApp (un toque). */
export type ResultadoWhatsApp = "respondio" | "no_respondio" | "interesado" | "no_interesado";
export const RESULTADOS_WHATSAPP: { id: ResultadoWhatsApp; titulo: string }[] = [
  { id: "respondio", titulo: "Respondió" },
  { id: "no_respondio", titulo: "No respondió" },
  { id: "interesado", titulo: "Interesado" },
  { id: "no_interesado", titulo: "No interesado" },
];

export type ResultadoNota =
  | ResultadoWhatsApp
  | "otro"
  | "contesto"
  | "no_contesto"
  | "mensaje_enviado"
  | "objecion";
export const RESULTADOS_NOTA: { id: ResultadoNota; titulo: string }[] = [
  ...RESULTADOS_WHATSAPP,
  { id: "otro", titulo: "Nota" },
  { id: "contesto", titulo: "Contestó" },
  { id: "no_contesto", titulo: "No contestó" },
  { id: "mensaje_enviado", titulo: "Mensaje enviado" },
  { id: "objecion", titulo: "Tiene una objeción" },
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
