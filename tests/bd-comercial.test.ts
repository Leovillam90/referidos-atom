/**
 * npm test — GESTIÓN COMERCIAL en la base de datos (supabase/schema.sql),
 * en una base de PRUEBA en memoria (no toca Supabase).
 *   • Etapas: entrada en "nuevo", cambios manuales con historial, reglas.
 *   • Paso automático a "activado" con el módulo de activaciones, y vuelta atrás.
 *   • "No contactar" bloquea llamadas, WhatsApp y citas.
 *   • La etapa comercial no toca el bono.
 *   • Permisos: solo el super_admin; un referente no ve ni hace nada.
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

test("un referido nuevo que ya tenía una activación registrada entra directo en «activado»", async () => {
  const correo = `yacliente${n}@correo-prueba.co`;
  await activar(correo, { tipo: "cliente_previo", fecha: null });
  const { id } = await crearReferido(b, ref.id, { correo });
  assert.equal((await leerReferido(b, id)).estado_bono, "ya_cliente");
  assert.equal((await ficha(id)).etapa, "activado");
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
  for (const tabla of ["comercial_referidos", "comercial_notas", "comercial_citas", "comercial_historial", "comercial_plantillas"]) {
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
