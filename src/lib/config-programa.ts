import { formatoTelefono, normalizarTelefono } from "./telefono";

/**
 * Enlaces de la página de gracias del referido.
 * Se pueden cambiar con variables de entorno sin tocar código.
 */
export const LINK_DROPI_ATOM = process.env.LINK_DROPI_ATOM?.trim() || null;

export const LINK_VIDEOS_ACTIVACION =
  process.env.LINK_VIDEOS_ACTIVACION?.trim() || "https://www.youtube.com/playlist?list=PLJxe4Q_nt4qE";

/** Valores por defecto del paso 3 (capacitación): si la variable no existe, no falla. */
export const AGENDA_CAPACITACION_POR_DEFECTO = "https://calendar.app.google/MXbqdVFop2Dm8DUe6";
export const WHATSAPP_CAPACITACION_POR_DEFECTO = "573189762642";

/** Link para agendar la capacitación (Google Calendar, citas). Debe ser https. */
export const LINK_AGENDA_CAPACITACION = (() => {
  const valor = process.env.LINK_AGENDA_CAPACITACION?.trim();
  return valor && /^https:\/\/\S+$/.test(valor) ? valor : AGENDA_CAPACITACION_POR_DEFECTO;
})();

/**
 * WhatsApp para la capacitación y las dudas del registro: UN número en
 * formato estándar (E.164 sin "+", ej. 573189762642; sin indicativo se asume
 * Colombia). Si la variable trae una lista o un número inválido se usa el
 * valor por defecto (npm run verificar lo avisa), para no mostrar números viejos.
 */
export const WHATSAPP_CAPACITACION = (() => {
  const valor = process.env.WHATSAPP_CAPACITACION?.trim();
  const numero = valor && !valor.includes(",") ? normalizarTelefono(valor) : null;
  return numero ?? WHATSAPP_CAPACITACION_POR_DEFECTO;
})();

export function linkWhatsApp(numero: string, plan: string | null) {
  const mensaje =
    `Hola, me registré en el programa de referidos de ATOM` +
    (plan ? ` y me interesa el ${plan}` : "") +
    `. Quiero solicitar mi capacitación.`;
  return `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}`;
}

/** WhatsApp para dudas sobre el registro (el mismo número de la capacitación). */
export function linkWhatsAppAyuda() {
  const numero = WHATSAPP_CAPACITACION;
  const mensaje = "Hola, tengo una duda sobre mi registro en el programa de referidos de ATOM.";
  return `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}`;
}

/** 573189762642 → +57 318 976 2642 */
export function formatoWhatsApp(numero: string) {
  return formatoTelefono(numero);
}

export { urlSitio } from "./sitio";
