/**
 * Reglas de Cloudflare Turnstile sin dependencias del servidor (se
 * prueban con npm test): interruptor TURNSTILE_ACTIVO, cómo se
 * interpretan los códigos de error de siteverify y qué ve la persona.
 */

/** TURNSTILE_ACTIVO=false (o 0 / no / off) apaga Turnstile sin borrar las claves. Vacío = activo. */
export function turnstileEncendido(valor: string | undefined): boolean {
  const v = (valor ?? "").trim().toLowerCase();
  return !["false", "0", "no", "off"].includes(v);
}

/** Por qué se rechazó la verificación (cada motivo tiene su mensaje). */
export type MotivoTurnstile = "sin-token" | "vencido" | "invalido";

export type ResultadoTurnstile = { ok: true } | { ok: false; motivo: MotivoTurnstile };

/**
 * Qué hacer con la respuesta de siteverify:
 *  - rechazo: el token no sirve (la persona debe esperar uno nuevo)
 *  - nuestra: falla de configuración de nuestro lado (clave secreta)
 *  - cloudflare: falla interna de Cloudflare
 * En "nuestra" y "cloudflare" no se bloquea a las personas: siguen los
 * límites por hora de la base de datos (y queda registrado en /admin).
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */
export function clasificarCodigos(
  codigos: readonly string[],
): { tipo: "rechazo"; motivo: MotivoTurnstile } | { tipo: "nuestra" } | { tipo: "cloudflare" } {
  if (codigos.includes("missing-input-secret") || codigos.includes("invalid-input-secret")) return { tipo: "nuestra" };
  if (codigos.includes("internal-error")) return { tipo: "cloudflare" };
  if (codigos.includes("missing-input-response")) return { tipo: "rechazo", motivo: "sin-token" };
  if (codigos.includes("timeout-or-duplicate")) return { tipo: "rechazo", motivo: "vencido" };
  // invalid-input-response, bad-request, códigos nuevos o ninguno
  return { tipo: "rechazo", motivo: "invalido" };
}

export const MENSAJES_TURNSTILE: Record<MotivoTurnstile, string> = {
  "sin-token":
    "La verificación de seguridad todavía no termina. Espera a que aparezca el visto bueno y vuelve a intentarlo.",
  vencido:
    "La verificación de seguridad venció o ya se usó. Ya se está renovando sola: espera el visto bueno y vuelve a enviar.",
  invalido:
    "No pudimos validar la verificación de seguridad. Recarga la página y vuelve a intentarlo; si sigue igual, " +
    "prueba otro navegador o tus datos móviles.",
};

/** Envíos por hora en el modo de respaldo de /ingresar (cuando Turnstile no carga en el navegador). */
export const RESPALDO_INGRESO_POR_HORA = { ip: 3, correo: 3 } as const;

export const MENSAJE_LIMITE_RESPALDO =
  "No pudimos cargar la verificación de seguridad y ya hiciste varios intentos sin ella. " +
  "Espera una hora, o prueba otro navegador o tus datos móviles.";
