/**
 * Evento de calendario (.ics, RFC 5545) para una cita de la gestión
 * comercial: se abre en Google Calendar, Outlook o el calendario del
 * celular. Sin imports.
 */

/** 2026-12-06T19:30:00.000Z → 20261206T193000Z */
function fechaIcs(d: Date) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Texto seguro para un campo del .ics. */
export function textoIcs(t: string) {
  return t.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Corta las líneas largas (máximo 75 caracteres; las siguientes empiezan con un espacio). */
function plegar(linea: string) {
  const partes: string[] = [];
  const chars = [...linea];
  let actual = "";
  let largo = 0;
  for (const c of chars) {
    const bytes = new TextEncoder().encode(c).length;
    if (largo + bytes > (partes.length === 0 ? 75 : 74)) {
      partes.push(actual);
      actual = "";
      largo = 0;
    }
    actual += c;
    largo += bytes;
  }
  partes.push(actual);
  return partes.join("\r\n ");
}

export type EventoCita = {
  uid: string;
  inicio: string; // ISO
  duracionMin: number;
  titulo: string;
  descripcion?: string | null;
  enlace?: string | null;
  creadoEn?: Date;
};

export function eventoIcs(e: EventoCita): string {
  const inicio = new Date(e.inicio);
  const fin = new Date(inicio.getTime() + e.duracionMin * 60_000);
  const descripcion = [e.descripcion, e.enlace ? `Enlace: ${e.enlace}` : null].filter(Boolean).join("\n");
  const lineas = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ATOM//Referidos ATOM//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${e.uid}@referidos-atom`,
    `DTSTAMP:${fechaIcs(e.creadoEn ?? new Date())}`,
    `DTSTART:${fechaIcs(inicio)}`,
    `DTEND:${fechaIcs(fin)}`,
    `SUMMARY:${textoIcs(e.titulo)}`,
    ...(descripcion ? [`DESCRIPTION:${textoIcs(descripcion)}`] : []),
    ...(e.enlace ? [`LOCATION:${textoIcs(e.enlace)}`, `URL:${e.enlace}`] : []),
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Recordatorio",
    "TRIGGER:-PT15M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lineas.map(plegar).join("\r\n") + "\r\n";
}
