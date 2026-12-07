/**
 * npm test — CORREOS DEL EQUIPO COMERCIAL en la base de datos
 * (supabase/schema.sql), en una base de PRUEBA en memoria (no toca Supabase).
 *   • comercial_resumen_de(): solo SUS referidos asignados (aunque tenga
 *     «ve_todos»), sin «ya cliente», sin datos de contacto ni bonos; cada
 *     referido en una sola lista (vencido → vence hoy → nuevo sin contactar)
 *     y las citas de hoy.
 *   • A quién se envía: comerciales activos con el correo activado (no los
 *     super_admin); el super_admin lo activa o desactiva por comercial.
 *   • Registro: un resumen por persona y día y un recordatorio por cita y
 *     hora; un error se puede volver a intentar.
 *   • Recordatorio: solo con la opción activada, citas que empiezan pronto
 *     y una sola vez (otra vez si la cita cambia de hora).
 *   • Permisos: nada de esto lo ejecuta alguien con sesión (solo el servidor).
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { crearBasePrueba, crearReferente, crearReferido, type BasePrueba } from "./apoyo/base-prueba";

let b: BasePrueba;
let n = 0;
let admin: Quien;
let ref: { id: string; codigo: string };

type Quien = { uid: string; email: string };

type Item = { referido_id: string; nombre: string; etapa: string; vence_en: string | null; cita_inicio: string | null; pago_informado: boolean };
type Cita = { cita_id: string; referido_id: string; nombre: string; etapa: string; tipo: string; inicio: string; duracion_min: number };
type Resumen = { vencidos: Item[]; vencen_hoy: Item[]; nuevos: Item[]; citas_hoy: Cita[] };

const como = <T = Record<string, unknown>>(quien: Quien, consulta: string, params?: unknown[]) =>
  b.como<T>({ rol: "authenticated", uid: quien.uid, email: quien.email }, consulta, params);
const comoServidor = <T = Record<string, unknown>>(consulta: string, params?: unknown[]) =>
  b.como<T>({ rol: "service_role" }, consulta, params);

async function crearSuperAdmin(correo: string) {
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [correo]);
  await b.sql(`insert into public.super_admins (user_id) values ($1)`, [u.id]);
  return { uid: u.id, email: correo };
}

async function crearComercial(correo: string, veTodos = false) {
  const [u] = await b.sql<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [correo]);
  const [r] = await como<{ r: { resultado: string } }>(admin, `select public.asignar_comercial($1, $2) as r`, [correo, veTodos]);
  assert.equal(r.r.resultado, "ok");
  return { uid: u.id, email: correo };
}

/** Referido nuevo asignado (por el super_admin) a `quien`: su plazo de 72 h corre desde ahora. */
async function referidoDe(quien: Quien | null, prefijo: string, nombre = "Ana María Torres") {
  const { id } = await crearReferido(b, ref.id, { correo: `${prefijo}${n}@correo-prueba.co`, nombre });
  if (quien) await como(admin, `select public.comercial_cambiar_responsable($1, $2, 'Reparto de la semana')`, [id, quien.uid]);
  return id;
}

const resumenDe = async (quien: Quien) =>
  (await comoServidor<{ r: Resumen }>(`select public.comercial_resumen_de($1) as r`, [quien.uid]))[0].r;

const idsDe = (lista: { referido_id: string }[]) => lista.map((x) => x.referido_id);

/** El plazo de la etapa actual ya venció (72 h en «nuevo»; con `dias`, para etapas de plazo más largo). */
const vencer = (id: string, dias = 4) =>
  b.sql(`update public.comercial_referidos set plazo_desde = now() - make_interval(days => $2) where referido_id = $1`,
    [id, dias]);

/** El plazo de 72 h vence HOY (Colombia), más tarde: a mitad de camino entre ahora y la medianoche. */
const vencerHoy = (id: string) =>
  b.sql(`update public.comercial_referidos
            set plazo_desde = now() + (((date_trunc('day', now() at time zone 'America/Bogota') + interval '1 day')
                                         at time zone 'America/Bogota') - now()) / 2 - interval '72 hours'
          where referido_id = $1`, [id]);

const whatsapp = (id: string, resultado: string, quien: Quien) =>
  como(quien, `select public.comercial_registrar_nota($1, 'whatsapp', $2, null)`, [id, resultado]);

/** Lleva el referido a «agendado» con una presentación dentro de `enMinutos`. Devuelve el id de la cita. */
async function agendar(id: string, quien: Quien, enMinutos: number) {
  await whatsapp(id, "respondio", quien);
  const [{ c }] = await como<{ c: string }>(quien,
    `select public.comercial_agendar_cita($1, 'presentacion', now() + make_interval(mins => $2), 30, null,
                                          'https://meet.example.com/x', null, true) as c`, [id, enMinutos]);
  return c;
}

/** Mueve la cita a hoy a las 23:00 (Colombia). */
const citaHoy = (citaId: string) =>
  b.sql(`update public.comercial_citas
            set inicio = date_trunc('day', now() at time zone 'America/Bogota') at time zone 'America/Bogota' + interval '23 hours'
          where id = $1`, [citaId]);

const correos = (quien: Quien, resumen: boolean | null, recordatorio: boolean | null, por = admin) =>
  como(por, `select public.cambiar_correos_comercial($1, $2, $3)`, [quien.uid, resumen, recordatorio]);

before(async () => {
  b = await crearBasePrueba();
  admin = await crearSuperAdmin("admin1@empresa-prueba.co");
});
after(() => b.cerrar());

beforeEach(async () => {
  n++;
  ref = await crearReferente(b, { correo: `referente${n}@empresa-prueba.co`, cuenta_dropi: `tiendaref${n}` });
});

// ---------------------------------------------------------------------
// Lo pendiente de cada comercial
// ---------------------------------------------------------------------
test("resumen: vencidos, vencen hoy y nuevos sin contactar (cada uno en una sola lista), solo lo suyo", async () => {
  const com = await crearComercial(`com${n}@empresa-prueba.co`);
  const otro = await crearComercial(`otro${n}@empresa-prueba.co`);
  const vencido = await referidoDe(com, "venc");
  await vencer(vencido);
  const hoy = await referidoDe(com, "hoy");
  await vencerHoy(hoy);
  const nuevo = await referidoDe(com, "nuevo");
  // Nuevo al que ya le escribió (sin respuesta): no es «sin contactar» y vence en 3 días
  const escrito = await referidoDe(com, "escrito");
  await whatsapp(escrito, "no_respondio", com);
  // Contactado (con plazo para agendar en 5 días): nada que avisar hoy
  const contactado = await referidoDe(com, "contactado");
  await whatsapp(contactado, "respondio", com);
  // De otro comercial y sin asignar: no aparecen
  const ajeno = await referidoDe(otro, "ajeno");
  await vencer(ajeno);
  const sinAsignar = await referidoDe(null, "sinasig");
  await vencer(sinAsignar);

  const r = await resumenDe(com);
  assert.deepEqual(idsDe(r.vencidos), [vencido]);
  assert.deepEqual(idsDe(r.vencen_hoy), [hoy]);
  assert.deepEqual(idsDe(r.nuevos), [nuevo]);
  assert.deepEqual(r.citas_hoy, []);
  assert.equal(r.vencidos[0].etapa, "nuevo");
  assert.equal(r.vencidos[0].nombre, "Ana María Torres");
  assert.ok(new Date(r.vencidos[0].vence_en!).getTime() < Date.now());
  const vence = new Date(r.vencen_hoy[0].vence_en!).getTime();
  assert.ok(vence > Date.now());

  // Sin datos de contacto ni bonos
  for (const lista of [r.vencidos, r.vencen_hoy, r.nuevos]) {
    for (const x of lista) {
      assert.deepEqual(Object.keys(x).sort(), ["cita_inicio", "etapa", "nombre", "pago_informado", "referido_id", "vence_en"]);
    }
  }

  // El otro comercial solo ve el suyo
  const r2 = await resumenDe(otro);
  assert.deepEqual(idsDe(r2.vencidos), [ajeno]);
  assert.deepEqual([...r2.vencen_hoy, ...r2.nuevos], []);
});

test("resumen: con «ve_todos» igual solo trae sus asignados; nunca los que ya eran clientes", async () => {
  const com = await crearComercial(`todos${n}@empresa-prueba.co`, true);
  const otro = await crearComercial(`otro${n}@empresa-prueba.co`);
  const ajeno = await referidoDe(otro, "ajeno");
  await vencer(ajeno);
  const mio = await referidoDe(com, "mio");
  const cliente = await referidoDe(com, "cliente");
  await vencer(cliente);
  await b.sql(`update public.comercial_referidos set etapa = 'ya_cliente' where referido_id = $1`, [cliente]);

  const r = await resumenDe(com);
  assert.deepEqual(idsDe(r.vencidos), []);
  assert.deepEqual(idsDe(r.nuevos), [mio]);
});

test("resumen: citas de hoy de sus referidos, con la hora (las de otro día o canceladas no)", async () => {
  const com = await crearComercial(`citas${n}@empresa-prueba.co`);
  const otro = await crearComercial(`otro${n}@empresa-prueba.co`);
  const conCita = await referidoDe(com, "cita");
  const cita = await agendar(conCita, com, 24 * 60);
  await citaHoy(cita);
  const manana = await referidoDe(com, "manana");
  await agendar(manana, com, 48 * 60);
  const cancelada = await referidoDe(com, "cancelada");
  const citaCancelada = await agendar(cancelada, com, 24 * 60);
  await citaHoy(citaCancelada);
  await b.sql(`update public.comercial_citas set estado = 'cancelada' where id = $1`, [citaCancelada]);
  const ajeno = await referidoDe(otro, "ajeno");
  await citaHoy(await agendar(ajeno, otro, 24 * 60));

  const r = await resumenDe(com);
  assert.equal(r.citas_hoy.length, 1);
  const c = r.citas_hoy[0];
  assert.equal(c.cita_id, cita);
  assert.equal(c.referido_id, conCita);
  assert.equal(c.tipo, "presentacion");
  assert.equal(c.etapa, "agendado");
  assert.equal(c.duracion_min, 30);
  assert.deepEqual(Object.keys(c).sort(), ["cita_id", "duracion_min", "etapa", "inicio", "nombre", "referido_id", "tipo"]);
  // Con cita, «agendado» no está vencido: no cuenta como pendiente
  assert.deepEqual([...r.vencidos, ...r.vencen_hoy, ...r.nuevos], []);
});

test("resumen: en activación con el pago informado lo marca (sin montos)", async () => {
  const com = await crearComercial(`pago${n}@empresa-prueba.co`);
  const id = await referidoDe(com, "pago");
  await agendar(id, com, -60);
  await como(com, `select public.comercial_cambiar_etapa($1, 'presentacion_hecha', null, null, null)`, [id]);
  await como(com, `select public.comercial_cambiar_etapa($1, 'en_activacion', null, null, null)`, [id]);
  await vencer(id, 20); // «En activación»: 15 días
  await como(com, `select public.comercial_informar_pago($1, 'Pagó por transferencia')`, [id]);
  const r = await resumenDe(com);
  assert.deepEqual(idsDe(r.vencidos), [id]);
  assert.equal(r.vencidos[0].etapa, "en_activacion");
  assert.equal(r.vencidos[0].pago_informado, true);
});

// ---------------------------------------------------------------------
// A quién se envía y cómo se activa
// ---------------------------------------------------------------------
test("destinatarios: comerciales activos con el correo activado; el super_admin lo cambia por comercial (con historial)", async () => {
  const com = await crearComercial(`dest${n}@empresa-prueba.co`);
  const destinatarios = async () =>
    (await comoServidor<{ user_id: string; correo: string }>(`select * from public.comercial_destinatarios_resumen()`))
      .map((d) => d.correo);
  assert.ok((await destinatarios()).includes(com.email), "por defecto lo recibe");
  assert.ok(!(await destinatarios()).includes(admin.email), "un super_admin recibe el suyo, no este");

  await correos(com, false, null);
  assert.ok(!(await destinatarios()).includes(com.email));
  const [h] = await b.sql<{ accion: string; usuario_correo: string; detalle: Record<string, unknown> }>(
    `select accion, usuario_correo, detalle from public.usuarios_comerciales_historial
      where user_id = $1 order by id desc limit 1`, [com.uid]);
  assert.equal(h.accion, "Correos cambiados");
  assert.equal(h.usuario_correo, admin.email);
  assert.deepEqual(h.detalle, {
    resumen_diario: { antes: true, despues: false },
    recordatorio_citas: { antes: false, despues: false },
  });
  await assert.rejects(correos(com, false, null), /No hay cambios/);

  await correos(com, true, null);
  assert.ok((await destinatarios()).includes(com.email));
  // Sin acceso, no lo recibe
  await como(admin, `select public.cambiar_comercial($1, false, null)`, [com.uid]);
  assert.ok(!(await destinatarios()).includes(com.email));
});

test("solo el super_admin cambia los correos; nadie con sesión lee los pendientes ni los destinatarios", async () => {
  const com = await crearComercial(`permiso${n}@empresa-prueba.co`);
  await assert.rejects(correos(com, false, null, com), /Solo un super_admin/);
  await assert.rejects(
    b.como({ rol: "authenticated", uid: ref.id, email: `referente${n}@empresa-prueba.co` },
      `select public.cambiar_correos_comercial($1, false, null)`, [com.uid]), /Solo un super_admin/);
  await assert.rejects(b.como({ rol: "anon" }, `select public.cambiar_correos_comercial($1, false, null)`, [com.uid]),
    /permission denied/);
  for (const quien of [admin, com]) {
    await assert.rejects(como(quien, `select public.comercial_resumen_de($1)`, [com.uid]), /permission denied/);
    await assert.rejects(como(quien, `select * from public.comercial_destinatarios_resumen()`), /permission denied/);
    await assert.rejects(como(quien, `select * from public.comercial_recordatorios_pendientes(now())`), /permission denied/);
    await assert.rejects(como(quien, `select * from public.correos_comerciales`), /permission denied/);
  }
});

// ---------------------------------------------------------------------
// Registro de envíos
// ---------------------------------------------------------------------
test("registro: un resumen por persona y día (un error se puede reintentar) y se ve en /admin", async () => {
  const com = await crearComercial(`registro${n}@empresa-prueba.co`);
  const reservar = () =>
    comoServidor<{ id: number }>(`insert into public.correos_comerciales (tipo, user_id) values ('resumen', $1) returning id`,
      [com.uid]);
  const [{ id }] = await reservar();
  await comoServidor(`update public.correos_comerciales set estado = 'error', error = 'SMTP caído' where id = $1`, [id]);
  const [{ id: id2 }] = await reservar();
  await assert.rejects(reservar(), /duplicate key|unique/, "el mismo día no se repite");
  await comoServidor(`update public.correos_comerciales
                         set estado = 'enviado', cifras = '{"pendientes": 3, "citasHoy": 1}', terminado_en = now()
                       where id = $1`, [id2]);

  const lista = await como<{ correo: string; recibe_resumen: boolean; recordatorio_citas: boolean;
    ultimo_resumen: { estado: string; cifras: Record<string, number> } }>(admin, `select * from public.listar_comerciales()`);
  const fila = lista.find((x) => x.correo === com.email)!;
  assert.equal(fila.recibe_resumen, true);
  assert.equal(fila.recordatorio_citas, false);
  assert.equal(fila.ultimo_resumen.estado, "enviado");
  assert.deepEqual(fila.ultimo_resumen.cifras, { pendientes: 3, citasHoy: 1 });
  await assert.rejects(como(com, `select * from public.listar_comerciales()`), /Solo un super_admin/);
});

// ---------------------------------------------------------------------
// Recordatorio 1 hora antes
// ---------------------------------------------------------------------
test("recordatorio: solo con la opción activada, citas próximas y una vez por cita y hora", async () => {
  const com = await crearComercial(`recuerda${n}@empresa-prueba.co`);
  const id = await referidoDe(com, "recuerda");
  const cita = await agendar(id, com, 40);
  const lejos = await referidoDe(com, "lejos");
  await agendar(lejos, com, 5 * 60);

  const pendientes = async () =>
    (await comoServidor<{ cita_id: string; inicio: string; correo: string; nombre: string }>(
      `select * from public.comercial_recordatorios_pendientes(now() + interval '75 minutes')`))
      .filter((x) => x.correo === com.email);

  assert.deepEqual(await pendientes(), [], "desactivado por defecto");
  await correos(com, null, true);
  let p = await pendientes();
  assert.deepEqual(p.map((x) => x.cita_id), [cita], "solo la que empieza dentro de la ventana");

  await comoServidor(`insert into public.correos_comerciales (tipo, user_id, cita_id, cita_inicio, estado)
                      values ('recordatorio', $1, $2, $3, 'enviado')`, [com.uid, cita, p[0].inicio]);
  assert.deepEqual(await pendientes(), [], "ya se recordó");
  await assert.rejects(
    comoServidor(`insert into public.correos_comerciales (tipo, user_id, cita_id, cita_inicio)
                  values ('recordatorio', $1, $2, $3)`, [com.uid, cita, p[0].inicio]), /duplicate key|unique/);

  // Si la cita cambia de hora, se recuerda otra vez
  await b.sql(`update public.comercial_citas set inicio = inicio + interval '10 minutes' where id = $1`, [cita]);
  p = await pendientes();
  assert.deepEqual(p.map((x) => x.cita_id), [cita]);

  // Cancelada o con el recordatorio desactivado: nada
  await correos(com, null, false);
  assert.deepEqual(await pendientes(), []);
});
