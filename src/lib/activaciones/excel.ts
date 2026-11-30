/**
 * Archivos de Excel que DESCARGA el super_admin: la plantilla, el reporte
 * de errores de un lote y la bitácora. Cada texto pasa por celdaSegura
 * (src/lib/csv.ts): si parece una fórmula (=, +, -, @…) se guarda como
 * texto, así Excel nunca la ejecuta (protección contra "inyección de
 * fórmulas"). Los celulares van como texto para que Excel no los
 * convierta en 5,73E+11.
 * Sin "server-only": lo usan el servidor y las pruebas.
 */
import ExcelJS from "exceljs";
import { COLUMNAS, type PlanCarga } from "./filas";

const PARECE_FORMULA = /^[\s ]*[=+\-@＝＋－＠]|^[\t\r\n]/;

/** Texto que Excel nunca interpreta como fórmula. */
export function textoSeguro(v: string): string {
  return PARECE_FORMULA.test(v) ? `'${v}` : v;
}

export type CeldaExcel = string | number | Date | null | undefined;

function hoja(libro: ExcelJS.Workbook, nombre: string, titulos: string[], filas: CeldaExcel[][], anchos?: number[]) {
  const h = libro.addWorksheet(nombre);
  h.addRow(titulos.map(textoSeguro));
  h.getRow(1).font = { bold: true };
  h.views = [{ state: "frozen", ySplit: 1 }];
  for (const fila of filas) {
    h.addRow(fila.map((c) => (typeof c === "string" ? textoSeguro(c) : (c ?? null))));
  }
  titulos.forEach((t, i) => {
    const col = h.getColumn(i + 1);
    col.width = anchos?.[i] ?? Math.min(60, Math.max(12, t.length + 2));
  });
  // Todo como texto (los celulares y correos no se convierten)
  h.eachRow((row) => row.eachCell((celda) => {
    if (typeof celda.value === "string") celda.numFmt = "@";
  }));
  return h;
}

async function aBytes(libro: ExcelJS.Workbook) {
  return new Uint8Array(await libro.xlsx.writeBuffer());
}

/** Plantilla de carga: columnas, una fila de ejemplo y una hoja de ayuda. */
export async function plantillaExcel(planes: PlanCarga[]) {
  const libro = new ExcelJS.Workbook();
  libro.creator = "Referidos ATOM";
  const datos = hoja(
    libro,
    "Activaciones",
    COLUMNAS.map((c) => c.titulo),
    [COLUMNAS.map((c) => (c.campo === "plan" ? (planes[1]?.nombre ?? planes[0]?.nombre ?? c.ejemplo) : c.ejemplo))],
    [26, 30, 18, 18, 16, 20, 10, 14, 30],
  );
  // Fecha y hora como texto, para que se escriban tal cual (DD/MM/AAAA y HH:MM)
  datos.getColumn(6).numFmt = "@";
  datos.getColumn(7).numFmt = "@";
  datos.getColumn(3).numFmt = "@";

  hoja(
    libro,
    "Instrucciones",
    ["Columna", "Qué escribir"],
    [
      ...COLUMNAS.map((c) => [c.titulo, c.ayuda]),
      ["", ""],
      ["Planes válidos", planes.map((p) => p.nombre).join(", ")],
      ["Fechas", "DD/MM/AAAA (ej. 05/11/2026), AAAA-MM-DD o una fecha de Excel. Hora Colombia."],
      ["Tipo de lote", "Se elige al subir: «Clientes previos» o «Activaciones nuevas». Esta misma plantilla sirve para los dos."],
      ["Límites", "Máximo 5.000 filas y 10 MB. También .csv o un .zip con varios .xlsx o .csv (máximo 20)."],
      ["Ejemplo", "Borra la fila de ejemplo antes de subir el archivo."],
    ],
    [26, 100],
  );
  return aBytes(libro);
}

/** Un libro con una sola hoja (reportes de errores y bitácora). */
export async function libroExcel(nombreHoja: string, titulos: string[], filas: CeldaExcel[][], anchos?: number[]) {
  const libro = new ExcelJS.Workbook();
  libro.creator = "Referidos ATOM";
  hoja(libro, nombreHoja, titulos, filas, anchos);
  return aBytes(libro);
}

/** Respuesta de descarga de un .xlsx (sin caché). */
export function respuestaExcel(bytes: Uint8Array, nombre: string) {
  return new Response(bytes as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${nombre.replace(/[^a-z0-9._-]/gi, "-")}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
