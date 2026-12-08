/**
 * npm test — correo diario de pagos pendientes (contenido y cálculos) y
 * días hábiles de Colombia. No envía nada ni usa la base de datos.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { diasHabilesEntre, domingoDePascua, esDiaHabil, festivosColombia } from "../src/lib/dias-habiles";
import {
  armarResumen,
  asuntoResumen,
  cifrasResumen,
  correoResumenAdmin,
  hayPendientes,
  nombreParcial,
  type BonoPendiente,
  type EntradaResumen,
} from "../src/lib/resumen-admin-correo";

// ---------------------------------------------------------------------
// Días hábiles
// ---------------------------------------------------------------------
test("festivos de Colombia 2026 (Ley Emiliani y Semana Santa)", () => {
  assert.equal(domingoDePascua(2026), "2026-04-05");
  assert.deepEqual([...festivosColombia(2026)].sort(), [
    "2026-01-01", "2026-01-12", "2026-03-23", "2026-04-02", "2026-04-03", "2026-05-01", "2026-05-18",
    "2026-06-08", "2026-06-15", "2026-06-29", "2026-07-20", "2026-08-07", "2026-08-17", "2026-10-12",
    "2026-11-02", "2026-11-16", "2026-12-08", "2026-12-25",
  ]);
  assert.equal(domingoDePascua(2027), "2027-03-28");
});

test("días hábiles: sin fines de semana ni festivos", () => {
  assert.equal(esDiaHabil("2026-11-28"), false); // sábado
  assert.equal(esDiaHabil("2026-11-16"), false); // festivo (Independencia de Cartagena)
  assert.equal(esDiaHabil("2026-11-17"), true);
  assert.equal(diasHabilesEntre("2026-11-27", "2026-11-30"), 1); // viernes → lunes
  assert.equal(diasHabilesEntre("2026-11-13", "2026-11-17"), 1); // viernes → martes (el lunes es festivo)
  assert.equal(diasHabilesEntre("2026-11-30", "2026-11-30"), 0);
  assert.equal(diasHabilesEntre("2026-12-01", "2026-11-30"), 0);
  assert.equal(diasHabilesEntre("2026-12-31", "2027-01-04"), 1); // 1 de enero festivo, fin de semana
});

// ---------------------------------------------------------------------
// Contenido del correo
// ---------------------------------------------------------------------
const AHORA = new Date("2026-11-30T14:00:00Z"); // lunes 30 nov 2026, 9:00 a. m. Colombia

const bono = (extra: Partial<BonoPendiente>): BonoPendiente => ({
  id: crypto.randomUUID(),
  referenteId: "r1",
  referenteNombre: "Juan Carlos Pérez Gómez",
  referenteWallet: true,
  referidoNombre: "Ana María Torres",
  bono: 80000,
  porPagarDesde: "2026-11-25T15:00:00Z",
  ...extra,
});

const sinAlertas = { autoReferidos: 0, telefonosSospechosos: 0, sinCruce7Dias: 0, pagadosConRiesgo: 0 };

const entrada = (extra: Partial<EntradaResumen> = {}): EntradaResumen => ({
  bonos: [],
  pagadoEsteMes: {},
  smmlv: 1750905,
  alertas: sinAlertas,
  ...extra,
});

test("nombres parciales: solo el primer nombre y la inicial del apellido", () => {
  assert.equal(nombreParcial("Juan Carlos Pérez Gómez"), "Juan G.");
  assert.equal(nombreParcial("  ana  "), "Ana");
  assert.equal(nombreParcial(null), "Sin nombre");
});

test("sin bonos ni alertas no hay nada que enviar", () => {
  assert.equal(hayPendientes(armarResumen(entrada(), AHORA)), false);
  assert.equal(hayPendientes(armarResumen(entrada({ alertas: { ...sinAlertas, pagadosConRiesgo: 1 } }), AHORA)), true);
});

test("resumen: totales, agrupado por referente y asunto", () => {
  const r = armarResumen(
    entrada({
      bonos: [bono({}), bono({ bono: 20000 }), bono({ referenteId: "r2", referenteNombre: "Luisa Díaz", referenteWallet: false })],
    }),
    AHORA,
  );
  assert.equal(r.bonos, 3);
  assert.equal(r.total, 180000);
  assert.equal(r.referentes.length, 2);
  assert.deepEqual(
    r.referentes.map((f) => [f.nombre, f.bonos, f.total, f.wallet]),
    [["Juan G.", 2, 100000, true], ["Luisa D.", 1, 80000, false]],
  );
  assert.equal(asuntoResumen(r), "💰 3 pagos pendientes · $180.000 · Programa de Referidos ATOM");
});

test("urgentes: más de 20 días hábiles en por pagar, con los días que faltan para los 30", () => {
  const r = armarResumen(
    entrada({
      bonos: [
        bono({ porPagarDesde: "2026-11-25T15:00:00Z" }), // 3 días hábiles: no es urgente
        bono({ porPagarDesde: "2026-10-26T15:00:00Z" }), // 23 días hábiles (2 y 16 de nov. son festivos) → quedan 7
        bono({ porPagarDesde: "2026-10-01T15:00:00Z" }), // 39 días hábiles → plazo vencido
      ],
    }),
    AHORA,
  );
  assert.deepEqual(
    r.urgentes.map((u) => [u.diasHabiles, u.restantes]),
    [[39, -9], [23, 7]],
  );
  const { html, texto } = correoResumenAdmin(r);
  assert.match(html, /quedan 7 días hábiles/);
  assert.match(texto, /plazo vencido hace 9 días hábiles/);
});

test("1 SMMLV en el mes: suma lo ya pagado este mes y lo que está por pagar", () => {
  const r = armarResumen(
    entrada({
      bonos: [bono({ bono: 100000 }), bono({ referenteId: "r2", bono: 100000 })],
      pagadoEsteMes: { r1: 1_700_000 },
    }),
    AHORA,
  );
  const porId = Object.fromEntries(r.referentes.map((f) => [f.referenteId, f]));
  assert.equal(porId.r1.requiereSoportes, true);
  assert.equal(porId.r2.requiereSoportes, false);
  assert.match(correoResumenAdmin(r).html, /pedir RUT, cuenta de cobro y PILA/);
});

test("el correo no lleva correos, teléfonos ni nombres completos; sí el botón a pagos pendientes", () => {
  const r = armarResumen(
    entrada({
      bonos: [bono({ referidoNombre: "Ana María Torres <script>", porPagarDesde: "2026-10-01T15:00:00Z" })],
      alertas: { autoReferidos: 1, telefonosSospechosos: 2, sinCruce7Dias: 3, pagadosConRiesgo: 4 },
    }),
    AHORA,
  );
  const { html, texto, asunto } = correoResumenAdmin(r);
  for (const contenido of [html, texto, asunto]) {
    assert.doesNotMatch(contenido, /Juan Carlos|Pérez|Ana María|Torres/);
    assert.doesNotMatch(contenido, /<script>/);
    assert.doesNotMatch(contenido.replace(/https?:\/\/\S+/g, ""), /@/, "ningún correo");
    assert.doesNotMatch(contenido, /\b57\d{10}\b|\b3\d{9}\b/, "ningún celular");
  }
  assert.match(html, /Ir a pagos pendientes/);
  assert.match(html, /\/admin\?vista=referidos&estado=por_pagar/);
  assert.match(texto, /4 bonos pagados con riesgo/);
  assert.match(texto, /1 posible auto-referido/);
  assert.match(texto, /2 celulares sospechosos/);
  assert.match(texto, /3 referidos sin activación/);
});

test("modo prueba: el asunto lo indica", () => {
  const { asunto, html } = correoResumenAdmin(armarResumen(entrada(), AHORA), { prueba: true });
  assert.equal(asunto, "[PRUEBA] 💰 0 pagos pendientes · $0 · Programa de Referidos ATOM");
  assert.match(html, /Esto es una prueba/);
});

test("activaciones: registros de ayer, lotes con su estado, por aprobar y revisión manual", () => {
  const r = armarResumen(
    entrada({
      activaciones: {
        cargadosAyer: 12,
        conReferenteAyer: 5,
        lotesAyer: [{ archivo: "noviembre.xlsx", estado: "parcial", filas: 40, guardadas: 38 }],
        pendientesAprobacion: 1,
        revisionManual: 3,
      },
    }),
    AHORA,
  );
  assert.equal(hayPendientes(r), true, "se envía aunque no haya pagos");
  const { html, texto } = correoResumenAdmin(r);
  assert.match(html, /Activaciones/);
  assert.match(texto, /12 registros cargados ayer: 5 con referente y 7 sin referente/);
  assert.match(texto, /Lote «noviembre\.xlsx»: parcial · 40 filas, 38 guardadas/);
  assert.match(texto, /1 lote espera la aprobación de un segundo super_admin/);
  assert.match(texto, /3 casos en revisión manual/);
  // Sin actividad, la sección no aparece
  assert.doesNotMatch(correoResumenAdmin(armarResumen(entrada({ bonos: [bono({})] }), AHORA)).html, /Ir a Activaciones/);
});

test("pagos informados por el equipo comercial: se envía aunque no haya pagos, con nombres parciales", () => {
  const r = armarResumen(
    entrada({
      pagosInformados: [
        { referidoNombre: "María Fernanda Gómez", informadoEn: "2026-12-04T20:00:00Z" },
        { referidoNombre: "Ana Pérez", informadoEn: "2026-12-02T15:00:00Z" },
      ],
    }),
    AHORA,
  );
  assert.equal(hayPendientes(r), true);
  assert.deepEqual(r.pagosInformados.map((p) => p.referido), ["Ana P.", "María G."], "del más antiguo al más reciente");
  assert.equal(cifrasResumen(r).pagosInformados, 2);
  const { asunto, html, texto } = correoResumenAdmin(r);
  assert.match(asunto, /2 activaciones por registrar/);
  assert.match(html, /Pagos informados: registra la activación/);
  assert.match(html, /vista=pago_informado/);
  assert.match(texto, /- Ana P\. · informado el 2 de diciembre/);
  assert.doesNotMatch(html, /Fernanda|Gómez|Pérez/, "nunca el nombre completo");
  // Sin pagos informados, la sección no aparece
  assert.doesNotMatch(correoResumenAdmin(armarResumen(entrada({ bonos: [bono({})] }), AHORA)).html, /Pagos informados/);
});

test("gestión comercial: vencidos primero y aviso de «sin asignar» (sin nombres completos ni correos)", () => {
  const r = armarResumen(
    entrada({
      comercial: {
        vencidos: [
          { nombre: "Laura Marcela Ríos", etapa: "contactado", venceEn: "2026-11-29T15:00:00Z", responsable: "consultor@atomsolutionsdata.com" },
          { nombre: "Pedro Gil", etapa: "nuevo", venceEn: "2026-11-27T15:00:00Z", responsable: null },
        ],
        vencidosPorComercial: [
          { responsable: null, n: 1 },
          { responsable: "consultor@atomsolutionsdata.com", n: 1 },
        ],
        sinAsignar: 3,
        citasHoy: [
          { nombre: "Sofía Lara Mejía", tipo: "capacitacion", inicio: "2026-11-30T20:00:00Z", responsable: "consultor@atomsolutionsdata.com" },
        ],
        porDefecto: "consultor@atomsolutionsdata.com",
        porDefectoActivo: false,
      },
    }),
    AHORA,
  );
  assert.equal(hayPendientes(r), true, "se envía aunque no haya pagos");
  assert.deepEqual(r.comercial.vencidos.map((v) => v.referido), ["Pedro G.", "Laura R."], "el más vencido primero");
  assert.equal(cifrasResumen(r).comercialVencidos, 2);
  assert.equal(cifrasResumen(r).comercialSinAsignar, 3);
  const { asunto, html, texto } = correoResumenAdmin(r);
  assert.match(asunto, /2 plazos comerciales vencidos/);
  assert.match(html, /Gestión comercial/);
  assert.match(html, /3 referidos sin asignar/);
  assert.match(html, /no tiene el rol comercial activo/);
  assert.match(html, /vista=vencidos/);
  assert.match(texto, /- Pedro G\. · Nuevo \(escribirle\) · venció el 27 de noviembre · sin asignar/);
  assert.match(texto, /Laura R\. .* · consultor$/m);
  assert.match(texto, /Vencidos por comercial: sin asignar 1 · consultor 1/);
  assert.match(texto, /- 3:00 p\. m\. · Sofía M. · Capacitación · consultor/);
  assert.match(html, /1 cita hoy/);
  assert.equal(cifrasResumen(r).comercialCitasHoy, 1);
  assert.doesNotMatch(html, /Marcela|Ríos|Mejía|atomsolutionsdata\.com/, "ni nombres completos ni correos");
  // Sin nada comercial, la sección no aparece
  assert.doesNotMatch(correoResumenAdmin(armarResumen(entrada({ bonos: [bono({})] }), AHORA)).html, /Gestión comercial/);
});
