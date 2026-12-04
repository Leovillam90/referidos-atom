import "server-only";
import { logError, registrarError } from "@/lib/registro";
import { clasificarCodigos, turnstileEncendido, type ResultadoTurnstile } from "@/lib/turnstile-reglas";

export { MENSAJES_TURNSTILE, type ResultadoTurnstile } from "@/lib/turnstile-reglas";

/**
 * Verificación anti-robots con Cloudflare Turnstile (gratis).
 * Se activa solo si están las DOS variables:
 *   NEXT_PUBLIC_TURNSTILE_SITE_KEY  (clave del sitio, va al navegador)
 *   TURNSTILE_SECRET_KEY            (clave secreta, solo en el servidor)
 * y TURNSTILE_ACTIVO no es "false" (interruptor de emergencia en Vercel:
 * apaga la verificación sin borrar las claves; requiere Redeploy).
 * Si falta alguna o está apagado, los formularios funcionan igual sin la
 * verificación (y "npm run verificar" lo muestra como aviso).
 */
export function claveSitioTurnstile(): string | null {
  if (!turnstileEncendido(process.env.TURNSTILE_ACTIVO)) return null;
  const sitio = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  const secreta = process.env.TURNSTILE_SECRET_KEY?.trim();
  return sitio && secreta ? sitio : null;
}

/**
 * Valida el token con Cloudflare (siteverify). ok si pasó, o si Turnstile
 * no está activo. Los rechazos quedan en el log con el formulario y los
 * códigos de Cloudflare (sin datos personales), ej.:
 *   [turnstile] rechazado ingreso timeout-or-duplicate
 */
export async function verificarTurnstile(
  token: string,
  ip: string | null,
  formulario: "ingreso" | "registro" | "referido",
): Promise<ResultadoTurnstile> {
  const secreta = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!claveSitioTurnstile() || !secreta) return { ok: true };
  if (!token) {
    logError("[turnstile] rechazado", formulario, "sin token (el navegador no lo envió)");
    return { ok: false, motivo: "sin-token" };
  }

  let codigos: string[];
  try {
    const cuerpo = new URLSearchParams({ secret: secreta, response: token });
    if (ip) cuerpo.set("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: cuerpo,
      signal: AbortSignal.timeout(8000),
    });
    const datos = (await r.json()) as { success?: boolean; "error-codes"?: string[] };
    if (datos.success === true) return { ok: true };
    codigos = Array.isArray(datos["error-codes"]) ? datos["error-codes"].map(String) : [];
  } catch (e) {
    // Si Cloudflare no responde, no se bloquea a las personas: los
    // límites por hora de la base de datos siguen protegiendo el formulario.
    void registrarError("turnstile sin respuesta", e, { guardar: true });
    return { ok: true };
  }

  const c = clasificarCodigos(codigos);
  const lista = codigos.join(",") || "(sin código)";
  if (c.tipo === "rechazo") {
    logError("[turnstile] rechazado", formulario, lista);
    return { ok: false, motivo: c.motivo };
  }
  // Falla nuestra (clave secreta) o de Cloudflare: se deja pasar y se
  // avisa en /admin para corregirlo.
  void registrarError(
    c.tipo === "nuestra" ? "turnstile clave secreta" : "turnstile error de Cloudflare",
    `${formulario}: ${lista}`,
    { guardar: true },
  );
  return { ok: true };
}
