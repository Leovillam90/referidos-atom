/**
 * Fechas y horas de las activaciones (siempre hora Colombia).
 * Acepta: DD/MM/AAAA (también D/M/AAAA y DD-MM-AAAA), AAAA-MM-DD y las
 * fechas nativas de Excel (como Date o como número de serie).
 * Sin imports: lo usan el servidor, el navegador y las pruebas.
 */

export type ValorFecha = string | number | boolean | Date | null | undefined;

const MESES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

/** Hoy en Colombia: "AAAA-MM-DD". */
export function hoyColombia(ahora = new Date()) {
  return ahora.toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });
}

const dos = (n: number) => String(n).padStart(2, "0");

function armar(a: number, m: number, d: number): string | null {
  const f = new Date(Date.UTC(a, m - 1, d));
  if (f.getUTCFullYear() !== a || f.getUTCMonth() !== m - 1 || f.getUTCDate() !== d) return null;
  return `${a}-${dos(m)}-${dos(d)}`;
}

function horaDe(h: number, min: number, seg = 0): string | null {
  if (h < 0 || h > 23 || min < 0 || min > 59 || seg < 0 || seg > 59) return null;
  return `${dos(h)}:${dos(min)}`;
}

/** Excel guarda las fechas como días desde 1899-12-30 (con la hora como fracción). */
function deSerieExcel(n: number): { fecha: string; hora: string | null } | null {
  if (!Number.isFinite(n) || n < 1 || n > 2958465) return null;
  const ms = Math.round((n - 25569) * 86_400_000); // 25569 = 1970-01-01
  const f = new Date(ms);
  const hora = f.getUTCHours() || f.getUTCMinutes() ? horaDe(f.getUTCHours(), f.getUTCMinutes()) : null;
  return { fecha: f.toISOString().slice(0, 10), hora };
}

export type FechaLeida = { fecha: string; hora: string | null } | { error: string } | null;

/**
 * Fecha (y hora, si la trae) → { fecha: "AAAA-MM-DD", hora: "HH:MM" | null }.
 * null = vacía. Las fechas de Excel llegan como Date en UTC (así las
 * entrega la librería), por eso se leen con getUTC…
 */
export function leerFecha(v: ValorFecha): FechaLeida {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return { error: "La fecha no es válida" };
    const hora = v.getUTCHours() || v.getUTCMinutes() ? horaDe(v.getUTCHours(), v.getUTCMinutes()) : null;
    return { fecha: v.toISOString().slice(0, 10), hora };
  }
  if (typeof v === "number") return deSerieExcel(v) ?? { error: "La fecha no es válida" };
  const s = String(v).trim();
  if (!s) return null;

  let fecha: string | null = null;
  let resto = "";
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/);
  if (m) {
    fecha = armar(+m[1], +m[2], +m[3]);
    resto = m[4];
  } else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(.*)$/))) {
    fecha = armar(+m[3], +m[2], +m[1]); // día primero, como en Colombia
    resto = m[4];
  } else if (/^\d+([.,]\d+)?$/.test(s)) {
    // Número de serie de Excel escrito como texto (pasa en algunos CSV)
    const serie = deSerieExcel(Number(s.replace(",", ".")));
    if (serie) return serie;
  }
  if (!fecha) return { error: `No se entiende la fecha «${s.slice(0, 40)}». Usa DD/MM/AAAA o AAAA-MM-DD` };

  resto = resto.replace(/^[T\s]+/, "").trim();
  if (!resto) return { fecha, hora: null };
  const h = leerHora(resto);
  if (h && "error" in h) return { error: `No se entiende la hora de «${s.slice(0, 40)}»` };
  return { fecha, hora: h?.hora ?? null };
}

export type HoraLeida = { hora: string } | { error: string } | null;

/** "14:30", "2:30 pm", "2:30 p. m.", "14:30:00", fracción de Excel (0,6041…) o Date de Excel. */
export function leerHora(v: ValorFecha): HoraLeida {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return { error: "La hora no es válida" };
    return { hora: horaDe(v.getUTCHours(), v.getUTCMinutes())! };
  }
  if (typeof v === "number") {
    if (!(v >= 0 && v < 1)) return { error: "La hora no es válida" };
    const minutos = Math.round(v * 24 * 60) % (24 * 60);
    return { hora: horaDe(Math.floor(minutos / 60), minutos % 60)! };
  }
  const s = String(v).trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?$/);
  if (!m || (!m[2] && !m[4])) return { error: `No se entiende la hora «${String(v).slice(0, 20)}». Usa HH:MM (ej. 14:30)` };
  let h = Number(m[1]);
  const sufijo = m[4]?.replace(/[.\s]/g, "");
  if (sufijo) {
    if (h < 1 || h > 12) return { error: "La hora no es válida" };
    if (sufijo === "pm" && h < 12) h += 12;
    if (sufijo === "am" && h === 12) h = 0;
  }
  const hora = horaDe(h, Number(m[2] ?? 0), Number(m[3] ?? 0));
  return hora ? { hora } : { error: "La hora no es válida" };
}

/** "2026-11-05" → "5 de noviembre de 2026"; con hora: "… a las 2:30 p. m." */
const MESES_CORTOS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** Versión corta para tablas: "7 dic 2026 · 4:22 p. m." (sin hora: "7 dic 2026"). */
export function fechaCorta(fecha: string | null | undefined, hora?: string | null) {
  if (!fecha) return "Sin fecha";
  const [a, m, d] = fecha.split("-").map(Number);
  const base = `${d} ${MESES_CORTOS[m - 1]} ${a}`;
  if (!hora) return base;
  const [h, min] = hora.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${base} · ${h12}:${dos(min)} ${h < 12 ? "a. m." : "p. m."}`;
}

export function fechaEnPalabras(fecha: string | null | undefined, hora?: string | null) {
  if (!fecha) return "Sin fecha";
  const [a, m, d] = fecha.split("-").map(Number);
  const base = `${d} de ${MESES[m - 1]} de ${a}`;
  if (!hora) return base;
  const [h, min] = hora.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${base} a las ${h12}:${dos(min)} ${h < 12 ? "a. m." : "p. m."}`;
}
