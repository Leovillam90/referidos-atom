/**
 * npm test — módulo de ACTIVACIONES en la base de datos (supabase/schema.sql),
 * en una base de PRUEBA en memoria (no toca Supabase).
 *   • Reglas de fecha (antes, después, mismo día con y sin hora, vencido).
 *   • Clientes previos, sin referido, varias coincidencias, auto-referido.
 *   • Reactivación sin bono nuevo, duplicados, edición con justificación.
 *   • Lotes: segunda aprobación, procesamiento por partes, idempotencia y reversión.
 *   • Correo y celular estrictos en la base; lote con UNA fila mala → no se confirma.
 *   • Bitácora de solo inserción y permisos.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  aplicarCruce,
  celularNuevo,
  crearBasePrueba,
  crearReferente,
  crearReferido,
  leerReferido,
  retroceder,
  type BasePrueba,
} from "./apoyo/base-prueba";

let b: BasePrueba;
let n = 0;
let admin: { uid: string; email: string };
let admin2: { uid: string; email: string };
let ref: { id: string; correo: string; telefono: string };

const CTX = JSON.stringify({ ip: "203.0.113.7", navegador: "pruebas" });

async function crearSuperAdmin(correo: string) {
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [correo]);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [u.id]);
  return { uid: u.id, email: correo };
}

const comoAdmin = <T = Record<string, unknown>>(consulta: string, params?: unknown[], quien = admin) =>
  b.como<T>({ rol: "authenticated", uid: quien.uid, email: quien.email }, consulta, params);

/** "AAAA-MM-DD" de hace `dias` días (Colombia). */
function hace(dias: number) {
  return new Date(Date.now() - dias * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });
}

type Datos = Partial<{
  tipo: string; nombre: string; buyer_email: string; celular: string | null; cuenta_dropi: string | null;
  plan_id: string; fecha: string | null; hora: string | null; estado: string; referido_id: string;
}>;

/** En una activación nueva el celular es obligatorio: si la prueba no trae uno, se usa uno válido y único. */
function conCelular(tipo: string | undefined, d: Datos) {
  return (tipo ?? "activacion_nueva") === "activacion_nueva" && d.celular === undefined ? { celular: celularNuevo() } : {};
}

function datos(d: Datos) {
  return JSON.stringify({ tipo: "activacion_nueva", nombre: "Cliente Prueba", plan_id: "experto", estado: "activo", ...conCelular(d.tipo, d), ...d });
}

async function crearActivacion(d: Datos) {
  const [r] = await comoAdmin<{ r: Record<string, unknown> }>(`select public.crear_activacion($1::jsonb, $2::jsonb) as r`, [datos(d), CTX]);
  return r.r;
}

async function previsualizar(d: Datos) {
  const [r] = await comoAdmin<{ r: Record<string, unknown> }>(`select public.previsualizar_activacion($1::jsonb) as r`, [datos(d)]);
  return r.r;
}

async function editar(id: string, cambios: Record<string, unknown>, justificacion: string | null, quien = admin) {
  const [r] = await comoAdmin<{ r: Record<string, unknown> }>(
    `select public.editar_activacion($1, $2::jsonb, $3, $4::jsonb) as r`, [id, JSON.stringify(cambios), justificacion, CTX], quien);
  return r.r;
}

/** Referido registrado hace `dias` días. */
async function referidoHace(dias: number, correo: string, extra: { telefono?: string } = {}) {
  const { id } = await crearReferido(b, ref.id, { correo, ...extra });
  if (dias) await retroceder(b, id, dias);
  return id;
}

before(async () => {
  b = await crearBasePrueba();
  admin = await crearSuperAdmin("admin1@empresa-prueba.co");
  admin2 = await crearSuperAdmin("admin2@empresa-prueba.co");
});
after(() => b.cerrar());

beforeEach(async () => {
  n++;
  const correo = `referente${n}@empresa-prueba.co`;
  const telefono = celularNuevo();
  const r = await crearReferente(b, { correo, telefono, cuenta_dropi: `tiendaref${n}`, nombre: `Juan Pérez ${n}` });
  ref = { id: r.id, correo, telefono };
});

// ---------------------------------------------------------------------
// Reglas de fecha
// ---------------------------------------------------------------------
test("activación DESPUÉS del registro → en verificación con el bono del plan", async () => {
  const correo = `despues${n}@correo-prueba.co`;
  const id = await referidoHace(3, correo);
  const r = await crearActivacion({ buyer_email: correo, fecha: hace(0) });
  assert.equal(r.resultado, "en_verificacion");
  assert.equal(Number(r.bono), 80000);
  assert.equal(r.referido_id, id);
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "en_verificacion");
  assert.equal(x.fecha_activacion_origen, "modulo");
  assert.ok(x.bono_fijado_en);
});

test("activación hace 12 días (registro hace 15) → ya cumplió la permanencia: por pagar", async () => {
  const correo = `porpagar${n}@correo-prueba.co`;
  const id = await referidoHace(15, correo);
  const r = await crearActivacion({ buyer_email: correo, fecha: hace(12) });
  assert.equal(r.resultado, "por_pagar");
  assert.equal((await leerReferido(b, id)).estado_bono, "por_pagar");
});

test("activación ANTES del registro → ya_cliente, bono 0", async () => {
  const correo = `antes${n}@correo-prueba.co`;
  const id = await referidoHace(2, correo);
  const r = await crearActivacion({ buyer_email: correo, fecha: hace(5) });
  assert.equal(r.resultado, "ya_cliente");
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "ya_cliente");
  assert.equal(x.afiliado_atom, true);
  assert.equal(x.plan_afiliado_id, "experto");
  assert.equal(Number(x.bono), 0);
});

test("MISMO DÍA sin hora → revisión manual (bono 0)", async () => {
  const correo = `mismodia${n}@correo-prueba.co`;
  const id = await referidoHace(0, correo);
  const r = await crearActivacion({ buyer_email: correo, fecha: hace(0) });
  assert.equal(r.resultado, "revision_manual");
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "revision_manual");
  assert.equal(Number(x.bono), 0);
});

test("MISMO DÍA con hora: antes de registrarse → ya_cliente; después → bono", async () => {
  // Registro a las 10:00 (Colombia) de hace 4 días
  const correoA = `horaantes${n}@correo-prueba.co`;
  const correoB = `horadespues${n}@correo-prueba.co`;
  const ids = [await referidoHace(0, correoA), await referidoHace(0, correoB)];
  const dia = hace(4);
  await b.db.exec(`alter table public.referidos disable trigger user`);
  for (const id of ids) {
    await b.sql(
      `update public.referidos set created_at = ($2::date + time '10:00') at time zone 'America/Bogota',
              confirmado_en = ($2::date + time '10:00') at time zone 'America/Bogota',
              vence_en = ($2::date + time '10:00') at time zone 'America/Bogota' + interval '30 days' where id = $1`,
      [id, dia],
    );
  }
  await b.db.exec(`alter table public.referidos enable trigger user`);

  const a = await crearActivacion({ buyer_email: correoA, fecha: dia, hora: "09:15" });
  assert.equal(a.resultado, "ya_cliente");
  const d = await crearActivacion({ buyer_email: correoB, fecha: dia, hora: "16:40" });
  assert.equal(d.resultado, "en_verificacion");
  assert.equal(Number(d.bono), 80000);
});

test("registro vencido (más de 30 días antes de la activación) → vencido, bono 0", async () => {
  const correo = `vencido${n}@correo-prueba.co`;
  const id = await referidoHace(40, correo);
  const r = await crearActivacion({ buyer_email: correo, fecha: hace(2) });
  assert.equal(r.resultado, "vencido");
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "vencido");
  assert.equal(Number(x.bono), 0);
});

test("se encuentra por celular y por cuenta Dropi (identidad cruzada)", async () => {
  const tel = celularNuevo();
  const id = await referidoHace(3, `porcel${n}@correo-prueba.co`, { telefono: tel });
  const r = await crearActivacion({ buyer_email: `otrocorreo${n}@correo-prueba.co`, celular: `+${tel}`, fecha: hace(1) });
  assert.equal(r.referido_id, id);
  assert.equal(r.resultado, "en_verificacion");
});

test("sin referido → activación sin referido, sin error", async () => {
  const r = await crearActivacion({ buyer_email: `nadie${n}@correo-prueba.co`, fecha: hace(1) });
  assert.equal(r.resultado, "sin_referido");
  assert.equal(r.referido_id ?? null, null);
});

test("más de una coincidencia posible → revisión manual y no se toca ningún referido", async () => {
  const tel = celularNuevo();
  const id1 = await referidoHace(3, `uno${n}@correo-prueba.co`);
  const otro = await crearReferente(b, { correo: `otroref${n}@empresa-prueba.co` });
  const { id: id2 } = await crearReferido(b, otro.id, { correo: `dos${n}@correo-prueba.co`, telefono: tel });
  await retroceder(b, id2, 3);
  const r = await crearActivacion({ buyer_email: `uno${n}@correo-prueba.co`, celular: tel, fecha: hace(1) });
  assert.equal(r.resultado, "revision_manual");
  assert.equal((r.candidatos as unknown[]).length, 2);
  assert.equal((await leerReferido(b, id1)).estado_bono, "estimado");
  assert.equal((await leerReferido(b, id2)).estado_bono, "estimado");
});

test("posible auto-referido (el cliente tiene el celular del referente) → alerta, bono 0", async () => {
  const correo = `auto${n}@correo-prueba.co`;
  const id = await referidoHace(3, correo);
  const r = await crearActivacion({ buyer_email: correo, celular: ref.telefono, fecha: hace(1) });
  assert.equal(r.resultado, "posible_auto_referido");
  assert.equal(Number((await leerReferido(b, id)).bono), 0);
});

// ---------------------------------------------------------------------
// Clientes previos
// ---------------------------------------------------------------------
test("cliente previo: los referidos que coinciden quedan ya_cliente (fecha opcional)", async () => {
  const correo = `previo${n}@correo-prueba.co`;
  const id = await referidoHace(1, correo);
  const r = await crearActivacion({ tipo: "cliente_previo", buyer_email: correo, fecha: null });
  assert.equal(r.resultado, "cliente_previo");
  assert.equal(r.marcados, 1);
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "ya_cliente");
  assert.equal(x.afiliado_atom, true);
  assert.equal(x.plan_afiliado_id, "experto");
  assert.equal(Number(x.bono), 0);
});

test("cliente previo: si alguien lo refiere DESPUÉS, también queda ya_cliente", async () => {
  const correo = `previodespues${n}@correo-prueba.co`;
  const act = await crearActivacion({ tipo: "cliente_previo", buyer_email: correo, fecha: null, plan_id: "control" });
  const r = await crearReferido(b, ref.id, { correo });
  assert.equal(r.estado_bono, "ya_cliente");
  const x = await leerReferido(b, r.id);
  assert.equal(x.afiliado_atom, true);
  assert.equal(x.plan_afiliado_id, "control");
  const [v] = await b.sql<{ activacion_id: string }>(`select activacion_id from public.activaciones_vinculos where referido_id = $1`, [r.id]);
  assert.equal(v.activacion_id, act.id);
});

// ---------------------------------------------------------------------
// Duplicados, edición y reactivación
// ---------------------------------------------------------------------
test("duplicados: la misma persona no se puede registrar dos veces (aviso claro)", async () => {
  const correo = `dup${n}@correo-prueba.co`;
  await crearActivacion({ buyer_email: correo, fecha: hace(1) });
  await assert.rejects(crearActivacion({ buyer_email: correo.toUpperCase(), fecha: hace(2) }), /Ya existe un registro para esta persona/);
  const p = await previsualizar({ buyer_email: correo, fecha: hace(1) });
  assert.equal(p.error, "duplicada");
});

test("la vista previa no guarda nada", async () => {
  const correo = `previa${n}@correo-prueba.co`;
  const id = await referidoHace(3, correo);
  const p = await previsualizar({ buyer_email: correo, fecha: hace(1) });
  assert.equal(p.resultado, "en_verificacion");
  assert.equal((await leerReferido(b, id)).estado_bono, "estimado");
  const [c] = await b.sql<{ n: number }>(`select count(*)::int as n from public.activaciones where buyer_email = $1`, [correo]);
  assert.equal(c.n, 0);
});

test("edición SIN justificación (o con menos de 15 caracteres) falla", async () => {
  const a = await crearActivacion({ buyer_email: `edit${n}@correo-prueba.co`, fecha: hace(1) });
  await assert.rejects(editar(a.id as string, { plan_id: "control" }, null), /justificación es obligatoria/);
  await assert.rejects(editar(a.id as string, { plan_id: "control" }, "muy corta"), /justificación es obligatoria/);
});

test("edición recalcula las reglas: cambiar la fecha a antes del registro → ya_cliente", async () => {
  const correo = `recalc${n}@correo-prueba.co`;
  const id = await referidoHace(3, correo);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(1) });
  assert.equal(a.resultado, "en_verificacion");
  const [prev] = await comoAdmin<{ r: Record<string, unknown> }>(
    `select public.previsualizar_edicion_activacion($1, $2::jsonb) as r`, [a.id, JSON.stringify({ fecha: hace(10) })]);
  assert.equal((prev.r.despues as { estado_bono: string }[])[0].estado_bono, "ya_cliente");
  assert.equal((await leerReferido(b, id)).estado_bono, "en_verificacion", "la vista previa no guarda");
  const r = await editar(a.id as string, { fecha: hace(10) }, "La fecha real de pago era anterior");
  assert.equal(r.resultado, "ya_cliente");
  assert.equal((await leerReferido(b, id)).estado_bono, "ya_cliente");
});

test("reactivación: retoma el MISMO bono y nunca genera uno nuevo", async () => {
  // a) Con bono fijado: inactivo (sin reembolso) → estimado; reactivado → el mismo bono
  const correo = `react${n}@correo-prueba.co`;
  const id = await referidoHace(3, correo);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(1) });
  const fijado = (await leerReferido(b, id)).bono_fijado_en;
  await editar(a.id as string, { estado: "inactivo" }, "El cliente dejó de usar su plan en ATOM");
  assert.equal((await leerReferido(b, id)).estado_bono, "estimado");
  const r = await editar(a.id as string, { estado: "activo" }, "El cliente volvió a pagar su plan");
  assert.equal(r.accion, "reactivacion");
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "en_verificacion");
  assert.equal(String(x.bono_fijado_en), String(fijado), "es el mismo bono, no uno nuevo");

  // b) Sin bono fijado (se cargó inactivo): reactivarlo NO genera bono
  const correo2 = `react2${n}@correo-prueba.co`;
  const id2 = await referidoHace(3, correo2);
  const a2 = await crearActivacion({ buyer_email: correo2, fecha: hace(1), estado: "inactivo" });
  await editar(a2.id as string, { estado: "activo" }, "El cliente volvió a estar activo");
  const y = await leerReferido(b, id2);
  assert.equal(y.bono_fijado_en, null);
  assert.notEqual(y.estado_bono, "en_verificacion");
});

// ---------------------------------------------------------------------
// Reembolso o cancelación (Términos 7.1 d)
// ---------------------------------------------------------------------
test("reembolso DENTRO de 30 días y sin pagar → no_aplica, bono 0, en la bitácora; reactivar no lo revive", async () => {
  const correo = `reemb1-${n}@correo-prueba.co`;
  const id = await referidoHace(20, correo);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(15) });
  assert.equal(a.resultado, "por_pagar");
  const r = await editar(a.id as string, { estado: "reembolsado" }, "ATOM le devolvió el dinero al cliente");
  assert.equal(r.regla_7_1d, true);
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "no_aplica");
  assert.equal(Number(x.bono), 0);
  const [e] = await b.sql<Record<string, unknown>>(
    `select * from public.bitacora_activaciones where activacion_id = $1 and accion = 'edicion'`, [a.id]);
  assert.match(String((e.despues as { regla?: string }).regla), /7\.1 d/);
  assert.equal(((e.despues as { referidos: { estado_bono: string }[] }).referidos)[0].estado_bono, "no_aplica");

  // Reactivar nunca genera un bono nuevo
  await editar(a.id as string, { estado: "activo" }, "El cliente volvió a pagar su plan");
  assert.equal((await leerReferido(b, id)).estado_bono, "no_aplica");
  // Si la activación se anula (error de carga), el referido vuelve a como estaba
  await editar(a.id as string, { estado: "anulado" }, "Se cargó el cliente equivocado");
  const y = await leerReferido(b, id);
  assert.equal(y.estado_bono, "estimado");
  assert.equal(y.editado_manual, false);
});

test("cancelación dentro de 30 días con el bono YA PAGADO → sigue pagado, alerta pagado con riesgo", async () => {
  const correo = `reemb2-${n}@correo-prueba.co`;
  const id = await referidoHace(20, correo);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(15) });
  await comoAdmin(`select public.registrar_pago($1, $2, current_date, 80000, null, $3)`, [ref.id, [id], `${ref.id}/s.pdf`]);
  const r = await editar(a.id as string, { estado: "cancelado" }, "El cliente canceló su plan en ATOM");
  assert.equal(r.regla_7_1d, false);
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "pagado");
  assert.equal(Number(x.bono), 80000);
  assert.ok(x.pagado_con_riesgo_en, "queda la alerta de pagado con riesgo");
});

test("reembolso DESPUÉS de 30 días desde la activación → el bono no cambia", async () => {
  const correo = `reemb3-${n}@correo-prueba.co`;
  const id = await referidoHace(45, correo);
  await b.db.exec(`alter table public.referidos disable trigger user`);
  await b.sql(`update public.referidos set vence_en = now() + interval '1 day' where id = $1`, [id]); // registro vigente al activarse
  await b.db.exec(`alter table public.referidos enable trigger user`);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(40) });
  assert.equal(a.resultado, "por_pagar");
  const r = await editar(a.id as string, { estado: "reembolsado" }, "ATOM le devolvió el dinero al cliente");
  assert.equal(r.regla_7_1d, false);
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "por_pagar");
  assert.equal(Number(x.bono), 80000);
});

test("bono PAGADO: la edición no lo toca y deja una nota de ajuste", async () => {
  const correo = `pagado${n}@correo-prueba.co`;
  const id = await referidoHace(20, correo);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(15) });
  assert.equal(a.resultado, "por_pagar");
  await comoAdmin(`select public.registrar_pago($1, $2, current_date, 80000, null, $3)`, [ref.id, [id], `${ref.id}/soporte.pdf`]);
  await editar(a.id as string, { estado: "reembolsado" }, "Se le devolvió el dinero al cliente");
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "pagado");
  assert.equal(Number(x.bono), 80000);
  assert.ok(x.pagado_con_riesgo_en, "queda la alerta de pagado con riesgo");
  const notas = await b.sql(`select * from public.notas_ajuste_pago where referido_id = $1`, [id]);
  assert.equal(notas.length, 1);
});

test("anular: el referido vuelve a como estaba; el registro no se borra", async () => {
  const correo = `anular${n}@correo-prueba.co`;
  const id = await referidoHace(3, correo);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(1) });
  await editar(a.id as string, { estado: "anulado" }, "Se cargó el cliente equivocado");
  const x = await leerReferido(b, id);
  assert.equal(x.estado_bono, "estimado");
  assert.equal(x.bono_fijado_en, null);
  const [act] = await b.sql<{ estado: string }>(`select estado from public.activaciones where id = $1`, [a.id]);
  assert.equal(act.estado, "anulado");
  // Ya se puede registrar de nuevo
  const otra = await crearActivacion({ buyer_email: correo, fecha: hace(1) });
  assert.equal(otra.resultado, "en_verificacion");
});

test("el cruce con la hoja no toca a los referidos del módulo (prima el módulo)", async () => {
  const correo = `hoja${n}@correo-prueba.co`;
  const id = await referidoHace(3, correo);
  await crearActivacion({ buyer_email: correo, fecha: hace(1) });
  await aplicarCruce(b, [{ id, en_hoja: false, activo: false, cruce_por: null, plan_hoja: null, fecha_hoja: null, correo_hoja: null, telefono_hoja: null }]);
  assert.equal((await leerReferido(b, id)).estado_bono, "en_verificacion");
});

// ---------------------------------------------------------------------
// Lotes
// ---------------------------------------------------------------------
async function lote(tipo: string, filas: Datos[], quien = admin) {
  const [{ id }] = await comoAdmin<{ id: string }>(
    `select public.crear_lote_activaciones($1, 'carga.xlsx', 1000, $2::jsonb) as id`, [tipo, CTX], quien);
  await comoAdmin(`select public.registrar_archivo_lote($1::uuid, $1::text || '/carga.xlsx', $2, 1000)`, [id, "a".repeat(64)], quien);
  await comoAdmin(`select public.agregar_filas_lote($1, $2::jsonb)`, [id, JSON.stringify(filas.map((d, i) => ({
    orden: i + 1, archivo: null, fila: i + 2, estado: "valida", errores: [],
    datos: { nombre: "Cliente Lote", plan_id: "experto", estado: "activo", ...conCelular(tipo, d), ...d }, original: {},
  })))], quien);
  let r: Record<string, unknown>;
  do {
    [{ r }] = await comoAdmin<{ r: Record<string, unknown> }>(`select public.simular_lote($1, 2, $2::jsonb) as r`, [id, CTX], quien);
  } while (Number(r.pendientes) > 0);
  const [l] = await b.sql<Record<string, unknown>>(`select * from public.lotes_activaciones where id = $1`, [id]);
  return l;
}

async function procesar(id: string, quien = admin) {
  await comoAdmin(`select public.confirmar_lote($1, $2::jsonb)`, [id, CTX], quien);
  let r: Record<string, unknown>;
  do {
    [{ r }] = await comoAdmin<{ r: Record<string, unknown> }>(`select public.procesar_lote($1, 2, $2::jsonb) as r`, [id, CTX], quien);
  } while (Number(r.pendientes) > 0);
  return r;
}

test("lote: vista previa con resumen, procesamiento por partes e idempotencia", async () => {
  const c1 = `lote1-${n}@correo-prueba.co`;
  const c2 = `lote2-${n}@correo-prueba.co`;
  const id1 = await referidoHace(3, c1);
  const filas = [
    { buyer_email: c1, fecha: hace(1) },
    { buyer_email: c2, fecha: hace(1) },
  ];
  const l = await lote("activacion_nueva", filas);
  assert.equal(l.estado, "validado");
  const resumen = l.resumen as Record<string, number>;
  assert.equal(resumen.bonos, 1);
  assert.equal(resumen.sin_referido, 1);
  assert.equal(resumen.errores, 0);
  assert.equal((await leerReferido(b, id1)).estado_bono, "estimado", "la vista previa no guarda");

  const r = await procesar(l.id as string);
  assert.equal(r.estado, "completo");
  assert.equal(r.guardadas, 2);
  assert.equal((await leerReferido(b, id1)).estado_bono, "en_verificacion");

  // Re-subir las mismas personas: no se duplican
  const otra = await lote("activacion_nueva", filas.slice(0, 2));
  assert.equal((otra.resumen as Record<string, number>).duplicadas, 2);
});

test("TODO O NADA: un lote con UNA sola fila mala no se puede confirmar ni aprobar, y no guarda nada", async () => {
  const c1 = `todo1-${n}@correo-prueba.co`;
  const id1 = await referidoHace(3, c1);
  const buenas: Datos[] = [{ buyer_email: c1, fecha: hace(1) }, { buyer_email: `todo2-${n}@correo-prueba.co`, fecha: hace(1) }];
  // La fila mala llega marcada como "valida" (como si alguien se saltara el servidor): la base la revisa igual
  const l = await lote("activacion_nueva", [...buenas, { buyer_email: `cliente${n}@gmial.com`, fecha: hace(1) }]);
  assert.equal(l.estado, "con_errores");
  assert.equal(l.requiere_aprobacion, false);
  assert.equal((l.resumen as Record<string, number>).errores, 1);
  const [mala] = await b.sql<{ estado: string; errores: string[] }>(
    `select estado, errores from public.lotes_activaciones_filas where lote_id = $1 and estado = 'error'`, [l.id]);
  assert.match(mala.errores[0], /^Correo: el dominio parece mal escrito: ¿quisiste decir cliente\d+@gmail\.com\?/);

  await assert.rejects(comoAdmin(`select public.confirmar_lote($1, $2::jsonb)`, [l.id, CTX]), /1 fila\(s\) con error: no se puede confirmar/);
  await assert.rejects(comoAdmin(`select public.aprobar_lote($1, $2::jsonb)`, [l.id, CTX], admin2), /no está esperando aprobación/);
  await assert.rejects(comoAdmin(`select public.procesar_lote($1, 10, $2::jsonb)`, [l.id, CTX]), /no se está procesando/);
  assert.equal((await leerReferido(b, id1)).estado_bono, "estimado", "no se guardó nada");
  const [{ n: guardadas }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.activaciones where lote_id = $1`, [l.id]);
  assert.equal(guardadas, 0);

  // Bitácora: el intento rechazado dice qué fila y qué campo, SIN el correo
  const [e] = await b.sql<{ despues: Record<string, unknown>; usuario_id: string; ip: string }>(
    `select despues, usuario_id, ip from public.bitacora_activaciones where lote_id = $1 and accion = 'intento_rechazado'`, [l.id]);
  assert.equal(e.despues.filas_con_error, 1);
  assert.deepEqual(e.despues.por_campo, { Correo: 1 });
  assert.deepEqual(e.despues.filas, [{ fila: 4, archivo: null, campos: ["Correo"] }]);
  assert.ok(!JSON.stringify(e.despues).includes("gmial"), "no guarda el dato rechazado");
  assert.equal(e.usuario_id, admin.uid);
  assert.equal(e.ip, "203.0.113.7");

  // Se descarta y se sube el archivo corregido: ahora sí
  await comoAdmin(`select public.descartar_lote($1, $2::jsonb)`, [l.id, CTX]);
  const corregido = await lote("activacion_nueva", buenas);
  assert.equal(corregido.estado, "validado");
  assert.equal((await procesar(corregido.id as string)).guardadas, 2);
  assert.equal((await leerReferido(b, id1)).estado_bono, "en_verificacion");
});

test("lote: la base revisa el celular de cada fila (obligatorio en activaciones nuevas, falso, bloqueado)", async () => {
  await b.sql(`insert into public.telefonos_bloqueados (telefono) values ('573204417893') on conflict do nothing`);
  const l = await lote("activacion_nueva", [
    { buyer_email: `cel1-${n}@correo-prueba.co`, fecha: hace(1), celular: null },
    { buyer_email: `cel2-${n}@correo-prueba.co`, fecha: hace(1), celular: "573111111111" },
    { buyer_email: `cel3-${n}@correo-prueba.co`, fecha: hace(1), celular: "573204417893" },
    { buyer_email: `cel4-${n}@correo-prueba.co`, fecha: hace(1) },
  ]);
  assert.equal(l.estado, "con_errores");
  const filas = await b.sql<{ estado: string; errores: string[] }>(
    `select estado, errores from public.lotes_activaciones_filas where lote_id = $1 order by orden`, [l.id]);
  assert.deepEqual(filas.map((f) => f.estado), ["error", "error", "error", "valida"]);
  assert.match(filas[0].errores[0], /Celular: es obligatorio/);
  assert.match(filas[1].errores[0], /Celular: parece un número inventado/);
  assert.match(filas[2].errores[0], /Celular: está en la lista de números bloqueados/);
  // En clientes previos el celular es opcional
  const previos = await lote("cliente_previo", [{ buyer_email: `cel5-${n}@correo-prueba.co`, fecha: null }]);
  assert.equal(previos.estado, "validado");
});

test("la base rechaza correo y celular inválidos aunque se salten la app (y hasta desde el SQL Editor)", async () => {
  const casos: [Datos, RegExp][] = [
    [{ buyer_email: `ana${n}@gmial.com` }, /¿quisiste decir ana\d+@gmail\.com\?/],
    [{ buyer_email: `ana${n}@hotmail.co` }, /mal escrito/],
    [{ buyer_email: "test@gmail.com" }, /correo de prueba/],
    [{ buyer_email: `ana${n}@example.com` }, /correo de prueba/],
    [{ buyer_email: "correo@correo.com" }, /correo de prueba/],
    [{ buyer_email: `ana${n}@yopmail.com` }, /correos temporales/],
    [{ buyer_email: `ana ${n}@gmail.com` }, /espacios|no es un correo válido/],
    [{ buyer_email: `ana${n}@correo-prueba.co`, celular: "3000000000" }, /inventado/],
    [{ buyer_email: `ana${n}@correo-prueba.co`, celular: "6012345678" }, /no es un celular válido/],
    [{ buyer_email: `ana${n}@correo-prueba.co`, celular: null }, /Celular: es obligatorio/],
    [{ tipo: "cliente_previo", buyer_email: `ana${n}@correo-prueba.co`, celular: "abc" }, /no es un celular válido/],
  ];
  for (const [d, error] of casos) {
    await assert.rejects(crearActivacion({ fecha: hace(1), ...d }), error, JSON.stringify(d));
    const v = await previsualizar({ fecha: hace(1), ...d });
    assert.match(String(v.mensaje), error, `vista previa: ${JSON.stringify(d)}`);
  }
  await assert.rejects(
    b.sql(`insert into public.activaciones (tipo, nombre, buyer_email, celular, plan_id, origen)
           values ('cliente_previo', 'Directo', 'ana@gmial.com', null, 'experto', 'manual')`),
    /mal escrito/,
  );
  // Un cliente previo sin celular sí se acepta
  const ok = await crearActivacion({ tipo: "cliente_previo", buyer_email: `previo-sin-cel${n}@correo-prueba.co`, fecha: null, celular: null });
  assert.ok(ok.id);
});

test("bitácora: intento rechazado de la carga manual (solo super_admin, con el dato tapado)", async () => {
  const detalle = { origen: "manual", tipo: "activacion_nueva", campos: { correo: { motivo: "mal_escrito", valor: "a•••@gmial.com" } } };
  await comoAdmin(`select public.registrar_intento_rechazado($1::jsonb, $2::jsonb)`, [JSON.stringify(detalle), CTX]);
  const [e] = await b.sql<{ despues: unknown; usuario_id: string; navegador: string }>(
    `select despues, usuario_id, navegador from public.bitacora_activaciones where accion = 'intento_rechazado' and lote_id is null order by id desc limit 1`);
  assert.deepEqual(e.despues, detalle);
  assert.equal(e.usuario_id, admin.uid);
  assert.equal(e.navegador, "pruebas");
  await assert.rejects(
    b.como({ rol: "authenticated", uid: ref.id, email: ref.correo }, `select public.registrar_intento_rechazado('{}'::jsonb, '{}'::jsonb)`),
    /super_admin|permission denied/,
  );
});

test("lote con más de 20 bonos: exige la aprobación de un SEGUNDO super_admin", async () => {
  const filas: Datos[] = [];
  for (let i = 0; i < 21; i++) {
    const correo = `aprob${i}-${n}@correo-prueba.co`;
    await referidoHace(3, correo);
    filas.push({ buyer_email: correo, fecha: hace(1) });
  }
  const l = await lote("activacion_nueva", filas);
  assert.equal(l.estado, "pendiente_aprobacion");
  assert.equal(l.requiere_aprobacion, true);
  await assert.rejects(comoAdmin(`select public.confirmar_lote($1, $2::jsonb)`, [l.id, CTX]), /segundo super_admin/);
  await assert.rejects(comoAdmin(`select public.aprobar_lote($1, $2::jsonb)`, [l.id, CTX]), /OTRO super_admin/);
  await comoAdmin(`select public.aprobar_lote($1, $2::jsonb)`, [l.id, CTX], admin2);
  const r = await procesar(l.id as string);
  assert.equal(r.estado, "completo");
  assert.equal(r.guardadas, 21);
});

test("revertir un lote: todo vuelve a como estaba; no se puede si un bono ya se pagó", async () => {
  const c1 = `rev1-${n}@correo-prueba.co`;
  const id1 = await referidoHace(3, c1);
  const l = await lote("activacion_nueva", [{ buyer_email: c1, fecha: hace(1) }]);
  await procesar(l.id as string);
  assert.equal((await leerReferido(b, id1)).estado_bono, "en_verificacion");
  await assert.rejects(comoAdmin(`select public.revertir_lote($1, 'corta', $2::jsonb)`, [l.id, CTX]), /justificación/);
  await comoAdmin(`select public.revertir_lote($1, 'Se subió el archivo equivocado', $2::jsonb)`, [l.id, CTX]);
  assert.equal((await leerReferido(b, id1)).estado_bono, "estimado");
  const [{ estado }] = await b.sql<{ estado: string }>(`select estado from public.lotes_activaciones where id = $1`, [l.id]);
  assert.equal(estado, "revertido");

  // Con un bono pagado: no se puede revertir
  const c2 = `rev2-${n}@correo-prueba.co`;
  const id2 = await referidoHace(20, c2);
  const l2 = await lote("activacion_nueva", [{ buyer_email: c2, fecha: hace(15) }]);
  await procesar(l2.id as string);
  await comoAdmin(`select public.registrar_pago($1, $2, current_date, 80000, null, $3)`, [ref.id, [id2], `${ref.id}/s.pdf`]);
  await assert.rejects(
    comoAdmin(`select public.revertir_lote($1, 'Se subió el archivo equivocado', $2::jsonb)`, [l2.id, CTX]),
    /ya se pagaron/,
  );
});

// ---------------------------------------------------------------------
// Bitácora y permisos
// ---------------------------------------------------------------------
test("bitácora: registra IP, navegador, usuario y justificación", async () => {
  const a = await crearActivacion({ buyer_email: `bita${n}@correo-prueba.co`, fecha: hace(1) });
  await editar(a.id as string, { plan_id: "control" }, "El cliente compró el plan Control");
  const filas = await b.sql<Record<string, unknown>>(
    `select * from public.bitacora_activaciones where activacion_id = $1 order by id`, [a.id]);
  assert.deepEqual(filas.map((f) => f.accion), ["creacion_manual", "edicion"]);
  assert.equal(filas[1].ip, "203.0.113.7");
  assert.equal(filas[1].navegador, "pruebas");
  assert.equal(filas[1].usuario_id, admin.uid);
  assert.equal(filas[1].justificacion, "El cliente compró el plan Control");
  assert.equal((filas[1].antes as { plan_id: string }).plan_id, "experto");
  assert.equal((filas[1].despues as { plan_id: string }).plan_id, "control");
});

test("bitácora: los cambios AUTOMÁTICOS de las reglas también quedan (en verificación → por pagar)", async () => {
  const correo = `auto-cambio${n}@correo-prueba.co`;
  const id = await referidoHace(12, correo);
  const a = await crearActivacion({ buyer_email: correo, fecha: hace(9) });
  assert.equal(a.resultado, "en_verificacion");
  await retroceder(b, id, 2); // pasan 2 días: ya cumplió los 10 de permanencia
  await b.como({ rol: "service_role" }, `select public.revisar_vencimientos()`);
  assert.equal((await leerReferido(b, id)).estado_bono, "por_pagar");
  const [e] = await b.sql<Record<string, unknown>>(
    `select * from public.bitacora_activaciones where referido_id = $1 and accion = 'cambio_automatico'`, [id]);
  assert.equal(e.activacion_id, a.id);
  assert.equal((e.antes as { estado_bono: string }).estado_bono, "en_verificacion");
  assert.equal((e.despues as { estado_bono: string }).estado_bono, "por_pagar");
  assert.equal(e.usuario_id, null, "lo hizo el sistema");
});

test("intentar editar o borrar la bitácora falla (super_admin, servidor y hasta el dueño de la base)", async () => {
  await crearActivacion({ buyer_email: `nobita${n}@correo-prueba.co`, fecha: hace(1) });
  await assert.rejects(comoAdmin(`update public.bitacora_activaciones set justificacion = 'x'`), /permission denied|denegado/);
  await assert.rejects(comoAdmin(`delete from public.bitacora_activaciones`), /permission denied|denegado/);
  await assert.rejects(b.como({ rol: "service_role" }, `update public.bitacora_activaciones set accion = 'x'`), /permission denied|denegado/);
  await assert.rejects(b.como({ rol: "service_role" }, `delete from public.bitacora_activaciones`), /permission denied|denegado/);
  await assert.rejects(b.como({ rol: "service_role" }, `truncate public.bitacora_activaciones`), /permission denied|denegado/);
  await assert.rejects(b.como({ rol: "service_role" }, `insert into public.bitacora_activaciones (accion) values ('falsa')`), /permission denied|denegado/);
  // Incluso el dueño de la base (SQL Editor) choca con el disparador
  await assert.rejects(b.sql(`update public.bitacora_activaciones set accion = 'x'`), /BITACORA_SOLO_INSERCION/);
  await assert.rejects(b.sql(`delete from public.bitacora_activaciones`), /BITACORA_SOLO_INSERCION/);
  await assert.rejects(b.sql(`truncate public.bitacora_activaciones`), /BITACORA_SOLO_INSERCION/);
});

test("un referente (sin ser super_admin) no ve ni carga activaciones", async () => {
  const quien = { rol: "authenticated" as const, uid: ref.id, email: ref.correo };
  await crearActivacion({ buyer_email: `secreto${n}@correo-prueba.co`, fecha: hace(1) });
  assert.equal((await b.como(quien, `select * from public.activaciones`)).length, 0);
  assert.equal((await b.como(quien, `select * from public.bitacora_activaciones`)).length, 0);
  assert.equal((await b.como(quien, `select * from public.lotes_activaciones`)).length, 0);
  await assert.rejects(b.como(quien, `select public.crear_activacion($1::jsonb, '{}'::jsonb)`, [datos({ buyer_email: "x@y.co", fecha: hace(1) })]), /super_admin/);
  await assert.rejects(b.como(quien, `insert into public.activaciones (tipo, nombre, buyer_email, plan_id, origen) values ('cliente_previo', 'X', 'x@y.co', 'experto', 'manual')`), /permission denied|denegado/);
  await assert.rejects(b.como({ rol: "anon" }, `select * from public.activaciones`), /permission denied|denegado/);
});
