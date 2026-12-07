/**
 * Plantillas de WhatsApp de la gestión comercial. El texto vive en la
 * tabla comercial_plantillas (se edita en /admin/comercial/plantillas);
 * aquí están las claves, la sugerencia por etapa y cómo se llenan.
 * Sin imports de servidor.
 */
import type { Etapa } from "./etapas";

export type ClavePlantilla =
  | "primer_contacto"
  | "agendar_cita"
  | "recordatorio_cita"
  | "enviar_videos"
  | "seguimiento_activacion"
  | "ofrecer_capacitacion"
  | "recordatorio_capacitacion"
  | "despues_capacitacion";

export type Plantilla = { clave: ClavePlantilla; titulo: string; texto: string };

export const CLAVES_PLANTILLA: ClavePlantilla[] = [
  "primer_contacto",
  "agendar_cita",
  "recordatorio_cita",
  "enviar_videos",
  "seguimiento_activacion",
  "ofrecer_capacitacion",
  "recordatorio_capacitacion",
  "despues_capacitacion",
];

/** La plantilla que se sugiere según la etapa (se puede cambiar antes de enviar). */
export const PLANTILLA_POR_ETAPA: Record<Etapa, ClavePlantilla> = {
  nuevo: "primer_contacto",
  contactado: "agendar_cita",
  agendado: "recordatorio_cita",
  presentacion_hecha: "enviar_videos",
  en_activacion: "seguimiento_activacion",
  activado: "ofrecer_capacitacion",
  capacitacion_agendada: "recordatorio_capacitacion",
  capacitado: "despues_capacitacion",
  no_requiere_capacitacion: "despues_capacitacion",
  no_contesta: "primer_contacto",
  no_interesado: "primer_contacto",
  no_asistio: "agendar_cita",
  no_se_activo: "seguimiento_activacion",
  datos_invalidos: "primer_contacto",
  no_contactar: "primer_contacto",
  ya_cliente: "despues_capacitacion",
};

/** En qué etapas se sugiere cada plantilla (para /admin/comercial/plantillas). */
export const SUGERIDA_EN: Record<ClavePlantilla, string> = {
  primer_contacto: "Nuevo",
  agendar_cita: "Contactado",
  recordatorio_cita: "Agendado",
  enviar_videos: "Presentación hecha",
  seguimiento_activacion: "En activación",
  ofrecer_capacitacion: "Activado",
  recordatorio_capacitacion: "Capacitación agendada",
  despues_capacitacion: "Capacitado y No requiere capacitación",
};

export const VARIABLES_PLANTILLA: { clave: string; detalle: string }[] = [
  { clave: "nombre", detalle: "primer nombre del referido" },
  { clave: "referente", detalle: "nombre de quien lo refirió" },
  { clave: "plan", detalle: "plan que le interesa" },
  { clave: "asesor", detalle: "quien escribe (tu nombre o correo)" },
  { clave: "fecha_cita", detalle: "fecha de su próxima cita" },
  { clave: "hora_cita", detalle: "hora de su próxima cita" },
  { clave: "enlace", detalle: "enlace de la cita (o el de agendar)" },
  { clave: "videos", detalle: "enlace de los videos de activación" },
];

export type VariablesPlantilla = Partial<Record<string, string | null | undefined>>;

/**
 * Reemplaza {variable} por su valor. Si falta el valor, queda vacío; las
 * variables que no existen se dejan tal cual (así se nota el error).
 */
export function llenarPlantilla(texto: string, variables: VariablesPlantilla): string {
  const conocidas = new Set(VARIABLES_PLANTILLA.map((v) => v.clave));
  return texto
    .replace(/\{([a-z_]+)\}/g, (todo, clave: string) =>
      conocidas.has(clave) ? (variables[clave] ?? "").trim() : todo,
    )
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ ([,.;:!?])/g, "$1")
    .trim();
}

/** Primer nombre con mayúscula inicial ("ANA maría" → "Ana"). */
export function primerNombre(nombre: string | null | undefined) {
  const p = (nombre ?? "").trim().split(/\s+/)[0] ?? "";
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : "";
}
