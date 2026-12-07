/**
 * npm test — correos del equipo comercial (contenido): «Tu gestión de hoy»
 * y el recordatorio 1 hora antes de una cita. No envía nada ni usa la base.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accionPendiente,
  armarResumenComercial,
  asuntoResumenComercial,
  cifrasResumenComercial,
  correoRecordatorioCita,
  correoResumenComercial,
  hayPendientesComercial,
  MAX_POR_SECCION,
  type EntradaResumenComercial,
  type PendienteEntrada,
} from "../src/lib/resumen-comercial-correo";

const AHORA = new Date("2026-12-07T14:00:00Z"); // lunes 7 dic 2026, 9:00 a. m. Colombia
const HORA = 3_600_000;
const en = (horas: number) => new Date(AHORA.getTime() + horas * HORA).toISOString();

const pendiente = (extra: Partial<PendienteEntrada>): PendienteEntrada => ({
  referido_id: crypto.randomUUID(),
  nombre: "Ana María Torres",
  etapa: "nuevo",
  vence_en: en(48),
  cita_inicio: null,
  pago_informado: false,
  ...extra,
});

const VACIO: EntradaResumenComercial = { vencidos: [], vencen_hoy: [], nuevos: [], citas_hoy: [] };

test("asunto: «Tu gestión de hoy: X pendientes y Y citas» (con singular)", () => {
  const r = armarResumenComercial({
    ...VACIO,
    vencidos: [pendiente({ vence_en: en(-5) })],
    nuevos: [pendiente({}), pendiente({})],
    citas_hoy: [{ cita_id: "c1", referido_id: "r9", nombre: "Luis Gómez", etapa: "agendado", tipo: "presentacion", inicio: en(5), duracion_min: 30 }],
  }, AHORA);
  assert.equal(asuntoResumenComercial(r), "Tu gestión de hoy: 3 pendientes y 1 cita");
  assert.equal(
    asuntoResumenComercial(armarResumenComercial({ ...VACIO, vencen_hoy: [pendiente({ vence_en: en(3) })] }, AHORA)),
    "Tu gestión de hoy: 1 pendiente y 0 citas",
  );
  assert.deepEqual(cifrasResumenComercial(r), { pendientes: 3, vencidos: 1, vencenHoy: 0, nuevos: 2, citasHoy: 1 });
});

test("sin nada pendiente ni citas no se envía", () => {
  assert.equal(hayPendientesComercial(armarResumenComercial(VACIO, AHORA)), false);
  const soloCita = armarResumenComercial({
    ...VACIO,
    citas_hoy: [{ cita_id: "c1", referido_id: "r1", nombre: "Ana", etapa: "agendado", tipo: "capacitacion", inicio: en(2), duracion_min: 45 }],
  }, AHORA);
  assert.equal(hayPendientesComercial(soloCita), true);
});

test("qué hay que hacer: la frase del siguiente paso, con el plazo", () => {
  const t = AHORA.getTime();
  assert.equal(accionPendiente(pendiente({ vence_en: en(-3) }), t), "Escríbele por WhatsApp (venció hace 3 h)");
  assert.equal(accionPendiente(pendiente({ etapa: "contactado", vence_en: en(5) }), t), "Agenda la presentación (tienes 5 h)");
  assert.equal(
    accionPendiente(pendiente({ etapa: "agendado", vence_en: en(-2), cita_inicio: en(-26) }), t),
    "Marcar presentación hecha · Presentación ayer 7:00 a. m. (venció hace 2 h)",
  );
  assert.match(accionPendiente(pendiente({ etapa: "en_activacion", vence_en: en(-24) }), t), /Ya pagó: avisar al super admin.*venció hace 24 h/);
  assert.match(accionPendiente(pendiente({ etapa: "en_activacion", vence_en: en(-24), pago_informado: true }), t), /Ya informaste el pago/);
});

test("correo: secciones en orden, nombre parcial con enlace a la ficha, sin datos de contacto ni montos", () => {
  const vencido = pendiente({ nombre: "Ana María Torres", vence_en: en(-5) });
  const hoy = pendiente({ nombre: "<script>Pedro</script> Ruiz", etapa: "contactado", vence_en: en(6) });
  const nuevo = pendiente({ nombre: "Carla Díaz", vence_en: en(60) });
  const r = armarResumenComercial({
    vencidos: [vencido],
    vencen_hoy: [hoy],
    nuevos: [nuevo],
    citas_hoy: [{ cita_id: "c1", referido_id: "r9", nombre: "Luis Gómez Pardo", etapa: "agendado", tipo: "presentacion", inicio: "2026-12-07T19:30:00Z", duracion_min: 30 }],
  }, AHORA);
  const { asunto, html, texto } = correoResumenComercial(r);
  assert.equal(asunto, "Tu gestión de hoy: 3 pendientes y 1 cita");

  const orden = ["🔴 Vencidos", "🟡 Vencen hoy", "🆕 Nuevos sin contactar", "📅 Citas de hoy", "Abrir mi embudo"].map((s) => html.indexOf(s));
  assert.ok(orden.every((i) => i > 0), "están todas las secciones y el botón");
  assert.deepEqual([...orden].sort((a, b) => a - b), orden, "en orden");

  assert.match(html, /Ana T\./);
  assert.doesNotMatch(html, /María Torres/, "nombre parcial");
  assert.match(html, new RegExp(`/admin/comercial/ficha/${vencido.referido_id}`));
  assert.match(html, /\/admin\/comercial"/, "botón al embudo");
  assert.match(html, /2:30 p\.\s?m\. · Presentación \(Agendado\)/);
  assert.doesNotMatch(html, /<script>/, "los nombres se escapan");
  assert.doesNotMatch(html + texto, /\$|COP|bono|@|573\d{9}/i, "sin montos, correos ni celulares");
  assert.match(texto, /VENCIDOS \(1\)/);
  assert.match(texto, /Abrir mi embudo: .*\/admin\/comercial/);
});

test(`correo: máximo ${MAX_POR_SECCION} por sección y «y N más»`, () => {
  const muchos = Array.from({ length: MAX_POR_SECCION + 4 }, () => pendiente({}));
  const { html } = correoResumenComercial(armarResumenComercial({ ...VACIO, nuevos: muchos }, AHORA));
  assert.equal((html.match(/\/admin\/comercial\/ficha\//g) ?? []).length, MAX_POR_SECCION);
  assert.match(html, /Y 4 más en/);
});

test("recordatorio de cita: hora, tipo y enlace a la ficha, sin datos de contacto", () => {
  const { asunto, html, texto } = correoRecordatorioCita({
    cita_id: "c1", inicio: "2026-12-07T19:30:00Z", tipo: "capacitacion", duracion_min: 45,
    referido_id: "r1", nombre: "Ana María Torres", etapa: "capacitacion_agendada",
  });
  assert.match(asunto, /A las 2:30 p\.\s?m\.: capacitación con Ana T\./);
  assert.match(html, /\/admin\/comercial\/ficha\/r1/);
  assert.match(texto, /45 min/);
  assert.doesNotMatch(html + texto, /María Torres|@|\$/);
});
