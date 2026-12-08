/**
 * npm test — supabase/migracion-cierre-2026-12.sql
 *   • Sobre la base de producción ANTERIOR (main antes de este cambio):
 *     quita aplicar_cruce, instala el borrado controlado (sin permisos para
 *     nadie con clave), agrega nombre_visible («Consultor ATOM» para
 *     consultor@atomsolutionsdata.com) y deja todo IGUAL que una base nueva
 *     con schema.sql.
 *   • Se puede ejecutar varias veces: no vuelve a poner el nombre inicial.
 *   • Su consulta de verificación sale toda en true.
 *   • nombre_visible: solo el super_admin lo cambia; el equipo lo ve.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crearBasePrueba, crearReferente, type BasePrueba } from "./apoyo/base-prueba";
import { catalogo } from "./apoyo/catalogo";

/** schema.sql de main antes de esta migración. */
const VERSION_ANTERIOR = "2d0f0e0";
const MIGRACION = readFileSync(join(__dirname, "..", "supabase", "migracion-cierre-2026-12.sql"), "utf8").replace(
  /\r\n/g,
  "\n",
);

function esquemaDe(version: string): string | null {
  try {
    return execSync(`git show ${version}:supabase/schema.sql`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

/** Ejecuta la migración y devuelve el resultado de su consulta de verificación (la última). */
async function migrar(b: BasePrueba) {
  const resultados = await b.db.exec(MIGRACION);
  return resultados[resultados.length - 1].rows as { que: string; ok: boolean }[];
}

async function usuario(b: BasePrueba, correo: string) {
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [correo]);
  return { uid: u.id, email: correo };
}

test("sobre la base anterior: deja todo como una base nueva, re-ejecutable y con la verificación en true", async (t) => {
  const anterior = esquemaDe(VERSION_ANTERIOR);
  if (!anterior) {
    t.skip(`no está la versión ${VERSION_ANTERIOR} en Git`);
    return;
  }
  const b = await crearBasePrueba(anterior);
  // Una base con el cruce y los borrados masivos todavía instalados
  await b.db.exec(`
    create function public.reinicio_total(confirmacion text) returns jsonb language sql as $$ select '{}'::jsonb $$;
  `);
  const admin = await usuario(b, "admin@empresa-prueba.co");
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [admin.uid]);
  const consultor = await usuario(b, "Consultor@AtomSolutionsData.com");
  const otro = await usuario(b, "otro.comercial@empresa-prueba.co");
  for (const c of [consultor, otro]) {
    await b.sql(`insert into public.usuarios_comerciales (user_id) values ($1)`, [c.uid]);
  }
  assert.equal((await b.sql(`select 1 from pg_proc where proname = 'aplicar_cruce'`)).length, 1);

  const verificacion = await migrar(b);
  assert.ok(verificacion.length >= 10, "la migración termina con su consulta de verificación");
  for (const v of verificacion) assert.equal(v.ok, true, v.que);

  const nombres = await b.sql<{ user_id: string; nombre_visible: string | null }>(
    `select user_id, nombre_visible from public.usuarios_comerciales`,
  );
  const nombre = (uid: string) => nombres.find((x) => x.user_id === uid)?.nombre_visible;
  assert.equal(nombre(consultor.uid), "Consultor ATOM");
  assert.equal(nombre(otro.uid), null);

  // Re-ejecutar no vuelve a poner el nombre inicial
  await b.sql(`update public.usuarios_comerciales set nombre_visible = null where user_id = $1`, [consultor.uid]);
  for (const v of await migrar(b)) {
    if (!v.que.includes("Consultor ATOM")) assert.equal(v.ok, true, v.que);
  }
  assert.equal(
    (await b.sql<{ n: string | null }>(`select nombre_visible as n from public.usuarios_comerciales where user_id = $1`, [consultor.uid]))[0].n,
    null,
  );

  // Igual que una base nueva
  const nueva = await crearBasePrueba();
  const [cMigrada, cNueva] = [await catalogo(b), await catalogo(nueva)];
  for (const parte of Object.keys(cNueva)) {
    for (const [k, v] of Object.entries(cNueva[parte])) {
      assert.equal(cMigrada[parte][k], v, `${parte}: ${k} quedó distinto después de la migración`);
    }
    for (const k of Object.keys(cMigrada[parte])) {
      assert.ok(k in cNueva[parte], `${parte}: ${k} sobra después de la migración`);
    }
  }
  await nueva.cerrar();
  await b.cerrar();
});

test("nombre visible: solo el super_admin lo cambia; el equipo lo ve en comercial_equipo y listar_comerciales", async () => {
  const b = await crearBasePrueba();
  const admin = await usuario(b, "admin@empresa-prueba.co");
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [admin.uid]);
  const como = <T = Record<string, unknown>>(q: { uid: string; email: string }, consulta: string, params?: unknown[]) =>
    b.como<T>({ rol: "authenticated", uid: q.uid, email: q.email }, consulta, params);
  const com = await usuario(b, "consultor@atomsolutionsdata.com");
  await como(admin, `select public.asignar_comercial($1, false)`, [com.email]);
  const cambiar = (quien: { uid: string; email: string }, nombre: string | null) =>
    como(quien, `select public.cambiar_nombre_comercial($1, $2)`, [com.uid, nombre]);

  await cambiar(admin, "  Consultor   ATOM ");
  const equipo = await como<{ correo: string; nombre_visible: string | null }>(com, `select * from public.comercial_equipo()`);
  assert.equal(equipo.find((e) => e.correo === com.email)?.nombre_visible, "Consultor ATOM");
  assert.equal(equipo.find((e) => e.correo === admin.email)?.nombre_visible, null);
  const lista = await como<{ nombre_visible: string | null }>(admin, `select nombre_visible from public.listar_comerciales()`);
  assert.deepEqual(lista.map((x) => x.nombre_visible), ["Consultor ATOM"]);
  // Lo puede leer de su propia fila (para el encabezado)
  const [propia] = await como<{ nombre_visible: string }>(com, `select nombre_visible from public.usuarios_comerciales where user_id = $1`, [com.uid]);
  assert.equal(propia.nombre_visible, "Consultor ATOM");

  await assert.rejects(cambiar(admin, "Consultor ATOM"), /No hay cambios/);
  await assert.rejects(cambiar(admin, "X"), /entre 2 y 60/);
  await assert.rejects(cambiar(admin, "x".repeat(61)), /entre 2 y 60/);
  await assert.rejects(cambiar(com, "Otro nombre"), /Solo un super_admin/);
  const ref = await crearReferente(b, { correo: "referente@empresa-prueba.co" });
  await assert.rejects(cambiar({ uid: ref.id, email: "referente@empresa-prueba.co" }, "Otro nombre"), /Solo un super_admin/);
  await assert.rejects(b.como({ rol: "anon" }, `select public.cambiar_nombre_comercial($1, 'Otro')`, [com.uid]), /permission denied/);

  // Vacío = volver al correo; queda en el historial
  await cambiar(admin, "");
  const [h] = await b.sql<{ accion: string; detalle: { nombre_visible: { antes: string; despues: string | null } } }>(
    `select accion, detalle from public.usuarios_comerciales_historial where user_id = $1 order by id desc limit 1`,
    [com.uid],
  );
  assert.equal(h.accion, "Nombre visible cambiado");
  assert.deepEqual(h.detalle.nombre_visible, { antes: "Consultor ATOM", despues: null });
  await b.cerrar();
});
