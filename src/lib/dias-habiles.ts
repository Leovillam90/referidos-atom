/**
 * Días hábiles en Colombia: lunes a viernes que no son festivo.
 * Festivos de la Ley 51 de 1983 ("Ley Emiliani"): unos son fijos, otros
 * se pasan al lunes siguiente y otros dependen de la Semana Santa.
 * Sin dependencias (se usa en el servidor y en las pruebas).
 *
 * Las fechas son días de calendario "AAAA-MM-DD" (sin hora).
 */

const DIA_MS = 86_400_000;

function aFecha(dia: string) {
  return new Date(`${dia}T00:00:00Z`);
}

function aDia(d: Date) {
  return d.toISOString().slice(0, 10);
}

function sumarDias(dia: string, n: number) {
  return aDia(new Date(aFecha(dia).getTime() + n * DIA_MS));
}

/** El mismo día si es lunes; si no, el lunes siguiente. */
function alLunes(dia: string) {
  const semana = aFecha(dia).getUTCDay(); // 0 = domingo, 1 = lunes
  return semana === 1 ? dia : sumarDias(dia, (8 - semana) % 7);
}

/** Domingo de Pascua (algoritmo de Meeus / Jones / Butcher, calendario gregoriano). */
export function domingoDePascua(anio: number) {
  const a = anio % 19;
  const b = Math.floor(anio / 100);
  const c = anio % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return `${anio}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

const cache = new Map<number, Set<string>>();

/** Festivos de Colombia de un año ("AAAA-MM-DD"). */
export function festivosColombia(anio: number): Set<string> {
  const guardado = cache.get(anio);
  if (guardado) return guardado;
  const f = (mmdd: string) => `${anio}-${mmdd}`;
  const pascua = domingoDePascua(anio);
  const dias = [
    // Fijos
    f("01-01"), f("05-01"), f("07-20"), f("08-07"), f("12-08"), f("12-25"),
    // Se pasan al lunes
    alLunes(f("01-06")), alLunes(f("03-19")), alLunes(f("06-29")), alLunes(f("08-15")),
    alLunes(f("10-12")), alLunes(f("11-01")), alLunes(f("11-11")),
    // Semana Santa y fiestas que dependen de ella
    sumarDias(pascua, -3), // Jueves Santo
    sumarDias(pascua, -2), // Viernes Santo
    alLunes(sumarDias(pascua, 39)), // Ascensión
    alLunes(sumarDias(pascua, 60)), // Corpus Christi
    alLunes(sumarDias(pascua, 68)), // Sagrado Corazón
  ];
  const conjunto = new Set(dias);
  cache.set(anio, conjunto);
  return conjunto;
}

export function esDiaHabil(dia: string) {
  const semana = aFecha(dia).getUTCDay();
  if (semana === 0 || semana === 6) return false;
  return !festivosColombia(Number(dia.slice(0, 4))).has(dia);
}

/**
 * Días hábiles que pasaron DESPUÉS de `desde` y hasta `hasta` (incluido).
 * Ej. de un viernes al lunes siguiente = 1. Si `hasta` es anterior, 0.
 */
export function diasHabilesEntre(desde: string, hasta: string) {
  let n = 0;
  for (let d = sumarDias(desde, 1); d <= hasta; d = sumarDias(d, 1)) {
    if (esDiaHabil(d)) n++;
  }
  return n;
}

/** Día en Colombia ("AAAA-MM-DD") de una fecha con hora. */
export function diaColombia(fecha: string | Date) {
  return new Date(fecha).toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });
}
