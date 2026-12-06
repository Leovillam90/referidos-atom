/**
 * Fechas y horas de la gestión comercial, siempre en hora de Colombia
 * (UTC−5 todo el año: Colombia no cambia la hora). Sin imports: lo usan
 * el servidor, el navegador y las pruebas.
 */

const DESFASE_MS = 5 * 3_600_000;

/** "AAAA-MM-DD" del día en Colombia. */
export function diaColombia(fecha: Date | string | number = new Date()) {
  return new Date(new Date(fecha).getTime() - DESFASE_MS).toISOString().slice(0, 10);
}

/** "HH:MM" en Colombia. */
export function horaColombia(fecha: Date | string | number) {
  return new Date(new Date(fecha).getTime() - DESFASE_MS).toISOString().slice(11, 16);
}

/**
 * Valor de un campo datetime-local ("2026-12-06T14:30"), escrito en hora
 * de Colombia → ISO en UTC. null si no es válido.
 */
export function localColombiaAIso(valor: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec((valor ?? "").trim());
  if (!m) return null;
  const [, a, mes, d, h, min] = m.map(Number);
  const t = Date.UTC(a, mes - 1, d, h, min) + DESFASE_MS;
  const r = new Date(t);
  // Rechaza fechas imposibles (31 de febrero, 25:00…)
  if (diaColombia(r) !== m[0].slice(0, 10) || horaColombia(r) !== m[0].slice(11)) return null;
  return r.toISOString();
}

/** ISO → valor para un campo datetime-local en hora de Colombia. */
export function isoALocalColombia(iso: string | null | undefined) {
  if (!iso) return "";
  return `${diaColombia(iso)}T${horaColombia(iso)}`;
}

/** Inicio (00:00 en Colombia) de un día "AAAA-MM-DD", en milisegundos. */
export function inicioDia(dia: string) {
  return Date.parse(`${dia}T00:00:00Z`) + DESFASE_MS;
}

/** Lunes y domingo ("AAAA-MM-DD") de la semana en curso en Colombia. */
export function semanaColombia(ahora = Date.now()) {
  const hoy = diaColombia(ahora);
  const dow = new Date(`${hoy}T00:00:00Z`).getUTCDay(); // 0 = domingo
  const lunes = new Date(Date.parse(`${hoy}T00:00:00Z`) - ((dow + 6) % 7) * 86_400_000);
  const domingo = new Date(lunes.getTime() + 6 * 86_400_000);
  return { lunes: lunes.toISOString().slice(0, 10), domingo: domingo.toISOString().slice(0, 10) };
}

const fechaLarga = new Intl.DateTimeFormat("es-CO", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "America/Bogota",
});
const hora12 = new Intl.DateTimeFormat("es-CO", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "America/Bogota",
});

/** "sábado, 6 de diciembre" */
export function fechaCita(iso: string) {
  return fechaLarga.format(new Date(iso));
}

/** "2:30 p. m." */
export function horaCita(iso: string) {
  return hora12.format(new Date(iso));
}

/** "hoy 2:30 p. m.", "mañana 9:00 a. m." o "lun 8 dic 9:00 a. m." */
export function cuando(iso: string, ahora = Date.now()) {
  const dia = diaColombia(iso);
  const hoy = diaColombia(ahora);
  const manana = diaColombia(ahora + 86_400_000);
  const ayer = diaColombia(ahora - 86_400_000);
  const h = horaCita(iso);
  if (dia === hoy) return `hoy ${h}`;
  if (dia === manana) return `mañana ${h}`;
  if (dia === ayer) return `ayer ${h}`;
  const corta = new Intl.DateTimeFormat("es-CO", { weekday: "short", day: "numeric", month: "short", timeZone: "America/Bogota" });
  return `${corta.format(new Date(iso))} ${h}`;
}

/**
 * El momento de la consulta (para las alertas y los "hoy/mañana"). Las
 * páginas son componentes de servidor que se arman en cada visita.
 */
export function momentoConsulta() {
  return Date.now();
}
