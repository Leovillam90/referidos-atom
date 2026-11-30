/**
 * npm test — reglas estrictas del CORREO y del CELULAR de los clientes
 * (módulo de activaciones): la app (src/lib/correo-valido.ts,
 * src/lib/telefono.ts) y la base de datos (public.problema_correo,
 * public.problema_celular_libre) deben dar el MISMO resultado.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crearBasePrueba, type BasePrueba } from "./apoyo/base-prueba";
import { CASOS_CORREO } from "../src/lib/correo-casos";
import { casiIgual, limpiarCorreo, problemaCorreo, TEMPORALES_INICIALES, validarCorreo } from "../src/lib/correo-valido";
import { bloqueActualCorreo, bloqueSqlCorreo } from "../src/lib/correo-sql";
import { revisarDominios, type EstadoDominio } from "../src/lib/correo-dns";
import { ocultarValorRechazado } from "../src/lib/ocultar";
import { validarCelularLibre } from "../src/lib/telefono";
import { CASOS_RECHAZADOS, CASOS_VALIDOS } from "../src/lib/telefono-casos";

let b: BasePrueba;
before(async () => {
  b = await crearBasePrueba();
});
after(() => b.cerrar());

test("correo: cada caso da el motivo (y la corrección) esperados en la app", () => {
  for (const c of CASOS_CORREO) {
    const r = validarCorreo(c.texto, TEMPORALES_INICIALES);
    assert.equal(r.ok ? null : r.motivo, c.motivo, `${c.nota}: "${c.texto}"`);
    if (c.sugerencia) assert.equal(!r.ok && r.sugerencia, c.sugerencia, c.nota);
  }
});

test("correo: la base de datos da EXACTAMENTE lo mismo que la app (motivo y corrección)", async () => {
  for (const c of CASOS_CORREO) {
    const limpio = limpiarCorreo(c.texto);
    const [{ v }] = await b.sql<{ v: { motivo: string; sugerencia?: string } | null }>(`select public.problema_correo($1) as v`, [limpio]);
    const app = problemaCorreo(limpio, TEMPORALES_INICIALES);
    assert.deepEqual(v, app, `${c.nota}: "${c.texto}"`);
  }
});

test("correo: la lista de temporales se puede editar y la base la usa de inmediato", async () => {
  const [antes] = await b.sql<{ v: unknown }>(`select public.problema_correo('ana@nuevo-temporal.io') as v`);
  assert.equal(antes.v, null);
  await b.sql(`insert into public.dominios_correo_temporales (dominio) values ('nuevo-temporal.io')`);
  const [despues] = await b.sql<{ v: { motivo: string } }>(`select public.problema_correo('ana@nuevo-temporal.io') as v`);
  assert.equal(despues.v.motivo, "temporal");
  await b.sql(`delete from public.dominios_correo_temporales where dominio = 'nuevo-temporal.io'`);
  await assert.rejects(b.sql(`insert into public.dominios_correo_temporales (dominio) values ('No Es Dominio')`));
});

test("correo: una sola edición de diferencia (app y base iguales)", async () => {
  const pares: [string, string, boolean][] = [
    ["gmial", "gmail", true], ["gmal", "gmail", true], ["gmaill", "gmail", true], ["gnail", "gmail", true],
    ["hotmail", "hotmail", false], ["gmx", "gmail", false], ["hotamil", "hotmail", true], ["ab", "ba", true],
    ["outlook", "otlok", false], ["", "a", true], ["abc", "xyz", false],
  ];
  for (const [x, y, esperado] of pares) {
    assert.equal(casiIgual(x, y), esperado, `${x} / ${y}`);
    const [{ v }] = await b.sql<{ v: boolean }>(`select public.casi_igual($1, $2) as v`, [x, y]);
    assert.equal(v, esperado, `base: ${x} / ${y}`);
  }
});

test("supabase/schema.sql tiene las reglas de correo al día (si falla: npm run generar-sql-correo)", () => {
  const schema = readFileSync(join(__dirname, "..", "supabase", "schema.sql"), "utf8");
  assert.equal(bloqueActualCorreo(schema), bloqueSqlCorreo());
});

test("celular sin país: la app y la base aceptan y rechazan lo mismo (libphonenumber, fijos, falsos)", async () => {
  for (const c of CASOS_VALIDOS) {
    const r = validarCelularLibre(`+${c.telefono}`);
    assert.ok(r.ok, c.nota);
    const [{ v }] = await b.sql<{ v: string | null }>(`select public.problema_celular_libre($1) as v`, [c.telefono]);
    assert.equal(v, null, c.nota);
  }
  for (const c of CASOS_RECHAZADOS) {
    const d = c.texto.replace(/\D/g, "");
    const conIndicativo = c.texto.trim().startsWith("+") ? d : c.pais === "CO" ? `57${d}` : c.pais === "MX" ? `52${d}` : `549${d}`;
    assert.equal(validarCelularLibre(`+${conIndicativo}`).ok, false, `app: ${c.nota} (${conIndicativo})`);
    const [{ v }] = await b.sql<{ v: string | null }>(`select public.problema_celular_libre($1) as v`, [conIndicativo]);
    assert.notEqual(v, null, `base: ${c.nota} (${conIndicativo})`);
  }
  // Sin indicativo = Colombia; bloqueados (app con la lista, base con la tabla)
  assert.deepEqual(validarCelularLibre("310 482 7756"), { ok: true, telefono: "573104827756", pais: "CO" });
  const [{ v: bloqueado }] = await b.sql<{ v: string }>(`select public.problema_celular_libre('573000000000') as v`);
  assert.equal(bloqueado, "falso");
  await b.sql(`insert into public.telefonos_bloqueados (telefono) values ('573204417893')`);
  const [{ v: lista }] = await b.sql<{ v: string }>(`select public.problema_celular_libre('573204417893') as v`);
  assert.equal(lista, "bloqueado");
  assert.equal(validarCelularLibre("3204417893", new Set(["573204417893"])).ok, false);
});

test("DNS: se respeta el tiempo máximo y lo que no responde no se rechaza", async () => {
  const respuestas: Record<string, EstadoDominio> = { "existe.co": "existe", "noexiste.co": "no_existe" };
  const consulta = async (d: string): Promise<EstadoDominio> => {
    if (d === "lento.co") await new Promise((r) => setTimeout(r, 500));
    if (d === "falla.co") throw new Error("SERVFAIL");
    return respuestas[d] ?? "desconocido";
  };
  const r = await revisarDominios(["existe.co", "noexiste.co", "lento.co", "falla.co", "existe.co"], { consulta, presupuestoMs: 100, paralelo: 2 });
  assert.equal(r.get("existe.co"), "existe");
  assert.equal(r.get("noexiste.co"), "no_existe");
  assert.equal(r.get("lento.co"), "desconocido");
  assert.equal(r.get("falla.co"), "desconocido");
  assert.equal(r.size, 4);
});

test("bitácora: el valor rechazado se guarda tapado, nunca completo", () => {
  assert.equal(ocultarValorRechazado("ana.perez@gmial.com"), "a•••@gmial.com");
  assert.equal(ocultarValorRechazado("573104827756"), "57•••••••756");
  assert.equal(ocultarValorRechazado("abc"), "•••");
  assert.equal(ocultarValorRechazado(""), "");
});
