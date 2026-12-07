/**
 * npm test — supabase/migracion-comercial-whatsapp.sql
 *   • Es exactamente lo que marca schema.sql (no se desfasan).
 *   • Sobre la base de producción ANTERIOR (main antes de este cambio) con
 *     datos: asigna al comercial por defecto, los plazos corren desde hoy
 *     (nada vencido), los que ya eran clientes quedan sin responsable.
 *   • Se puede ejecutar varias veces: no repite la asignación inicial.
 *   • Deja las funciones, columnas, políticas y disparadores IGUAL que
 *     una base nueva con schema.sql.
 *   • No toca el bono.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { armarMigracionComercial } from "../scripts/migracion-comercial";
import { crearBasePrueba, crearReferente, crearReferido, leerEsquema, retroceder, type BasePrueba } from "./apoyo/base-prueba";

/** La versión de schema.sql que está en producción antes de esta migración. */
const VERSION_ANTERIOR = "2069e7c";
const MIGRACION = join(__dirname, "..", "supabase", "migracion-comercial-whatsapp.sql");

function esquemaAnterior(): string | null {
  try {
    return execSync(`git show ${VERSION_ANTERIOR}:supabase/schema.sql`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

test("la migración es exactamente lo que marca schema.sql (npm run migracion-comercial)", () => {
  assert.equal(readFileSync(MIGRACION, "utf8"), armarMigracionComercial(leerEsquema()),
    "supabase/migracion-comercial-whatsapp.sql está desactualizado: corre npm run migracion-comercial");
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

test("sobre la base anterior: asigna al comercial por defecto, plazos desde hoy, re-ejecutable e igual a schema.sql", async (t) => {
  const anterior = esquemaAnterior();
  if (!anterior) {
    t.skip(`no está la versión ${VERSION_ANTERIOR} en Git`);
    return;
  }
  const b = await crearBasePrueba(anterior);
  const como = (uid: string, email: string, q: string, p?: unknown[]) =>
    b.como({ rol: "authenticated", uid, email }, q, p);

  // Datos como los de producción: un super_admin, el consultor con rol comercial,
  // otro comercial, y referidos registrados hace 10 días
  const [admin] = await b.sql<{ id: string }>(`insert into auth.users (email) values ('admin@empresa-prueba.co') returning id`);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [admin.id]);
  const [consultor] = await b.sql<{ id: string }>(
    `insert into auth.users (email) values ('consultor@atomsolutionsdata.com') returning id`);
  const [otro] = await b.sql<{ id: string }>(`insert into auth.users (email) values ('otro@empresa-prueba.co') returning id`);
  await como(admin.id, "admin@empresa-prueba.co", `select public.asignar_comercial('consultor@atomsolutionsdata.com', false)`);
  await como(admin.id, "admin@empresa-prueba.co", `select public.asignar_comercial('otro@empresa-prueba.co', false)`);

  const ref = await crearReferente(b, { correo: "ref.migracion@empresa-prueba.co" });
  const nuevo = await crearReferido(b, ref.id, { correo: "nuevo.migracion@correo-prueba.co" });
  const asignado = await crearReferido(b, ref.id, { correo: "asignado.migracion@correo-prueba.co" });
  const contactado = await crearReferido(b, ref.id, { correo: "contactado.migracion@correo-prueba.co" });
  for (const r of [nuevo, asignado, contactado]) await retroceder(b, r.id, 10);
  await b.sql(`update public.comercial_referidos set etapa_desde = etapa_desde - interval '10 days',
                 creado_en = creado_en - interval '10 days'`);
  await como(admin.id, "admin@empresa-prueba.co", `select public.comercial_fijar_seguimiento($1, $2, null, null)`, [asignado.id, otro.id]);
  await como(admin.id, "admin@empresa-prueba.co",
    `select public.comercial_cambiar_etapa($1, 'contactado', null, null, null)`, [contactado.id]);
  // Un «ya era cliente» que tenía responsable en la versión anterior
  const yaCliente = await crearReferido(b, ref.id, { correo: "yacliente.migracion@correo-prueba.co" });
  await b.sql(`update public.comercial_referidos set etapa = 'ya_cliente', responsable_id = $2 where referido_id = $1`,
    [yaCliente.id, otro.id]);
  const bonosAntes = await b.sql(`select id, estado_bono, bono from public.referidos order by id`);

  // Primera vez
  const migracion = readFileSync(MIGRACION, "utf8");
  await b.db.exec(migracion);
  const ficha = async (id: string) =>
    (await b.sql<{ responsable_id: string | null; etapa: string; plazo_desde: string; vence: string | null }>(
      `select c.responsable_id, c.etapa, c.plazo_desde, public.comercial_vence_en(c) as vence
         from public.comercial_referidos c where c.referido_id = $1`, [id]))[0];

  const [reglas] = await b.sql<{ comercial_por_defecto: string; comercial_horas_contactar: number; comercial_dias_agendar: number }>(
    `select * from public.reglas_programa`);
  assert.equal(reglas.comercial_por_defecto, "consultor@atomsolutionsdata.com");
  assert.equal(reglas.comercial_horas_contactar, 72);
  assert.equal(reglas.comercial_dias_agendar, 5);

  const fNuevo = await ficha(nuevo.id);
  assert.equal(fNuevo.responsable_id, consultor.id, "sin responsable → comercial por defecto");
  assert.ok(Date.now() - new Date(fNuevo.plazo_desde).getTime() < 60_000, "el plazo corre desde la migración");
  assert.ok(new Date(fNuevo.vence!).getTime() > Date.now() + 71 * 3_600_000, "no aparece vencido");
  assert.equal((await ficha(asignado.id)).responsable_id, otro.id, "el que ya tenía responsable lo conserva");
  const fContactado = await ficha(contactado.id);
  assert.equal(fContactado.responsable_id, consultor.id);
  assert.ok(new Date(fContactado.vence!).getTime() > Date.now() + 4 * 86_400_000, "contactado: 5 días desde hoy");
  const fYa = await ficha(yaCliente.id);
  assert.equal(fYa.responsable_id, null, "ya era cliente: sin responsable");
  assert.equal(fYa.vence, null);
  const historial = await b.sql<{ accion: string; usuario_correo: string | null }>(
    `select accion, usuario_correo from public.comercial_historial where referido_id = $1 order by orden`, [nuevo.id]);
  assert.deepEqual(historial.at(-1), { accion: "Asignación automática", usuario_correo: null });

  // Segunda vez: no cambia nada (ni repite la asignación)
  await b.sql(`update public.comercial_referidos set responsable_id = null where referido_id = $1`, [nuevo.id]);
  const [{ n: antes }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.comercial_historial`);
  await b.db.exec(migracion);
  const [{ n: despues }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.comercial_historial`);
  assert.equal(despues, antes, "re-ejecutar no escribe historial");
  assert.equal((await ficha(nuevo.id)).responsable_id, null, "re-ejecutar no reasigna a quien el super_admin dejó sin asignar");
  assert.equal(new Date((await ficha(contactado.id)).plazo_desde).getTime(), new Date(fContactado.plazo_desde).getTime());

  // El bono no cambió
  assert.deepEqual(await b.sql(`select id, estado_bono, bono from public.referidos order by id`), bonosAntes);

  // Queda igual que una base nueva con schema.sql
  const nueva = await crearBasePrueba();
  const [cMigrada, cNueva] = [await catalogo(b), await catalogo(nueva)];
  assert.ok(Object.keys(cNueva.funciones).length > 100 && Object.keys(cNueva.politicas).length > 20, "catálogo vacío");
  for (const parte of Object.keys(cNueva)) {
    for (const [k, v] of Object.entries(cNueva[parte])) {
      assert.equal(cMigrada[parte][k], v, `${parte}: ${k} quedó distinto después de la migración`);
    }
  }
  await nueva.cerrar();
  await b.cerrar();
});
