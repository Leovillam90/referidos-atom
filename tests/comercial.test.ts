/**
 * npm test — gestión comercial, la parte que no necesita base de datos:
 * fechas en hora de Colombia, plantillas de WhatsApp, evento .ics,
 * semáforo de plazos, siguiente paso por etapa, arrastrar y soltar,
 * no efectivos y filtros, contadores y columnas del embudo.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COLUMNAS_EMBUDO,
  ETAPAS,
  FILA_ACTIVADO,
  FILA_PROCESO,
  MENSAJE_ACTIVADO,
  destinoReactivar,
  duracion,
  movimiento,
  noEfectivoPermitido,
  numeroEtapa,
  puedeReactivar,
  sePuedeEscribir,
  semaforo,
  siguientePaso,
  soloConsulta,
} from "../src/lib/comercial/etapas";
import { diaColombia, isoALocalColombia, localColombiaAIso, semanaColombia } from "../src/lib/comercial/fechas";
import { CLAVES_PLANTILLA, SUGERIDA_EN, llenarPlantilla, PLANTILLA_POR_ETAPA, primerNombre } from "../src/lib/comercial/plantillas";
import { eventoIcs, textoIcs } from "../src/lib/comercial/ics";
import {
  agruparPorColumna,
  aplicarFiltros,
  enEtapaDesde,
  contadores,
  filtrosAUrl,
  iniciales,
  leerFiltros,
  ordenarParaTrabajar,
  resumenTablero,
  FILTROS_VACIOS,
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
  for (const c of CLAVES_PLANTILLA) assert.ok(SUGERIDA_EN[c], `falta «se sugiere en» para ${c}`);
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
    tipo: "proveedor",
    plan_solicitado: "experto",
    plan_nombre: "Plan Experto",
    estado_bono: "estimado",
    bono_estimado: 100000,
    registrado_en: new Date(AHORA - DIA).toISOString(),
    referente_id: "ref-1",
    referente_nombre: "Juan",
    etapa: "nuevo",
    etapa_desde: new Date(AHORA - DIA).toISOString(),
    etapa_previa: null,
    no_efectivo_motivo: null,
    responsable_id: null,
    ultimo_contacto_en: null,
    ultima_gestion_en: null,
    creado_en: new Date(AHORA - DIA).toISOString(),
    pago_informado_en: null,
    plazo_desde: new Date(AHORA - DIA).toISOString(),
    plazo_vence_en: new Date(AHORA + 2 * DIA).toISOString(),
    cita_inicio: null,
    cita_tipo: null,
    intentos_sin_respuesta: 0,
    sugerir_no_contesta: false,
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

test("SIGUIENTE PASO: una frase y un botón por etapa; marcar la cita solo después de su hora", () => {
  const p = (etapa: FilaComercial["etapa"], extra: Partial<FilaComercial> = {}, admin = false) =>
    siguientePaso(fila({ etapa, ...extra }), admin, AHORA);
  assert.equal(p("nuevo").tipo, "whatsapp");
  assert.match(p("nuevo").frase, /tienes 2 días/);
  assert.equal(p("contactado").tipo, "agendar");
  const antes = p("agendado", { cita_inicio: new Date(AHORA + HORA).toISOString() });
  assert.ok(antes.tipo === "marcar" && !antes.habilitada);
  const despues = p("agendado", { cita_inicio: new Date(AHORA - HORA).toISOString() });
  assert.ok(despues.tipo === "marcar" && despues.habilitada && despues.etapa === "presentacion_hecha");
  assert.equal(p("presentacion_hecha").tipo, "avanzar");
  const esperando = p("en_activacion", { pago_informado_en: new Date(AHORA).toISOString() });
  assert.ok(esperando.tipo === "esperando" && esperando.pagoInformado);
  assert.equal(p("activado").tipo, "capacitacion");
  const cap = p("capacitacion_agendada", { cita_inicio: new Date(AHORA - HORA).toISOString() });
  assert.ok(cap.tipo === "marcar" && cap.etapa === "capacitado" && cap.habilitada);
  assert.equal(p("capacitado").tipo, "resumen");
  assert.equal(p("no_requiere_capacitacion").tipo, "resumen");
  const re = p("no_interesado", { etapa_previa: "agendado" });
  assert.ok(re.tipo === "reactivar" && re.puede && re.destino === "contactado", "Agendado vuelve a Contactado (su cita se cerró)");
  const nc = p("no_contactar", { etapa_previa: "nuevo" });
  assert.ok(nc.tipo === "reactivar" && !nc.puede, "solo el super admin reactiva «No contactar»");
  const ncAdmin = p("no_contactar", { etapa_previa: "nuevo" }, true);
  assert.ok(ncAdmin.tipo === "reactivar" && ncAdmin.puede);
});

test("no efectivos: desde qué etapa se puede pasar y a dónde vuelve al reactivar", () => {
  assert.equal(noEfectivoPermitido("nuevo", "no_contesta"), null);
  assert.equal(noEfectivoPermitido("en_activacion", "no_se_activo"), null);
  assert.ok(noEfectivoPermitido("contactado", "no_se_activo"));
  assert.ok(noEfectivoPermitido("nuevo", "no_asistio"));
  assert.ok(noEfectivoPermitido("activado", "no_interesado"), "después de Activado ya no");
  assert.ok(noEfectivoPermitido("no_contesta", "no_interesado"));
  assert.equal(destinoReactivar(null), "nuevo");
  assert.equal(destinoReactivar("en_activacion"), "en_activacion");
  assert.equal(puedeReactivar("ya_cliente", true), false, "«Ya cliente» nunca se reactiva");
  assert.equal(puedeReactivar("no_contactar", false), false);
  assert.equal(puedeReactivar("no_contesta", false), true);
  assert.equal(sePuedeEscribir("no_contactar"), false);
  assert.equal(sePuedeEscribir("ya_cliente"), false);
  assert.equal(sePuedeEscribir("activado"), true, "después de Activado se le escribe por la capacitación");
  assert.ok(soloConsulta("capacitado") && soloConsulta("no_requiere_capacitacion") && soloConsulta("ya_cliente"));
});

test("arrastrar y soltar: solo a la columna siguiente, Activado bloqueado, datos por modal", () => {
  const m = (etapa: FilaComercial["etapa"], hacia: FilaComercial["etapa"], extra: Partial<FilaComercial> = {}, admin = false) =>
    movimiento(fila({ etapa, ...extra }), hacia, admin);
  assert.deepEqual(m("nuevo", "contactado"), { tipo: "directo", etapa: "contactado" });
  assert.deepEqual(m("contactado", "agendado"), { tipo: "cita", cita: "presentacion" });
  assert.deepEqual(m("agendado", "presentacion_hecha"), { tipo: "directo", etapa: "presentacion_hecha" });
  assert.equal(m("nuevo", "agendado")?.tipo, "bloqueado", "no se saltan etapas");
  assert.equal(m("agendado", "contactado")?.tipo, "bloqueado", "no se retrocede");
  assert.deepEqual(m("en_activacion", "activado"), { tipo: "bloqueado", mensaje: MENSAJE_ACTIVADO });
  assert.deepEqual(m("presentacion_hecha", "activado", {}, true), { tipo: "bloqueado", mensaje: MENSAJE_ACTIVADO },
    "ni el super admin: Activado solo por Activaciones");
  assert.deepEqual(m("activado", "capacitacion_agendada"), { tipo: "cita", cita: "capacitacion" });
  assert.deepEqual(m("activado", "no_requiere_capacitacion"), { tipo: "sin_capacitacion" });
  assert.equal(m("activado", "en_activacion")?.tipo, "bloqueado");
  assert.equal(m("activado", "no_interesado")?.tipo, "bloqueado");
  assert.deepEqual(m("capacitacion_agendada", "capacitado"), { tipo: "directo", etapa: "capacitado" });
  assert.equal(m("capacitado", "activado")?.tipo, "bloqueado");
  assert.deepEqual(m("contactado", "no_interesado"), { tipo: "no_efectivo", estado: "no_interesado" });
  assert.equal(m("contactado", "no_se_activo")?.tipo, "bloqueado");
  assert.deepEqual(m("no_contesta", "nuevo", { etapa_previa: "nuevo" }), { tipo: "reactivar", destino: "nuevo" });
  assert.equal(m("no_contesta", "contactado", { etapa_previa: "nuevo" })?.tipo, "bloqueado", "vuelve a su etapa anterior");
  assert.equal(m("no_contactar", "nuevo", { etapa_previa: "nuevo" })?.tipo, "bloqueado");
  assert.equal(m("no_contactar", "nuevo", { etapa_previa: "nuevo" }, true)?.tipo, "reactivar");
  assert.equal(m("ya_cliente", "nuevo", {}, true)?.tipo, "bloqueado");
  assert.equal(m("nuevo", "nuevo"), null);
});

test("contadores, orden de trabajo y columnas con la suma de bonos", () => {
  const hoyTarde = new Date(AHORA + 5 * HORA).toISOString(); // miércoles 3:00 p. m. Colombia
  const cita = (inicio: string) => ({ id: "c", tipo: "presentacion" as const, inicio, duracion_min: 30, responsable_id: null });
  const filas = [
    fila({ nombre: "Verde", plazo_vence_en: new Date(AHORA + 3 * DIA).toISOString() }),
    fila({ nombre: "HoyAmarillo", plazo_vence_en: hoyTarde }),
    fila({ nombre: "Vencido2", plazo_vence_en: new Date(AHORA - HORA).toISOString() }),
    fila({ nombre: "Vencido1", plazo_vence_en: new Date(AHORA - 2 * DIA).toISOString() }),
    fila({ nombre: "Cita", etapa: "agendado", citas: [cita(hoyTarde)], plazo_vence_en: null }),
    fila({ nombre: "NoContesta", etapa: "no_contesta", plazo_vence_en: new Date(AHORA - DIA).toISOString() }),
    fila({ nombre: "Activado", etapa: "activado", plazo_vence_en: null, bono_estimado: 250000 }),
  ];
  assert.deepEqual(contadores(filas, AHORA), { vencidos: 2, vencenHoy: 1, citasHoy: 1 }, "los no efectivos no cuentan");
  const nuevos = ordenarParaTrabajar(filas.filter((f) => f.etapa === "nuevo"), AHORA).map((f) => f.nombre);
  assert.deepEqual(nuevos, ["Vencido1", "Vencido2", "HoyAmarillo", "Verde"]);
  const columnas = agruparPorColumna(filas, COLUMNAS_EMBUDO, AHORA);
  assert.deepEqual(columnas.map((c) => c.etapa), COLUMNAS_EMBUDO);
  assert.equal(columnas[0].filas.length, 4);
  assert.equal(columnas[0].bonos, 400000);
  assert.equal(columnas.find((c) => c.etapa === "activado")?.bonos, 250000);
  assert.equal(agruparPorColumna([fila({ bono_estimado: null })], ["nuevo"], AHORA)[0].bonos, 0, "el comercial no recibe bonos");
});

test("filtros del embudo: buscador, responsable, sin asignar, solo vencidos, citas hoy, pago informado", () => {
  const hoy10 = new Date(AHORA + HORA).toISOString();
  const viernes = new Date(AHORA + 2 * DIA).toISOString();
  const cita = (inicio: string) => ({ id: "c", tipo: "presentacion" as const, inicio, duracion_min: 30, responsable_id: null });
  const filas = [
    fila({ nombre: "Ana", etapa: "nuevo", responsable_id: "u2" }),
    fila({ nombre: "Carla", etapa: "agendado", citas: [cita(hoy10)], responsable_id: "u1" }),
    fila({ nombre: "Dario", etapa: "agendado", citas: [cita(viernes)], responsable_id: "u1" }),
    fila({ nombre: "Fabio", etapa: "contactado", plazo_vence_en: new Date(AHORA - HORA).toISOString(), telefono: "573209998877",
      responsable_id: "u1" }),
    fila({ nombre: "Gina Muñoz", etapa: "no_interesado", no_efectivo_motivo: "precio", plazo_vence_en: null }),
    fila({ nombre: "Iris", etapa: "en_activacion", plazo_vence_en: null, responsable_id: "u1",
      pago_informado_en: new Date(AHORA - HORA).toISOString() }),
  ];
  const nombres = (sp: Record<string, string>) => aplicarFiltros(filas, leerFiltros(sp), AHORA).map((f) => f.nombre);

  assert.deepEqual(nombres({ responsable: "u2" }), ["Ana"]);
  assert.deepEqual(nombres({ vista: "sin_asignar" }), ["Gina Muñoz"]);
  assert.deepEqual(nombres({ vista: "vencidos" }), ["Fabio"]);
  assert.deepEqual(nombres({ vencidos: "1", responsable: "u2" }), []);
  assert.deepEqual(nombres({ vista: "citas_hoy" }), ["Carla"]);
  assert.deepEqual(nombres({ citas: "hoy" }), ["Carla"]);
  assert.deepEqual(nombres({ vista: "pago_informado" }), ["Iris"]);
  assert.deepEqual(nombres({ q: "munoz" }), ["Gina Muñoz"]);
  assert.deepEqual(nombres({ q: "999 8877" }), ["Fabio"]);
  assert.equal(nombres({}).length, filas.length);
  assert.equal(filtrosAUrl(FILTROS_VACIOS), "");
  assert.equal(filtrosAUrl({ ...FILTROS_VACIOS, soloVencidos: true, q: "ana" }), "?q=ana&vencidos=1");
  assert.deepEqual(leerFiltros(new URLSearchParams(filtrosAUrl({ ...FILTROS_VACIOS, responsable: "sin", citasHoy: true }))),
    { ...FILTROS_VACIOS, responsable: "sin", citasHoy: true });
});

test("avatar: iniciales del responsable", () => {
  assert.equal(iniciales("ana.perez@atom.co"), "AP");
  assert.equal(iniciales("consultor@atomsolutionsdata.com"), "CO");
  assert.equal(iniciales(null), "?");
});

test("tiempo en la etapa: cuenta desde la asignación si es posterior al cambio de etapa", () => {
  // Registrada el 5 dic 11:00 a. m., asignada el 6 dic 7:51 p. m. (Colombia)
  const r = { etapa_desde: "2026-12-05T16:00:44Z", plazo_desde: "2026-12-07T00:51:34Z" };
  const ahora = Date.parse("2026-12-07T04:00:10Z");
  assert.equal(duracion(ahora - enEtapaDesde(r), true), "3 h");
  assert.equal(duracion(3 * 86_400_000, true), "3 d");
  // Cambió de etapa después de la asignación: cuenta desde el cambio
  assert.equal(enEtapaDesde({ etapa_desde: "2026-12-07T02:00:00Z", plazo_desde: "2026-12-07T00:51:34Z" }), Date.parse("2026-12-07T02:00:00Z"));
});

test("tablero: dos filas numeradas (1–5 y 6–8 con el otro cierre exitoso sin número)", () => {
  assert.deepEqual(FILA_PROCESO.map(numeroEtapa), [1, 2, 3, 4, 5]);
  assert.deepEqual(FILA_ACTIVADO.map(numeroEtapa), [6, 7, 8, null]);
  assert.deepEqual([...FILA_PROCESO, ...FILA_ACTIVADO].slice(0, 8), COLUMNAS_EMBUDO);
  assert.equal(numeroEtapa("no_contesta"), null);
});

test("resumen del tablero: activados este mes, capacitados y conversión Nuevo → Activado", () => {
  const esteMes = new Date(AHORA - 2 * DIA).toISOString();
  const mesPasado = new Date(AHORA - 40 * DIA).toISOString();
  const r = resumenTablero([
    fila({ etapa: "nuevo" }),
    fila({ etapa: "no_contesta" }),
    fila({ etapa: "activado", activado_en: esteMes, bono_estimado: 80000 }),
    fila({ etapa: "capacitado", activado_en: esteMes, bono_estimado: 20000 }),
    fila({ etapa: "no_requiere_capacitacion", activado_en: mesPasado }),
    // Base sin actualizar (sin activado_en): cuenta el cambio a «Activado»
    fila({ etapa: "activado", etapa_desde: esteMes, bono_estimado: null }),
    fila({ etapa: "ya_cliente" }),
  ], AHORA);
  assert.equal(r.activadosMes, 3);
  assert.equal(r.bonosMes, 100000);
  assert.equal(r.capacitados, 1);
  assert.equal(r.activados, 4);
  assert.equal(r.total, 6, "sin «Ya cliente»");
  assert.equal(r.conversion, 67);
  assert.equal(resumenTablero([], AHORA).conversion, null);
});
