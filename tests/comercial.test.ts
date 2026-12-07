/**
 * npm test — gestión comercial, la parte que no necesita base de datos:
 * fechas en hora de Colombia, plantillas de WhatsApp, evento .ics,
 * filtros de la lista, semáforo de plazos, botón principal por etapa y pestañas.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accionPrincipal,
  enEmbudo,
  ETAPAS,
  ETAPAS_EMBUDO,
  pestanaDe,
  semaforo,
  sePuedeContactar,
} from "../src/lib/comercial/etapas";
import { diaColombia, isoALocalColombia, localColombiaAIso, semanaColombia } from "../src/lib/comercial/fechas";
import { llenarPlantilla, PLANTILLA_POR_ETAPA, primerNombre } from "../src/lib/comercial/plantillas";
import { eventoIcs, textoIcs } from "../src/lib/comercial/ics";
import {
  aplicarFiltros,
  contadores,
  filasDePestana,
  filtrosAUrl,
  leerFiltros,
  leerPestana,
  ordenarParaTrabajar,
  type FilaComercial,
} from "../src/lib/comercial/filtros";

const HORA = 3_600_000;
const DIA = 24 * HORA;

test("fechas: el campo datetime-local se lee en hora de Colombia (UTC−5)", () => {
  assert.equal(localColombiaAIso("2026-12-06T14:30"), "2026-12-06T19:30:00.000Z");
  assert.equal(localColombiaAIso("2026-12-06T22:00"), "2026-12-07T03:00:00.000Z");
  assert.equal(localColombiaAIso("2026-02-31T10:00"), null);
  assert.equal(localColombiaAIso("2026-12-06T25:00"), null);
  assert.equal(localColombiaAIso(""), null);
  assert.equal(isoALocalColombia("2026-12-07T03:00:00.000Z"), "2026-12-06T22:00");
  assert.equal(diaColombia("2026-12-07T03:00:00.000Z"), "2026-12-06");
});

test("fechas: la semana va de lunes a domingo en Colombia", () => {
  // Sábado 6 de diciembre de 2026, 23:00 en Colombia (domingo 04:00 UTC)
  const sabadoNoche = Date.parse("2026-12-07T04:00:00Z");
  assert.deepEqual(semanaColombia(sabadoNoche), { lunes: "2026-11-30", domingo: "2026-12-06" });
  const lunes = Date.parse("2026-12-07T15:00:00Z");
  assert.deepEqual(semanaColombia(lunes), { lunes: "2026-12-07", domingo: "2026-12-13" });
});

test("plantillas: se llenan las variables; las que faltan quedan vacías y las desconocidas se ven", () => {
  const t = "Hola {nombre}, soy {asesor}. {referente} te recomendó y te interesa el {plan}. Cita: {fecha_cita} {hora_cita}. {otra}";
  const r = llenarPlantilla(t, { nombre: "Ana", asesor: "laura", referente: "Juan Pérez", plan: "Plan Experto" });
  assert.equal(r, "Hola Ana, soy laura. Juan Pérez te recomendó y te interesa el Plan Experto. Cita:. {otra}");
  assert.equal(primerNombre("  ANA maría "), "Ana");
  assert.equal(primerNombre(null), "");
  for (const e of ETAPAS) assert.ok(PLANTILLA_POR_ETAPA[e.id], `falta plantilla sugerida para ${e.id}`);
});

test(".ics: horas en UTC, texto escapado, líneas CRLF de máximo 75 bytes y recordatorio", () => {
  const ics = eventoIcs({
    uid: "abc",
    inicio: "2026-12-06T19:30:00.000Z",
    duracionMin: 45,
    titulo: "Presentación ATOM · Ana; Pérez, hija",
    descripcion: "Línea 1\nLínea 2 ".repeat(10),
    enlace: "https://meet.example.com/abc",
    creadoEn: new Date("2026-12-01T00:00:00Z"),
  });
  assert.ok(ics.includes("DTSTART:20261206T193000Z\r\n"));
  assert.ok(ics.includes("DTEND:20261206T201500Z\r\n"));
  assert.ok(ics.includes("SUMMARY:Presentación ATOM · Ana\\; Pérez\\, hija\r\n"));
  assert.ok(ics.includes("TRIGGER:-PT15M"));
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.endsWith("END:VCALENDAR\r\n"));
  for (const linea of ics.split("\r\n")) {
    assert.ok(new TextEncoder().encode(linea).length <= 75, `línea larga: ${linea}`);
  }
  assert.equal(textoIcs("a\\b"), "a\\\\b");
});

const AHORA = Date.parse("2026-12-09T15:00:00Z"); // miércoles 10:00 en Colombia

function fila(p: Partial<FilaComercial>): FilaComercial {
  return {
    referido_id: crypto.randomUUID(),
    nombre: "Ana Pérez",
    correo: "ana@correo.co",
    telefono: "573104827756",
    plan_solicitado: "experto",
    plan_nombre: "Plan Experto",
    estado_bono: "estimado",
    registrado_en: new Date(AHORA - DIA).toISOString(),
    referente_id: "ref-1",
    referente_nombre: "Juan",
    etapa: "nuevo",
    etapa_desde: new Date(AHORA - DIA).toISOString(),
    motivo_perdida: null,
    responsable_id: null,
    proxima_accion: null,
    proxima_accion_en: null,
    no_contactar: false,
    ultimo_contacto_en: null,
    ultima_gestion_en: null,
    creado_en: new Date(AHORA - DIA).toISOString(),
    pago_informado_en: null,
    plazo_desde: new Date(AHORA - DIA).toISOString(),
    plazo_vence_en: new Date(AHORA + 2 * DIA).toISOString(),
    cita_inicio: null,
    citas: [],
    ...p,
  };
}

test("semáforo: verde a tiempo, amarillo si vence en menos de 24 h, rojo vencido, nada sin plazo", () => {
  assert.equal(semaforo(new Date(AHORA + 2 * DIA).toISOString(), AHORA), "verde");
  assert.equal(semaforo(new Date(AHORA + 23 * HORA).toISOString(), AHORA), "amarillo");
  assert.equal(semaforo(new Date(AHORA - 1000).toISOString(), AHORA), "rojo");
  assert.equal(semaforo(null, AHORA), null);
});

test("UN botón principal por etapa; «Marcar presentación hecha» solo después de la hora de la cita", () => {
  const f = (etapa: FilaComercial["etapa"], extra: Partial<FilaComercial> = {}) =>
    accionPrincipal({ etapa, no_contactar: false, cita_inicio: null, pago_informado_en: null, ...extra }, AHORA);
  assert.equal(f("nuevo").titulo, "Escribir por WhatsApp");
  assert.equal(f("contactado").titulo, "Agendar cita");
  const antes = f("agendado", { cita_inicio: new Date(AHORA + HORA).toISOString() });
  assert.equal(antes.titulo, "Marcar presentación hecha");
  assert.equal(antes.tipo === "presentacion" && antes.habilitada, false);
  const despues = f("agendado", { cita_inicio: new Date(AHORA - HORA).toISOString() });
  assert.equal(despues.tipo === "presentacion" && despues.habilitada, true);
  assert.equal(f("presentacion_hecha").titulo, "Pasar a En activación");
  assert.equal(f("en_activacion").titulo, "Esperando activación");
  assert.equal(f("activado").tipo, "ninguna", "el comercial nunca marca «Activado»");
  assert.equal(f("nuevo", { no_contactar: true }).tipo, "ninguna", "«No contactar» bloquea el WhatsApp");
  assert.equal(f("contactado", { no_contactar: true }).tipo, "ninguna", "y las citas");
});

test("pestañas: pendientes, activados y perdidos (No contactar va con perdidos; «ya era cliente» en ninguna)", () => {
  assert.equal(pestanaDe({ etapa: "agendado", no_contactar: false }), "pendientes");
  assert.equal(pestanaDe({ etapa: "en_activacion", no_contactar: false }), "pendientes");
  assert.equal(pestanaDe({ etapa: "activado", no_contactar: false }), "activados");
  assert.equal(pestanaDe({ etapa: "capacitado", no_contactar: true }), "activados");
  assert.equal(pestanaDe({ etapa: "perdido", no_contactar: false }), "perdidos");
  assert.equal(pestanaDe({ etapa: "nuevo", no_contactar: true }), "perdidos");
  assert.equal(pestanaDe({ etapa: "ya_cliente", no_contactar: false }), null);
  assert.equal(leerPestana({ pestana: "activados" }), "activados");
  assert.equal(leerPestana({ pestana: "otra" }), "pendientes");
});

test("contadores y orden: vencidos primero; vencen hoy y citas de hoy solo de pendientes", () => {
  const hoyTarde = new Date(AHORA + 5 * HORA).toISOString(); // miércoles 3:00 p. m. Colombia
  const cita = (inicio: string) => ({ id: "c", tipo: "presentacion" as const, inicio, duracion_min: 30, responsable_id: null });
  const filas = [
    fila({ nombre: "Verde", plazo_vence_en: new Date(AHORA + 3 * DIA).toISOString() }),
    fila({ nombre: "HoyAmarillo", plazo_vence_en: hoyTarde }),
    fila({ nombre: "Vencido2", plazo_vence_en: new Date(AHORA - HORA).toISOString() }),
    fila({ nombre: "Vencido1", plazo_vence_en: new Date(AHORA - 2 * DIA).toISOString() }),
    fila({ nombre: "Cita", etapa: "agendado", citas: [cita(hoyTarde)], plazo_vence_en: new Date(AHORA + 2 * DIA).toISOString() }),
    fila({ nombre: "SinPlazo", etapa: "presentacion_hecha", plazo_vence_en: null }),
    fila({ nombre: "PerdidoVencido", etapa: "perdido", plazo_vence_en: null }),
    fila({ nombre: "Activado", etapa: "activado", plazo_vence_en: null }),
  ];
  assert.deepEqual(contadores(filas, AHORA), { vencidos: 2, vencenHoy: 1, citasHoy: 1 });
  const orden = ordenarParaTrabajar(filasDePestana(filas, "pendientes"), AHORA).map((f) => f.nombre);
  assert.deepEqual(orden, ["Vencido1", "Vencido2", "HoyAmarillo", "Cita", "Verde", "SinPlazo"]);
  assert.deepEqual(filasDePestana(filas, "activados").map((f) => f.nombre), ["Activado"]);
  assert.deepEqual(filasDePestana(filas, "perdidos").map((f) => f.nombre), ["PerdidoVencido"]);
});

test("filtros de la vista del super_admin: etapa, responsable, sin asignar, vencidos, citas, pago informado, búsqueda", () => {
  const hoy10 = new Date(AHORA + HORA).toISOString();
  const viernes = new Date(AHORA + 2 * DIA).toISOString();
  const proximaSemana = new Date(AHORA + 6 * DIA).toISOString();
  const cita = (inicio: string) => ({ id: "c", tipo: "presentacion" as const, inicio, duracion_min: 30, responsable_id: null });
  const filas = [
    fila({ nombre: "Ana", etapa: "nuevo", responsable_id: "u2" }),
    fila({ nombre: "Beto", etapa: "contactado", responsable_id: "u1" }),
    fila({ nombre: "Carla", etapa: "agendado", citas: [cita(hoy10)], responsable_id: "u1" }),
    fila({ nombre: "Dario", etapa: "agendado", citas: [cita(viernes)], responsable_id: "u1" }),
    fila({ nombre: "Eva", etapa: "agendado", citas: [cita(proximaSemana)], responsable_id: "u1" }),
    fila({ nombre: "Fabio", etapa: "contactado", plazo_vence_en: new Date(AHORA - HORA).toISOString(), telefono: "573209998877",
      responsable_id: "u1" }),
    fila({ nombre: "Gina Muñoz", etapa: "perdido", motivo_perdida: "precio", plazo_vence_en: null }),
    fila({ nombre: "Iris", etapa: "en_activacion", plazo_vence_en: null, responsable_id: "u1",
      pago_informado_en: new Date(AHORA - HORA).toISOString() }),
    fila({ nombre: "Hugo", etapa: "ya_cliente", plazo_vence_en: null }),
  ];
  const nombres = (sp: Record<string, string>) => aplicarFiltros(filas, leerFiltros(sp), AHORA).map((f) => f.nombre);

  assert.deepEqual(nombres({ etapa: "agendado" }), ["Carla", "Dario", "Eva"]);
  assert.deepEqual(nombres({ responsable: "u2" }), ["Ana"]);
  assert.deepEqual(nombres({ responsable: "sin" }), ["Gina Muñoz"]);
  assert.deepEqual(nombres({ vista: "sin_asignar" }), [], "los perdidos sin responsable no cuentan como «sin asignar»");
  assert.deepEqual(nombres({ vista: "vencidos" }), ["Fabio"]);
  assert.deepEqual(nombres({ vista: "citas_hoy" }), ["Carla"]);
  assert.deepEqual(nombres({ vista: "citas_semana" }), ["Carla", "Dario"]);
  assert.deepEqual(nombres({ vista: "pago_informado" }), ["Iris"]);
  assert.deepEqual(nombres({ q: "munoz" }), ["Gina Muñoz"]);
  assert.deepEqual(nombres({ q: "999 8877" }), ["Fabio"]);
  assert.equal(nombres({ etapa: "inventada", vista: "otra" }).length, filas.length - 1);
  assert.ok(!nombres({}).includes("Hugo"));
  assert.deepEqual(nombres({ etapa: "ya_cliente" }), ["Hugo"]);
  assert.equal(filtrosAUrl({ etapa: "todas", vista: "vencidos", responsable: "todos", q: "" }), "?vista=vencidos");
  assert.deepEqual(aplicarFiltros([fila({ nombre: "Nadie", responsable_id: null })], leerFiltros({ vista: "sin_asignar" }), AHORA)
    .map((f) => f.nombre), ["Nadie"]);
});

test("solo se escribe por WhatsApp o se agenda en etapas activas y sin «No contactar»", () => {
  assert.ok(!ETAPAS_EMBUDO.includes("ya_cliente"));
  assert.equal(enEmbudo("ya_cliente"), false);
  assert.equal(sePuedeContactar({ etapa: "ya_cliente", no_contactar: false }), false);
  assert.equal(sePuedeContactar({ etapa: "activado", no_contactar: false }), false);
  assert.equal(sePuedeContactar({ etapa: "perdido", no_contactar: false }), false);
  assert.equal(sePuedeContactar({ etapa: "nuevo", no_contactar: true }), false);
  assert.equal(sePuedeContactar({ etapa: "nuevo", no_contactar: false }), true);
});
