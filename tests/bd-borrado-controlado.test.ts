/**
 * npm test — el borrado controlado (bloque [borrado-controlado] de
 * supabase/schema.sql) en una base de PRUEBA en
 * memoria: borra UN referido o UN referente (con sus referidos) sin pagos,
 * anula o desvincula sus activaciones, deja todo en la bitácora, se niega
 * si hay pagos y quita las funciones de borrado masivo.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
  celularNuevo,
  crearBasePrueba,
  crearReferente,
  crearReferido,
  leerReferido,
  retroceder,
  leerEsquema,
  type BasePrueba,
} from "./apoyo/base-prueba";

/** El bloque del borrado controlado dentro de schema.sql (se puede volver a ejecutar). */
function bloqueBorrado() {
  const esquema = leerEsquema();
  const inicio = esquema.indexOf("-- [borrado-controlado] inicio");
  const fin = esquema.indexOf("-- [borrado-controlado] fin");
  assert.ok(inicio >= 0 && fin > inicio, "schema.sql debe tener el bloque [borrado-controlado]");
  return esquema.slice(inicio, fin);
}

let b: BasePrueba;
let admin: { uid: string; email: string };
const CTX = JSON.stringify({ ip: "203.0.113.7", navegador: "pruebas" });
const JUSTIFICACION = "Registro creado como prueba";

const hace = (dias: number) =>
  new Date(Date.now() - dias * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });

const comoAdmin = <T = Record<string, unknown>>(consulta: string, params?: unknown[]) =>
  b.como<T>({ rol: "authenticated", uid: admin.uid, email: admin.email }, consulta, params);

async function activar(correo: string, extra: Record<string, unknown> = {}) {
  const p = { tipo: "activacion_nueva", nombre: "Cliente Prueba", plan_id: "experto", estado: "activo",
    buyer_email: correo, celular: celularNuevo(), fecha: hace(1), ...extra };
  const [r] = await comoAdmin<{ r: Record<string, unknown> }>(`select public.crear_activacion($1::jsonb, $2::jsonb) as r`, [JSON.stringify(p), CTX]);
  return r.r as { id: string };
}

const borrarReferido = (id: string, confirmacion: string, justificacion = JUSTIFICACION) =>
  b.sql<{ r: Record<string, unknown> }>(
    `select public.borrar_referido($1, $2, 'admin@empresa-prueba.co', $3) as r`,
    [id, justificacion, confirmacion],
  );

const borrarReferente = (id: string, confirmacion: string, justificacion = JUSTIFICACION) =>
  b.sql<{ r: Record<string, unknown> }>(
    `select public.borrar_referente($1, $2, 'admin@empresa-prueba.co', $3) as r`,
    [id, justificacion, confirmacion],
  );

const contar = async (consulta: string, params?: unknown[]) =>
  (await b.sql<{ n: number }>(consulta, params))[0].n;

let ref: { id: string };
before(async () => {
  b = await crearBasePrueba();
  // Simula una base donde ya estaban instaladas las funciones masivas
  await b.db.exec(`
    create function public.reinicio_total(confirmacion text) returns jsonb language sql as $$ select '{}'::jsonb $$;
    create function public.reiniciar_activaciones(a text, b text, c text) returns jsonb language sql as $$ select '{}'::jsonb $$;
    create function public.borrar_referidos_prueba(a uuid[], b text, c text, d text) returns jsonb language sql as $$ select '{}'::jsonb $$;
  `);
  // Volver a ejecutar el bloque de schema.sql las quita
  await b.db.exec(bloqueBorrado());
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ('admin@empresa-prueba.co') returning id`);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [u.id]);
  admin = { uid: u.id, email: "admin@empresa-prueba.co" };
  ref = await crearReferente(b, { correo: "referente@empresa-prueba.co", telefono: celularNuevo(), cuenta_dropi: "tiendaref" });
});
after(() => b.cerrar());

test("quita las funciones de borrado masivo", async () => {
  const quedan = await b.sql<{ proname: string }>(
    `select proname from pg_proc where proname in ('reinicio_total', 'reiniciar_activaciones', 'borrar_referidos_prueba')`);
  assert.deepEqual(quedan, []);
});

test("borrar referido: un DELETE directo falla, la función anula la activación y borra el referido", async () => {
  const { id } = await crearReferido(b, ref.id, { correo: "cliente1@correo-prueba.co" });
  await retroceder(b, id, 3);
  const act = await activar("cliente1@correo-prueba.co");
  assert.equal((await leerReferido(b, id)).estado_bono, "en_verificacion");
  await assert.rejects(b.sql(`delete from public.referidos where id = $1`, [id]), /activaciones_vinculos|activaciones_referido/);

  await assert.rejects(borrarReferido(id, "otro@correo-prueba.co"), /correo del referido/);
  await assert.rejects(borrarReferido(id, "cliente1@correo-prueba.co", "corta"), /justificación/);

  const [{ r }] = await borrarReferido(id, " Cliente1@correo-prueba.co ");
  assert.equal(r.referidos_borrados, 1);
  assert.equal((r.activaciones_anuladas as unknown[]).length, 1);
  assert.equal(await contar(`select count(*)::int as n from public.referidos where id = $1`, [id]), 0);
  const [a] = await b.sql<{ estado: string; referido_id: string | null }>(
    `select estado, referido_id from public.activaciones where id = $1`, [act.id]);
  assert.deepEqual(a, { estado: "anulado", referido_id: null }, "la activación se conserva anulada y sin referido");
  assert.equal(await contar(`select count(*)::int as n from public.activaciones_vinculos where activacion_id = $1`, [act.id]), 0);

  const bitacora = await b.sql<{ accion: string; justificacion: string; usuario_correo: string }>(
    `select accion, justificacion, usuario_correo from public.bitacora_activaciones where activacion_id = $1 or accion = 'borrado_referido' order by id`,
    [act.id]);
  assert.deepEqual(bitacora.slice(-2).map((x) => x.accion), ["anulacion", "borrado_referido"]);
  assert.equal(bitacora.at(-1)?.justificacion, JUSTIFICACION);
  assert.equal(bitacora.at(-1)?.usuario_correo, "admin@empresa-prueba.co");
});

test("borrar referido: una activación que también toca otro referido NO se anula, solo pierde el borrado", async () => {
  const { id: real } = await crearReferido(b, ref.id, { correo: "compartido@correo-prueba.co", cuenta_dropi: "tienda-real" });
  const { id: prueba } = await crearReferido(b, ref.id, { correo: "otro@correo-prueba.co", cuenta_dropi: "tienda-prueba" });
  // Cliente previo: marca a todo referido que coincida (aquí, por correo y por cuenta Dropi)
  const act = await activar("compartido@correo-prueba.co", { tipo: "cliente_previo", fecha: null, cuenta_dropi: "tienda-prueba" });
  assert.equal(await contar(`select count(*)::int as n from public.activaciones_vinculos where activacion_id = $1`, [act.id]), 2);

  const [{ r }] = await borrarReferido(prueba, "otro@correo-prueba.co");
  assert.equal((r.activaciones_anuladas as unknown[]).length, 0);
  assert.equal((r.activaciones_conservadas_sin_el_referido as unknown[]).length, 1);
  const [a] = await b.sql<{ estado: string }>(`select estado from public.activaciones where id = $1`, [act.id]);
  assert.equal(a.estado, "activo");
  const vinculos = await b.sql<{ referido_id: string }>(`select referido_id from public.activaciones_vinculos where activacion_id = $1`, [act.id]);
  assert.deepEqual(vinculos.map((v) => v.referido_id), [real]);
  assert.equal((await leerReferido(b, real)).estado_bono, "ya_cliente", "el referido que se queda no cambia");
  assert.equal(await contar(`select count(*)::int as n from public.bitacora_activaciones where activacion_id = $1 and accion = 'referido_borrado'`, [act.id]), 1);
});

test("borrar referido / referente: se niega si hay un pago o si el id no existe (y no borra nada)", async () => {
  const { id } = await crearReferido(b, ref.id, { correo: "pagado@correo-prueba.co" });
  await retroceder(b, id, 20);
  await activar("pagado@correo-prueba.co", { fecha: hace(15) });
  await comoAdmin(`select public.registrar_pago($1, $2, current_date, 80000, null, $3)`, [ref.id, [id], `${ref.id}/s.pdf`]);
  await assert.rejects(borrarReferido(id, "pagado@correo-prueba.co"), /ya tiene un pago registrado/);
  await assert.rejects(borrarReferido("00000000-0000-0000-0000-000000000000", "x@y.co"), /no existe/);
  await assert.rejects(borrarReferente(ref.id, "referente@empresa-prueba.co"), /pagos registrados/);
  assert.equal(await contar(`select count(*)::int as n from public.referidos where id = $1`, [id]), 1);
  assert.equal(await contar(`select count(*)::int as n from public.referentes where id = $1`, [ref.id]), 1);
});

test("borrar referente: borra sus referidos, su historial y su usuario", async () => {
  const otro = await crearReferente(b, { correo: "ref2@empresa-prueba.co", telefono: celularNuevo(), cuenta_dropi: "tienda-ref2" });
  const { id: r1 } = await crearReferido(b, otro.id, { correo: "r1@correo-prueba.co", cuenta_dropi: "tienda-r1" });
  await crearReferido(b, otro.id, { correo: "r2@correo-prueba.co", cuenta_dropi: "tienda-r2" });
  await retroceder(b, r1, 3);
  const act = await activar("r1@correo-prueba.co");

  await assert.rejects(borrarReferente(otro.id, "r1@correo-prueba.co"), /correo del referente/);
  const [{ r }] = await borrarReferente(otro.id, "ref2@empresa-prueba.co");
  assert.equal(r.referidos_borrados, 2);
  assert.equal(r.usuario_conservado, false);
  assert.equal(await contar(`select count(*)::int as n from public.referidos where referente_id = $1`, [otro.id]), 0);
  assert.equal(await contar(`select count(*)::int as n from public.referentes where id = $1`, [otro.id]), 0);
  assert.equal(await contar(`select count(*)::int as n from auth.users where id = $1`, [otro.id]), 0);
  const [a] = await b.sql<{ estado: string }>(`select estado from public.activaciones where id = $1`, [act.id]);
  assert.equal(a.estado, "anulado");
  assert.equal(await contar(`select count(*)::int as n from public.bitacora_activaciones where accion = 'borrado_referente'`), 1);
});

test("borrar referente: si su usuario también es super_admin, se conserva el usuario", async () => {
  const doble = await crearReferente(b, { correo: "doble@empresa-prueba.co", telefono: celularNuevo(), cuenta_dropi: "tienda-doble" });
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [doble.id]);
  const [{ r }] = await borrarReferente(doble.id, "doble@empresa-prueba.co");
  assert.equal(r.usuario_conservado, true);
  assert.equal(await contar(`select count(*)::int as n from public.referentes where id = $1`, [doble.id]), 0);
  assert.equal(await contar(`select count(*)::int as n from auth.users where id = $1`, [doble.id]), 1);
});

test("borrado: solo el dueño de la base lo puede ejecutar (ni el super_admin desde la app)", async () => {
  for (const f of ["borrar_referido", "borrar_referente"]) {
    const q = `select public.${f}('00000000-0000-0000-0000-000000000000', 'x', 'y', 'z')`;
    await assert.rejects(comoAdmin(q), /permission denied|denegado/);
    await assert.rejects(b.como({ rol: "service_role" }, q), /permission denied|denegado/);
  }
  const q = `select public.borrado_controlado_referidos('{}', 'x', 'y', 'z')`;
  await assert.rejects(comoAdmin(q), /permission denied|denegado/);
});
