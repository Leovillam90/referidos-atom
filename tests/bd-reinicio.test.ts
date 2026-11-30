/**
 * npm test — supabase/reiniciar-activaciones.sql en una base de PRUEBA en
 * memoria: borra activaciones y lotes, devuelve los referidos a como
 * estaban, deja un solo registro en la bitácora y se niega si hay pagos.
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
const CONFIRMAR = "BORRAR TODAS LAS ACTIVACIONES";
const JUSTIFICACION = "Las activaciones cargadas eran pruebas";

const hace = (dias: number) =>
  new Date(Date.now() - dias * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });

const comoAdmin = <T = Record<string, unknown>>(consulta: string, params?: unknown[]) =>
  b.como<T>({ rol: "authenticated", uid: admin.uid, email: admin.email }, consulta, params);

async function activar(correo: string, extra: Record<string, unknown> = {}) {
  const p = { tipo: "activacion_nueva", nombre: "Cliente Prueba", plan_id: "experto", estado: "activo",
    buyer_email: correo, celular: celularNuevo(), fecha: hace(1), ...extra };
  const [r] = await comoAdmin<{ r: Record<string, unknown> }>(`select public.crear_activacion($1::jsonb, $2::jsonb) as r`, [JSON.stringify(p), CTX]);
  return r.r;
}

const reiniciar = (justificacion = JUSTIFICACION, confirmacion = CONFIRMAR) =>
  b.sql<{ r: Record<string, unknown> }>(`select public.reiniciar_activaciones($1, 'admin@empresa-prueba.co', $2) as r`, [justificacion, confirmacion]);

let ref: { id: string };
before(async () => {
  b = await crearBasePrueba();
  await b.db.exec(readFileSync(join(__dirname, "..", "supabase", "reiniciar-activaciones.sql"), "utf8"));
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ('admin@empresa-prueba.co') returning id`);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [u.id]);
  admin = { uid: u.id, email: "admin@empresa-prueba.co" };
  ref = await crearReferente(b, { correo: "referente@empresa-prueba.co", telefono: celularNuevo(), cuenta_dropi: "tiendaref" });
});
after(() => b.cerrar());

test("reinicio: borra todo, devuelve los referidos a como estaban y deja UN registro en la bitácora", async () => {
  const { id: r1 } = await crearReferido(b, ref.id, { correo: "uno@correo-prueba.co" });
  await retroceder(b, r1, 3);
  const { id: r2 } = await crearReferido(b, ref.id, { correo: "dos@correo-prueba.co" });
  await retroceder(b, r2, 3);
  await activar("uno@correo-prueba.co");
  await activar("dos@correo-prueba.co", { tipo: "cliente_previo", fecha: null });
  assert.equal((await leerReferido(b, r1)).estado_bono, "en_verificacion");
  assert.equal((await leerReferido(b, r2)).estado_bono, "ya_cliente");
  const [{ n: bitacoraAntes }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.bitacora_activaciones`);

  await assert.rejects(reiniciar(JUSTIFICACION, "si"), /BORRAR TODAS LAS ACTIVACIONES/);
  await assert.rejects(reiniciar("corta"), /justificación/);

  const [{ r }] = await reiniciar();
  assert.equal(r.activaciones_borradas, 2);
  assert.equal(r.referidos_restaurados, 2);
  for (const id of [r1, r2]) {
    const x = await leerReferido(b, id);
    assert.equal(x.estado_bono, "estimado", "vuelve a como estaba antes");
    assert.equal(Number(x.bono), 80000, "bono del plan solicitado con las reglas actuales");
  }
  for (const t of ["activaciones", "activaciones_vinculos", "lotes_activaciones", "lotes_activaciones_filas"]) {
    const [{ n }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.${t}`);
    assert.equal(n, 0, t);
  }
  const bitacora = await b.sql<{ accion: string; justificacion: string }>(`select accion, justificacion from public.bitacora_activaciones order by id`);
  assert.equal(bitacora.length, bitacoraAntes + 1, "los registros anteriores se conservan y se agrega uno solo");
  assert.deepEqual(bitacora.at(-1), { accion: "reinicio_activaciones", justificacion: JUSTIFICACION });
  // Referentes, referidos y planes siguen ahí
  const [{ n: referidos }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.referidos`);
  assert.equal(referidos, 2);
});

test("reinicio: se niega si un referido de una activación ya tiene un pago (y no borra nada)", async () => {
  const { id } = await crearReferido(b, ref.id, { correo: "pagado@correo-prueba.co" });
  await retroceder(b, id, 20);
  await activar("pagado@correo-prueba.co", { fecha: hace(15) });
  assert.equal((await leerReferido(b, id)).estado_bono, "por_pagar");
  await comoAdmin(`select public.registrar_pago($1, $2, current_date, 80000, null, $3)`, [ref.id, [id], `${ref.id}/s.pdf`]);
  await assert.rejects(reiniciar(), /ya tienen un pago registrado/);
  const [{ n }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.activaciones`);
  assert.equal(n, 1);
});

test("reinicio: solo el dueño de la base la puede ejecutar (ni el super_admin desde la app)", async () => {
  await assert.rejects(
    comoAdmin(`select public.reiniciar_activaciones('x', 'y', 'z')`),
    /permission denied|denegado/,
  );
  await assert.rejects(b.como({ rol: "service_role" }, `select public.reiniciar_activaciones('x', 'y', 'z')`), /permission denied|denegado/);
});
