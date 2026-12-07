/**
 * npm test — GESTIÓN COMERCIAL en la base de datos (supabase/schema.sql),
 * en una base de PRUEBA en memoria (no toca Supabase).
 *   • Etapas en orden: solo las transiciones permitidas (validadas en el servidor).
 *   • «Activado» solo desde el módulo de activaciones; después, solo la
 *     capacitación (opcional); las fichas finales quedan en solo consulta.
 *   • No efectivos (desde antes de «Activado») con sus datos obligatorios y
 *     «Reactivar» a la etapa en que estaba; «No contactar» bloquea WhatsApp
 *     y citas y solo el super_admin lo reactiva.
 *   • Solo WhatsApp: «¿Qué pasó?», paso automático a «contactado» e
 *     intentos en días distintos (sugiere «No contesta»).
 *   • Plazos por etapa (configurables) y alertas; vencer no cambia nada.
 *   • Asignación automática al comercial por defecto; solo el super_admin
 *     cambia el responsable, con motivo.
 *   • Resumen diario y métricas del embudo.
 *   • La etapa comercial no toca el bono.
 *   • Permisos: super_admin todo; el rol comercial solo lo suyo y sin bonos
 *     ni «ya era cliente»; un referente no ve ni hace nada.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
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
let n = 0;
let admin: { uid: string; email: string };
let admin2: { uid: string; email: string };
let ref: { id: string; codigo: string };

const CTX = JSON.stringify({ ip: "203.0.113.7", navegador: "pruebas" });
const HORA = 3_600_000;

async function crearSuperAdmin(correo: string) {
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [correo]);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [u.id]);
  return { uid: u.id, email: correo };
}

type Quien = { uid: string; email: string };

const como = <T = Record<string, unknown>>(quien: Quien, consulta: string, params?: unknown[]) =>
  b.como<T>({ rol: "authenticated", uid: quien.uid, email: quien.email }, consulta, params);

const comoAdmin = <T = Record<string, unknown>>(consulta: string, params?: unknown[], quien = admin) =>
  como<T>(quien, consulta, params);

const comoReferente = <T = Record<string, unknown>>(consulta: string, params?: unknown[]) =>
  b.como<T>({ rol: "authenticated", uid: ref.id, email: "ref@empresa-prueba.co" }, consulta, params);

/** "AAAA-MM-DD" de hace `dias` días (Colombia). */
function hace(dias: number) {
  return new Date(Date.now() - dias * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });
}

async function ficha(id: string) {
  const [c] = await b.sql<Record<string, unknown>>(`select * from public.comercial_referidos where referido_id = $1`, [id]);
  return c;
}

async function venceEn(id: string) {
  const [r] = await b.sql<{ v: string | null }>(
    `select public.comercial_vence_en(c) as v from public.comercial_referidos c where c.referido_id = $1`, [id]);
  return r.v ? new Date(r.v).getTime() : null;
}

async function historial(id: string) {
  return b.sql<{ accion: string; usuario_correo: string | null; detalle: Record<string, unknown> }>(
    `select accion, usuario_correo, detalle from public.comercial_historial where referido_id = $1 order by orden`, [id]);
}

const etapa = (id: string, e: string, motivo: string | null = null, detalle: string | null = null, nota: string | null = null,
  quien = admin) =>
  como(quien, `select public.comercial_cambiar_etapa($1, $2, $3, $4, $5)`, [id, e, motivo, detalle, nota]);

const whatsapp = (id: string, resultado: string, quien = admin, texto: string | null = null) =>
  como(quien, `select public.comercial_registrar_nota($1, 'whatsapp', $2, $3)`, [id, resultado, texto]);

/** Pasa a un estado no efectivo (con motivo y nota). */
const noEfectivo = (id: string, estado: string, motivo: string | null = null, notaNe: string | null = null, quien = admin) =>
  como(quien, `select public.comercial_pasar_no_efectivo($1, $2, $3, $4)`, [id, estado, motivo, notaNe]);

const reactivar = (id: string, notaR: string | null, quien = admin) =>
  como(quien, `select public.comercial_reactivar($1, $2)`, [id, notaR]);

/** Agenda la capacitación (por defecto mañana; `enHoras` negativo = ya empezó). */
const agendarCapacitacion = (id: string, quien = admin, enHoras = 24) =>
  como<{ c: string }>(quien,
    `select public.comercial_agendar_cita($1, 'capacitacion', now() + make_interval(mins => $2), 30, null,
                                          'https://meet.example.com/c', null, true) as c`,
    [id, Math.round(enHoras * 60)]);

/** Reglas comerciales (por defecto, las de fábrica). */
const reglasComercial = (porDefecto: string | null = null, horas = 72, dias = 5, horasPres = 24, diasAct = 15, intentos = 3,
  quien = admin) =>
  como<{ r: { asignados: number } }>(quien, `select public.actualizar_reglas_comercial($1, $2, $3, $4, $5, $6) as r`,
    [porDefecto, horas, dias, horasPres, diasAct, intentos]);

const nota = (id: string, texto: string, quien = admin) =>
  como(quien, `select public.comercial_registrar_nota($1, 'nota', 'otro', $2)`, [id, texto]);

/** Agenda la presentación (por defecto mañana; `enHoras` negativo = una cita que ya empezó). */
const agendar = (id: string, quien = admin, enHoras = 24) =>
  como<{ c: string }>(quien,
    `select public.comercial_agendar_cita($1, 'presentacion', now() + make_interval(mins => $2), 30, null,
                                          'https://meet.example.com/x', null, true) as c`,
    [id, Math.round(enHoras * 60)]);

/** Lleva un referido por el camino permitido hasta la etapa pedida. */
async function llevarA(id: string, hasta: "contactado" | "agendado" | "presentacion_hecha" | "en_activacion", quien = admin) {
  await whatsapp(id, "respondio", quien);
  if (hasta === "contactado") return;
  await agendar(id, quien, hasta === "agendado" ? 24 : -0.5);
  if (hasta === "agendado") return;
  await etapa(id, "presentacion_hecha", null, null, null, quien);
  if (hasta === "presentacion_hecha") return;
  await etapa(id, "en_activacion", null, null, null, quien);
}

async function activar(correo: string, extra: Record<string, unknown> = {}) {
  const [r] = await comoAdmin<{ r: Record<string, unknown> }>(`select public.crear_activacion($1::jsonb, $2::jsonb) as r`, [
    JSON.stringify({
      tipo: "activacion_nueva", nombre: "Cliente Prueba", plan_id: "experto", estado: "activo",
      celular: celularNuevo(), buyer_email: correo, fecha: hace(0), ...extra,
    }),
    CTX,
  ]);
  return r.r;
}

async function anular(activacionId: string) {
  await comoAdmin(`select public.editar_activacion($1, $2::jsonb, $3, $4::jsonb)`, [
    activacionId, JSON.stringify({ estado: "anulado" }), "Se cargó el cliente equivocado", CTX]);
}

/** Referido registrado hace 3 días (así una activación de hoy es válida). */
async function nuevoReferido(prefijo: string) {
  const correo = `${prefijo}${n}@correo-prueba.co`;
  const { id } = await crearReferido(b, ref.id, { correo });
  await retroceder(b, id, 3);
  return { id, correo };
}

async function crearComercial(correo: string, veTodos = false) {
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [correo]);
  const [r] = await comoAdmin<{ r: { resultado: string } }>(`select public.asignar_comercial($1, $2) as r`, [correo, veTodos]);
  assert.equal(r.r.resultado, "ok");
  return { uid: u.id, email: correo };
}

/** El super_admin cambia el responsable (con motivo). */
const asignar = (id: string, responsable: string | null) =>
  comoAdmin(`select public.comercial_cambiar_responsable($1, $2, 'Reparto de la semana')`, [id, responsable]);

before(async () => {
  b = await crearBasePrueba();
  admin = await crearSuperAdmin("admin1@empresa-prueba.co");
  admin2 = await crearSuperAdmin("admin2@empresa-prueba.co");
});
after(() => b.cerrar());

beforeEach(async () => {
  n++;
  ref = await crearReferente(b, { correo: `referente${n}@empresa-prueba.co`, cuenta_dropi: `tiendaref${n}` });
});

// ---------------------------------------------------------------------
// Etapas: solo en orden
// ---------------------------------------------------------------------
test("todo referido nuevo entra en «nuevo»; sin comercial por defecto activo queda sin asignar", async () => {
  const { id } = await nuevoReferido("entra");
  const c = await ficha(id);
  assert.equal(c.etapa, "nuevo");
  assert.equal(c.intentos_sin_respuesta, 0);
  assert.equal(c.responsable_id, null, "consultor@ no tiene el rol comercial en esta base");
  assert.ok(Date.now() - new Date(c.plazo_desde as string).getTime() < 60_000);
});

test("flujo completo: WhatsApp → contactado → agendado → presentación hecha → en activación, con historial", async () => {
  const { id } = await nuevoReferido("flujo");
  await whatsapp(id, "no_respondio");
  assert.equal((await ficha(id)).etapa, "nuevo", "no respondió: sigue en nuevo");
  await whatsapp(id, "respondio", admin, "Hola Ana…");
  let c = await ficha(id);
  assert.equal(c.etapa, "contactado", "respondió por primera vez → contactado");
  assert.ok(c.ultimo_contacto_en);
  await whatsapp(id, "interesado");
  assert.equal((await ficha(id)).etapa, "contactado");

  const [{ c: cita }] = await agendar(id, admin, 2);
  assert.equal((await ficha(id)).etapa, "agendado");
  await assert.rejects(etapa(id, "presentacion_hecha"), /después de la hora de la cita/);
  // La cita ya pasó
  await b.sql(`update public.comercial_citas set inicio = now() - interval '1 hour' where id = $1`, [cita]);
  await etapa(id, "presentacion_hecha");
  const [ci] = await b.sql<{ estado: string }>(`select estado from public.comercial_citas where id = $1`, [cita]);
  assert.equal(ci.estado, "realizada");
  await etapa(id, "en_activacion");
  c = await ficha(id);
  assert.equal(c.etapa, "en_activacion");

  const h = await historial(id);
  assert.deepEqual(h.map((x) => x.accion), [
    "Nota", "Nota", "Cambio de etapa", "Nota", "Cita agendada", "Cambio de etapa", "Cambio de etapa", "Cita actualizada",
    "Cambio de etapa"]);
  assert.equal(h[1].usuario_correo, admin.email);
  assert.deepEqual(h[2].detalle, { antes: "nuevo", despues: "contactado", nota: "Respondió por WhatsApp" });
});

test("transiciones no permitidas: el servidor las rechaza", async () => {
  const { id } = await nuevoReferido("saltos");
  await assert.rejects(etapa(id, "agendado"), /al agendar la cita/);
  await assert.rejects(etapa(id, "presentacion_hecha"), /no está permitido/);
  await assert.rejects(etapa(id, "en_activacion"), /no está permitido/);
  await assert.rejects(etapa(id, "activado"), /La activación la confirma el super_admin en Activaciones/);
  await assert.rejects(etapa(id, "capacitado"), /no está permitido/);
  await assert.rejects(etapa(id, "capacitacion_agendada"), /al agendar la capacitación/);
  await assert.rejects(etapa(id, "no_requiere_capacitacion"), /no está permitido/);
  await assert.rejects(etapa(id, "no_contesta"), /Pasar a no efectivo/);
  await assert.rejects(etapa(id, "perdido"), /Etapa no válida/);
  await assert.rejects(etapa(id, "nuevo"), /ya está en esa etapa/);
  await assert.rejects(etapa(id, "inventada"), /Etapa no válida/);
  await assert.rejects(agendar(id), /Primero escríbele por WhatsApp/);
  await llevarA(id, "contactado");
  await assert.rejects(etapa(id, "presentacion_hecha"), /no está permitido/);
  await assert.rejects(etapa(id, "nuevo"), /no está permitido/);
  await agendar(id);
  await assert.rejects(agendar(id), /Ya tiene una cita agendada/);
  await assert.rejects(etapa(id, "en_activacion"), /no está permitido/);
  assert.equal((await ficha(id)).etapa, "agendado");
});

test("no efectivos: desde antes de «Activado», con sus datos; cancela las citas; sin plazo ni WhatsApp", async () => {
  const com = await crearComercial(`noef${n}@empresa-prueba.co`);
  const { id } = await nuevoReferido("noef");
  await asignar(id, com.uid);
  await llevarA(id, "agendado", com);
  await assert.rejects(noEfectivo(id, "perdido", null, null, com), /no efectivo no válido/);
  await assert.rejects(noEfectivo(id, "ya_cliente", null, null, com), /no efectivo no válido/);
  await assert.rejects(noEfectivo(id, "no_interesado", null, null, com), /motivo/);
  await assert.rejects(noEfectivo(id, "no_interesado", "cualquiera", null, com), /motivo/);
  await assert.rejects(noEfectivo(id, "no_interesado", "otro", "  ", com), /otro motivo/);
  await assert.rejects(noEfectivo(id, "datos_invalidos", null, null, com), /nota/);
  await assert.rejects(noEfectivo(id, "no_asistio", null, "", com), /nota/);
  await assert.rejects(noEfectivo(id, "no_se_activo", null, "No pagó", com), /«En activación»/);
  await noEfectivo(id, "no_interesado", "no_vende_dropi", "Vende solo en su tienda", com);
  const c = await ficha(id);
  assert.deepEqual([c.etapa, c.etapa_previa, c.no_efectivo_motivo, c.no_efectivo_nota],
    ["no_interesado", "agendado", "no_vende_dropi", "Vende solo en su tienda"]);
  const citas = await b.sql<{ estado: string }>(`select estado from public.comercial_citas where referido_id = $1`, [id]);
  assert.deepEqual(citas.map((x) => x.estado), ["cancelada"]);
  assert.equal(await venceEn(id), null, "no efectivo: sin plazo");
  assert.deepEqual((await historial(id)).at(-1)!.detalle, {
    antes: "agendado", despues: "no_interesado", motivo_no_efectivo: "no_vende_dropi", nota: "Vende solo en su tienda",
    citas_cerradas: 1 });
  await assert.rejects(whatsapp(id, "respondio", com), /primero «Reactivar»/);
  await assert.rejects(agendar(id, com), /primero «Reactivar»/);
  await assert.rejects(etapa(id, "contactado", null, null, null, com), /usa «Reactivar»/);
  await assert.rejects(noEfectivo(id, "no_contesta", null, null, com), /Ya está en un estado no efectivo/);
  // Una nota interna sí se puede
  await nota(id, "Dijo que lo pensará", com);

  // Desde «En activación»: «No se activó» con su motivo
  const otro = await nuevoReferido("noactivo");
  await llevarA(otro.id, "en_activacion");
  await noEfectivo(otro.id, "no_se_activo", null, "No consiguió el dinero");
  assert.equal((await ficha(otro.id)).etapa_previa, "en_activacion");
  // «No asistió»: la presentación que ya pasó queda «no asistió»
  const falto = await nuevoReferido("falto");
  await llevarA(falto.id, "contactado");
  await assert.rejects(noEfectivo(falto.id, "no_asistio", null, "No llegó"), /tuvo una cita/);
  await agendar(falto.id, admin, -0.5);
  await noEfectivo(falto.id, "no_asistio", null, "No se conectó y no contesta");
  const [cf] = await b.sql<{ estado: string }>(`select estado from public.comercial_citas where referido_id = $1`, [falto.id]);
  assert.equal(cf.estado, "no_asistio");
});

test("Reactivar: nota obligatoria, vuelve a su etapa (Agendado → Contactado), reinicia plazo e intentos", async () => {
  const com = await crearComercial(`react${n}@empresa-prueba.co`);
  const { id } = await nuevoReferido("react");
  await asignar(id, com.uid);
  await llevarA(id, "agendado", com);
  await noEfectivo(id, "datos_invalidos", null, "El celular no existe", com);
  await assert.rejects(reactivar(id, "  ", com), /mínimo 5/);
  await reactivar(id, "Nos escribió desde otro número", com);
  let c = await ficha(id);
  assert.deepEqual([c.etapa, c.etapa_previa, c.no_efectivo_nota], ["contactado", null, null],
    "estaba agendado, pero su cita se canceló: vuelve a contactado");
  assert.ok((await venceEn(id))! > Date.now() + 4 * 86_400_000, "el plazo corre desde que se reactivó");
  const h = (await historial(id)).at(-1)!;
  assert.equal(h.accion, "Reactivado");
  assert.equal(h.detalle.nota_anterior, "El celular no existe");
  await assert.rejects(reactivar(id, "Otra vez", com), /no efectivo/);

  // «No contactar»: bloquea WhatsApp y citas; solo el super_admin lo reactiva
  await noEfectivo(id, "no_contactar", null, null, com);
  c = await ficha(id);
  assert.equal(c.etapa, "no_contactar");
  await assert.rejects(whatsapp(id, "respondio"), /no ser contactado/);
  await assert.rejects(agendar(id), /no ser contactado/);
  await assert.rejects(reactivar(id, "Ya quiere que le escribamos", com), /Solo el super_admin/);
  await reactivar(id, "Volvió a autorizar el contacto");
  assert.equal((await ficha(id)).etapa, "contactado");
});

// ---------------------------------------------------------------------
// «Activado»: automático, y ahí termina la gestión
// ---------------------------------------------------------------------
test("al registrar su activación pasa SOLO a «activado»; al anularla vuelve a la etapa anterior", async () => {
  const { id, correo } = await nuevoReferido("auto");
  await llevarA(id, "agendado");
  const a = await activar(correo);
  assert.equal(a.referido_id, id);

  let c = await ficha(id);
  assert.equal(c.etapa, "activado");
  assert.equal(c.etapa_antes_activacion, "agendado");
  let h = await historial(id);
  assert.equal(h.at(-1)!.accion, "Etapa automática: activado");
  assert.equal(h.at(-1)!.detalle.automatico, true);
  // La lista trae cuándo quedó activado (resumen «activados este mes»)
  const enLista = async () =>
    (await comoAdmin<{ referido_id: string; activado_en: string | null }>(
      `select referido_id, activado_en from public.comercial_lista()`)).find((x) => x.referido_id === id)!;
  assert.ok((await enLista()).activado_en, "activado: tiene fecha de activación");

  await anular(a.id as string);
  assert.equal((await enLista()).activado_en, null, "anulada: sin fecha de activación");
  c = await ficha(id);
  assert.equal(c.etapa, "agendado");
  assert.equal(c.etapa_antes_activacion, null);
  h = await historial(id);
  assert.equal(h.at(-1)!.accion, "Etapa automática: activación revertida");
});

test("después de «Activado» solo la capacitación (opcional); las fichas finales quedan en solo consulta", async () => {
  const com = await crearComercial(`fin${n}@empresa-prueba.co`);
  const { id, correo } = await nuevoReferido("fin");
  await asignar(id, com.uid);
  await llevarA(id, "en_activacion", com);
  await activar(correo);
  assert.equal((await ficha(id)).etapa, "activado");
  assert.equal(await venceEn(id), null, "activado: sin plazo");

  await assert.rejects(noEfectivo(id, "no_contesta", null, null, com), /antes de «Activado»/);
  await assert.rejects(etapa(id, "en_activacion", null, null, null, com), /solo se gestiona la capacitación/);
  await assert.rejects(etapa(id, "capacitado", null, null, null, com), /solo se gestiona la capacitación/);
  await assert.rejects(agendar(id, com), /«Contactado»/);
  // Se le escribe para ofrecer la capacitación
  await whatsapp(id, "respondio", com);
  await nota(id, "Quiere capacitación el jueves", com);
  const [{ c: cita }] = await agendarCapacitacion(id, com, 2);
  assert.equal((await ficha(id)).etapa, "capacitacion_agendada");
  await assert.rejects(agendarCapacitacion(id, com), /Ya tiene una capacitación agendada/);
  await assert.rejects(etapa(id, "capacitado", null, null, null, com), /después de la hora/);
  // No se hizo: vuelve a «activado»
  await como(com, `select public.comercial_cambiar_cita($1, 'cancelada', 'Se le cruzó otra reunión')`, [cita]);
  assert.equal((await ficha(id)).etapa, "activado");
  await agendarCapacitacion(id, com, -0.5);
  await etapa(id, "capacitado", null, null, null, com);
  assert.equal((await ficha(id)).etapa, "capacitado");

  // Final: solo consulta para el comercial
  for (const [consulta, params] of [
    [`select public.comercial_registrar_nota($1, 'nota', 'otro', 'Algo')`, [id]],
    [`select public.comercial_registrar_nota($1, 'whatsapp', 'respondio', null)`, [id]],
    [`select public.comercial_agendar_cita($1, 'capacitacion', now() + interval '1 day', 30, null, null, null, true)`, [id]],
    [`select public.comercial_cambiar_etapa($1, 'no_requiere_capacitacion', null, null, null)`, [id]],
  ] as const) {
    await assert.rejects(como(com, consulta, [...params]), /gestión comercial terminó/, consulta);
  }
  await assert.rejects(reactivar(id, "Quiero reabrirlo", com), /no efectivo/);
  // El super_admin sí puede dejar una nota
  await nota(id, "Quedó capacitado con el plan Experto");
  const lista = await como<{ referido_id: string; etapa: string; plazo_vence_en: string | null }>(
    com, `select referido_id, etapa, plazo_vence_en from public.comercial_lista()`);
  assert.deepEqual(lista.map((x) => [x.referido_id, x.etapa, x.plazo_vence_en]), [[id, "capacitado", null]]);
});

test("«No requiere capacitación»: cierre exitoso desde «Activado», con nota opcional", async () => {
  const { id, correo } = await nuevoReferido("sincap");
  await llevarA(id, "en_activacion");
  await assert.rejects(etapa(id, "no_requiere_capacitacion"), /no está permitido/);
  await activar(correo);
  await etapa(id, "no_requiere_capacitacion", null, null, "Ya conoce la herramienta");
  const c = await ficha(id);
  assert.deepEqual([c.etapa, c.no_efectivo_nota], ["no_requiere_capacitacion", "Ya conoce la herramienta"]);
  await assert.rejects(agendarCapacitacion(id), /gestión comercial terminó/);
});

test("editar una activación (suelta y vuelve a asociar) no deja cambios de etapa de ida y vuelta", async () => {
  const { id, correo } = await nuevoReferido("editar");
  const a = await activar(correo);
  const antes = (await historial(id)).length;
  await comoAdmin(`select public.editar_activacion($1, $2::jsonb, $3, $4::jsonb)`, [
    a.id, JSON.stringify({ plan_id: "escala" }), "Se cargó el plan equivocado", CTX]);
  assert.equal((await ficha(id)).etapa, "activado");
  assert.equal((await historial(id)).length, antes);
});

test("un no efectivo que se activa pasa a «activado» (queda en el historial) y, si se revierte, vuelve con su motivo", async () => {
  const { id, correo } = await nuevoReferido("noefact");
  await llevarA(id, "contactado");
  await noEfectivo(id, "no_interesado", "precio");
  const a = await activar(correo);
  let c = await ficha(id);
  assert.deepEqual([c.etapa, c.etapa_antes_activacion], ["activado", "no_interesado"]);
  const h = (await historial(id)).at(-1)!;
  assert.equal(h.accion, "Etapa automática: activado");
  assert.equal(h.detalle.antes, "no_interesado");
  await anular(a.id as string);
  c = await ficha(id);
  assert.deepEqual([c.etapa, c.no_efectivo_motivo, c.etapa_previa], ["no_interesado", "precio", "contactado"]);
});

// ---------------------------------------------------------------------
// «Ya era cliente»
// ---------------------------------------------------------------------
test("un referido nuevo que ya era cliente previo entra directo en «ya_cliente» (no en «activado»)", async () => {
  const correo = `yacliente${n}@correo-prueba.co`;
  await activar(correo, { tipo: "cliente_previo", fecha: null });
  const { id } = await crearReferido(b, ref.id, { correo });
  assert.equal((await leerReferido(b, id)).estado_bono, "ya_cliente");
  assert.equal((await ficha(id)).etapa, "ya_cliente");
  assert.equal((await historial(id)).at(-1)!.accion, "Etapa automática: ya era cliente");
});

test("cliente previo cargado después: pasa a «ya_cliente» y, si se anula, vuelve a su etapa", async () => {
  const { id, correo } = await nuevoReferido("previo");
  await llevarA(id, "contactado");
  const a = await activar(correo, { tipo: "cliente_previo", fecha: null });
  let c = await ficha(id);
  assert.equal(c.etapa, "ya_cliente");
  assert.equal(c.etapa_antes_activacion, "contactado");
  await anular(a.id as string);
  c = await ficha(id);
  assert.equal(c.etapa, "contactado");
  assert.equal(c.etapa_antes_activacion, null);
});

test("activación nueva con fecha ANTERIOR al registro: ya era cliente → «ya_cliente»", async () => {
  const { id, correo } = await nuevoReferido("antes");
  await activar(correo, { fecha: hace(10) });
  assert.equal((await leerReferido(b, id)).estado_bono, "ya_cliente");
  assert.equal((await ficha(id)).etapa, "ya_cliente");
});

test("«ya_cliente»: fuera del embudo, sin cambios de etapa, sin WhatsApp ni citas; el comercial no lo ve", async () => {
  const com = await crearComercial(`fuera${n}@empresa-prueba.co`, true);
  const { id, correo } = await nuevoReferido("fuera");
  await asignar(id, com.uid);
  await activar(correo, { tipo: "cliente_previo", fecha: null });
  const c = await ficha(id);
  assert.equal(c.responsable_id, null, "sale de la lista del comercial");
  assert.equal((await historial(id)).at(-1)!.accion, "Responsable quitado");
  for (const e of ["contactado", "activado", "no_contesta"]) {
    await assert.rejects(etapa(id, e, "precio"), /fuera del embudo/, e);
  }
  await assert.rejects(noEfectivo(id, "no_contesta"), /fuera del embudo/);
  await assert.rejects(reactivar(id, "Quiero gestionarlo"), /no se reactiva/);
  await assert.rejects(whatsapp(id, "respondio"), /no le escribe/);
  await assert.rejects(agendar(id), /no le agenda citas/);
  await assert.rejects(asignar(id, com.uid), /no se asigna al equipo comercial/);
  // Si ÉL escribe, se deja una nota interna
  await nota(id, "Preguntó por su cuenta");
  assert.equal((await ficha(id)).etapa, "ya_cliente");
  // El comercial no lo ve, ni con «ve todos»
  const lista = await como<{ referido_id: string }>(com, `select referido_id from public.comercial_lista()`);
  assert.ok(!lista.some((x) => x.referido_id === id));
  const [{ f }] = await como<{ f: unknown }>(com, `select public.comercial_ficha($1) as f`, [id]);
  assert.equal(f, null);
  assert.deepEqual(await como(com, `select * from public.comercial_referidos where referido_id = $1`, [id]), []);
});

test("«ya_cliente» no se pone a mano", async () => {
  const { id } = await nuevoReferido("amano");
  await assert.rejects(etapa(id, "ya_cliente"), /solo cuando el módulo de Activaciones/);
});

test("la etapa comercial no cambia nada del referido ni de su bono", async () => {
  const { id, correo } = await nuevoReferido("bono");
  const antes0 = await leerReferido(b, id);
  await llevarA(id, "en_activacion");
  await noEfectivo(id, "no_se_activo", null, "No pagó a tiempo");
  await reactivar(id, "Volvió a intentarlo");
  await noEfectivo(id, "no_contactar", null, "Lo pidió por WhatsApp");
  assert.deepEqual(await leerReferido(b, id), antes0);
  await reactivar(id, "Volvió a autorizar");
  await activar(correo);
  const antes = await leerReferido(b, id);
  await nota(id, "Todo bien");
  await agendarCapacitacion(id, admin, -0.5);
  await etapa(id, "capacitado");
  assert.deepEqual(await leerReferido(b, id), antes);
});

// ---------------------------------------------------------------------
// Solo WhatsApp: notas y citas
// ---------------------------------------------------------------------
test("notas: ya no se registran llamadas; WhatsApp con «¿Qué pasó?»; la nota interna lleva texto", async () => {
  const { id } = await nuevoReferido("nota");
  await assert.rejects(comoAdmin(`select public.comercial_registrar_nota($1, 'llamada', 'contesto', null)`, [id]), /llamadas/);
  await assert.rejects(comoAdmin(`select public.comercial_registrar_nota($1, 'fax', 'otro', null)`, [id]), /Tipo/);
  await assert.rejects(comoAdmin(`select public.comercial_registrar_nota($1, 'reunion', 'otro', 'x')`, [id]), /Tipo/);
  await assert.rejects(whatsapp(id, "contesto"), /Resultado/);
  await assert.rejects(whatsapp(id, "otro"), /Resultado/);
  await assert.rejects(comoAdmin(`select public.comercial_registrar_nota($1, 'nota', 'respondio', 'x')`, [id]), /Resultado/);
  await assert.rejects(nota(id, "   "), /Escribe la nota/);
  await nota(id, "Le escribí al correo también");
  assert.equal((await ficha(id)).ultimo_contacto_en, null, "una nota interna no es un contacto");
  await whatsapp(id, "no_interesado", admin, "  ");
  const [n1] = await b.sql<{ texto: string | null; creado_por_correo: string }>(
    `select texto, creado_por_correo from public.comercial_notas where referido_id = $1 and tipo = 'whatsapp'`, [id]);
  assert.equal(n1.texto, null);
  assert.equal(n1.creado_por_correo, admin.email);
  assert.ok((await ficha(id)).ultimo_contacto_en);
  assert.equal((await ficha(id)).etapa, "contactado", "«no interesado» es una respuesta: pasa a contactado (el motivo se marca aparte)");
});

test("citas: presentación en «contactado» y con https; si no se hizo, vuelve a «contactado» para agendar otra", async () => {
  const { id } = await nuevoReferido("cita");
  await llevarA(id, "contactado");
  await assert.rejects(comoAdmin(
    `select public.comercial_agendar_cita($1, 'capacitacion', now() + interval '1 day', 60, null, null, null, true)`,
    [id]), /La capacitación se agenda cuando el referido está «Activado»/);
  await assert.rejects(comoAdmin(
    `select public.comercial_agendar_cita($1, 'llamada', now() + interval '1 day', 60, null, null, null, true)`,
    [id]), /Tipo de cita no válido/);
  await assert.rejects(comoAdmin(
    `select public.comercial_agendar_cita($1, 'presentacion', now() + interval '1 day', 30, null, 'http://inseguro.co', null, true)`,
    [id]), /https/);
  await assert.rejects(agendar(id, admin, -3), /ya pasó/);
  const [{ c: cita }] = await agendar(id);
  const [ci] = await b.sql<{ responsable_id: string }>(`select responsable_id from public.comercial_citas where id = $1`, [cita]);
  assert.equal(ci.responsable_id, admin.uid, "sin responsable: quien agenda");
  await assert.rejects(comoAdmin(`select public.comercial_cambiar_cita($1, 'realizada', null)`, [cita]), /siguiente paso/);
  await comoAdmin(`select public.comercial_cambiar_cita($1, 'no_asistio', 'No se conectó')`, [cita]);
  assert.equal((await ficha(id)).etapa, "contactado");
  await assert.rejects(comoAdmin(`select public.comercial_cambiar_cita($1, 'cancelada', null)`, [cita]), /ya no está agendada/);
  await agendar(id);
  assert.equal((await ficha(id)).etapa, "agendado");
});

// ---------------------------------------------------------------------
// Intentos de WhatsApp: el sistema SUGIERE «No contesta»
// ---------------------------------------------------------------------
test("intentos: cada «no respondió» en un día distinto cuenta; con 3 sugiere «No contesta»; responder los reinicia", async () => {
  const { id } = await nuevoReferido("intentos");
  const sugerencia = async () => {
    const [f] = await comoAdmin<{ intentos_sin_respuesta: number; sugerir_no_contesta: boolean }>(
      `select intentos_sin_respuesta, sugerir_no_contesta from public.comercial_lista() where referido_id = $1`, [id]);
    return [f.intentos_sin_respuesta, f.sugerir_no_contesta];
  };
  const ayer = () => b.sql(`update public.comercial_referidos set intento_ultimo_dia = intento_ultimo_dia - 1
                             where referido_id = $1`, [id]);
  await whatsapp(id, "no_respondio");
  await whatsapp(id, "no_respondio");
  assert.deepEqual(await sugerencia(), [1, false], "el mismo día cuenta una vez");
  await ayer();
  await whatsapp(id, "no_respondio");
  await ayer();
  await whatsapp(id, "no_respondio");
  assert.deepEqual(await sugerencia(), [3, true]);
  assert.equal((await ficha(id)).etapa, "nuevo", "solo sugiere: no cambia la etapa");
  assert.equal((await historial(id)).at(-1)!.detalle.intento, 3);
  const [{ f }] = await comoAdmin<{ f: { ficha: { sugerir_no_contesta: boolean; intentos_limite: number } } }>(
    `select public.comercial_ficha($1) as f`, [id]);
  assert.deepEqual([f.ficha.sugerir_no_contesta, f.ficha.intentos_limite], [true, 3]);
  // Configurable
  await reglasComercial(null, 72, 5, 24, 15, 4);
  assert.deepEqual(await sugerencia(), [3, false]);
  await reglasComercial();
  // Respondió: se reinician
  await whatsapp(id, "respondio");
  assert.deepEqual(await sugerencia(), [0, false]);
  assert.equal((await ficha(id)).etapa, "contactado");
  // El comercial confirma «No contesta»; al reactivarlo los intentos empiezan de cero
  await ayer();
  for (let i = 0; i < 3; i++) {
    await whatsapp(id, "no_respondio");
    await ayer();
  }
  await noEfectivo(id, "no_contesta");
  assert.deepEqual([(await ficha(id)).etapa, (await ficha(id)).etapa_previa], ["no_contesta", "contactado"]);
  assert.deepEqual(await sugerencia(), [3, false], "ya no se sugiere: ya está en «No contesta»");
  await reactivar(id, "Respondió una semana después");
  assert.deepEqual(await sugerencia(), [0, false]);
  assert.equal((await ficha(id)).etapa, "contactado");
});

// ---------------------------------------------------------------------
// Plazos
// ---------------------------------------------------------------------
test("plazos: 72 h para contactar, 5 días para agendar, 24 h después de la cita; configurables; vencer no cambia nada", async () => {
  const { id } = await nuevoReferido("plazos");
  const t0 = new Date((await ficha(id)).plazo_desde as string).getTime();
  assert.equal(await venceEn(id), t0 + 72 * HORA);

  await whatsapp(id, "respondio");
  const t1 = new Date((await ficha(id)).plazo_desde as string).getTime();
  assert.equal(await venceEn(id), t1 + 5 * 24 * HORA);

  const [{ c: cita }] = await agendar(id, admin, 48);
  const [ci] = await b.sql<{ inicio: string }>(`select inicio from public.comercial_citas where id = $1`, [cita]);
  assert.equal(await venceEn(id), new Date(ci.inicio).getTime() + 24 * HORA);

  // Configurables (solo el super_admin)
  await reglasComercial(null, 48, 3, 12);
  assert.equal(await venceEn(id), new Date(ci.inicio).getTime() + 12 * HORA);
  await assert.rejects(reglasComercial(null, 0, 3, 12), /entre 1 y 720/);
  await assert.rejects(reglasComercial(null, 48, 3, 12, 0), /entre 1 y 90/);
  await assert.rejects(reglasComercial(null, 48, 3, 12, 15, 11), /entre 1 y 10/);
  await assert.rejects(reglasComercial("no-es-correo", 48, 3, 12), /correo válido/);
  await assert.rejects(reglasComercial("nadie@empresa-prueba.co", 48, 3, 12), /no es del equipo comercial/);
  await assert.rejects(comoReferente(`select public.actualizar_reglas_comercial(null, 48, 3, 12, 15, 3)`), /super_admin/);
  // No recalcula bonos (el historial del referido no cambia)
  const [{ n: hist }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.referidos_historial`);
  await reglasComercial();
  const [{ n: hist2 }] = await b.sql<{ n: number }>(`select count(*)::int as n from public.referidos_historial`);
  assert.equal(hist2, hist);
  const [h] = await b.sql<{ cambios: Record<string, unknown> }>(
    `select cambios from public.reglas_historial order by created_at desc limit 1`);
  assert.ok("comercial_horas_contactar" in h.cambios, "queda en el historial de reglas");

  // Vencido: solo alerta
  await b.sql(`update public.comercial_citas set inicio = now() - interval '3 days' where id = $1`, [cita]);
  assert.ok((await venceEn(id))! < Date.now());
  const lista = await comoAdmin<{ referido_id: string; plazo_vence_en: string; etapa: string; responsable_id: string | null }>(
    `select * from public.comercial_lista()`);
  const fila = lista.find((x) => x.referido_id === id)!;
  assert.ok(new Date(fila.plazo_vence_en).getTime() < Date.now());
  assert.equal(fila.etapa, "agendado", "vencer no cambia la etapa");
  // Presentación hecha no tiene plazo; En activación: 15 días (configurable)
  await etapa(id, "presentacion_hecha");
  assert.equal(await venceEn(id), null);
  await etapa(id, "en_activacion");
  const t2 = new Date((await ficha(id)).plazo_desde as string).getTime();
  assert.equal(await venceEn(id), t2 + 15 * 24 * HORA);
  await reglasComercial(null, 72, 5, 24, 20);
  assert.equal(await venceEn(id), t2 + 20 * 24 * HORA);
  await reglasComercial();
  assert.equal((await ficha(id)).etapa, "en_activacion", "vencer no cambia la etapa ni pasa a «No se activó»");
});

// ---------------------------------------------------------------------
// Asignación
// ---------------------------------------------------------------------
test("asignación automática al comercial por defecto; sin él queda sin asignar y el resumen lo avisa", async () => {
  await b.sql(`update public.reglas_programa set comercial_por_defecto = 'consultor@atomsolutionsdata.com'`);
  const sinAsignar = await nuevoReferido("sinasig");
  let [alertas] = await b.como<{ r: { sin_asignar: number; por_defecto: string; por_defecto_activo: boolean } }>(
    { rol: "service_role" }, `select public.comercial_alertas_resumen() as r`);
  assert.equal(alertas.r.por_defecto, "consultor@atomsolutionsdata.com");
  assert.equal(alertas.r.por_defecto_activo, false);
  assert.ok(alertas.r.sin_asignar >= 1);
  await assert.rejects(comoAdmin(`select public.comercial_alertas_resumen()`), /permission denied/);

  // El super_admin elige un comercial por defecto: recibe los que estaban sin asignar
  const com = await crearComercial(`pordefecto${n}@empresa-prueba.co`);
  const [{ r }] = await reglasComercial(com.email.toUpperCase());
  assert.ok(r.asignados >= 1);
  assert.equal((await ficha(sinAsignar.id)).responsable_id, com.uid);
  try {
    const { id } = await nuevoReferido("autoasig");
    const c = await ficha(id);
    assert.equal(c.responsable_id, com.uid, "el referido nuevo queda asignado solo");
    const h = await historial(id);
    assert.equal(h.at(-1)!.accion, "Asignación automática");
    assert.equal(h.at(-1)!.usuario_correo, null, "lo hizo el sistema");
    assert.equal((h.at(-1)!.detalle.responsable as Record<string, unknown>).despues, com.email);
    [alertas] = await b.como({ rol: "service_role" }, `select public.comercial_alertas_resumen() as r`);
    assert.equal(alertas.r.por_defecto_activo, true);

    // Al quitarle el rol, sus referidos quedan sin responsable (el por defecto era él)
    await comoAdmin(`select public.cambiar_comercial($1, false, null)`, [com.uid]);
    assert.equal((await ficha(id)).responsable_id, null);
    // Al devolverle el acceso, los recupera
    await comoAdmin(`select public.cambiar_comercial($1, true, null)`, [com.uid]);
    assert.equal((await ficha(id)).responsable_id, com.uid);
  } finally {
    await b.sql(`update public.reglas_programa set comercial_por_defecto = 'consultor@atomsolutionsdata.com'`);
  }
});

test("cambiar el responsable: solo el super_admin, con motivo; queda en el historial; en «nuevo» el plazo corre de nuevo", async () => {
  const com = await crearComercial(`resp${n}@empresa-prueba.co`);
  const { id } = await nuevoReferido("resp");
  await b.sql(`update public.comercial_referidos set plazo_desde = now() - interval '5 days' where referido_id = $1`, [id]);
  await assert.rejects(comoAdmin(`select public.comercial_cambiar_responsable($1, $2, 'no')`, [id, com.uid]), /motivo/);
  await assert.rejects(comoAdmin(`select public.comercial_cambiar_responsable($1, $2, 'Reparto')`, [id, ref.id]), /equipo comercial/);
  await asignar(id, com.uid);
  const c = await ficha(id);
  assert.equal(c.responsable_id, com.uid);
  assert.ok((await venceEn(id))! > Date.now() + 71 * HORA, "72 h desde la asignación");
  const h = (await historial(id)).at(-1)!;
  assert.equal(h.accion, "Cambio de responsable");
  assert.equal(h.usuario_correo, admin.email);
  assert.deepEqual(h.detalle, { responsable: { antes: null, despues: com.email }, motivo: "Reparto de la semana" });
  await assert.rejects(asignar(id, com.uid), /ya es el responsable/);
  await assert.rejects(
    como(com, `select public.comercial_cambiar_responsable($1, $2, 'Me lo quedo yo')`, [id, admin2.uid]), /Solo el super_admin/);
  // Ya no se cambia por «seguimiento»
  await assert.rejects(comoAdmin(`select public.comercial_fijar_seguimiento($1, $2, null, null)`, [id, admin2.uid]),
    /Cambiar responsable/);
  // Y se puede dejar sin asignar
  await asignar(id, null);
  assert.equal((await ficha(id)).responsable_id, null);
});

test("resumen diario: lista los vencidos (sin datos de contacto)", async () => {
  const { id } = await nuevoReferido("vencido");
  await b.sql(`update public.comercial_referidos set plazo_desde = now() - interval '4 days' where referido_id = $1`, [id]);
  const [{ r }] = await b.como<{ r: { vencidos: { nombre: string; etapa: string; vence_en: string }[] } }>(
    { rol: "service_role" }, `select public.comercial_alertas_resumen() as r`);
  const v = r.vencidos.find((x) => x.etapa === "nuevo" && new Date(x.vence_en).getTime() < Date.now());
  assert.ok(v);
  assert.deepEqual(Object.keys(v).sort(), ["etapa", "nombre", "responsable", "vence_en"]);
});

test("resumen diario: vencidos por comercial y citas de hoy", async () => {
  const com = await crearComercial(`resumen${n}@empresa-prueba.co`);
  const venc = await nuevoReferido("venccom");
  await asignar(venc.id, com.uid);
  await b.sql(`update public.comercial_referidos set plazo_desde = now() - interval '4 days' where referido_id = $1`, [venc.id]);
  const cita = await nuevoReferido("citahoy");
  await asignar(cita.id, com.uid);
  await llevarA(cita.id, "agendado", com);
  // La cita queda dentro del día de hoy en Colombia
  await b.sql(`update public.comercial_citas
                  set inicio = date_trunc('day', now() at time zone 'America/Bogota') at time zone 'America/Bogota'
                               + interval '23 hours'
                where referido_id = $1`, [cita.id]);
  const [{ r }] = await b.como<{ r: {
    vencidos_por_comercial: { responsable: string | null; n: number }[];
    citas_hoy: { nombre: string; tipo: string; responsable: string }[] } }>(
    { rol: "service_role" }, `select public.comercial_alertas_resumen() as r`);
  assert.deepEqual(r.vencidos_por_comercial.find((x) => x.responsable === com.email), { responsable: com.email, n: 1 });
  const c = r.citas_hoy.find((x) => x.responsable === com.email);
  assert.deepEqual(c && Object.keys(c).sort(), ["inicio", "nombre", "responsable", "tipo"]);
  assert.equal(c?.tipo, "presentacion");
});

// ---------------------------------------------------------------------
// Métricas (solo super_admin)
// ---------------------------------------------------------------------
test("métricas: conversión entre etapas, tiempo por etapa, no efectivos por estado/motivo/etapa, activados vs. capacitados", async () => {
  const com = await crearComercial(`metricas${n}@empresa-prueba.co`);
  const mk = async (p: string) => {
    const r = await nuevoReferido(p);
    await asignar(r.id, com.uid);
    return r;
  };
  const cap = await mk("metcap");
  await llevarA(cap.id, "en_activacion", com);
  await activar(cap.correo);
  await agendarCapacitacion(cap.id, com, -0.5);
  await etapa(cap.id, "capacitado", null, null, null, com);
  const sinCap = await mk("metsincap");
  await llevarA(sinCap.id, "en_activacion", com);
  await activar(sinCap.correo);
  await etapa(sinCap.id, "no_requiere_capacitacion", null, null, null, com);
  const caido = await mk("metcaido");
  await llevarA(caido.id, "contactado", com);
  await noEfectivo(caido.id, "no_interesado", "precio", null, com);
  await mk("metnuevo");

  const metricas = (resp: string | null = com.uid, quien = admin) =>
    como<{ m: {
      total: number; alcanzaron: Record<string, number>; horas_promedio: Record<string, number>;
      no_efectivos: { estado: string; etapa_previa: string; motivo: string | null; n: number }[];
      activados: number; capacitados: number; sin_capacitacion: number; por_etapa: Record<string, number> } }>(
      quien, `select public.comercial_metricas($1, $2, $3) as m`, [hace(10), hace(-1), resp]);
  const [{ m }] = await metricas();
  assert.equal(m.total, 4);
  assert.deepEqual(
    ["nuevo", "contactado", "agendado", "presentacion_hecha", "en_activacion", "activado", "capacitacion_agendada", "capacitado"]
      .map((e) => m.alcanzaron[e]),
    [4, 3, 2, 2, 2, 2, 1, 1]);
  assert.deepEqual(m.no_efectivos, [{ estado: "no_interesado", etapa_previa: "contactado", motivo: "precio", n: 1 }]);
  assert.deepEqual([m.activados, m.capacitados, m.sin_capacitacion], [2, 1, 1]);
  assert.equal(m.por_etapa.nuevo, 1);
  assert.ok("contactado" in m.horas_promedio && "en_activacion" in m.horas_promedio);
  await assert.rejects(metricas(com.uid, com), /super_admin/);
  await assert.rejects(comoAdmin(`select public.comercial_metricas($1, $2, null)`, [hace(0), hace(5)]), /Rango/);
});

// ---------------------------------------------------------------------
// Permisos
// ---------------------------------------------------------------------
test("un referente no ve nada de la gestión comercial ni puede ejecutar sus acciones", async () => {
  const { id } = await nuevoReferido("permiso");
  await whatsapp(id, "respondio", admin, "nota interna");
  for (const tabla of ["comercial_referidos", "comercial_notas", "comercial_citas", "comercial_historial", "comercial_plantillas",
    "comercial_pagos_informados"]) {
    const filas = await comoReferente(`select * from public.${tabla}`);
    assert.deepEqual(filas, [], tabla);
    await assert.rejects(b.como({ rol: "anon" }, `select * from public.${tabla}`), /permission denied/, tabla);
  }
  const acciones = [
    [`select public.comercial_cambiar_etapa($1, 'contactado', null, null, null)`, [id]],
    [`select public.comercial_registrar_nota($1, 'whatsapp', 'respondio', null)`, [id]],
    [`select public.comercial_pasar_no_efectivo($1, 'no_contactar', null, 'Me lo pidió')`, [id]],
    [`select public.comercial_reactivar($1, 'Porque sí, ya')`, [id]],
    [`select public.comercial_guardar_plantilla('primer_contacto', 'Hola {nombre}')`, []],
    [`select public.comercial_cambiar_responsable($1, null, 'Porque sí')`, [id]],
    [`select * from public.comercial_equipo()`, []],
  ] as const;
  for (const [consulta, params] of acciones) {
    await assert.rejects(comoReferente(consulta, [...params]), /super_admin/, consulta);
  }
  await assert.rejects(
    comoReferente(`update public.comercial_referidos set etapa = 'no_contesta' where referido_id = $1`, [id]), /permission denied/);
  await assert.rejects(comoReferente(`select public.comercial_metricas(current_date, current_date, null)`), /super_admin/);
  await assert.rejects(
    comoReferente(`insert into public.comercial_notas (referido_id, tipo, resultado) values ($1, 'whatsapp', 'respondio')`, [id]),
    /permission denied/);
  // Las funciones internas no se pueden llamar ni con sesión
  for (const interna of [
    `select public.comercial_sincronizar_activacion($1)`,
    `select public.comercial_asignar_pendientes('x', $1)`,
    `select public.comercial_anotar_sistema($1, 'x', '{}'::jsonb)`,
    `select public.comercial_grupo_etapa($1::text)`,
  ]) {
    await assert.rejects(comoAdmin(interna, [id]), /permission denied/, interna);
  }
});

test("el historial comercial no se puede editar ni borrar (ni con la clave del servidor)", async () => {
  const { id } = await nuevoReferido("histo");
  await whatsapp(id, "respondio");
  await assert.rejects(
    b.como({ rol: "service_role" }, `update public.comercial_historial set accion = 'x' where referido_id = $1`, [id]),
    /permission denied/);
  await assert.rejects(
    b.como({ rol: "service_role" }, `delete from public.comercial_historial where referido_id = $1`, [id]), /permission denied/);
  await assert.rejects(b.sql(`update public.comercial_historial set accion = 'x' where referido_id = $1`, [id]), /no se puede modificar/);
  await assert.rejects(b.sql(`delete from public.comercial_historial where referido_id = $1`, [id]), /no se puede modificar/);
});

test("el super_admin ve el equipo y puede editar las plantillas (también la de agendar)", async () => {
  const equipo = await comoAdmin<{ correo: string }>(`select correo from public.comercial_equipo()`);
  assert.ok(equipo.some((e) => e.correo === admin.email) && equipo.some((e) => e.correo === admin2.email));
  await comoAdmin(`select public.comercial_guardar_plantilla('agendar_cita', 'Hola {nombre}, ¿agendamos?')`);
  const [p] = await b.sql<{ texto: string; actualizado_por: string }>(
    `select texto, actualizado_por from public.comercial_plantillas where clave = 'agendar_cita'`);
  assert.equal(p.texto, "Hola {nombre}, ¿agendamos?");
  assert.equal(p.actualizado_por, admin.uid);
  await assert.rejects(comoAdmin(`select public.comercial_guardar_plantilla('no_existe', 'Hola {nombre}')`), /no existe/);
});

// ---------------------------------------------------------------------
// Rol COMERCIAL: solo /admin/comercial, solo sus referidos, sin bonos
// ---------------------------------------------------------------------
test("rol comercial: solo el super_admin lo asigna; no a referentes ni a super_admin; correo sin usuario → no_existe", async () => {
  await assert.rejects(comoReferente(`select public.asignar_comercial('x@correo-prueba.co', false)`), /super_admin/);
  const [r] = await comoAdmin<{ r: { resultado: string } }>(`select public.asignar_comercial($1, false) as r`, [
    `nadie${n}@correo-prueba.co`]);
  assert.equal(r.r.resultado, "no_existe");
  await assert.rejects(comoAdmin(`select public.asignar_comercial($1, false)`, [`referente${n}@empresa-prueba.co`]), /referente/);
  await assert.rejects(comoAdmin(`select public.asignar_comercial($1, false)`, [admin2.email]), /ya es super_admin/);
  await assert.rejects(comoAdmin(`select public.asignar_comercial('no es correo', false)`), /correo válido/);

  const com = await crearComercial(`asesor${n}@empresa-prueba.co`);
  const [{ es }] = await como<{ es: boolean }>(com, `select public.es_comercial() as es`);
  assert.equal(es, true);
  const lista = await comoAdmin<{ correo: string; activo: boolean; ve_todos: boolean }>(`select * from public.listar_comerciales()`);
  assert.ok(lista.some((x) => x.correo === com.email && x.activo && !x.ve_todos));
  await assert.rejects(como(com, `select * from public.listar_comerciales()`), /super_admin/);
  await assert.rejects(como(com, `select public.asignar_comercial('otro@correo-prueba.co', true)`), /super_admin/);
  await assert.rejects(reglasComercial(null, 72, 5, 24, 15, 3, com), /super_admin/);
});

test("rol comercial: por defecto ve SOLO sus referidos asignados, y nunca el estado del bono", async () => {
  const com = await crearComercial(`solo${n}@empresa-prueba.co`);
  const mio = await nuevoReferido("mio");
  const ajeno = await nuevoReferido("ajeno");
  await asignar(mio.id, com.uid);
  await whatsapp(ajeno.id, "respondio", admin, "nota del ajeno");

  const lista = await como<{ referido_id: string; correo: string; telefono: string; referente_nombre: string;
    plan_nombre: string; estado_bono: string | null; plazo_vence_en: string | null }>(com, `select * from public.comercial_lista()`);
  assert.deepEqual(lista.map((x) => x.referido_id), [mio.id]);
  assert.equal(lista[0].correo, mio.correo, "ve el correo");
  assert.ok(lista[0].telefono);
  assert.equal(lista[0].referente_nombre, "Referente Prueba");
  assert.ok(lista[0].plan_nombre);
  assert.ok(lista[0].plazo_vence_en, "ve su plazo");
  assert.equal(lista[0].estado_bono, null, "no ve el estado del bono");
  const deAdmin = await comoAdmin<{ referido_id: string; estado_bono: string | null }>(`select * from public.comercial_lista()`);
  assert.ok(deAdmin.find((x) => x.referido_id === mio.id)?.estado_bono);

  const [{ f: fMio }] = await como<{ f: Record<string, unknown> | null }>(com, `select public.comercial_ficha($1) as f`, [mio.id]);
  assert.ok(fMio);
  assert.equal((fMio.referido as Record<string, unknown>).correo, mio.correo);
  assert.ok((fMio.ficha as Record<string, unknown>).plazo_vence_en);
  assert.equal(JSON.stringify(fMio).includes("bono"), false, "la ficha no trae nada del bono");
  const [{ f: fAjeno }] = await como<{ f: unknown }>(com, `select public.comercial_ficha($1) as f`, [ajeno.id]);
  assert.equal(fAjeno, null);

  for (const tabla of ["comercial_referidos", "comercial_notas", "comercial_historial"]) {
    const filas = await como<{ referido_id: string }>(com, `select referido_id from public.${tabla}`);
    assert.ok(filas.every((x) => x.referido_id === mio.id), tabla);
  }
  assert.deepEqual(await como(com, `select * from public.comercial_notas where referido_id = $1`, [ajeno.id]), []);
});

test("rol comercial: NO ve bonos, montos, pagos, activaciones, bitácora ni configuración", async () => {
  const com = await crearComercial(`nobonos${n}@empresa-prueba.co`);
  const { id, correo } = await nuevoReferido("nobonos");
  await asignar(id, com.uid);
  await activar(correo);
  for (const tabla of [
    "referidos", "referentes", "pagos", "planes", "activaciones", "activaciones_vinculos", "lotes_activaciones",
    "bitacora_activaciones", "notas_ajuste_pago", "reglas_programa", "reglas_historial", "super_admins",
    "referidos_historial", "telefonos_bloqueados", "dominios_correo_temporales", "errores_sistema",
    "usuarios_comerciales_historial",
  ]) {
    const filas = await como(com, `select * from public.${tabla}`).catch((e: Error) => {
      assert.match(e.message, /permission denied/, tabla);
      return [];
    });
    assert.deepEqual(filas, [], tabla);
  }
  assert.deepEqual(await como(com, `select id, bono, estado_bono from public.referidos`), [], "bonos de referidos");
  assert.deepEqual(await como(com, `select * from public.telefonos_sospechosos()`), []);
  const prohibidas = [
    [`select public.editar_referido($1, null, true, 1000, 'por_pagar', null, 'Intento del comercial')`, [id]],
    [`select public.actualizar_reglas(30, 10, false, '', 10, 1750905)`, []],
    [`select public.crear_activacion('{}'::jsonb, '{}'::jsonb)`, []],
    [`select public.registrar_pago($1, array[$2]::uuid[], current_date, 1, null, 'x/y.pdf')`, [ref.id, id]],
    [`select public.suspender_referente($1, 'Intento del comercial')`, [ref.id]],
    [`select public.comercial_guardar_plantilla('primer_contacto', 'Hola {nombre}')`, []],
  ] as const;
  for (const [consulta, params] of prohibidas) {
    await assert.rejects(como(com, consulta, [...params]), /super_admin|super administrador|permission denied/, consulta);
  }
  await assert.rejects(como(com, `select public.comercial_alertas_resumen()`), /permission denied/);
  const plantillas = await como(com, `select clave from public.comercial_plantillas`);
  assert.equal(plantillas.length, 8);
});

test("rol comercial: gestiona lo suyo (WhatsApp, cita, etapas) pero no reasigna ni toca lo ajeno", async () => {
  const com = await crearComercial(`gestiona${n}@empresa-prueba.co`);
  const mio = await nuevoReferido("gest");
  const ajeno = await nuevoReferido("gestajeno");
  await asignar(mio.id, com.uid);

  await llevarA(mio.id, "en_activacion", com);
  assert.equal((await ficha(mio.id)).etapa, "en_activacion");
  const h = await historial(mio.id);
  assert.ok(h.some((x) => x.usuario_correo === com.email && x.accion === "Nota"));
  const [cita] = await b.sql<{ responsable_id: string }>(`select responsable_id from public.comercial_citas where referido_id = $1`,
    [mio.id]);
  assert.equal(cita.responsable_id, com.uid);

  await assert.rejects(whatsapp(ajeno.id, "respondio", com), /no está asignado/);
  await assert.rejects(noEfectivo(ajeno.id, "no_interesado", "precio", null, com), /no está asignado/);
  await assert.rejects(
    como(com, `update public.comercial_referidos set etapa = 'no_contesta' where referido_id = $1`, [mio.id]), /permission denied/);
});

test("rol comercial: con «ve todos» ve todos; al quitarle el rol deja de ver y sus referidos quedan sin responsable", async () => {
  const com = await crearComercial(`todos${n}@empresa-prueba.co`, true);
  const uno = await nuevoReferido("todos1");
  await nuevoReferido("todos2");
  await asignar(uno.id, com.uid);
  const lista = await como(com, `select * from public.comercial_lista()`);
  assert.ok(lista.length >= 2);
  const equipo = await comoAdmin<{ correo: string; rol: string }>(`select * from public.comercial_equipo()`);
  assert.ok(equipo.some((e) => e.correo === com.email && e.rol === "comercial"));

  await comoAdmin(`select public.cambiar_comercial($1, false, null)`, [com.uid]);
  await assert.rejects(como(com, `select * from public.comercial_lista()`), /equipo comercial/);
  assert.deepEqual(await como(com, `select * from public.comercial_referidos`), []);
  assert.equal((await ficha(uno.id)).responsable_id, null, "no hay comercial por defecto activo");
  assert.equal((await historial(uno.id)).at(-1)!.detalle.motivo, "Se le quitó el rol comercial al responsable");
  const [{ es }] = await como<{ es: boolean }>(com, `select public.es_comercial() as es`);
  assert.equal(es, false);
});

// ---------------------------------------------------------------------
// «Informar pago para activación»
// ---------------------------------------------------------------------
const informar = (quien: Quien, id: string, notaPago: string | null = null) =>
  como<{ id: string }>(quien, `select public.comercial_informar_pago($1, $2) as id`, [id, notaPago]);

async function pagosInformados(id: string) {
  return b.sql<{ id: string; estado: string; informado_por_correo: string; activacion_id: string | null;
    resuelto_por_correo: string | null; motivo_descarte: string | null }>(
    `select * from public.comercial_pagos_informados where referido_id = $1 order by informado_en`, [id]);
}

async function bitacoraDe(id: string) {
  return b.sql<{ accion: string; usuario_correo: string; activacion_id: string | null; despues: Record<string, unknown>;
    justificacion: string | null }>(
    `select * from public.bitacora_activaciones where referido_id = $1 order by id`, [id]);
}

test("informar pago: solo «En activación», una vez; queda en historial y bitácora sin tocar el bono ni crear la activación", async () => {
  const com = await crearComercial(`pago${n}@empresa-prueba.co`);
  const { id } = await nuevoReferido("pagoinf");
  await asignar(id, com.uid);
  const antes = await leerReferido(b, id);

  await assert.rejects(informar(com, id), /«En activación»/);
  await llevarA(id, "en_activacion", com);
  await assert.rejects(informar(com, id, "x".repeat(501)), /máximo 500/);
  await informar(com, id, "Pagó por transferencia el plan Experto");
  await assert.rejects(informar(com, id), /Ya se informó el pago/);

  const [p] = await pagosInformados(id);
  assert.equal(p.estado, "pendiente");
  assert.equal(p.informado_por_correo, com.email);
  const h = await historial(id);
  assert.deepEqual(h.at(-1), {
    accion: "Pago informado para activación", usuario_correo: com.email,
    detalle: { pago_informado_id: p.id, nota: "Pagó por transferencia el plan Experto" },
  });
  const bit = await bitacoraDe(id);
  assert.equal(bit.at(-1)!.accion, "pago_informado");
  assert.equal(bit.at(-1)!.usuario_correo, com.email);
  const [{ n: activaciones }] = await b.sql<{ n: number }>(
    `select count(*)::int as n from public.activaciones_vinculos where referido_id = $1`, [id]);
  assert.equal(activaciones, 0);
  const despues = await leerReferido(b, id);
  assert.equal(despues.estado_bono, antes.estado_bono);
  assert.equal(despues.bono, antes.bono);
  assert.equal((await ficha(id)).etapa, "en_activacion");

  const [{ f }] = await como<{ f: { pago_informado: { id: string } | null } }>(com, `select public.comercial_ficha($1) as f`, [id]);
  assert.equal(f.pago_informado?.id, p.id);
  const fila = (await comoAdmin<{ referido_id: string; pago_informado_en: string | null }>(
    `select referido_id, pago_informado_en from public.comercial_lista()`)).find((x) => x.referido_id === id);
  assert.ok(fila?.pago_informado_en);
});

test("informar pago: ni un comercial con un referido ajeno ni un referente; tampoco con la activación ya registrada", async () => {
  const com = await crearComercial(`pagoajeno${n}@empresa-prueba.co`);
  const { id, correo } = await nuevoReferido("pagoajeno");
  await llevarA(id, "en_activacion");
  await assert.rejects(informar(com, id), /no está asignado/);
  await assert.rejects(
    comoReferente(`select public.comercial_informar_pago($1, null)`, [id]), /super_admin o el equipo comercial|permission denied/);
  assert.deepEqual(await comoReferente(`select * from public.comercial_pagos_informados`), []);
  await activar(correo);
  await assert.rejects(comoAdmin(`select public.comercial_informar_pago($1, null)`, [id]), /ya tiene su activación/);
  await assert.rejects(
    como(com, `insert into public.comercial_pagos_informados (referido_id) values ($1)`, [id]), /permission denied/);
});

test("al registrar la activación, el pago informado queda atendido (con la activación) en historial y bitácora", async () => {
  const com = await crearComercial(`pagoatendido${n}@empresa-prueba.co`);
  const { id, correo } = await nuevoReferido("pagoaten");
  await asignar(id, com.uid);
  await llevarA(id, "en_activacion", com);
  await informar(com, id);

  const r = await activar(correo);
  const [p] = await pagosInformados(id);
  assert.equal(p.estado, "atendido");
  assert.equal(p.activacion_id, r.id);
  assert.equal(p.resuelto_por_correo, admin.email);
  assert.equal((await ficha(id)).etapa, "activado");
  const h = await historial(id);
  assert.ok(h.some((x) => x.accion === "Pago informado: activación registrada"));
  const bit = await bitacoraDe(id);
  const atendido = bit.find((x) => x.accion === "pago_informado_atendido");
  assert.equal(atendido?.activacion_id, r.id);
  assert.equal(atendido?.despues.informado_por, com.email);
  const [{ f }] = await comoAdmin<{ f: { pago_informado: unknown } }>(`select public.comercial_ficha($1) as f`, [id]);
  assert.equal(f.pago_informado, null);
});

test("el super_admin descarta un pago informado con motivo; el comercial no puede; luego se puede informar otra vez", async () => {
  const com = await crearComercial(`pagodesc${n}@empresa-prueba.co`);
  const { id } = await nuevoReferido("pagodesc");
  await asignar(id, com.uid);
  await llevarA(id, "en_activacion", com);
  const [{ id: pagoId }] = await informar(com, id);

  await assert.rejects(como(com, `select public.comercial_descartar_pago_informado($1, 'No pagó todavía')`, [pagoId]), /super_admin/);
  await assert.rejects(comoAdmin(`select public.comercial_descartar_pago_informado($1, 'no')`, [pagoId]), /mínimo 5/);
  await comoAdmin(`select public.comercial_descartar_pago_informado($1, 'El pago no aparece en la cuenta')`, [pagoId]);
  await assert.rejects(comoAdmin(`select public.comercial_descartar_pago_informado($1, 'Otra vez el mismo')`, [pagoId]), /ya se resolvió/);

  const [p] = await pagosInformados(id);
  assert.equal(p.estado, "descartado");
  assert.equal(p.motivo_descarte, "El pago no aparece en la cuenta");
  assert.equal((await historial(id)).at(-1)!.accion, "Pago informado: descartado");
  const bit = (await bitacoraDe(id)).at(-1)!;
  assert.equal(bit.accion, "pago_informado_descartado");
  assert.equal(bit.justificacion, "El pago no aparece en la cuenta");

  await informar(com, id, "Ahora sí pagó");
  assert.deepEqual((await pagosInformados(id)).map((x) => x.estado), ["descartado", "pendiente"]);
});
