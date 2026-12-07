/**
 * npm test — supabase/borrar-referidos-prueba.sql en una base de PRUEBA en
 * memoria: borra referidos aunque estén asociados a una activación
 * (anula la activación de prueba o solo le quita el referido), deja todo
 * en la bitácora y se niega si hay pagos.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  celularNuevo,
  crearBasePrueba,
  crearReferente,
  crearReferido,
  leerReferido,
  retroceder,
  type BasePrueba,
} from "./apoyo/base-prueba";

let b: BasePrueba;
let admin: { uid: string; email: string };
const CTX = JSON.stringify({ ip: "203.0.113.7", navegador: "pruebas" });
const CONFIRMAR = "BORRAR REFERIDOS DE PRUEBA";
const JUSTIFICACION = "Referidos creados como prueba";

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

const borrar = (ids: string[], confirmacion = CONFIRMAR, justificacion = JUSTIFICACION) =>
  b.sql<{ r: Record<string, unknown> }>(
    `select public.borrar_referidos_prueba($1::uuid[], $2, 'admin@empresa-prueba.co', $3) as r`,
    [ids, justificacion, confirmacion],
  );

const contar = async (consulta: string, params?: unknown[]) =>
  (await b.sql<{ n: number }>(consulta, params))[0].n;

let ref: { id: string };
before(async () => {
  b = await crearBasePrueba();
  await b.db.exec(readFileSync(join(__dirname, "..", "supabase", "borrar-referidos-prueba.sql"), "utf8"));
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ('admin@empresa-prueba.co') returning id`);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [u.id]);
  admin = { uid: u.id, email: "admin@empresa-prueba.co" };
  ref = await crearReferente(b, { correo: "referente@empresa-prueba.co", telefono: celularNuevo(), cuenta_dropi: "tiendaref" });
});
after(() => b.cerrar());

test("borrar: un DELETE directo falla, la función anula la activación de prueba y borra el referido", async () => {
  const { id } = await crearReferido(b, ref.id, { correo: "cliente1@correo-prueba.co" });
  await retroceder(b, id, 3);
  const act = await activar("cliente1@correo-prueba.co");
  assert.equal((await leerReferido(b, id)).estado_bono, "en_verificacion");
  await assert.rejects(b.sql(`delete from public.referidos where id = $1`, [id]), /activaciones_vinculos|activaciones_referido/);

  await assert.rejects(borrar([id], "si"), /BORRAR REFERIDOS DE PRUEBA/);
  await assert.rejects(borrar([id], CONFIRMAR, "corta"), /justificación/);

  const [{ r }] = await borrar([id]);
  assert.equal(r.referidos_borrados, 1);
  assert.equal((r.activaciones_anuladas as unknown[]).length, 1);
  assert.equal(await contar(`select count(*)::int as n from public.referidos where id = $1`, [id]), 0);
  const [a] = await b.sql<{ estado: string; referido_id: string | null }>(
    `select estado, referido_id from public.activaciones where id = $1`, [act.id]);
  assert.deepEqual(a, { estado: "anulado", referido_id: null }, "la activación se conserva anulada y sin referido");
  assert.equal(await contar(`select count(*)::int as n from public.activaciones_vinculos where activacion_id = $1`, [act.id]), 0);

  const bitacora = await b.sql<{ accion: string; justificacion: string; usuario_correo: string }>(
    `select accion, justificacion, usuario_correo from public.bitacora_activaciones where activacion_id = $1 or accion = 'borrado_referidos_prueba' order by id`,
    [act.id]);
  assert.deepEqual(bitacora.slice(-2).map((x) => x.accion), ["anulacion", "borrado_referidos_prueba"]);
  assert.equal(bitacora.at(-1)?.justificacion, JUSTIFICACION);
  assert.equal(bitacora.at(-1)?.usuario_correo, "admin@empresa-prueba.co");
});

test("borrar: una activación que también toca un referido que se queda NO se anula, solo pierde el de prueba", async () => {
  const { id: real } = await crearReferido(b, ref.id, { correo: "compartido@correo-prueba.co", cuenta_dropi: "tienda-real" });
  const { id: prueba } = await crearReferido(b, ref.id, { correo: "otro@correo-prueba.co", cuenta_dropi: "tienda-prueba" });
  // Cliente previo: marca a todo referido que coincida (aquí, por correo y por cuenta Dropi)
  const act = await activar("compartido@correo-prueba.co", { tipo: "cliente_previo", fecha: null, cuenta_dropi: "tienda-prueba" });
  assert.equal(await contar(`select count(*)::int as n from public.activaciones_vinculos where activacion_id = $1`, [act.id]), 2);

  const [{ r }] = await borrar([prueba]);
  assert.equal((r.activaciones_anuladas as unknown[]).length, 0);
  assert.equal((r.activaciones_conservadas_sin_el_referido as unknown[]).length, 1);
  const [a] = await b.sql<{ estado: string }>(`select estado from public.activaciones where id = $1`, [act.id]);
  assert.equal(a.estado, "activo");
  const vinculos = await b.sql<{ referido_id: string }>(`select referido_id from public.activaciones_vinculos where activacion_id = $1`, [act.id]);
  assert.deepEqual(vinculos.map((v) => v.referido_id), [real]);
  assert.equal((await leerReferido(b, real)).estado_bono, "ya_cliente", "el referido que se queda no cambia");
  assert.equal(await contar(`select count(*)::int as n from public.bitacora_activaciones where activacion_id = $1 and accion = 'referido_borrado'`, [act.id]), 1);
});

test("borrar: se niega si un referido ya tiene un pago o si un id no existe (y no borra nada)", async () => {
  const { id: libre } = await crearReferido(b, ref.id, { correo: "libre@correo-prueba.co" });
  const { id } = await crearReferido(b, ref.id, { correo: "pagado@correo-prueba.co" });
  await retroceder(b, id, 20);
  await activar("pagado@correo-prueba.co", { fecha: hace(15) });
  await comoAdmin(`select public.registrar_pago($1, $2, current_date, 80000, null, $3)`, [ref.id, [id], `${ref.id}/s.pdf`]);
  await assert.rejects(borrar([libre, id]), /ya tienen un pago registrado/);
  await assert.rejects(borrar([libre, "00000000-0000-0000-0000-000000000000"]), /no existen/);
  assert.equal(await contar(`select count(*)::int as n from public.referidos where id = any($1::uuid[])`, [[libre, id]]), 2);
});

test("borrar: solo el dueño de la base la puede ejecutar (ni el super_admin desde la app)", async () => {
  await assert.rejects(comoAdmin(`select public.borrar_referidos_prueba('{}', 'x', 'y', 'z')`), /permission denied|denegado/);
  await assert.rejects(b.como({ rol: "service_role" }, `select public.borrar_referidos_prueba('{}', 'x', 'y', 'z')`), /permission denied|denegado/);
});
