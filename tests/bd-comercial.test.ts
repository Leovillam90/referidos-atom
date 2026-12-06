/**
 * npm test — GESTIÓN COMERCIAL en la base de datos (supabase/schema.sql),
 * en una base de PRUEBA en memoria (no toca Supabase).
 *   • Etapas: entrada en "nuevo", cambios manuales con historial, reglas.
 *   • Paso automático a "activado" / "ya_cliente" con el módulo de activaciones, y vuelta atrás.
 *   • "No contactar" bloquea llamadas, WhatsApp y citas.
 *   • La etapa comercial no toca el bono.
 *   • Permisos: super_admin todo; el rol comercial solo lo suyo y sin bonos;
 *     un referente no ve ni hace nada.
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

async function crearSuperAdmin(correo: string) {
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [correo]);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [u.id]);
  return { uid: u.id, email: correo };
}

const comoAdmin = <T = Record<string, unknown>>(consulta: string, params?: unknown[], quien = admin) =>
  b.como<T>({ rol: "authenticated", uid: quien.uid, email: quien.email }, consulta, params);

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

async function historial(id: string) {
  return b.sql<{ accion: string; usuario_correo: string | null; detalle: Record<string, unknown> }>(
    `select accion, usuario_correo, detalle from public.comercial_historial where referido_id = $1 order by orden`, [id]);
}

const etapa = (id: string, e: string, motivo: string | null = null, detalle: string | null = null, nota: string | null = null) =>
  comoAdmin(`select public.comercial_cambiar_etapa($1, $2, $3, $4, $5)`, [id, e, motivo, detalle, nota]);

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
// Etapas
// ---------------------------------------------------------------------
test("todo referido nuevo entra en «nuevo»", async () => {
  const { id } = await nuevoReferido("entra");
  const c = await ficha(id);
  assert.equal(c.etapa, "nuevo");
  assert.equal(c.no_contactar, false);
  assert.equal(c.responsable_id, null);
});

test("el super_admin cambia la etapa y queda en el historial con su usuario", async () => {
  const { id } = await nuevoReferido("manual");
  await etapa(id, "contactado", null, null, "Contestó a la primera");
  await etapa(id, "agendado");
  const c = await ficha(id);
  assert.equal(c.etapa, "agendado");
  assert.ok(c.ultima_gestion_en);
  const h = await historial(id);
  assert.deepEqual(h.map((x) => x.accion), ["Cambio de etapa", "Cambio de etapa"]);
  assert.equal(h[0].usuario_correo, admin.email);
  assert.deepEqual(h[0].detalle, { antes: "nuevo", despues: "contactado", nota: "Contestó a la primera" });
});

test("reglas de etapa: no se pone «activado» a mano, ni la misma etapa, ni «capacitado» sin activación", async () => {
  const { id } = await nuevoReferido("reglas");
  await assert.rejects(etapa(id, "activado"), /solo cuando se registra su activación/);
  await assert.rejects(etapa(id, "capacitado"), /primero debe tener su activación/);
  await assert.rejects(etapa(id, "nuevo"), /ya está en esa etapa/);
  await assert.rejects(etapa(id, "inventada"), /Etapa no válida/);
  assert.equal((await ficha(id)).etapa, "nuevo");
});

test("«perdido» exige motivo; «otro» exige el detalle; al salir de perdido se borra el motivo", async () => {
  const { id } = await nuevoReferido("perdido");
  await assert.rejects(etapa(id, "perdido"), /motivo/);
  await assert.rejects(etapa(id, "perdido", "cualquiera"), /motivo/);
  await assert.rejects(etapa(id, "perdido", "otro", "  "), /otro motivo/);
  await etapa(id, "perdido", "precio");
  let c = await ficha(id);
  assert.equal(c.etapa, "perdido");
  assert.equal(c.motivo_perdida, "precio");
  await etapa(id, "contactado");
  c = await ficha(id);
  assert.equal(c.motivo_perdida, null);
  await etapa(id, "perdido", "otro", "Se fue del país");
  assert.equal((await ficha(id)).motivo_perdida_detalle, "Se fue del país");
});

// ---------------------------------------------------------------------
// Paso automático a "activado"
// ---------------------------------------------------------------------
test("al registrar su activación pasa SOLO a «activado»; al anularla vuelve a la etapa anterior", async () => {
  const { id, correo } = await nuevoReferido("auto");
  await etapa(id, "contactado");
  await etapa(id, "agendado");
  const a = await activar(correo);
  assert.equal(a.referido_id, id);

  let c = await ficha(id);
  assert.equal(c.etapa, "activado");
  assert.equal(c.etapa_antes_activacion, "agendado");
  let h = await historial(id);
  assert.equal(h.at(-1)!.accion, "Etapa automática: activado");
  assert.equal(h.at(-1)!.detalle.automatico, true);

  await anular(a.id as string);
  c = await ficha(id);
  assert.equal(c.etapa, "agendado");
  assert.equal(c.etapa_antes_activacion, null);
  h = await historial(id);
  assert.equal(h.at(-1)!.accion, "Etapa automática: activación revertida");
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

test("con activación registrada solo se puede pasar a «capacitado» (y volver a «activado»)", async () => {
  const { id, correo } = await nuevoReferido("capac");
  await activar(correo);
  await assert.rejects(etapa(id, "contactado"), /solo puede ser «Activado» o «Capacitado»/);
  await assert.rejects(etapa(id, "perdido", "precio"), /solo puede ser/);
  await etapa(id, "capacitado");
  assert.equal((await ficha(id)).etapa, "capacitado");
  await etapa(id, "activado");
  assert.equal((await ficha(id)).etapa, "activado");
});

test("un perdido que se activa pasa a «activado» y, si se revierte, vuelve a perdido con su motivo", async () => {
  const { id, correo } = await nuevoReferido("perdact");
  await etapa(id, "perdido", "no_contesta");
  const a = await activar(correo);
  assert.equal((await ficha(id)).etapa, "activado");
  await anular(a.id as string);
  const c = await ficha(id);
  assert.equal(c.etapa, "perdido");
  assert.equal(c.motivo_perdida, "no_contesta");
});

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
  await etapa(id, "contactado");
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

test("«ya_cliente»: fuera del embudo, sin cambios de etapa a mano, sin llamadas, WhatsApp ni citas", async () => {
  const { id, correo } = await nuevoReferido("fuera");
  await activar(correo, { tipo: "cliente_previo", fecha: null });
  for (const e of ["contactado", "activado", "capacitado"]) {
    await assert.rejects(etapa(id, e), /fuera del embudo/, e);
  }
  for (const tipo of ["llamada", "whatsapp"]) {
    await assert.rejects(
      comoAdmin(`select public.comercial_registrar_nota($1, $2, 'contesto', null)`, [id, tipo]), /no lo llama/, tipo);
  }
  await assert.rejects(comoAdmin(
    `select public.comercial_agendar_cita($1, 'capacitacion', now() + interval '1 day', 30, $2, null, null, true)`,
    [id, admin.uid]), /no le agenda citas/);
  // Si ÉL escribe o pide una reunión, sí se registra
  await comoAdmin(`select public.comercial_registrar_nota($1, 'correo', 'otro', 'Preguntó por su cuenta')`, [id]);
  await comoAdmin(`select public.comercial_registrar_nota($1, 'reunion', 'otro', null)`, [id]);
  assert.equal((await ficha(id)).etapa, "ya_cliente");
});

test("«ya_cliente» no se pone a mano", async () => {
  const { id } = await nuevoReferido("amano");
  await assert.rejects(etapa(id, "ya_cliente"), /solo cuando el módulo de Activaciones/);
});

test("la etapa comercial no cambia nada del referido ni de su bono", async () => {
  const { id, correo } = await nuevoReferido("bono");
  await activar(correo);
  const antes = await leerReferido(b, id);
  await etapa(id, "capacitado");
  await comoAdmin(`select public.comercial_registrar_nota($1, 'llamada', 'contesto', 'Todo bien')`, [id]);
  await comoAdmin(`select public.comercial_fijar_seguimiento($1, $2, 'Llamar', now() + interval '1 day')`, [id, admin.uid]);
  await comoAdmin(`select public.comercial_no_contactar($1, true, 'Lo pidió por WhatsApp')`, [id]);
  const despues = await leerReferido(b, id);
  assert.deepEqual(despues, antes);
});

// ---------------------------------------------------------------------
// Notas, seguimiento y citas
// ---------------------------------------------------------------------
test("nota de interacción: valida tipo y resultado y marca el último contacto", async () => {
  const { id } = await nuevoReferido("nota");
  await assert.rejects(comoAdmin(`select public.comercial_registrar_nota($1, 'fax', 'contesto', null)`, [id]), /Tipo/);
  await assert.rejects(comoAdmin(`select public.comercial_registrar_nota($1, 'llamada', 'quizas', null)`, [id]), /Resultado/);
  await comoAdmin(`select public.comercial_registrar_nota($1, 'llamada', 'no_contesto', '  ')`, [id]);
  const [nota] = await b.sql<{ texto: string | null; creado_por_correo: string }>(
    `select texto, creado_por_correo from public.comercial_notas where referido_id = $1`, [id]);
  assert.equal(nota.texto, null);
  assert.equal(nota.creado_por_correo, admin.email);
  assert.ok((await ficha(id)).ultimo_contacto_en);
  assert.equal((await ficha(id)).etapa, "nuevo", "registrar una nota no cambia la etapa");
});

test("seguimiento: el responsable debe ser super_admin y la próxima acción lleva texto y fecha", async () => {
  const { id } = await nuevoReferido("seguim");
  await assert.rejects(
    comoAdmin(`select public.comercial_fijar_seguimiento($1, $2, null, null)`, [id, ref.id]), /super_admin/);
  await assert.rejects(
    comoAdmin(`select public.comercial_fijar_seguimiento($1, $2, 'Llamar', null)`, [id, admin.uid]), /fecha/);
  await comoAdmin(`select public.comercial_fijar_seguimiento($1, $2, 'Llamar de nuevo', now() + interval '2 hours')`, [id, admin2.uid]);
  const c = await ficha(id);
  assert.equal(c.responsable_id, admin2.uid);
  assert.equal(c.proxima_accion, "Llamar de nuevo");
  const h = await historial(id);
  assert.equal(h.at(-1)!.accion, "Seguimiento");
  assert.deepEqual((h.at(-1)!.detalle.responsable as Record<string, unknown>).despues, admin2.email);
});

test("agendar una presentación pasa de nuevo a «agendado»; la cita se puede cancelar", async () => {
  const { id } = await nuevoReferido("cita");
  await assert.rejects(comoAdmin(
    `select public.comercial_agendar_cita($1, 'presentacion', now() + interval '1 day', 30, $2, 'http://inseguro.co', null, true)`,
    [id, admin.uid]), /https/);
  const [{ c: cita }] = await comoAdmin<{ c: string }>(
    `select public.comercial_agendar_cita($1, 'presentacion', now() + interval '1 day', 45, $2, 'https://meet.example.com/x', 'Traer dudas', true) as c`,
    [id, admin.uid]);
  assert.equal((await ficha(id)).etapa, "agendado");
  await comoAdmin(`select public.comercial_cambiar_cita($1, 'cancelada', 'Pidió moverla')`, [cita]);
  const [ci] = await b.sql<{ estado: string }>(`select estado from public.comercial_citas where id = $1`, [cita]);
  assert.equal(ci.estado, "cancelada");
  assert.deepEqual((await historial(id)).map((h) => h.accion), [
    "Cita agendada", "Cambio de etapa", "Cita actualizada"]);
});

// ---------------------------------------------------------------------
// No contactar
// ---------------------------------------------------------------------
test("«No contactar» bloquea llamadas, WhatsApp y citas hasta que se quite", async () => {
  const { id } = await nuevoReferido("nocontactar");
  await assert.rejects(comoAdmin(`select public.comercial_no_contactar($1, true, 'no')`, [id]), /motivo/);
  await comoAdmin(`select public.comercial_no_contactar($1, true, 'Lo pidió en la llamada')`, [id]);
  const c = await ficha(id);
  assert.equal(c.no_contactar, true);
  assert.ok(c.no_contactar_desde);

  for (const tipo of ["llamada", "whatsapp"]) {
    await assert.rejects(
      comoAdmin(`select public.comercial_registrar_nota($1, $2, 'contesto', null)`, [id, tipo]), /no ser contactado/, tipo);
  }
  await assert.rejects(comoAdmin(
    `select public.comercial_agendar_cita($1, 'presentacion', now() + interval '1 day', 30, $2, null, null, true)`,
    [id, admin.uid]), /no ser contactado/);
  // Un correo que ÉL envía sí se puede registrar
  await comoAdmin(`select public.comercial_registrar_nota($1, 'correo', 'otro', 'Escribió para confirmar')`, [id]);

  await comoAdmin(`select public.comercial_no_contactar($1, false, 'Volvió a autorizar el contacto')`, [id]);
  await comoAdmin(`select public.comercial_registrar_nota($1, 'llamada', 'contesto', null)`, [id]);
  assert.deepEqual((await historial(id)).map((h) => h.accion).filter((a) => a.startsWith("No contactar")),
    ["No contactar: activado", "No contactar: quitado"]);
});

// ---------------------------------------------------------------------
// Permisos
// ---------------------------------------------------------------------
test("un referente no ve nada de la gestión comercial ni puede ejecutar sus acciones", async () => {
  const { id } = await nuevoReferido("permiso");
  await etapa(id, "contactado");
  await comoAdmin(`select public.comercial_registrar_nota($1, 'llamada', 'contesto', 'nota interna')`, [id]);
  for (const tabla of ["comercial_referidos", "comercial_notas", "comercial_citas", "comercial_historial", "comercial_plantillas",
    "comercial_pagos_informados"]) {
    const filas = await comoReferente(`select * from public.${tabla}`);
    assert.deepEqual(filas, [], tabla);
    await assert.rejects(b.como({ rol: "anon" }, `select * from public.${tabla}`), /permission denied/, tabla);
  }
  const acciones = [
    [`select public.comercial_cambiar_etapa($1, 'agendado', null, null, null)`, [id]],
    [`select public.comercial_registrar_nota($1, 'llamada', 'contesto', null)`, [id]],
    [`select public.comercial_fijar_seguimiento($1, null, null, null)`, [id]],
    [`select public.comercial_no_contactar($1, true, 'Me lo pidió')`, [id]],
    [`select public.comercial_guardar_plantilla('primer_contacto', 'Hola {nombre}')`, []],
    [`select * from public.comercial_equipo()`, []],
  ] as const;
  for (const [consulta, params] of acciones) {
    await assert.rejects(comoReferente(consulta, [...params]), /super_admin/, consulta);
  }
  await assert.rejects(
    comoReferente(`update public.comercial_referidos set etapa = 'perdido' where referido_id = $1`, [id]), /permission denied/);
  await assert.rejects(
    comoReferente(`insert into public.comercial_notas (referido_id, tipo, resultado) values ($1, 'llamada', 'contesto')`, [id]),
    /permission denied/);
  // Las funciones internas no se pueden llamar ni con sesión
  await assert.rejects(comoAdmin(`select public.comercial_sincronizar_activacion($1)`, [id]), /permission denied/);
});

test("el historial comercial no se puede editar ni borrar (ni con la clave del servidor)", async () => {
  const { id } = await nuevoReferido("histo");
  await etapa(id, "contactado");
  await assert.rejects(
    b.como({ rol: "service_role" }, `update public.comercial_historial set accion = 'x' where referido_id = $1`, [id]),
    /permission denied/);
  await assert.rejects(
    b.como({ rol: "service_role" }, `delete from public.comercial_historial where referido_id = $1`, [id]), /permission denied/);
  await assert.rejects(b.sql(`update public.comercial_historial set accion = 'x' where referido_id = $1`, [id]), /no se puede modificar/);
  await assert.rejects(b.sql(`delete from public.comercial_historial where referido_id = $1`, [id]), /no se puede modificar/);
});

test("el super_admin ve el equipo y puede editar las plantillas", async () => {
  const equipo = await comoAdmin<{ correo: string }>(`select correo from public.comercial_equipo()`);
  assert.ok(equipo.some((e) => e.correo === admin.email) && equipo.some((e) => e.correo === admin2.email));
  await comoAdmin(`select public.comercial_guardar_plantilla('primer_contacto', 'Hola {nombre}, soy {asesor} de ATOM.')`);
  const [p] = await b.sql<{ texto: string; actualizado_por: string }>(
    `select texto, actualizado_por from public.comercial_plantillas where clave = 'primer_contacto'`);
  assert.equal(p.texto, "Hola {nombre}, soy {asesor} de ATOM.");
  assert.equal(p.actualizado_por, admin.uid);
  await assert.rejects(comoAdmin(`select public.comercial_guardar_plantilla('no_existe', 'Hola {nombre}')`), /no existe/);
});

// ---------------------------------------------------------------------
// Rol COMERCIAL: solo /admin/comercial, solo sus referidos, sin bonos
// ---------------------------------------------------------------------
async function crearComercial(correo: string, veTodos = false) {
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [correo]);
  const [r] = await comoAdmin<{ r: { resultado: string } }>(`select public.asignar_comercial($1, $2) as r`, [correo, veTodos]);
  assert.equal(r.r.resultado, "ok");
  return { uid: u.id, email: correo };
}

const como = <T = Record<string, unknown>>(quien: { uid: string; email: string }, consulta: string, params?: unknown[]) =>
  b.como<T>({ rol: "authenticated", uid: quien.uid, email: quien.email }, consulta, params);

/** Asigna el referido a un responsable (lo hace el super_admin). */
const asignar = (id: string, responsable: string) =>
  comoAdmin(`select public.comercial_fijar_seguimiento($1, $2, null, null)`, [id, responsable]);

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
});

test("rol comercial: por defecto ve SOLO sus referidos asignados, y nunca el estado del bono", async () => {
  const com = await crearComercial(`solo${n}@empresa-prueba.co`);
  const mio = await nuevoReferido("mio");
  const ajeno = await nuevoReferido("ajeno");
  await asignar(mio.id, com.uid);
  await comoAdmin(`select public.comercial_registrar_nota($1, 'llamada', 'contesto', 'nota del ajeno')`, [ajeno.id]);

  const lista = await como<{ referido_id: string; correo: string; telefono: string; referente_nombre: string;
    plan_nombre: string; estado_bono: string | null }>(com, `select * from public.comercial_lista()`);
  assert.deepEqual(lista.map((x) => x.referido_id), [mio.id]);
  assert.equal(lista[0].correo, mio.correo, "ve el correo para contactarlo");
  assert.ok(lista[0].telefono);
  assert.equal(lista[0].referente_nombre, "Referente Prueba");
  assert.ok(lista[0].plan_nombre);
  assert.equal(lista[0].estado_bono, null, "no ve el estado del bono");
  // El super_admin sí lo ve
  const deAdmin = await comoAdmin<{ referido_id: string; estado_bono: string | null }>(`select * from public.comercial_lista()`);
  assert.ok(deAdmin.find((x) => x.referido_id === mio.id)?.estado_bono);

  const [{ f: fMio }] = await como<{ f: Record<string, unknown> | null }>(com, `select public.comercial_ficha($1) as f`, [mio.id]);
  assert.ok(fMio);
  assert.equal((fMio.referido as Record<string, unknown>).correo, mio.correo);
  assert.equal(JSON.stringify(fMio).includes("bono"), false, "la ficha no trae nada del bono");
  const [{ f: fAjeno }] = await como<{ f: unknown }>(com, `select public.comercial_ficha($1) as f`, [ajeno.id]);
  assert.equal(fAjeno, null);

  // RLS: en las tablas solo aparece lo suyo
  for (const tabla of ["comercial_referidos", "comercial_notas", "comercial_historial"]) {
    const filas = await como<{ referido_id: string }>(com, `select referido_id from public.${tabla}`);
    assert.ok(filas.every((x) => x.referido_id === mio.id), tabla);
  }
  const notasAjeno = await como(com, `select * from public.comercial_notas where referido_id = $1`, [ajeno.id]);
  assert.deepEqual(notasAjeno, []);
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
    // Vacío (RLS) o denegado (permisos): nunca una fila
    const filas = await como(com, `select * from public.${tabla}`).catch((e: Error) => {
      assert.match(e.message, /permission denied/, tabla);
      return [];
    });
    assert.deepEqual(filas, [], tabla);
  }
  assert.deepEqual(await como(com, `select id, bono, estado_bono from public.referidos`), [], "bonos de referidos");
  assert.deepEqual(await como(com, `select * from public.telefonos_sospechosos()`), []);
  // Las funciones del super_admin le dicen que no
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
  // Las plantillas sí las puede LEER (para escribir por WhatsApp)
  const plantillas = await como(com, `select clave from public.comercial_plantillas`);
  assert.equal(plantillas.length, 4);
});

test("rol comercial: gestiona lo suyo (nota, etapa, próxima acción, cita) pero no reasigna ni toca lo ajeno", async () => {
  const com = await crearComercial(`gestiona${n}@empresa-prueba.co`);
  const mio = await nuevoReferido("gest");
  const ajeno = await nuevoReferido("gestajeno");
  await asignar(mio.id, com.uid);

  await como(com, `select public.comercial_registrar_nota($1, 'llamada', 'contesto', 'Le interesa')`, [mio.id]);
  await como(com, `select public.comercial_cambiar_etapa($1, 'contactado', null, null, null)`, [mio.id]);
  await como(com, `select public.comercial_fijar_seguimiento($1, $2, 'Llamar el lunes', now() + interval '3 days')`, [mio.id, com.uid]);
  await como(com, `select public.comercial_agendar_cita($1, 'presentacion', now() + interval '2 days', 30, $2, null, null, true)`,
    [mio.id, com.uid]);
  const c = await ficha(mio.id);
  assert.equal(c.etapa, "agendado");
  assert.equal(c.proxima_accion, "Llamar el lunes");
  const h = await historial(mio.id);
  assert.ok(h.some((x) => x.usuario_correo === com.email && x.accion === "Nota"));

  await assert.rejects(
    como(com, `select public.comercial_fijar_seguimiento($1, $2, null, null)`, [mio.id, admin.uid]), /Solo el super_admin asigna/);
  await assert.rejects(
    como(com, `select public.comercial_registrar_nota($1, 'llamada', 'contesto', null)`, [ajeno.id]), /no está asignado/);
  await assert.rejects(
    como(com, `select public.comercial_cambiar_etapa($1, 'contactado', null, null, null)`, [ajeno.id]), /no está asignado/);
  // Escribir directo en las tablas: nunca
  await assert.rejects(
    como(com, `update public.comercial_referidos set etapa = 'perdido' where referido_id = $1`, [mio.id]), /permission denied/);
});

test("rol comercial: con «ve todos» ve todos; al quitarle el rol deja de ver y sus referidos quedan sin responsable", async () => {
  const com = await crearComercial(`todos${n}@empresa-prueba.co`, true);
  const uno = await nuevoReferido("todos1");
  await nuevoReferido("todos2");
  await asignar(uno.id, com.uid);
  const lista = await como(com, `select * from public.comercial_lista()`);
  assert.ok(lista.length >= 2);
  // El equipo para elegir responsable incluye al comercial
  const equipo = await comoAdmin<{ correo: string; rol: string }>(`select * from public.comercial_equipo()`);
  assert.ok(equipo.some((e) => e.correo === com.email && e.rol === "comercial"));

  await comoAdmin(`select public.cambiar_comercial($1, false, null)`, [com.uid]);
  await assert.rejects(como(com, `select * from public.comercial_lista()`), /equipo comercial/);
  assert.deepEqual(await como(com, `select * from public.comercial_referidos`), []);
  assert.equal((await ficha(uno.id)).responsable_id, null);
  assert.equal((await historial(uno.id)).at(-1)!.detalle.motivo, "Se le quitó el rol comercial al responsable");
  // Al quitarle el rol, vuelve a poder leer planes como cualquier usuario (no es comercial)
  const [{ es }] = await como<{ es: boolean }>(com, `select public.es_comercial() as es`);
  assert.equal(es, false);
});

// ---------------------------------------------------------------------
// «Informar pago para activación»
// ---------------------------------------------------------------------
const informar = (quien: { uid: string; email: string }, id: string, nota: string | null = null) =>
  como<{ id: string }>(quien, `select public.comercial_informar_pago($1, $2) as id`, [id, nota]);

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
  await como(com, `select public.comercial_cambiar_etapa($1, 'en_activacion', null, null, null)`, [id]);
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
  // No crea la activación ni cambia el bono
  const [{ n: activaciones }] = await b.sql<{ n: number }>(
    `select count(*)::int as n from public.activaciones_vinculos where referido_id = $1`, [id]);
  assert.equal(activaciones, 0);
  const despues = await leerReferido(b, id);
  assert.equal(despues.estado_bono, antes.estado_bono);
  assert.equal(despues.bono, antes.bono);
  assert.equal((await ficha(id)).etapa, "en_activacion");

  // Lo ven el comercial (en su ficha y su lista) y el super_admin
  const [{ f }] = await como<{ f: { pago_informado: { id: string } | null } }>(com, `select public.comercial_ficha($1) as f`, [id]);
  assert.equal(f.pago_informado?.id, p.id);
  const fila = (await comoAdmin<{ referido_id: string; pago_informado_en: string | null }>(
    `select referido_id, pago_informado_en from public.comercial_lista()`)).find((x) => x.referido_id === id);
  assert.ok(fila?.pago_informado_en);
  assert.equal((await comoAdmin(`select id from public.comercial_pagos_informados where referido_id = $1`, [id])).length, 1);
});

test("informar pago: ni un comercial con un referido ajeno ni un referente; tampoco con la activación ya registrada", async () => {
  const com = await crearComercial(`pagoajeno${n}@empresa-prueba.co`);
  const { id, correo } = await nuevoReferido("pagoajeno");
  await etapa(id, "en_activacion");
  await assert.rejects(informar(com, id), /no está asignado/);
  await assert.rejects(
    comoReferente(`select public.comercial_informar_pago($1, null)`, [id]), /super_admin o el equipo comercial|permission denied/);
  assert.deepEqual(await comoReferente(`select * from public.comercial_pagos_informados`), []);
  // Con la activación registrada ya no se informa
  await activar(correo);
  await assert.rejects(comoAdmin(`select public.comercial_informar_pago($1, null)`, [id]), /ya tiene su activación/);
  // Escribir directo: nunca
  await assert.rejects(
    como(com, `insert into public.comercial_pagos_informados (referido_id) values ($1)`, [id]), /permission denied/);
});

test("al registrar la activación, el pago informado queda atendido (con la activación) en historial y bitácora", async () => {
  const com = await crearComercial(`pagoatendido${n}@empresa-prueba.co`);
  const { id, correo } = await nuevoReferido("pagoaten");
  await asignar(id, com.uid);
  await etapa(id, "en_activacion");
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
  // Ya no aparece como pendiente
  const [{ f }] = await comoAdmin<{ f: { pago_informado: unknown } }>(`select public.comercial_ficha($1) as f`, [id]);
  assert.equal(f.pago_informado, null);
});

test("el super_admin descarta un pago informado con motivo; el comercial no puede; luego se puede informar otra vez", async () => {
  const com = await crearComercial(`pagodesc${n}@empresa-prueba.co`);
  const { id } = await nuevoReferido("pagodesc");
  await asignar(id, com.uid);
  await etapa(id, "en_activacion");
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
