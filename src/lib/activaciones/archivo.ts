/**
 * Lectura SEGURA de los archivos de carga masiva de activaciones.
 *
 *   • Solo .xlsx, .csv y .zip (con .xlsx o .csv adentro). Se revisa el
 *     tipo REAL por el contenido, no solo la extensión ni lo que diga el
 *     navegador. Se rechazan .xlsm, .xls y cualquier archivo con macros.
 *   • Máximo 10 MB por archivo subido.
 *   • ZIP: máximo 20 archivos, sin carpetas ni rutas extrañas, y máximo
 *     50 MB descomprimido EN TOTAL (se cuentan los bytes reales mientras
 *     se descomprime: un "zip bomb" se detiene al pasar el límite). El
 *     límite incluye lo que hay dentro de cada .xlsx (que también es un zip).
 *   • Máximo 5.000 filas por carga (se revisa en filas.ts).
 *
 * Sin "server-only" ni atajos "@/...": lo usan el servidor y las pruebas.
 */
import ExcelJS from "exceljs";
import { Unzip, UnzipInflate, UnzipPassThrough, zipSync } from "fflate";

export const MAX_BYTES_ARCHIVO = 10 * 1024 * 1024;
export const MAX_ARCHIVOS_ZIP = 20;
export const MAX_BYTES_DESCOMPRIMIDO = 50 * 1024 * 1024;

export const EXTENSIONES_PERMITIDAS = [".xlsx", ".csv", ".zip"] as const;
export type TipoArchivo = "xlsx" | "csv" | "zip";

/** Tipo de contenido con que se sube cada extensión al bucket (el bucket solo acepta estos). */
export const TIPOS_CONTENIDO: Record<TipoArchivo, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  zip: "application/zip",
};

/** Valor de una celda ya leído (fechas de Excel como Date en UTC). */
export type ValorCelda = string | number | boolean | Date | null;

/** Una tabla leída de un archivo: filas con su número (como lo ve Excel). */
export type Tabla = {
  archivo: string | null; // nombre dentro del .zip (null si no viene de un .zip)
  filas: { numero: number; valores: ValorCelda[] }[];
};

export class ErrorArchivo extends Error {}

/** ".XLSX" → "xlsx"; extensiones no permitidas → null (incluye .xlsm, .xls, .xlsb…). */
export function tipoPorNombre(nombre: string): TipoArchivo | null {
  const m = nombre.trim().toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = m?.[1];
  return ext === "xlsx" || ext === "csv" || ext === "zip" ? ext : null;
}

const esZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

type Presupuesto = { restante: number };

/**
 * Descomprime un zip contando los bytes REALES (no los que dice el zip).
 * Si pasa del presupuesto, se detiene y lanza un error.
 */
function descomprimir(bytes: Uint8Array, presupuesto: Presupuesto, contexto: string): Map<string, Uint8Array> {
  const archivos = new Map<string, Uint8Array>();
  let error: Error | null = null;
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  unzip.onfile = (f) => {
    if (error) return;
    const partes: Uint8Array[] = [];
    let tamano = 0;
    f.ondata = (e, trozo, final) => {
      if (error) return;
      if (e) {
        error = new ErrorArchivo(`No se pudo descomprimir ${contexto}: ¿está dañado o protegido con contraseña?`);
        return;
      }
      tamano += trozo.length;
      presupuesto.restante -= trozo.length;
      if (presupuesto.restante < 0) {
        error = new ErrorArchivo(
          `El contenido descomprimido pasa de ${MAX_BYTES_DESCOMPRIMIDO / 1024 / 1024} MB: no se procesa (protección contra archivos "bomba").`,
        );
        f.terminate();
        return;
      }
      partes.push(trozo);
      if (final) {
        const todo = new Uint8Array(tamano);
        let i = 0;
        for (const p of partes) {
          todo.set(p, i);
          i += p.length;
        }
        if (archivos.has(f.name)) error = new ErrorArchivo(`${contexto} tiene dos archivos con el mismo nombre (${f.name}).`);
        archivos.set(f.name, todo);
      }
    };
    try {
      f.start();
    } catch {
      error = new ErrorArchivo(`No se pudo descomprimir ${contexto}: usa un método de compresión normal.`);
    }
  };
  try {
    unzip.push(bytes, true);
  } catch {
    error ??= new ErrorArchivo(`No se pudo leer ${contexto}: el archivo está dañado.`);
  }
  if (error) throw error;
  return archivos;
}

/**
 * Revisa que un .xlsx sea de verdad un libro de Excel SIN macros y lo
 * vuelve a empaquetar solo con lo que se revisó (así la librería de
 * Excel nunca ve contenido que no pasó por el control de tamaño).
 */
function revisarXlsx(bytes: Uint8Array, presupuesto: Presupuesto, nombre: string): Uint8Array {
  if (!esZip(bytes)) throw new ErrorArchivo(`${nombre} no es un archivo de Excel (.xlsx) válido.`);
  const partes = descomprimir(bytes, presupuesto, nombre);
  const tipos = partes.get("[Content_Types].xml");
  if (!tipos || !partes.has("xl/workbook.xml")) {
    throw new ErrorArchivo(`${nombre} no es un archivo de Excel (.xlsx) válido.`);
  }
  const textoTipos = new TextDecoder().decode(tipos).toLowerCase();
  const conMacros =
    textoTipos.includes("macroenabled") ||
    textoTipos.includes("vbaproject") ||
    [...partes.keys()].some((n) => /(^|\/)vbaproject\.bin$/i.test(n) || /^xl\/activex\//i.test(n));
  if (conMacros) throw new ErrorArchivo(`${nombre} tiene macros: no se acepta. Guárdalo como «Libro de Excel (.xlsx)».`);

  const limpio: Record<string, Uint8Array> = {};
  for (const [n, contenido] of partes) if (!n.endsWith("/")) limpio[n] = contenido;
  return zipSync(limpio, { level: 0 });
}

function texto(v: unknown): ValorCelda {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((t) => t.text ?? "").join("");
    if ("result" in o) return texto(o.result); // fórmula: se usa el resultado
    if ("text" in o) return texto(o.text); // hipervínculo (ej. un correo)
    if ("error" in o) return null;
  }
  return String(v);
}

async function tablaDeXlsx(bytes: Uint8Array, archivo: string | null): Promise<Tabla> {
  const libro = new ExcelJS.Workbook();
  try {
    await libro.xlsx.load(bytes as unknown as ArrayBuffer);
  } catch {
    throw new ErrorArchivo(`No se pudo abrir ${archivo ?? "el archivo de Excel"}: ¿está dañado?`);
  }
  // La primera hoja visible
  const hoja = libro.worksheets.find((h) => h.state === "visible") ?? libro.worksheets[0];
  if (!hoja) throw new ErrorArchivo(`${archivo ?? "El archivo"} no tiene hojas.`);
  const filas: Tabla["filas"] = [];
  hoja.eachRow({ includeEmpty: false }, (fila, numero) => {
    const valores = (fila.values as unknown[]).slice(1).map(texto);
    filas.push({ numero, valores });
  });
  return { archivo, filas };
}

/** Texto del CSV: UTF-8 (con o sin BOM); si no lo es, Windows-1252 (Excel en español). */
function decodificarCsv(bytes: Uint8Array, nombre: string): string {
  if (bytes.includes(0)) throw new ErrorArchivo(`${nombre} no es un CSV de texto.`);
  let t: string;
  try {
    t = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    t = new TextDecoder("windows-1252").decode(bytes);
  }
  return t.replace(/^﻿/, "");
}

/** CSV → filas. Detecta el separador (; , o tabulador) y respeta las comillas. */
export function leerCsv(t: string): string[][] {
  const primera = t.split(/\r?\n/, 1)[0] ?? "";
  const cuenta = (c: string) => primera.split(c).length - 1;
  const sep = [";", ",", "\t"].sort((a, b) => cuenta(b) - cuenta(a))[0];
  const filas: string[][] = [];
  let fila: string[] = [];
  let campo = "";
  let comillas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (comillas) {
      if (c === '"') {
        if (t[i + 1] === '"') {
          campo += '"';
          i++;
        } else comillas = false;
      } else campo += c;
    } else if (c === '"' && campo === "") comillas = true;
    else if (c === sep) {
      fila.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      fila.push(campo);
      filas.push(fila);
      fila = [];
      campo = "";
    } else campo += c;
  }
  if (campo !== "" || fila.length > 0) {
    fila.push(campo);
    filas.push(fila);
  }
  return filas;
}

function tablaDeCsv(bytes: Uint8Array, archivo: string | null, nombre: string): Tabla {
  if (esZip(bytes)) throw new ErrorArchivo(`${nombre} no es un CSV (parece un Excel o un ZIP con otra extensión).`);
  const filas = leerCsv(decodificarCsv(bytes, nombre))
    .map((valores, i) => ({ numero: i + 1, valores: valores.map((v) => (v.trim() === "" ? null : v)) as ValorCelda[] }))
    .filter((f) => f.valores.some((v) => v !== null));
  return { archivo, filas };
}

/** Nombre de un archivo dentro del ZIP: sin carpetas ni rutas raras. */
function nombreSeguro(n: string) {
  return (
    n.length > 0 &&
    n.length <= 150 &&
    !/[\\/]/.test(n) &&
    !n.includes("..") &&
    !/^[.\s]/.test(n) &&
    !/[\u0000-\u001f\u007f:*?"<>|]/.test(n)
  );
}

/** Basura que agrega macOS al comprimir: se ignora. */
const esBasuraMac = (n: string) => n.startsWith("__MACOSX/") || n === ".DS_Store";

/**
 * Lee el archivo subido y devuelve sus tablas (una por archivo). Lanza
 * ErrorArchivo con un mensaje para el super_admin si algo no está bien.
 */
export async function leerArchivoCarga(nombre: string, bytes: Uint8Array): Promise<Tabla[]> {
  const tipo = tipoPorNombre(nombre);
  if (!tipo) {
    throw new ErrorArchivo("Solo se aceptan archivos .xlsx, .csv o .zip (no .xlsm, .xls ni otros).");
  }
  if (bytes.length === 0) throw new ErrorArchivo("El archivo está vacío.");
  if (bytes.length > MAX_BYTES_ARCHIVO) throw new ErrorArchivo("El archivo pesa más de 10 MB.");
  const presupuesto: Presupuesto = { restante: MAX_BYTES_DESCOMPRIMIDO };

  if (tipo === "csv") return [tablaDeCsv(bytes, null, "El archivo")];
  if (tipo === "xlsx") return [await tablaDeXlsx(revisarXlsx(bytes, presupuesto, "El archivo"), null)];

  // ZIP
  if (!esZip(bytes)) throw new ErrorArchivo("El archivo no es un .zip válido.");
  const entradas = [...descomprimir(bytes, presupuesto, "el .zip")].filter(([n]) => !esBasuraMac(n));
  if (entradas.length === 0) throw new ErrorArchivo("El .zip está vacío.");
  if (entradas.length > MAX_ARCHIVOS_ZIP) {
    throw new ErrorArchivo(`El .zip tiene ${entradas.length} archivos: el máximo es ${MAX_ARCHIVOS_ZIP}.`);
  }
  const tablas: Tabla[] = [];
  for (const [n, contenido] of entradas.sort(([a], [b]) => a.localeCompare(b, "es"))) {
    if (!nombreSeguro(n)) {
      throw new ErrorArchivo(`El .zip no puede tener carpetas ni nombres raros («${n.slice(0, 80)}»). Pon los archivos sueltos.`);
    }
    const interno = tipoPorNombre(n);
    if (interno === "csv") tablas.push(tablaDeCsv(contenido, n, n));
    else if (interno === "xlsx") tablas.push(await tablaDeXlsx(revisarXlsx(contenido, presupuesto, n), n));
    else throw new ErrorArchivo(`El .zip solo puede tener archivos .xlsx o .csv («${n.slice(0, 80)}» no se acepta).`);
  }
  return tablas;
}
