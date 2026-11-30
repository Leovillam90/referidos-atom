/**
 * npm test — lectura de los archivos de carga masiva (src/lib/activaciones):
 * Excel, CSV y ZIP; columnas flexibles; fechas; errores por fila;
 * repetidos; correo y celular estrictos; y los controles de seguridad
 * (macros, tipo real, zip bomb).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { strToU8, zipSync } from "fflate";
import { ErrorArchivo, leerArchivoCarga, leerCsv } from "../src/lib/activaciones/archivo";
import {
  COLUMNAS_PLANTILLA,
  dominiosPorRevisar,
  interpretarTablas,
  marcarDominiosInexistentes,
  validarRegistro,
  type PlanCarga,
} from "../src/lib/activaciones/filas";
import { fechaEnPalabras, leerFecha, leerHora } from "../src/lib/activaciones/fechas";
import { libroExcel, plantillaExcel, textoSeguro } from "../src/lib/activaciones/excel";

const PLANES: PlanCarga[] = [
  { id: "escala", nombre: "Plan Escala", alias: ["Escala mensual"] },
  { id: "experto", nombre: "Plan Experto", alias: [] },
  { id: "control", nombre: "Plan Control", alias: [] },
];
const HOY = "2026-11-30";

async function xlsx(filas: unknown[][], opciones: { hojaOculta?: boolean } = {}) {
  const libro = new ExcelJS.Workbook();
  if (opciones.hojaOculta) libro.addWorksheet("vieja").state = "hidden";
  const h = libro.addWorksheet("Datos");
  for (const f of filas) h.addRow(f);
  return new Uint8Array(await libro.xlsx.writeBuffer());
}

async function leer(nombre: string, bytes: Uint8Array, tipo: "activacion_nueva" | "cliente_previo" = "activacion_nueva") {
  return interpretarTablas(await leerArchivoCarga(nombre, bytes), tipo, PLANES, HOY);
}

const TITULOS = ["Nombre del cliente", "Correo (buyer_email)", "Celular", "Cuenta Dropi", "Plan", "Fecha de activación", "Hora"];

test("Excel: lee fechas nativas, números de celular y columnas con otros nombres", async () => {
  const bytes = await xlsx([
    ["NOMBRE", "Buyer_Email", "Teléfono", "dropi", " plan ", "FECHA DE ACTIVACIÓN", "hora"],
    ["Ana Pérez", { text: "Ana.Perez@Gmail.com", hyperlink: "mailto:ana.perez@gmail.com" }, 3104827756, "Tienda-Ana", "experto", new Date(Date.UTC(2026, 10, 5)), "2:30 pm"],
  ]);
  const r = await leer("carga.xlsx", bytes);
  assert.ok(r.ok, !r.ok ? r.error : "");
  const [f] = r.filas;
  assert.equal(f.estado, "valida", f.errores.join("; "));
  assert.equal(f.datos?.buyer_email, "ana.perez@gmail.com");
  assert.equal(f.datos?.celular, "573104827756");
  assert.equal(f.datos?.plan_id, "experto");
  assert.equal(f.datos?.fecha, "2026-11-05");
  assert.equal(f.datos?.hora, "14:30");
  assert.equal(f.datos?.fecha_texto, "5 de noviembre de 2026 a las 2:30 p. m.");
  assert.equal(f.fila, 2);
});

test("Excel: usa la primera hoja VISIBLE", async () => {
  const bytes = await xlsx([TITULOS, ["Ana Pérez", "ana@correo-prueba.co", "3104827756", "", "Plan Control", "01/11/2026", ""]], { hojaOculta: true });
  const r = await leer("carga.xlsx", bytes);
  assert.ok(r.ok);
  assert.equal(r.filas[0].datos?.plan_id, "control");
});

test("CSV: separador ; o , con comillas, tildes (UTF-8 y Windows-1252) y alias de plan", async () => {
  const csv = 'Nombre;Correo;Celular;Plan;Fecha\r\n"Pérez, Ana";ana@correo-prueba.co;3104827756;Escala mensual;2026-11-05\r\n';
  const r = await leer("carga.csv", strToU8(csv));
  assert.ok(r.ok, !r.ok ? r.error : "");
  assert.equal(r.filas[0].datos?.nombre, "Pérez, Ana");
  assert.equal(r.filas[0].datos?.plan_id, "escala");

  const latin1 = new Uint8Array([
    ...Buffer.from("Nombre,Correo,Celular,Plan,Fecha\nJos", "latin1"),
    0xe9,
    ...Buffer.from(",jose@correo-prueba.co,3159082241,Experto,05/11/2026\n", "latin1"),
  ]);
  const r2 = await leer("carga.csv", latin1);
  assert.ok(r2.ok);
  assert.equal(r2.filas[0].datos?.nombre, "José");

  assert.deepEqual(leerCsv('a,"b ""c""",d\n1,2,3'), [["a", 'b "c"', "d"], ["1", "2", "3"]]);
});

test("ZIP con varios .xlsx y .csv: se leen todos (ignora la basura de macOS)", async () => {
  const uno = await xlsx([TITULOS, ["Ana Pérez", "ana@correo-prueba.co", "3104827756", "", "Experto", "05/11/2026", ""]]);
  const dos = strToU8("Nombre,Correo,Celular,Plan,Fecha\nLuis Gómez,luis@correo-prueba.co,3159082241,Control,06/11/2026\n");
  const zip = zipSync({ "a.xlsx": uno, "b.csv": dos, "__MACOSX/._a.xlsx": strToU8("x") });
  const r = await leer("lote.zip", zip);
  assert.ok(r.ok, !r.ok ? r.error : "");
  assert.equal(r.filas.length, 2);
  assert.equal(r.filas[1].archivo, "b.csv");
  assert.equal(r.filas[1].datos?.fecha, "2026-11-06");
});

test("archivo con errores: cada fila dice qué está mal; las demás siguen siendo válidas", async () => {
  const bytes = await xlsx([
    TITULOS,
    ["Ana Pérez", "ana@correo-prueba.co", "3104827756", "", "Experto", "05/11/2026", ""],
    ["B", "no-es-correo", "123", "", "Plan Oro", "31/02/2026", "25:00"],
    ["Carlos Ruiz", "carlos@correo-prueba.co", "3159082241", "", "Experto", "05/12/2026", ""],
    ["Dora Díaz", "dora@correo-prueba.co", "3204417893", "", "Experto", "", ""],
  ]);
  const r = await leer("carga.xlsx", bytes);
  assert.ok(r.ok);
  assert.deepEqual(r.filas.map((f) => f.estado), ["valida", "error", "error", "error"]);
  const errores = r.filas[1].errores.join(" | ");
  for (const parte of ["Nombre", "Correo", "Celular", "Plan: «Plan Oro» no existe", "Fecha", "Hora"]) assert.match(errores, new RegExp(parte));
  assert.match(r.filas[2].errores.join(), /futura/);
  assert.match(r.filas[3].errores.join(), /obligatoria/);
  // En clientes previos la fecha es opcional
  const previos = await leer("carga.xlsx", bytes, "cliente_previo");
  assert.ok(previos.ok);
  assert.equal(previos.filas[3].estado, "valida");
});

test("falta una columna obligatoria: dice cuál y qué títulos encontró", async () => {
  const bytes = await xlsx([["Nombre", "Celular", "Fecha"], ["Ana", "573104827756", "05/11/2026"]]);
  const r = await leer("carga.xlsx", bytes);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.match(r.error, /«Correo de la cuenta Dropi»/);
    assert.match(r.error, /«Plan»/);
    assert.match(r.error, /Títulos encontrados: «Nombre», «Celular», «Fecha»/);
  }
});

test("la misma persona dos veces en el archivo: repetida (igual) o error (distinta)", async () => {
  const bytes = await xlsx([
    TITULOS,
    ["Ana Pérez", "ana@correo-prueba.co", "573104827756", "", "Experto", "05/11/2026", ""],
    ["Ana P", "ANA@correo-prueba.co", "573104827756", "", "Experto", "05/11/2026", ""],
    ["Ana Otra", "otra@correo-prueba.co", "+57 310 482 7756", "", "Control", "06/11/2026", ""],
  ]);
  const r = await leer("carga.xlsx", bytes);
  assert.ok(r.ok);
  assert.deepEqual(r.filas.map((f) => f.estado), ["valida", "duplicada", "error"]);
  assert.match(r.filas[2].errores[0], /fila 2/);
});

test("más de 5.000 filas: se rechaza toda la carga", async () => {
  const filas = ["Nombre,Correo,Celular,Plan,Fecha"];
  for (let i = 0; i < 5001; i++) filas.push(`Cliente ${i},c${i}@correo-prueba.co,3104827756,Experto,05/11/2026`);
  const r = await leer("grande.csv", strToU8(filas.join("\n")));
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /5\.000 filas/);
});

// ---------------------------------------------------------------------
// Seguridad
// ---------------------------------------------------------------------
test("solo .xlsx, .csv y .zip: .xlsm, .xls y otros se rechazan", async () => {
  for (const nombre of ["carga.xlsm", "carga.xls", "carga.exe", "carga.xlsx.exe", "carga"]) {
    await assert.rejects(leerArchivoCarga(nombre, strToU8("hola")), ErrorArchivo, nombre);
  }
});

test("se revisa el tipo REAL: un .xlsx que no es Excel o un .csv que es un zip se rechazan", async () => {
  await assert.rejects(leerArchivoCarga("carga.xlsx", strToU8("Nombre,Correo\n")), /no es un archivo de Excel/);
  await assert.rejects(leerArchivoCarga("carga.csv", await xlsx([TITULOS])), /no es un CSV/);
  await assert.rejects(leerArchivoCarga("carga.zip", strToU8("no soy un zip")), /no es un .zip/);
  await assert.rejects(leerArchivoCarga("carga.csv", new Uint8Array([0x4e, 0x00, 0x41])), /no es un CSV/);
});

test("Excel con macros (vbaProject.bin) se rechaza aunque diga .xlsx", async () => {
  const limpio = await xlsx([TITULOS]);
  const { unzipSync } = await import("fflate");
  const partes = unzipSync(limpio);
  partes["xl/vbaProject.bin"] = strToU8("macro");
  await assert.rejects(leerArchivoCarga("carga.xlsx", zipSync(partes)), /macros/);
});

test("ZIP: máximo 20 archivos, sin carpetas ni rutas raras, solo .xlsx o .csv", async () => {
  const csv = strToU8("Nombre,Correo,Plan,Fecha\n");
  const muchos: Record<string, Uint8Array> = {};
  for (let i = 0; i < 21; i++) muchos[`a${i}.csv`] = csv;
  await assert.rejects(leerArchivoCarga("lote.zip", zipSync(muchos)), /máximo es 20/);
  await assert.rejects(leerArchivoCarga("lote.zip", zipSync({ "carpeta/a.csv": csv })), /carpetas/);
  await assert.rejects(leerArchivoCarga("lote.zip", zipSync({ "../../a.csv": csv })), /carpetas/);
  await assert.rejects(leerArchivoCarga("lote.zip", zipSync({ "a.xlsm": csv })), /solo puede tener/);
  await assert.rejects(leerArchivoCarga("lote.zip", zipSync({ "a.exe": csv })), /solo puede tener/);
});

test("zip bomb: más de 50 MB descomprimido se detiene (aunque el .zip pese poco)", async () => {
  const bomba = zipSync({ "a.csv": new Uint8Array(60 * 1024 * 1024).fill(0x41) }, { level: 9 });
  assert.ok(bomba.length < 1024 * 1024, "el zip pesa menos de 1 MB");
  await assert.rejects(leerArchivoCarga("lote.zip", bomba), /50 MB/);
});

test("archivo de más de 10 MB se rechaza", async () => {
  await assert.rejects(leerArchivoCarga("carga.csv", new Uint8Array(10 * 1024 * 1024 + 1)), /10 MB/);
});

// ---------------------------------------------------------------------
// Fechas y exportación
// ---------------------------------------------------------------------
test("fechas: DD/MM/AAAA, AAAA-MM-DD, serie de Excel; inválidas con mensaje", () => {
  assert.deepEqual(leerFecha("05/11/2026"), { fecha: "2026-11-05", hora: null });
  assert.deepEqual(leerFecha("5/11/2026 14:30"), { fecha: "2026-11-05", hora: "14:30" });
  assert.deepEqual(leerFecha("2026-11-05"), { fecha: "2026-11-05", hora: null });
  assert.deepEqual(leerFecha(46331), { fecha: "2026-11-05", hora: null });
  assert.deepEqual(leerFecha(46331.5), { fecha: "2026-11-05", hora: "12:00" });
  assert.ok(leerFecha("31/02/2026") && "error" in leerFecha("31/02/2026")!);
  assert.ok("error" in leerFecha("ayer")!);
  assert.deepEqual(leerHora("2:30 p. m."), { hora: "14:30" });
  assert.deepEqual(leerHora("12:05 am"), { hora: "00:05" });
  assert.deepEqual(leerHora(0.75), { hora: "18:00" });
  assert.equal(fechaEnPalabras("2026-11-05"), "5 de noviembre de 2026");
  assert.equal(fechaEnPalabras("2026-01-01", "09:05"), "1 de enero de 2026 a las 9:05 a. m.");
});

test("exportación a Excel: protección contra inyección de fórmulas", async () => {
  assert.equal(textoSeguro("=HYPERLINK(\"http://x\")"), "'=HYPERLINK(\"http://x\")");
  assert.equal(textoSeguro("+57 310"), "'+57 310");
  assert.equal(textoSeguro("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(textoSeguro("Ana"), "Ana");
  const bytes = await libroExcel("Errores", ["Nombre"], [["=1+1"], ["-2"]]);
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(bytes as unknown as ArrayBuffer);
  const h = libro.worksheets[0];
  assert.equal(h.getCell("A2").value, "'=1+1");
  assert.equal(h.getCell("A2").formula, undefined);
});

test("la plantilla trae las columnas, un ejemplo y se puede volver a cargar", async () => {
  const bytes = await plantillaExcel(PLANES);
  const r = await leer("plantilla.xlsx", bytes);
  assert.ok(r.ok, !r.ok ? r.error : "");
  assert.equal(r.filas.length, 1);
  assert.equal(r.filas[0].estado, "valida", r.filas[0].errores.join());
});

test("plantilla: identifica por correo de la cuenta Dropi y celular, sin columna «Cuenta Dropi»", async () => {
  const titulos = COLUMNAS_PLANTILLA.map((c) => c.titulo);
  assert.deepEqual(titulos.slice(0, 3), ["Nombre del cliente", "Correo de la cuenta Dropi", "Celular"]);
  assert.ok(!titulos.includes("Cuenta Dropi"));
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load((await plantillaExcel(PLANES)) as unknown as ArrayBuffer);
  const datos = libro.getWorksheet("Activaciones")!;
  assert.deepEqual((datos.getRow(1).values as unknown[]).slice(1), titulos);
  const ayuda = libro.getWorksheet("Instrucciones")!;
  const textos: string[] = [];
  ayuda.eachRow((r) => textos.push((r.values as unknown[]).slice(1).join(" | ")));
  assert.ok(textos.some((t) => t.startsWith("Correo de la cuenta Dropi | Obligatorio")));
  assert.ok(textos.some((t) => t.startsWith("Celular | ") && t.includes("Obligatorio en activaciones nuevas")));
  assert.ok(textos.some((t) => t.startsWith("Títulos anteriores")));
  assert.ok(!textos.some((t) => t.startsWith("Cuenta Dropi |")));
});

test("títulos anteriores: «Correo (buyer_email)» y «Cuenta Dropi» siguen funcionando", async () => {
  const r = await leer("vieja.xlsx", await xlsx([TITULOS, ["Ana Pérez", "ana@correo-prueba.co", "573104827756", "tienda-ana", "Experto", "05/11/2026", ""]]));
  assert.ok(r.ok, !r.ok ? r.error : "");
  assert.equal(r.filas[0].estado, "valida", r.filas[0].errores.join());
  assert.equal(r.filas[0].datos?.buyer_email, "ana@correo-prueba.co");
  assert.equal(r.filas[0].datos?.cuenta_dropi, "tienda-ana");

  // Título nuevo
  const nueva = await leer("nueva.xlsx", await xlsx([
    ["Nombre del cliente", "Correo de la cuenta Dropi", "Celular", "Plan", "Fecha de activación"],
    ["Ana Pérez", "ana@correo-prueba.co", "573104827756", "Experto", "05/11/2026"],
  ]));
  assert.ok(nueva.ok, !nueva.ok ? nueva.error : "");
  assert.equal(nueva.filas[0].datos?.buyer_email, "ana@correo-prueba.co");
  assert.equal(nueva.filas[0].datos?.cuenta_dropi, null);

  // Solo «Cuenta Dropi» (sin columna de correo): se usa como el correo
  const solo = await leer("solo.xlsx", await xlsx([
    ["Nombre", "Cuenta Dropi", "Celular", "Plan", "Fecha"],
    ["Ana Pérez", "Ana@Correo-Prueba.co", "3104827756", "Experto", "05/11/2026"],
  ]));
  assert.ok(solo.ok, !solo.ok ? solo.error : "");
  assert.equal(solo.filas[0].datos?.buyer_email, "ana@correo-prueba.co");
  assert.equal(solo.filas[0].datos?.cuenta_dropi, null);
});

test("carga manual: sin cuenta Dropi, con correo de la cuenta Dropi y celular", () => {
  const r = validarRegistro(
    { nombre: "Ana Pérez", correo: "Ana@Correo-Prueba.co", celular: "3104827756", plan: "experto", fecha: "2026-11-05", estado: "activo" },
    "activacion_nueva",
    PLANES,
    HOY,
  );
  assert.ok(r.datos, JSON.stringify(r.errores));
  assert.equal(r.datos.buyer_email, "ana@correo-prueba.co");
  assert.equal(r.datos.celular, "573104827756");
  assert.equal(r.datos.cuenta_dropi, null);
});

// ---------------------------------------------------------------------
// Correo y celular estrictos
// ---------------------------------------------------------------------
const LISTAS = { temporales: ["yopmail.com", "mailinator.com"], bloqueados: new Set(["573159082241"]) };

test("carga: correo mal escrito (con la corrección), de prueba, temporal o con espacios → error de la fila", async () => {
  const bytes = await xlsx([
    TITULOS,
    ["Ana Pérez", "ana@gmial.com", "3104827756", "", "Experto", "05/11/2026", ""],
    ["Beto Ruiz", "beto@hotmail.co", "3204417893", "", "Experto", "05/11/2026", ""],
    ["Carla Díaz", "test@gmail.com", "3014827395", "", "Experto", "05/11/2026", ""],
    ["Dora Gil", "correo@correo.com", "3124827395", "", "Experto", "05/11/2026", ""],
    ["Eva Mora", "eva@example.com", "3134827395", "", "Experto", "05/11/2026", ""],
    ["Fede Paz", "fede@yopmail.com", "3144827395", "", "Experto", "05/11/2026", ""],
    ["Gina Sol", "gina perez@gmail.com", "3164827395", "", "Experto", "05/11/2026", ""],
    ["Hugo Luz", "hugo@gmail.com", "3174827395", "", "Experto", "05/11/2026", ""],
  ]);
  const r = interpretarTablas(await leerArchivoCarga("carga.xlsx", bytes), "activacion_nueva", PLANES, HOY, LISTAS);
  assert.ok(r.ok, !r.ok ? r.error : "");
  assert.deepEqual(r.filas.map((f) => f.estado), ["error", "error", "error", "error", "error", "error", "error", "valida"]);
  const e = r.filas.map((f) => f.errores.join(" | "));
  assert.match(e[0], /Correo: «gmial\.com» parece mal escrito: ¿quisiste decir ana@gmail\.com\?/);
  assert.match(e[1], /¿quisiste decir beto@hotmail\.com\?/);
  assert.match(e[2], /correo de prueba/);
  assert.match(e[3], /correo de prueba/);
  assert.match(e[4], /correo de prueba/);
  assert.match(e[5], /correos temporales/);
  assert.match(e[6], /espacios/);
});

test("carga: celular fijo, inventado, bloqueado o mal escrito → error; vacío → obligatorio en activaciones nuevas", async () => {
  const bytes = await xlsx([
    TITULOS,
    ["Ana Pérez", "ana@correo-prueba.co", "6012345678", "", "Experto", "05/11/2026", ""],
    ["Beto Ruiz", "beto@correo-prueba.co", "3000000000", "", "Experto", "05/11/2026", ""],
    ["Carla Díaz", "carla@correo-prueba.co", "3123456789", "", "Experto", "05/11/2026", ""],
    ["Dora Gil", "dora@correo-prueba.co", "+57 315 908 2241", "", "Experto", "05/11/2026", ""],
    ["Eva Mora", "eva@correo-prueba.co", "31048", "", "Experto", "05/11/2026", ""],
    ["Fede Paz", "fede@correo-prueba.co", "", "", "Experto", "05/11/2026", ""],
    ["Gina Sol", "gina@correo-prueba.co", "+52 55 4827 3956", "", "Experto", "05/11/2026", ""],
  ]);
  const r = interpretarTablas(await leerArchivoCarga("carga.xlsx", bytes), "activacion_nueva", PLANES, HOY, LISTAS);
  assert.ok(r.ok, !r.ok ? r.error : "");
  assert.deepEqual(r.filas.map((f) => f.estado), ["error", "error", "error", "error", "error", "error", "valida"]);
  const e = r.filas.map((f) => f.errores.join(" | "));
  assert.match(e[0], /Celular: .*número fijo/);
  assert.match(e[1], /Celular: .*inventado/);
  assert.match(e[2], /Celular: .*inventado/);
  assert.match(e[3], /Celular: .*bloqueados/);
  assert.match(e[4], /Celular: .*no es un celular válido/);
  assert.match(e[5], /Celular: es obligatorio en una activación nueva/);
  assert.equal(r.filas[6].datos?.celular, "525548273956", "México en E.164 sin +");
});

test("clientes previos: el celular es opcional, pero si viene debe ser válido", async () => {
  const bytes = await xlsx([
    TITULOS,
    ["Ana Pérez", "ana@correo-prueba.co", "", "", "Experto", "", ""],
    ["Beto Ruiz", "beto@correo-prueba.co", "6012345678", "", "Experto", "", ""],
    ["Carla Díaz", "carla@correo-prueba.co", "310 482 7756", "", "Experto", "", ""],
  ]);
  const r = await leer("carga.xlsx", bytes, "cliente_previo");
  assert.ok(r.ok, !r.ok ? r.error : "");
  assert.deepEqual(r.filas.map((f) => f.estado), ["valida", "error", "valida"]);
  assert.equal(r.filas[0].datos?.celular, null);
  assert.equal(r.filas[2].datos?.celular, "573104827756");
  // Activaciones nuevas: sin columna de celular, el archivo no sirve
  const sinColumna = await leer("carga.csv", strToU8("Nombre,Correo,Plan,Fecha\nAna,ana@correo-prueba.co,Experto,05/11/2026\n"));
  assert.equal(sinColumna.ok, false);
  if (!sinColumna.ok) assert.match(sinColumna.error, /«Celular»/);
});

test("dominio que no existe (DNS) → error de la fila; si el DNS no responde, no se rechaza", async () => {
  const bytes = await xlsx([
    TITULOS,
    ["Ana Pérez", "ana@noexiste-xyz.co", "3104827756", "", "Experto", "05/11/2026", ""],
    ["Beto Ruiz", "beto@lento.co", "3204417893", "", "Experto", "05/11/2026", ""],
    ["Carla Díaz", "carla@gmail.com", "3014827395", "", "Experto", "05/11/2026", ""],
  ]);
  const r = await leer("carga.xlsx", bytes);
  assert.ok(r.ok);
  assert.deepEqual(dominiosPorRevisar(r.filas).sort(), ["gmail.com", "lento.co", "noexiste-xyz.co"]);
  marcarDominiosInexistentes(r.filas, new Map([["noexiste-xyz.co", "no_existe"], ["lento.co", "desconocido"], ["gmail.com", "existe"]]));
  assert.deepEqual(r.filas.map((f) => f.estado), ["error", "valida", "valida"]);
  assert.match(r.filas[0].errores[0], /Correo: el dominio «noexiste-xyz\.co» no existe/);
  assert.equal(r.filas[0].datos, null);
});

test("carga manual: correo o celular inválido → error junto al campo y no se puede guardar", () => {
  const base = { nombre: "Ana Pérez", plan: "experto", fecha: "2026-11-05", estado: "activo" };
  const malo = validarRegistro({ ...base, correo: "ana@hotmial.com", celular: "3111111111" }, "activacion_nueva", PLANES, HOY, LISTAS);
  assert.equal(malo.datos, null);
  assert.match(malo.errores?.correo ?? "", /¿quisiste decir ana@hotmail\.com\?/);
  assert.match(malo.errores?.celular ?? "", /inventado/);

  const sinCelular = validarRegistro({ ...base, correo: "ana@correo-prueba.co" }, "activacion_nueva", PLANES, HOY, LISTAS);
  assert.match(sinCelular.errores?.celular ?? "", /obligatorio/);

  const previo = validarRegistro({ ...base, correo: "ana@correo-prueba.co" }, "cliente_previo", PLANES, HOY, LISTAS);
  assert.ok(previo.datos, JSON.stringify(previo.errores));

  const temporal = validarRegistro({ ...base, correo: "ana@mailinator.com", celular: "3104827756" }, "activacion_nueva", PLANES, HOY, LISTAS);
  assert.match(temporal.errores?.correo ?? "", /temporales/);
  const bloqueado = validarRegistro({ ...base, correo: "ana@correo-prueba.co", celular: "315 908 2241" }, "activacion_nueva", PLANES, HOY, LISTAS);
  assert.match(bloqueado.errores?.celular ?? "", /bloqueados/);
});
