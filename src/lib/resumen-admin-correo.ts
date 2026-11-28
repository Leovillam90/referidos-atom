/**
 * Contenido del correo diario de pagos pendientes para los super_admin.
 * Solo cálculos y HTML (sin base de datos ni envío) para poder probarlo:
 * los datos los trae src/lib/resumen-admin.ts.
 *
 * Privacidad: el correo sale de la app (queda en buzones), por eso NO
 * lleva correos, teléfonos, cuentas Dropi ni nombres completos: solo
 * nombres parciales ("Ana P.") y cifras. El detalle está en /admin.
 */
import { diaColombia, diasHabilesEntre } from "./dias-habiles";
import { pesosCOP } from "./formato";
import { escapar, FUENTE, plantilla } from "./plantilla-correo";
import { urlSitio } from "./sitio";

/** Plazo para pagar un bono «por pagar» (Términos, 7.5): 30 días hábiles. */
export const DIAS_HABILES_PLAZO_PAGO = 30;
/** Desde cuántos días hábiles en «por pagar» un bono es urgente. */
export const DIAS_HABILES_URGENTE = 20;

export type BonoPendiente = {
  id: string;
  referenteId: string;
  referenteNombre: string;
  /** El referente tiene cuenta / Wallet Dropi registrada */
  referenteWallet: boolean;
  referidoNombre: string | null;
  bono: number;
  /** Desde cuándo está «por pagar» (fecha con hora) */
  porPagarDesde: string;
};

export type EntradaResumen = {
  bonos: BonoPendiente[];
  /** Pagos ya hechos este mes por referente (para el tope de 1 SMMLV) */
  pagadoEsteMes: Record<string, number>;
  smmlv: number;
  alertas: {
    autoReferidos: number;
    telefonosSospechosos: number;
    sinCruce7Dias: number;
    pagadosConRiesgo: number;
  };
};

export type FilaReferente = {
  referenteId: string;
  nombre: string;
  bonos: number;
  total: number;
  wallet: boolean;
  /** Pagado este mes + por pagar (estimado de lo que recibe este mes) */
  totalMes: number;
  requiereSoportes: boolean; // totalMes ≥ 1 SMMLV
};

export type Urgente = {
  id: string;
  referente: string;
  referido: string;
  bono: number;
  diasHabiles: number;
  /** Días hábiles que faltan para el plazo de 30 (negativo = ya pasó) */
  restantes: number;
};

export type Resumen = {
  fecha: string; // AAAA-MM-DD (Colombia)
  bonos: number;
  total: number;
  referentes: FilaReferente[];
  urgentes: Urgente[];
  alertas: EntradaResumen["alertas"];
  totalAlertas: number;
  smmlv: number;
};

/** "Juan Carlos Pérez" → "Juan P." · "ana" → "Ana" · vacío → "Sin nombre" */
export function nombreParcial(nombre: string | null | undefined) {
  const partes = (nombre ?? "").trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "Sin nombre";
  const mayus = (t: string) => t.charAt(0).toLocaleUpperCase("es-CO") + t.slice(1).toLocaleLowerCase("es-CO");
  const primero = mayus(partes[0]).slice(0, 20);
  const ultimo = partes.length > 1 ? partes[partes.length - 1] : null;
  return ultimo ? `${primero} ${ultimo.charAt(0).toLocaleUpperCase("es-CO")}.` : primero;
}

export function armarResumen(e: EntradaResumen, ahora = new Date()): Resumen {
  const hoy = diaColombia(ahora);
  const porReferente = new Map<string, FilaReferente>();
  const urgentes: Urgente[] = [];
  let total = 0;

  for (const b of e.bonos) {
    total += b.bono;
    const fila = porReferente.get(b.referenteId) ?? {
      referenteId: b.referenteId,
      nombre: nombreParcial(b.referenteNombre),
      bonos: 0,
      total: 0,
      wallet: b.referenteWallet,
      totalMes: 0,
      requiereSoportes: false,
    };
    fila.bonos++;
    fila.total += b.bono;
    porReferente.set(b.referenteId, fila);

    const dias = diasHabilesEntre(diaColombia(b.porPagarDesde), hoy);
    if (dias > DIAS_HABILES_URGENTE) {
      urgentes.push({
        id: b.id,
        referente: nombreParcial(b.referenteNombre),
        referido: nombreParcial(b.referidoNombre),
        bono: b.bono,
        diasHabiles: dias,
        restantes: DIAS_HABILES_PLAZO_PAGO - dias,
      });
    }
  }

  const referentes = [...porReferente.values()]
    .map((f) => {
      const totalMes = f.total + (e.pagadoEsteMes[f.referenteId] ?? 0);
      return { ...f, totalMes, requiereSoportes: totalMes >= e.smmlv };
    })
    .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, "es"));

  urgentes.sort((a, b) => a.restantes - b.restantes);
  const totalAlertas = Object.values(e.alertas).reduce((s, n) => s + n, 0);

  return {
    fecha: hoy,
    bonos: e.bonos.length,
    total,
    referentes,
    urgentes,
    alertas: e.alertas,
    totalAlertas,
    smmlv: e.smmlv,
  };
}

/** ¿Hay algo que avisar? (si no, el correo no se envía) */
export function hayPendientes(r: Resumen) {
  return r.bonos > 0 || r.totalAlertas > 0;
}

/** Cifras para el registro de envíos (sin nombres ni datos personales). */
export function cifrasResumen(r: Resumen) {
  return {
    bonos: r.bonos,
    total: r.total,
    referentes: r.referentes.length,
    urgentes: r.urgentes.length,
    referentesConSoportes: r.referentes.filter((f) => f.requiereSoportes).length,
    referentesSinWallet: r.referentes.filter((f) => !f.wallet).length,
    alertas: r.alertas,
    smmlv: r.smmlv,
  };
}

export function asuntoResumen(r: Resumen) {
  const pagos = r.bonos === 1 ? "1 pago pendiente" : `${r.bonos} pagos pendientes`;
  return `💰 ${pagos} · ${pesosCOP(r.total)} · Programa de Referidos ATOM`;
}

const fechaLarga = (dia: string) =>
  new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${dia}T12:00:00Z`),
  );

const plural = (n: number, uno: string, varios: string) => (n === 1 ? `1 ${uno}` : `${n} ${varios}`);

function textoRestantes(u: Urgente) {
  if (u.restantes > 0) return `quedan ${plural(u.restantes, "día hábil", "días hábiles")}`;
  if (u.restantes === 0) return "el plazo vence hoy";
  return `plazo vencido hace ${plural(-u.restantes, "día hábil", "días hábiles")}`;
}

// Estilos en línea (los correos no admiten hojas de estilo)
const TH = `style="padding:8px 6px;border-bottom:2px solid #1d2935;text-align:left;font-size:12px;font-family:${FUENTE};color:#1d2935"`;
const TD = `style="padding:8px 6px;border-bottom:1px solid #e3e7ed;font-size:14px;font-family:${FUENTE};color:#1d2935;vertical-align:top"`;
const TD_NUM = `style="padding:8px 6px;border-bottom:1px solid #e3e7ed;font-size:14px;font-family:${FUENTE};color:#1d2935;text-align:right;white-space:nowrap;vertical-align:top"`;
const H2 = `style="margin:24px 0 8px;font-family:${FUENTE};font-size:18px;line-height:1.3;font-weight:900;color:#1d2935"`;
const P = `style="margin:0 0 10px;font-size:14px;line-height:1.5;color:#1d2935"`;

function tabla(encabezados: string[], filas: string[][], numericas: number[]) {
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:0 0 8px">` +
    `<tr>${encabezados.map((h, i) => `<th ${numericas.includes(i) ? TH.replace("text-align:left", "text-align:right") : TH}>${h}</th>`).join("")}</tr>` +
    filas.map((f) => `<tr>${f.map((c, i) => `<td ${numericas.includes(i) ? TD_NUM : TD}>${c}</td>`).join("")}</tr>`).join("") +
    `</table>`
  );
}

export function correoResumenAdmin(r: Resumen, opciones: { prueba?: boolean } = {}) {
  const url = `${urlSitio()}/admin?vista=referidos&estado=por_pagar`;
  const admin = `${urlSitio()}/admin`;
  const asunto = (opciones.prueba ? "[PRUEBA] " : "") + asuntoResumen(r);

  // ----- a) Resumen
  const resumen =
    r.bonos === 0
      ? "Hoy no hay bonos por pagar."
      : `Hay <strong>${plural(r.bonos, "bono", "bonos")}</strong> por pagar a <strong>${plural(
          r.referentes.length,
          "referente",
          "referentes",
        )}</strong>, por un total de <strong>${pesosCOP(r.total)}</strong>.`;

  // ----- b) Urgentes
  const urgentes = r.urgentes.length
    ? `<h2 ${H2}>⚠️ Urgentes: más de ${DIAS_HABILES_URGENTE} días hábiles por pagar</h2>` +
      `<p ${P}>Los Términos dan ${DIAS_HABILES_PLAZO_PAGO} días hábiles para pagar desde que el bono queda «por pagar».</p>` +
      tabla(
        ["Referente", "Referido", "Bono", "Plazo"],
        r.urgentes.map((u) => [
          escapar(u.referente),
          escapar(u.referido),
          pesosCOP(u.bono),
          `<strong style="color:${u.restantes <= 0 ? "#b4233a" : "#1d2935"}">${textoRestantes(u)}</strong>`,
        ]),
        [2],
      )
    : "";

  // ----- c) Por referente
  const porReferente = r.referentes.length
    ? `<h2 ${H2}>Por referente</h2>` +
      tabla(
        ["Referente", "Bonos", "Total", "Wallet Dropi", "≥ 1 SMMLV en el mes"],
        r.referentes.map((f) => [
          `<a href="${admin}/referentes/${f.referenteId}" style="color:#1d2935">${escapar(f.nombre)}</a>`,
          String(f.bonos),
          pesosCOP(f.total),
          f.wallet ? "Registrada" : `<strong style="color:#b4233a">Falta</strong>`,
          f.requiereSoportes ? `<strong>Sí: pedir RUT, cuenta de cobro y PILA</strong>` : "No",
        ]),
        [1, 2],
      ) +
      `<p ${P}>SMMLV configurado: ${pesosCOP(r.smmlv)} (se cambia en Reglas). «En el mes» suma lo ya pagado este mes y lo que está por pagar.</p>`
    : "";

  // ----- d) Alertas
  const a = r.alertas;
  const lineasAlerta = [
    a.pagadosConRiesgo &&
      `<li><strong>${plural(a.pagadosConRiesgo, "bono pagado con riesgo", "bonos pagados con riesgo")}</strong>: el referido dejó de estar activo antes de 30 días. Revisa una posible compensación (no se descontó nada).</li>`,
    a.autoReferidos &&
      `<li><strong>${plural(a.autoReferidos, "posible auto-referido", "posibles auto-referidos")}</strong> esperando revisión.</li>`,
    a.telefonosSospechosos &&
      `<li><strong>${plural(a.telefonosSospechosos, "celular sospechoso", "celulares sospechosos")}</strong> (el mismo número en 3 o más registros).</li>`,
    a.sinCruce7Dias &&
      `<li><strong>${plural(a.sinCruce7Dias, "referido", "referidos")}</strong> sin cruce con la hoja después de 7 días de registrarse.</li>`,
  ].filter(Boolean);
  const alertas = lineasAlerta.length
    ? `<h2 ${H2}>Alertas</h2><ul style="margin:0 0 8px;padding-left:20px;font-size:14px;line-height:1.5;color:#1d2935">${lineasAlerta
        .map((l) => String(l).replace("<li>", `<li style="margin:0 0 6px">`))
        .join("")}</ul>`
    : "";

  const html = plantilla(
    opciones.prueba ? "Pagos pendientes (prueba)" : "Pagos pendientes",
    [
      ...(opciones.prueba ? ["<strong>Esto es una prueba.</strong> Se envió solo a ti, aunque no haya pendientes."] : []),
      `Resumen del ${fechaLarga(r.fecha)}.`,
      resumen,
    ],
    { texto: "Ir a pagos pendientes", url },
    urgentes + porReferente + alertas,
    "Recibes este resumen porque eres super_admin del programa de referidos de ATOM. Puedes desactivarlo en /admin.",
  );

  // ----- Versión en texto
  const texto = [
    opciones.prueba ? "ESTO ES UNA PRUEBA (se envió solo a ti).\n" : "",
    `Pagos pendientes · ${fechaLarga(r.fecha)}`,
    "",
    resumen.replace(/<[^>]+>/g, ""),
    ...(r.urgentes.length
      ? [
          "",
          `URGENTES (más de ${DIAS_HABILES_URGENTE} días hábiles por pagar; el plazo es de ${DIAS_HABILES_PLAZO_PAGO}):`,
          ...r.urgentes.map((u) => `- ${u.referente} · referido ${u.referido} · ${pesosCOP(u.bono)} · ${textoRestantes(u)}`),
        ]
      : []),
    ...(r.referentes.length
      ? [
          "",
          "POR REFERENTE:",
          ...r.referentes.map(
            (f) =>
              `- ${f.nombre}: ${plural(f.bonos, "bono", "bonos")}, ${pesosCOP(f.total)} · Wallet Dropi: ${
                f.wallet ? "registrada" : "FALTA"
              } · ≥ 1 SMMLV en el mes: ${f.requiereSoportes ? "SÍ (pedir RUT, cuenta de cobro y PILA)" : "no"}`,
          ),
        ]
      : []),
    ...(lineasAlerta.length ? ["", "ALERTAS:", ...lineasAlerta.map((l) => `- ${String(l).replace(/<[^>]+>/g, "")}`)] : []),
    "",
    `Ir a pagos pendientes: ${url}`,
  ].join("\n");

  return { asunto, texto, html };
}
