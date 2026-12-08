// Sin imports: lo usan el servidor, los scripts y las pruebas.

/**
 * Registro de errores SIN datos personales (Ley 1581).
 * Los mensajes de servicios externos (SMTP, Google, Supabase) a veces
 * traen el correo o el celular de la persona; antes de escribirlos en los
 * logs de Vercel o en la tabla errores_sistema se tapan:
 *   "550 user ana.perez@gmail.com unknown" → "550 user a•••@gmail.com unknown"
 *   "telefono 573104827756"                → "telefono 57•••••••756"
 */
export function ocultarDatos(texto: string): string {
  return texto
    .replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, "$1•••@$2")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, (m) => {
      const d = m.replace(/\D/g, "");
      return d.length < 8 ? m : `${d.slice(0, 2)}${"•".repeat(Math.max(3, d.length - 5))}${d.slice(-3)}`;
    })
    // Llaves o tokens largos que pudieran venir en un mensaje
    .replace(/\b(sb_secret_|sb_publishable_|eyJ)[A-Za-z0-9._-]{10,}/g, "$1•••")
    .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, "[llave oculta]");
}

/**
 * Un valor RECHAZADO (correo o celular) para la bitácora, sin guardarlo
 * completo: deja ver el tipo de error (el dominio mal escrito, los
 * últimos dígitos) pero no el dato.
 *   "ana.perez@gmial.com" → "a•••@gmial.com"
 *   "573104827756"        → "57•••••••756"
 *   "abc"                 → "•••"
 */
export function ocultarValorRechazado(valor: string | null | undefined): string {
  const t = String(valor ?? "").trim().slice(0, 200);
  if (!t) return "";
  const arroba = t.lastIndexOf("@");
  if (arroba > 0) return `${t[0]}•••@${t.slice(arroba + 1).slice(0, 60)}`;
  const d = t.replace(/\D/g, "");
  if (d.length >= 8) return `${d.slice(0, 2)}${"•".repeat(Math.max(3, d.length - 5))}${d.slice(-3)}`;
  return "•••";
}

/**
 * Correo enmascarado para mostrar en pantalla (ej. el referente en
 * /admin/activaciones): las 3 primeras letras del usuario y el dominio.
 *   "laura.gomez@gmail.com" → "lau…@gmail.com"
 *   "ana@x.co"              → "an…@x.co"
 */
export function correoEnmascarado(correo: string | null | undefined): string {
  const t = String(correo ?? "").trim().toLowerCase();
  const arroba = t.lastIndexOf("@");
  if (arroba < 1) return t ? "…" : "";
  const usuario = t.slice(0, arroba);
  return `${usuario.slice(0, Math.min(3, Math.max(1, usuario.length - 1)))}…@${t.slice(arroba + 1)}`;
}

export function textoError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}
