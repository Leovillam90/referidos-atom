/**
 * npm test — «Resultado» ACTUAL de las activaciones (public.resultado_actual),
 * en una base de PRUEBA en memoria (no toca Supabase).
 *   • Refleja el estado de HOY del bono: en verificación → por pagar → pagado,
 *     mientras activaciones.resultado («Estado al cargar») no cambia.
 *   • Sin referido, cliente previo, activación anulada, reembolsada y cancelada.
 *   • Permisos: anon no la ejecuta.
 *   • supabase/migracion-resultado-actual.sql = el bloque de schema.sql y se
 *     puede ejecutar varias veces.
 *   • Textos: fechas de «por pagar desde» y «pagado el».
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  celularNuevo,
  crearBasePrueba,
  crearReferente,
  crearReferido,
  leerEsquema,
  leerReferido,
  recalcular,
  retroceder,
  type BasePrueba,
} from "./apoyo/base-prueba";
import { detalleResultadoActual, tituloResultado } from "../src/lib/activaciones/textos";

let b: BasePrueba;
let n = 0;
let admin: { uid: string; email: string };
let ref: { id: string };

const CTX = JSON.stringify({ ip: "203.0.113.7", navegador: "pruebas" });

const comoAdmin = <T = Record<string, unknown>>(consulta: string, params?: unknown[]) =>
  b.como<T>({ rol: "authenticated", uid: admin.uid, email: admin.email }, consulta, params);

function hace(dias: number) {
  return new Date(Date.now() - dias * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });
}

async function crearActivacion(d: Record<string, unknown>) {
  const datos = { tipo: "activacion_nueva", nombre: "Cliente Prueba", plan_id: "experto", estado: "activo", celular: celularNuevo(), ...d };
  const [r] = await comoAdmin<{ r: Record<string, unknown> }>(`select public.crear_activacion($1::jsonb, $2::jsonb) as r`, [
    JSON.stringify(datos),
    CTX,
  ]);
  return r.r as { id: string; resultado: string };
}

async function editar(id: string, cambios: Record<string, unknown>, justificacion: string) {
  await comoAdmin(`select public.editar_activacion($1, $2::jsonb, $3, $4::jsonb)`, [id, JSON.stringify(cambios), justificacion, CTX]);
}

/** Lo mismo que pide la app por PostgREST: select=resultado,resultado_actual (columna calculada). */
async function leer(id: string) {
  const [a] = await comoAdmin<{ resultado: string | null; resultado_actual: string | null }>(
    `select a.resultado, a.resultado_actual from public.activaciones a where a.id = $1`,
    [id],
  );
  return a;
}

before(async () => {
  b = await crearBasePrueba();
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ('admin@empresa-prueba.co') returning id`);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [u.id]);
  admin = { uid: u.id, email: "admin@empresa-prueba.co" };
});
after(() => b.cerrar());

beforeEach(async () => {
  n++;
  const r = await crearReferente(b, { correo: `referente-ra${n}@empresa-prueba.co`, cuenta_dropi: `tiendara${n}`, nombre: `Ana Gómez ${n}` });
  ref = { id: r.id };
});

test("el resultado sigue al bono: en verificación → por pagar → pagado; el «Estado al cargar» no cambia", async () => {
  const correo = `actual${n}@correo-prueba.co`;
  const { id: rid } = await crearReferido(b, ref.id, { correo });
  await retroceder(b, rid, 20);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(2) });
  assert.equal(a.resultado, "en_verificacion");
  assert.deepEqual(await leer(a.id), { resultado: "en_verificacion", resultado_actual: "en_verificacion" });

  // Pasan los días de permanencia: el referido pasa a por pagar
  await retroceder(b, rid, 15);
  const x = await recalcular(b, rid);
  assert.equal(x.estado_bono, "por_pagar");
  assert.ok(x.fecha_por_pagar, "tiene la fecha desde la que se puede pagar");
  assert.deepEqual(await leer(a.id), { resultado: "en_verificacion", resultado_actual: "por_pagar" });

  // Se registra el pago
  await comoAdmin(`select public.registrar_pago($1, $2, current_date, 80000, null, $3)`, [ref.id, [rid], `${ref.id}/s.pdf`]);
  assert.equal((await leerReferido(b, rid)).estado_bono, "pagado");
  assert.deepEqual(await leer(a.id), { resultado: "en_verificacion", resultado_actual: "pagado" });

  // La fecha del pago se lee unida al referido (como lo hace la app)
  const [p] = await comoAdmin<{ fecha_pago: string }>(
    `select to_char(p.fecha_pago, 'YYYY-MM-DD') as fecha_pago from public.referidos x join public.pagos p on p.id = x.pago_id where x.id = $1`,
    [rid],
  );
  assert.equal(p.fecha_pago, hace(0));
});

test("sin referido → «sin_referido»; cliente previo sin coincidencias → «cliente_previo»", async () => {
  const a = await crearActivacion({ buyer_email: `nadie${n}@correo-prueba.co`, fecha: hace(1) });
  assert.equal((await leer(a.id)).resultado_actual, "sin_referido");
  const c = await crearActivacion({ tipo: "cliente_previo", buyer_email: `previo${n}@correo-prueba.co`, fecha: hace(100), celular: null });
  assert.equal((await leer(c.id)).resultado_actual, "cliente_previo");
});

test("activación anulada → «anulado», aunque el referido siga con su estado", async () => {
  const correo = `anula${n}@correo-prueba.co`;
  const { id: rid } = await crearReferido(b, ref.id, { correo });
  await retroceder(b, rid, 3);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(0) });
  await editar(a.id, { estado: "anulado" }, "Se cargó el cliente equivocado");
  assert.equal((await leer(a.id)).resultado_actual, "anulado");
});

test("reembolsada y cancelada → ese estado; el bono del referido se lee aparte", async () => {
  const c1 = `reemb${n}@correo-prueba.co`;
  const { id: r1 } = await crearReferido(b, ref.id, { correo: c1 });
  await retroceder(b, r1, 5);
  const a1 = await crearActivacion({ buyer_email: c1, fecha: hace(2) });
  await editar(a1.id, { estado: "reembolsado" }, "El cliente pidió el reembolso");
  assert.equal((await leer(a1.id)).resultado_actual, "reembolsado");
  assert.equal((await leerReferido(b, r1)).estado_bono, "no_aplica", "regla 7.1 d sin cambios");

  const c2 = `cancela${n}@correo-prueba.co`;
  const { id: r2 } = await crearReferido(b, ref.id, { correo: c2 });
  await retroceder(b, r2, 20);
  const a2 = await crearActivacion({ buyer_email: c2, fecha: hace(15) });
  await comoAdmin(`select public.registrar_pago($1, $2, current_date, 80000, null, $3)`, [ref.id, [r2], `${ref.id}/s.pdf`]);
  await editar(a2.id, { estado: "cancelado" }, "El cliente canceló su plan en ATOM");
  assert.equal((await leer(a2.id)).resultado_actual, "cancelado");
  assert.equal((await leerReferido(b, r2)).estado_bono, "pagado", "un bono pagado no se toca");
});

test("anon no puede ejecutar resultado_actual(); el super_admin y el servidor sí", async () => {
  const [r] = await b.sql<{ anon: boolean; auth: boolean; servidor: boolean }>(`
    select has_function_privilege('anon', 'public.resultado_actual(public.activaciones)', 'EXECUTE') as anon,
           has_function_privilege('authenticated', 'public.resultado_actual(public.activaciones)', 'EXECUTE') as auth,
           has_function_privilege('service_role', 'public.resultado_actual(public.activaciones)', 'EXECUTE') as servidor`);
  assert.deepEqual(r, { anon: false, auth: true, servidor: true });
});

test("migracion-resultado-actual.sql: mismo bloque que schema.sql y se puede ejecutar dos veces", async () => {
  const bloque = (texto: string) => {
    const m = texto.match(/-- \[migracion-resultado-actual\] inicio[\s\S]*?-- \[migracion-resultado-actual\] fin/);
    assert.ok(m, "falta el bloque marcado");
    return m[0];
  };
  const migracion = readFileSync(join(__dirname, "..", "supabase", "migracion-resultado-actual.sql"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(bloque(migracion), bloque(leerEsquema()));
  await b.db.exec(migracion);
  await b.db.exec(migracion);
  const a = await crearActivacion({ buyer_email: `migra${n}@correo-prueba.co`, fecha: hace(1) });
  assert.equal((await leer(a.id)).resultado_actual, "sin_referido");
});

test("textos: «por pagar desde», «pagado el» y el bono junto a reembolsada/cancelada", () => {
  // fecha_por_pagar es un timestamp: se muestra el día de Colombia (05:00 UTC = 00:00 en Bogotá)
  assert.equal(detalleResultadoActual({ resultado: "por_pagar", fechaPorPagar: "2027-01-05T05:00:00+00:00" }), "desde el 5 de enero de 2027");
  assert.equal(detalleResultadoActual({ resultado: "por_pagar", fechaPorPagar: "2027-01-05T03:00:00+00:00" }), "desde el 4 de enero de 2027");
  assert.equal(detalleResultadoActual({ resultado: "pagado", fechaPago: "2026-12-07" }), "el 7 de diciembre de 2026");
  assert.equal(detalleResultadoActual({ resultado: "cancelado", estadoBono: "pagado" }), "bono: pagado");
  assert.equal(detalleResultadoActual({ resultado: "en_verificacion", fechaPorPagar: "2027-01-05T05:00:00Z" }), null);
  assert.equal(detalleResultadoActual({ resultado: "reembolsado", estadoBono: "no_aplica" }), "bono: no aplica");
  for (const [id, titulo] of [
    ["estimado", "Estimado"], ["en_verificacion", "En verificación"], ["vencido", "Vencido"], ["no_aplica", "No aplica"],
    ["ya_cliente", "Ya cliente"], ["sin_referido", "Sin referente"], ["anulado", "Activación anulada"],
  ]) assert.equal(tituloResultado(id), titulo);
});
