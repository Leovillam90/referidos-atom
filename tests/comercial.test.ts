/**
 * npm test — gestión comercial, la parte que no necesita base de datos:
 * fechas en hora de Colombia, plantillas de WhatsApp, evento .ics,
 * filtros de la lista, alertas en rojo y etapas permitidas.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { alertaFicha, enEmbudo, etapasDisponibles, ETAPAS, ETAPAS_EMBUDO, sePuedeContactar } from "../src/lib/comercial/etapas";
import { diaColombia, isoALocalColombia, localColombiaAIso, semanaColombia } from "../src/lib/comercial/fechas";
import { llenarPlantilla, PLANTILLA_POR_ETAPA, primerNombre } from "../src/lib/comercial/plantillas";
import { eventoIcs, textoIcs } from "../src/lib/comercial/ics";
import { aplicarFiltros, filtrosAUrl, leerFiltros, ordenarParaTrabajar, type FilaComercial } from "../src/lib/comercial/filtros";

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
    citas: [],
    ...p,
  };
}

test("alerta en rojo: acción vencida o más de 3 días sin gestión (no en capacitados ni perdidos)", () => {
  const base = { etapa: "contactado" as const, proxima_accion_en: null, ultima_gestion_en: null };
  assert.equal(alertaFicha({ ...base, creado_en: new Date(AHORA - 2 * DIA).toISOString() }, AHORA).roja, false);
  assert.equal(alertaFicha({ ...base, creado_en: new Date(AHORA - 4 * DIA).toISOString() }, AHORA).sinGestion, true);
  assert.equal(
    alertaFicha({ ...base, creado_en: new Date(AHORA - 4 * DIA).toISOString(), ultima_gestion_en: new Date(AHORA - HORA).toISOString() }, AHORA).roja,
    false,
  );
  const vencida = { ...base, creado_en: new Date(AHORA).toISOString(), proxima_accion_en: new Date(AHORA - HORA).toISOString() };
  assert.equal(alertaFicha(vencida, AHORA).vencida, true);
  assert.equal(alertaFicha({ ...vencida, etapa: "perdido" }, AHORA).roja, false);
  assert.equal(alertaFicha({ ...vencida, etapa: "capacitado", creado_en: new Date(0).toISOString() }, AHORA).roja, false);
});

test("filtros de la lista: etapa, responsable, sin contactar, vencidas, citas, pago informado, búsqueda", () => {
  const hoy10 = new Date(AHORA + HORA).toISOString();
  const viernes = new Date(AHORA + 2 * DIA).toISOString();
  const proximaSemana = new Date(AHORA + 6 * DIA).toISOString();
  const cita = (inicio: string) => ({ id: "c", tipo: "presentacion" as const, inicio, duracion_min: 30, responsable_id: null });
  const filas = [
    fila({ nombre: "Ana", etapa: "nuevo" }),
    fila({ nombre: "Beto", etapa: "contactado", responsable_id: "u1", ultimo_contacto_en: new Date(AHORA).toISOString() }),
    fila({ nombre: "Carla", etapa: "agendado", citas: [cita(hoy10)], ultimo_contacto_en: new Date(AHORA).toISOString() }),
    fila({ nombre: "Dario", etapa: "agendado", citas: [cita(viernes)], ultimo_contacto_en: new Date(AHORA).toISOString() }),
    fila({ nombre: "Eva", etapa: "agendado", citas: [cita(proximaSemana)], ultimo_contacto_en: new Date(AHORA).toISOString() }),
    fila({ nombre: "Fabio", etapa: "contactado", proxima_accion: "Llamar", proxima_accion_en: new Date(AHORA - HORA).toISOString(),
      ultimo_contacto_en: new Date(AHORA).toISOString(), telefono: "573209998877" }),
    fila({ nombre: "Gina Muñoz", etapa: "perdido", motivo_perdida: "precio" }),
    fila({ nombre: "Iris", etapa: "en_activacion", ultimo_contacto_en: new Date(AHORA).toISOString(),
      pago_informado_en: new Date(AHORA - HORA).toISOString() }),
    // Fuera del embudo: no aparece en «Todas» ni en las vistas rápidas, solo en su pestaña
    fila({ nombre: "Hugo", etapa: "ya_cliente", creado_en: new Date(AHORA - 9 * DIA).toISOString() }),
  ];
  const nombres = (sp: Record<string, string>) => aplicarFiltros(filas, leerFiltros(sp), AHORA).map((f) => f.nombre);

  assert.deepEqual(nombres({ etapa: "agendado" }), ["Carla", "Dario", "Eva"]);
  assert.deepEqual(nombres({ responsable: "u1" }), ["Beto"]);
  assert.deepEqual(nombres({ responsable: "sin", etapa: "contactado" }), ["Fabio"]);
  assert.deepEqual(nombres({ vista: "sin_contactar" }), ["Ana"]);
  assert.deepEqual(nombres({ vista: "vencidas" }), ["Fabio"]);
  assert.deepEqual(nombres({ vista: "citas_hoy" }), ["Carla"]);
  assert.deepEqual(nombres({ vista: "citas_semana" }), ["Carla", "Dario"]);
  assert.deepEqual(nombres({ vista: "pago_informado" }), ["Iris"]);
  assert.deepEqual(nombres({ q: "munoz" }), ["Gina Muñoz"]);
  assert.deepEqual(nombres({ q: "999 8877" }), ["Fabio"]);
  assert.deepEqual(nombres({ etapa: "inventada", vista: "otra" }).length, filas.length - 1);
  assert.ok(!nombres({}).includes("Hugo"));
  assert.ok(!nombres({ vista: "en_rojo" }).includes("Hugo"), "ya_cliente no se marca en rojo");
  assert.ok(!nombres({ vista: "sin_contactar" }).includes("Hugo"));
  assert.deepEqual(nombres({ etapa: "ya_cliente" }), ["Hugo"]);
  assert.equal(filtrosAUrl({ etapa: "todas", vista: "vencidas", responsable: "todos", q: "" }), "?vista=vencidas");

  // Primero los que están en rojo
  assert.equal(ordenarParaTrabajar(filas, AHORA)[0].nombre, "Fabio");
});

test("etapas permitidas a mano: igual que la base de datos", () => {
  assert.ok(!etapasDisponibles("nuevo", null).includes("activado"));
  assert.ok(!etapasDisponibles("nuevo", null).includes("capacitado"));
  assert.ok(!etapasDisponibles("nuevo", null).includes("nuevo"));
  assert.ok(!etapasDisponibles("nuevo", null).includes("ya_cliente"), "«Ya era cliente» no se pone a mano");
  assert.deepEqual(etapasDisponibles("activado", "activado"), ["capacitado"]);
  assert.deepEqual(etapasDisponibles("capacitado", "activado"), ["activado"]);
  assert.deepEqual(etapasDisponibles("ya_cliente", "ya_cliente"), [], "fuera del embudo: no se cambia");
});

test("«Ya era cliente»: fuera del embudo y sin llamar, WhatsApp ni citas", () => {
  assert.ok(!ETAPAS_EMBUDO.includes("ya_cliente"));
  assert.equal(enEmbudo("ya_cliente"), false);
  assert.equal(sePuedeContactar({ etapa: "ya_cliente", no_contactar: false }), false);
  assert.equal(sePuedeContactar({ etapa: "nuevo", no_contactar: true }), false);
  assert.equal(sePuedeContactar({ etapa: "nuevo", no_contactar: false }), true);
});
