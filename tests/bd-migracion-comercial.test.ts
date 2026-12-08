/**
 * npm test — supabase/migracion-comercial-embudo.sql
 *   • Es exactamente lo que marca schema.sql (no se desfasan).
 *   • Sobre la base de producción ANTERIOR (main antes de este cambio) con
 *     datos: «Perdido» y «No contactar» pasan a sus estados no efectivos,
 *     el plazo de «En activación» corre desde hoy y todo queda en el
 *     historial.
 *   • Se puede ejecutar varias veces: no repite la conversión.
 *   • Deja las funciones, columnas, políticas y disparadores IGUAL que
 *     una base nueva con schema.sql (también desde la versión anterior a
 *     la migración de WhatsApp).
 *   • No toca el bono.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVO_MIGRACION_COMERCIAL, armarMigracionComercial } from "../scripts/migracion-comercial";
import { crearBasePrueba, crearReferente, crearReferido, leerEsquema, type BasePrueba } from "./apoyo/base-prueba";

/** La versión de schema.sql que está en producción antes de esta migración (gestión por WhatsApp). */
const VERSION_ANTERIOR = "b759b39";
/** Una versión más vieja: antes de la gestión por WhatsApp. */
const VERSION_ANTES_WHATSAPP = "2069e7c";
const MIGRACION = join(__dirname, "..", "supabase", ARCHIVO_MIGRACION_COMERCIAL);

function esquemaDe(version: string): string | null {
  try {
    return execSync(`git show ${version}:supabase/schema.sql`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

const leerMigracion = () => readFileSync(MIGRACION, "utf8").replace(/\r\n/g, "\n");

test("la migración es exactamente lo que marca schema.sql (npm run migracion-comercial)", () => {
  assert.equal(leerMigracion(), armarMigracionComercial(leerEsquema()),
    `supabase/${ARCHIVO_MIGRACION_COMERCIAL} está desactualizado: corre npm run migracion-comercial`);
});

/** Funciones, columnas, restricciones, políticas, disparadores y permisos de public. */
async function catalogo(b: BasePrueba) {
  const consultas = {
    funciones: `select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as k,
                       pg_get_functiondef(p.oid) || coalesce(array_to_string(p.proacl, ','), '') as v
                  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`,
    columnas: `select table_name || '.' || column_name as k,
                      data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') as v
                 from information_schema.columns where table_schema = 'public'`,
    restricciones: `select conrelid::regclass::text || '.' || conname as k, pg_get_constraintdef(oid) as v
                      from pg_constraint where connamespace = 'public'::regnamespace`,
    politicas: `select tablename || '.' || policyname as k, coalesce(qual, '') || coalesce(with_check, '') as v
                  from pg_policies where schemaname = 'public'`,
    disparadores: `select tgrelid::regclass::text || '.' || tgname as k, pg_get_triggerdef(oid) as v
                     from pg_trigger where not tgisinternal and tgrelid::regclass::text not like 'storage.%'`,
  };
  const r: Record<string, Record<string, string>> = {};
  for (const [nombre, q] of Object.entries(consultas)) {
    const filas = await b.sql<{ k: string; v: string }>(q);
    r[nombre] = Object.fromEntries(filas.map((f) => [f.k, f.v]));
  }
  return r;
}

/**
 * Migraciones que se ejecutan en producción DESPUÉS de esta (cada una con su
 * propia prueba). Se aplican antes de comparar con una base nueva.
 */
const MIGRACIONES_POSTERIORES = ["migracion-resultado-actual.sql"];

/** La base migrada tiene lo mismo que una base nueva (y nada de más en las tablas comerciales). */
async function igualQueNueva(b: BasePrueba) {
  for (const archivo of MIGRACIONES_POSTERIORES) {
    await b.db.exec(readFileSync(join(__dirname, "..", "supabase", archivo), "utf8").replace(/\r\n/g, "\n"));
  }
  const nueva = await crearBasePrueba();
  const [cMigrada, cNueva] = [await catalogo(b), await catalogo(nueva)];
  assert.ok(Object.keys(cNueva.funciones).length > 100 && Object.keys(cNueva.politicas).length > 20, "catálogo vacío");
  for (const parte of Object.keys(cNueva)) {
    for (const [k, v] of Object.entries(cNueva[parte])) {
      assert.equal(cMigrada[parte][k], v, `${parte}: ${k} quedó distinto después de la migración`);
    }
    for (const k of Object.keys(cMigrada[parte])) {
      if (k.includes("comercial")) assert.ok(k in cNueva[parte], `${parte}: ${k} sobra después de la migración`);
    }
  }
  await nueva.cerrar();
}

test("sobre la base anterior: convierte «Perdido» y «No contactar», plazo de activación desde hoy, re-ejecutable", async (t) => {
  const anterior = esquemaDe(VERSION_ANTERIOR);
  if (!anterior) {
    t.skip(`no está la versión ${VERSION_ANTERIOR} en Git`);
    return;
  }
  const b = await crearBasePrueba(anterior);
  const como = (uid: string, email: string, q: string, p?: unknown[]) =>
    b.como({ rol: "authenticated", uid, email }, q, p);

  const [admin] = await b.sql<{ id: string }>(`insert into auth.users (email) values ('admin@empresa-prueba.co') returning id`);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [admin.id]);
  await b.sql(`insert into auth.users (email) values ('consultor@atomsolutionsdata.com')`);
  const comoAdmin = (q: string, p?: unknown[]) => como(admin.id, "admin@empresa-prueba.co", q, p);
  await comoAdmin(`select public.asignar_comercial('consultor@atomsolutionsdata.com', false)`);

  const ref = await crearReferente(b, { correo: "ref.embudo@empresa-prueba.co" });
  const nuevo = (n: string) => crearReferido(b, ref.id, { correo: `${n}.embudo@correo-prueba.co` });
  const sinResp = await nuevo("sinresp");
  const precio = await nuevo("precio");
  const noLe = await nuevo("nole");
  const otro = await nuevo("otro");
  const noCont = await nuevo("nocont");
  const enAct = await nuevo("enact");
  const activado = await nuevo("activado");

  // Con las funciones de la versión anterior
  const perder = (id: string, motivo: string, detalle: string | null) =>
    comoAdmin(`select public.comercial_cambiar_etapa($1, 'perdido', $2, $3, null)`, [id, motivo, detalle]);
  await perder(sinResp.id, "no_contesta", null);
  await perder(precio.id, "precio", "Le parece caro");
  await perder(noLe.id, "no_le_interesa", null);
  await perder(otro.id, "otro", "Cerró la tienda");
  await comoAdmin(`select public.comercial_cambiar_etapa($1, 'contactado', null, null, null)`, [noCont.id]);
  await comoAdmin(`select public.comercial_no_contactar($1, true, 'Pidió que no le escriban')`, [noCont.id]);
  await b.sql(`update public.comercial_referidos set etapa = 'en_activacion', plazo_desde = now() - interval '20 days'
                where referido_id = $1`, [enAct.id]);
  await b.sql(`update public.comercial_referidos set etapa = 'activado', etapa_antes_activacion = 'perdido',
                      motivo_perdida = 'precio' where referido_id = $1`, [activado.id]);
  const bonosAntes = await b.sql(`select id, estado_bono, bono from public.referidos order by id`);

  // Primera vez
  const migracion = leerMigracion();
  await b.db.exec(migracion);
  const ficha = async (id: string) =>
    (await b.sql<{
      etapa: string; etapa_previa: string | null; no_efectivo_motivo: string | null; no_efectivo_nota: string | null;
      etapa_antes_activacion: string | null; plazo_desde: string; vence: string | null;
    }>(`select c.*, public.comercial_vence_en(c) as vence from public.comercial_referidos c where c.referido_id = $1`, [id]))[0];

  const [reglas] = await b.sql<{ comercial_dias_activacion: number; comercial_intentos_no_contesta: number }>(
    `select * from public.reglas_programa`);
  assert.equal(reglas.comercial_dias_activacion, 15);
  assert.equal(reglas.comercial_intentos_no_contesta, 3);

  assert.equal((await ficha(sinResp.id)).etapa, "no_contesta");
  const fPrecio = await ficha(precio.id);
  assert.deepEqual([fPrecio.etapa, fPrecio.no_efectivo_motivo, fPrecio.no_efectivo_nota], ["no_interesado", "precio", "Le parece caro"]);
  const fNoLe = await ficha(noLe.id);
  assert.deepEqual([fNoLe.etapa, fNoLe.no_efectivo_motivo, fNoLe.no_efectivo_nota], ["no_interesado", "otro", "No le interesa"]);
  const fOtro = await ficha(otro.id);
  assert.deepEqual([fOtro.etapa, fOtro.no_efectivo_motivo, fOtro.no_efectivo_nota], ["no_interesado", "otro", "Cerró la tienda"]);
  const fNoCont = await ficha(noCont.id);
  assert.deepEqual([fNoCont.etapa, fNoCont.etapa_previa, fNoCont.no_efectivo_nota],
    ["no_contactar", "contactado", "Pidió que no le escriban"]);
  const fAct = await ficha(enAct.id);
  assert.ok(new Date(fAct.vence!).getTime() > Date.now() + 14 * 86_400_000, "En activación: 15 días desde la migración");
  assert.equal((await ficha(activado.id)).etapa_antes_activacion, "nuevo", "activado que venía de perdido");

  const historial = await b.sql<{ accion: string; detalle: Record<string, string> }>(
    `select accion, detalle from public.comercial_historial where referido_id = $1 order by orden`, [precio.id]);
  assert.deepEqual(historial.at(-1)?.accion, "Migración al embudo");
  assert.equal(historial.at(-1)?.detalle.antes, "perdido");
  assert.equal(historial.at(-1)?.detalle.despues, "no_interesado");

  const columnas = await b.sql<{ column_name: string }>(
    `select column_name from information_schema.columns where table_name = 'comercial_referidos'
        and column_name in ('motivo_perdida', 'no_contactar')`);
  assert.deepEqual(columnas, [], "las columnas de la versión anterior se quitaron");

  // Segunda vez: no cambia nada
  const [{ n: antes }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.comercial_historial`);
  await b.db.exec(migracion);
  const [{ n: despues }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.comercial_historial`);
  assert.equal(despues, antes, "re-ejecutar no escribe historial");
  assert.equal(new Date((await ficha(enAct.id)).plazo_desde).getTime(), new Date(fAct.plazo_desde).getTime(),
    "re-ejecutar no reinicia el plazo");

  // El bono no cambió
  assert.deepEqual(await b.sql(`select id, estado_bono, bono from public.referidos order by id`), bonosAntes);

  await igualQueNueva(b);
  await b.cerrar();
});

test("también sirve sobre una base sin la migración de WhatsApp", async (t) => {
  const anterior = esquemaDe(VERSION_ANTES_WHATSAPP);
  if (!anterior) {
    t.skip(`no está la versión ${VERSION_ANTES_WHATSAPP} en Git`);
    return;
  }
  const b = await crearBasePrueba(anterior);
  const ref = await crearReferente(b, { correo: "ref.viejo@empresa-prueba.co" });
  const r = await crearReferido(b, ref.id, { correo: "viejo.embudo@correo-prueba.co" });
  await b.db.exec(leerMigracion());
  const [f] = await b.sql<{ etapa: string }>(`select etapa from public.comercial_referidos where referido_id = $1`, [r.id]);
  assert.equal(f.etapa, "nuevo");
  await igualQueNueva(b);
  await b.cerrar();
});
