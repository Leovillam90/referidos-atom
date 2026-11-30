/**
 * CORREO de un cliente (módulo de activaciones): una sola regla estricta
 * para el formulario, el servidor, la carga masiva y las pruebas.
 *
 *   • Obligatorio, sin espacios y con formato usuario@dominio.ext.
 *   • Dominios mal escritos comunes (gmial.com, hotmial.com, gmail.co…):
 *     se rechazan sugiriendo la corrección.
 *   • Correos de prueba evidentes (test@, prueba@, ejemplo@,
 *     correo@correo.com, @example.com…).
 *   • Dominios de correos temporales: la lista se edita en /admin/reglas
 *     (tabla dominios_correo_temporales) y llega como parámetro.
 *
 * La base de datos repite estas reglas (public.problema_correo en
 * supabase/schema.sql) con las MISMAS listas: el bloque de SQL se genera
 * desde este archivo con "npm run generar-sql-correo" y "npm test" falla
 * si quedó desactualizado.
 *
 * Que el dominio EXISTA (que reciba correos) solo se puede revisar en el
 * servidor, consultando el DNS: ver src/lib/correo-dns.ts.
 *
 * Sin imports ni atajos "@/...": lo usan el navegador, el servidor, las
 * pruebas y los scripts.
 */

export type MotivoCorreo = "vacio" | "espacios" | "formato" | "prueba" | "mal_escrito" | "temporal" | "inexistente";

export type ProblemaCorreo = { motivo: MotivoCorreo; sugerencia?: string };

/** Respuesta del DNS sobre un dominio (ver correo-dns.ts, solo en el servidor). */
export type EstadoCorreoDominio = "existe" | "no_existe" | "desconocido";

export type ResultadoCorreo =
  | { ok: true; correo: string }
  | { ok: false; correo: string; motivo: MotivoCorreo; sugerencia?: string; mensaje: string };

/** Listas de las reglas. Se copian TAL CUAL a la base de datos (bloque generado). */
export const REGLAS_CORREO = {
  /** usuario@dominio.ext: letras, números y . _ % + - (sin puntos al inicio, al final ni seguidos). */
  formato: "^[a-z0-9_%+-]+(\\.[a-z0-9_%+-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,24}$",

  /** Parte antes de la @ que delata un correo de prueba (test@, prueba1@, aaa@…). */
  usuario_prueba:
    "^(test|tests|testing|tester|prueba|pruebas|ejemplo|example|demo|fake|falso|asdf|asdfg|qwerty|" +
    "sincorreo|nocorreo|notiene|noaplica|ninguno|usuario|xxx+|a+)[0-9._-]*$",

  /** Primera parte del dominio que delata un correo de prueba (@example.com, @prueba.co…). */
  etiquetas_prueba: [
    "example", "ejemplo", "prueba", "pruebas", "test", "testing", "fake", "falso", "sincorreo", "nocorreo",
    "nomail", "noemail", "asdf", "qwerty", "dominio", "midominio", "tudominio", "sudominio",
  ],

  /** Dominios completos de relleno. */
  dominios_prueba: ["correo.com", "correo.co", "correo.com.co", "usuario.com", "cliente.com", "empresa.com", "email.co"],

  /** Terminaciones reservadas que nunca reciben correo. */
  terminaciones_reservadas: ["test", "example", "invalid", "localhost", "local", "lan", "internal"],

  /** Errores comunes escritos tal cual → corrección. */
  corregidos: {
    "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gmai.com": "gmail.com", "gmal.com": "gmail.com",
    "gmil.com": "gmail.com", "gnail.com": "gmail.com", "gmaill.com": "gmail.com", "gmail.com.co": "gmail.com",
    "gemail.com": "gmail.com", "gimail.com": "gmail.com", "g-mail.com": "gmail.com", "googlemail.co": "googlemail.com",
    "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmil.com": "hotmail.com",
    "hotamil.com": "hotmail.com", "homail.com": "hotmail.com", "hormail.com": "hotmail.com", "hotmaill.com": "hotmail.com",
    "jotmail.com": "hotmail.com", "hotmail.com.co": "hotmail.com", "hotmeil.com": "hotmail.com",
    "outlok.com": "outlook.com", "outllok.com": "outlook.com", "otlook.com": "outlook.com", "outlook.com.co": "outlook.com",
    "yahooo.com": "yahoo.com", "yaho.com": "yahoo.com", "yahho.com": "yahoo.com", "yhaoo.com": "yahoo.com",
    "iclod.com": "icloud.com", "icoud.com": "icloud.com", "icloud.co": "icloud.com",
    "live.co": "live.com", "msn.co": "msn.com", "aol.co": "aol.com",
  } as Record<string, string>,

  /**
   * Proveedores grandes. difuso = también se detectan variantes con UNA
   * letra de más, de menos, cambiada o dos letras invertidas (gmial,
   * hotmal…). solo_com = ese proveedor solo existe en .com (gmail.es no).
   */
  proveedores: [
    { dominio: "gmail.com", difuso: true, solo_com: true },
    { dominio: "hotmail.com", difuso: true, solo_com: false },
    { dominio: "outlook.com", difuso: true, solo_com: false },
    { dominio: "yahoo.com", difuso: true, solo_com: false },
    { dominio: "icloud.com", difuso: true, solo_com: true },
    { dominio: "protonmail.com", difuso: true, solo_com: true },
    { dominio: "live.com", difuso: false, solo_com: false },
  ],

  /** Dominios reales que se parecen a un proveedor (no son errores). */
  parecidos_reales: ["ymail", "email", "mail", "gmx", "cloud"],

  /** Terminaciones mal escritas después de un proveedor (gmail.co, hotmail.con…). */
  terminaciones_malas_proveedor: ["co", "cm", "om", "c", "con", "cmo", "ocm", "vom", "xom", "comm", "coom", "cpm", "cim", "comn"],

  /** Terminaciones que no existen en ningún dominio (empresa.con → empresa.com). */
  terminaciones_malas: ["con", "cmo", "ocm", "vom", "xom", "comm", "coom", "cpm", "cim", "comn"],
};

/** Lista inicial de dominios de correos temporales (se cargan una sola vez en la tabla; luego se editan en /admin/reglas). */
export const TEMPORALES_INICIALES = [
  "mailinator.com", "yopmail.com", "yopmail.fr", "yopmail.net", "guerrillamail.com", "guerrillamail.info",
  "guerrillamail.net", "guerrillamail.org", "sharklasers.com", "grr.la", "10minutemail.com", "10minutemail.net",
  "temp-mail.org", "temp-mail.io", "tempmail.com", "tempmail.net", "tempmail.dev", "tempmailo.com", "tempr.email",
  "discard.email", "throwawaymail.com", "trashmail.com", "trashmail.de", "getnada.com", "nada.email", "maildrop.cc",
  "mailnesia.com", "mintemail.com", "mohmal.com", "dispostable.com", "emailondeck.com", "fakeinbox.com",
  "fakemail.net", "mailcatch.com", "spamgourmet.com", "mytemp.email", "tmpmail.org", "tmpmail.net", "burnermail.io",
  "inboxkitten.com", "moakt.com", "emailfake.com", "generator.email", "mail.tm", "mail.gw", "jetable.org",
  "mailpoof.com", "linshiyouxiang.net", "spam4.me", "tempail.com", "minuteinbox.com", "dropmail.me",
];

const RE_FORMATO = new RegExp(REGLAS_CORREO.formato);
const RE_USUARIO_PRUEBA = new RegExp(REGLAS_CORREO.usuario_prueba);

/**
 * ¿a y b se diferencian en UNA sola edición? (una letra de más, de menos,
 * cambiada, o dos letras seguidas invertidas). Iguales → false.
 * La base de datos tiene la misma función: public.casi_igual().
 */
export function casiIgual(a: string, b: string): boolean {
  if (a === b) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const dif: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) dif.push(i);
    if (dif.length === 1) return true;
    return dif.length === 2 && dif[1] === dif[0] + 1 && a[dif[0]] === b[dif[1]] && a[dif[1]] === b[dif[0]];
  }
  const [corto, largo] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let salto = false;
  while (i < corto.length && j < largo.length) {
    if (corto[i] === largo[j]) {
      i++;
      j++;
    } else {
      if (salto) return false;
      salto = true;
      j++;
    }
  }
  return true;
}

/** Dominio corregido si parece mal escrito (gmial.com → gmail.com). null si está bien. */
export function sugerirDominio(dominio: string): string | null {
  const R = REGLAS_CORREO;
  if (R.corregidos[dominio]) return R.corregidos[dominio];
  const partes = dominio.split(".");
  const etiqueta = partes[0];
  const resto = partes.slice(1).join(".");
  for (const p of R.proveedores) {
    const [pe, pr] = [p.dominio.split(".")[0], p.dominio.split(".").slice(1).join(".")];
    if (etiqueta === pe) {
      if (resto !== pr && (p.solo_com || R.terminaciones_malas_proveedor.includes(resto))) return p.dominio;
    } else if (p.difuso && !R.parecidos_reales.includes(etiqueta) && casiIgual(etiqueta, pe)) {
      return p.solo_com || R.terminaciones_malas_proveedor.includes(resto) ? p.dominio : `${pe}.${resto}`;
    }
  }
  const tld = partes[partes.length - 1];
  if (R.terminaciones_malas.includes(tld)) return `${partes.slice(0, -1).join(".")}.com`;
  return null;
}

/** "Ana@Gmail.com " o "mailto:ana@gmail.com" → "ana@gmail.com" (no quita espacios de en medio: esos son un error). */
export function limpiarCorreo(valor: string | null | undefined): string {
  return String(valor ?? "")
    .trim()
    .toLowerCase()
    .replace(/^mailto:/, "")
    .trim();
}

/** ¿El dominio está en la lista de temporales (o es un subdominio de uno)? */
export function esDominioTemporal(dominio: string, temporales: readonly string[]): boolean {
  return temporales.some((t) => {
    const x = t.trim().toLowerCase().replace(/^@/, "");
    return Boolean(x) && (dominio === x || dominio.endsWith(`.${x}`));
  });
}

/**
 * ¿Qué tiene de malo el correo (ya limpio)? null = está bien.
 * Mismo orden y mismos motivos que public.problema_correo().
 */
export function problemaCorreo(correo: string, temporales: readonly string[] = []): ProblemaCorreo | null {
  const R = REGLAS_CORREO;
  if (correo === "") return { motivo: "vacio" };
  if (/\s/.test(correo)) return { motivo: "espacios" };
  if (correo.length > 254 || !RE_FORMATO.test(correo)) return { motivo: "formato" };
  const arroba = correo.lastIndexOf("@");
  const usuario = correo.slice(0, arroba);
  const dominio = correo.slice(arroba + 1);
  if (usuario.length > 64) return { motivo: "formato" };

  const partes = dominio.split(".");
  if (
    RE_USUARIO_PRUEBA.test(usuario) ||
    R.dominios_prueba.includes(dominio) ||
    R.etiquetas_prueba.includes(partes[0]) ||
    R.terminaciones_reservadas.includes(partes[partes.length - 1])
  ) {
    return { motivo: "prueba" };
  }
  const sugerido = sugerirDominio(dominio);
  if (sugerido) return { motivo: "mal_escrito", sugerencia: `${usuario}@${sugerido}` };
  if (esDominioTemporal(dominio, temporales)) return { motivo: "temporal" };
  return null;
}

/** Mensaje para la persona (sin el prefijo "Correo:"). */
export function mensajeCorreo(correo: string, p: ProblemaCorreo): string {
  const corto = correo.length > 60 ? `${correo.slice(0, 57)}…` : correo;
  const dominio = correo.slice(correo.lastIndexOf("@") + 1);
  switch (p.motivo) {
    case "vacio":
      return "es obligatorio";
    case "espacios":
      return `«${corto}» tiene espacios: escríbelo sin espacios`;
    case "formato":
      return `«${corto}» no es un correo válido (debe ser usuario@dominio.com)`;
    case "prueba":
      return `«${corto}» parece un correo de prueba: escribe el correo real del cliente`;
    case "mal_escrito":
      return `«${dominio}» parece mal escrito: ¿quisiste decir ${p.sugerencia}?`;
    case "temporal":
      return `«${dominio}» es un servicio de correos temporales: no se acepta`;
    case "inexistente":
      return `el dominio «${dominio}» no existe o no recibe correos: revísalo`;
  }
}

/** Limpia y valida. Es lo que usan el formulario, el servidor y la carga masiva. */
export function validarCorreo(valor: string | null | undefined, temporales: readonly string[] = []): ResultadoCorreo {
  const correo = limpiarCorreo(valor);
  const p = problemaCorreo(correo, temporales);
  if (!p) return { ok: true, correo };
  return { ok: false, correo, ...p, mensaje: mensajeCorreo(correo, p) };
}

/** Dominio de un correo ya limpio ("ana@gmail.com" → "gmail.com"). */
export function dominioDe(correo: string) {
  return correo.slice(correo.lastIndexOf("@") + 1);
}
