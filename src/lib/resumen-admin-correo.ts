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
import { horaCita } from "./comercial/fechas";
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

/** Módulo de activaciones (solo cifras, sin datos personales). */
export type ActividadActivaciones = {
  /** Registros creados ayer (manual o masivo) */
  cargadosAyer: number;
  /** De los cargados ayer, cuántos clientes llegaron por un referente (tienen un referido vinculado) */
  conReferenteAyer?: number;
  /** Lotes subidos ayer, con su estado */
  lotesAyer: { archivo: string; estado: string; filas: number; guardadas: number }[];
  /** Lotes esperando la aprobación de un segundo super_admin */
  pendientesAprobacion: number;
  /** Activaciones en revisión manual (y posibles auto-referidos) */
  revisionManual: number;
};

export const SIN_ACTIVIDAD: ActividadActivaciones = { cargadosAyer: 0, lotesAyer: [], pendientesAprobacion: 0, revisionManual: 0 };

/** El equipo comercial informó que el referido pagó: falta registrar su activación. */
export type PagoInformadoResumen = { referidoNombre: string | null; informadoEn: string };

/** Gestión comercial: plazos vencidos (por comercial), referidos sin asignar y citas del día. */
export type ComercialResumenEntrada = {
  vencidos: { nombre: string | null; etapa: string; venceEn: string; responsable: string | null }[];
  vencidosPorComercial?: { responsable: string | null; n: number }[];
  sinAsignar: number;
  citasHoy?: { nombre: string | null; tipo: string; inicio: string; responsable: string | null }[];
  porDefecto: string | null;
  porDefectoActivo: boolean;
};

export const SIN_COMERCIAL: ComercialResumenEntrada = { vencidos: [], sinAsignar: 0, porDefecto: null, porDefectoActivo: true };

export type EntradaResumen = {
  activaciones?: ActividadActivaciones;
  pagosInformados?: PagoInformadoResumen[];
  comercial?: ComercialResumenEntrada;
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
  activaciones: ActividadActivaciones;
  /** Pagos informados por el equipo comercial, del más antiguo al más reciente (nombres parciales) */
  pagosInformados: { referido: string; informadoEn: string }[];
  /** Gestión comercial: vencidos (los más antiguos primero, nombres parciales) y sin asignar */
  comercial: {
    vencidos: { referido: string; etapa: string; venceEn: string; responsable: string | null }[];
    /** Vencidos por comercial (null = sin asignar), de más a menos */
    vencidosPorComercial: { responsable: string | null; n: number }[];
    sinAsignar: number;
    /** Citas de hoy (presentación o capacitación), por hora */
    citasHoy: { referido: string; tipo: string; inicio: string; responsable: string | null }[];
    porDefecto: string | null;
    porDefectoActivo: boolean;
  };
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
    activaciones: e.activaciones ?? SIN_ACTIVIDAD,
    pagosInformados: (e.pagosInformados ?? [])
      .map((p) => ({ referido: nombreParcial(p.referidoNombre), informadoEn: p.informadoEn }))
      .sort((a, b) => a.informadoEn.localeCompare(b.informadoEn)),
    comercial: (() => {
      const c = e.comercial ?? SIN_COMERCIAL;
      return {
        vencidos: c.vencidos
          .map((v) => ({
            referido: nombreParcial(v.nombre),
            etapa: v.etapa,
            venceEn: v.venceEn,
            // Solo la parte antes de la @ (el correo completo no sale en el resumen)
            responsable: v.responsable ? v.responsable.split("@")[0] : null,
          }))
          .sort((a, b) => a.venceEn.localeCompare(b.venceEn)),
        vencidosPorComercial: (c.vencidosPorComercial ?? [])
          .map((v) => ({ responsable: v.responsable ? v.responsable.split("@")[0] : null, n: v.n }))
          .sort((a, b) => b.n - a.n),
        sinAsignar: c.sinAsignar,
        citasHoy: (c.citasHoy ?? [])
          .map((x) => ({
            referido: nombreParcial(x.nombre),
            tipo: x.tipo,
            inicio: x.inicio,
            responsable: x.responsable ? x.responsable.split("@")[0] : null,
          }))
          .sort((a, b) => a.inicio.localeCompare(b.inicio)),
        porDefecto: c.porDefecto,
        porDefectoActivo: c.porDefectoActivo,
      };
    })(),
  };
}

/** ¿Hay algo de la gestión comercial que avisar? */
export function hayAlertasComerciales(r: Resumen) {
  return r.comercial.vencidos.length > 0 || r.comercial.sinAsignar > 0 || r.comercial.citasHoy.length > 0;
}

/** ¿Hubo movimiento en el módulo de activaciones o hay algo por resolver ahí? */
export function hayActividadActivaciones(a: ActividadActivaciones) {
  return a.cargadosAyer > 0 || a.lotesAyer.length > 0 || a.pendientesAprobacion > 0 || a.revisionManual > 0;
}

/** ¿Hay algo que avisar? (si no, el correo no se envía) */
export function hayPendientes(r: Resumen) {
  return (
    r.bonos > 0 ||
    r.totalAlertas > 0 ||
    hayActividadActivaciones(r.activaciones) ||
    r.pagosInformados.length > 0 ||
    hayAlertasComerciales(r)
  );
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
    activaciones: {
      cargadosAyer: r.activaciones.cargadosAyer,
      lotesAyer: r.activaciones.lotesAyer.length,
      pendientesAprobacion: r.activaciones.pendientesAprobacion,
      revisionManual: r.activaciones.revisionManual,
    },
    pagosInformados: r.pagosInformados.length,
    comercialVencidos: r.comercial.vencidos.length,
    comercialSinAsignar: r.comercial.sinAsignar,
    comercialCitasHoy: r.comercial.citasHoy.length,
  };
}

export function asuntoResumen(r: Resumen) {
  const pagos = r.bonos === 1 ? "1 pago pendiente" : `${r.bonos} pagos pendientes`;
  const activar = r.pagosInformados.length
    ? ` · ${plural(r.pagosInformados.length, "activación por registrar", "activaciones por registrar")}`
    : "";
  const vencidos = r.comercial.vencidos.length
    ? ` · ${plural(r.comercial.vencidos.length, "plazo comercial vencido", "plazos comerciales vencidos")}`
    : "";
  return `💰 ${pagos} · ${pesosCOP(r.total)}${activar}${vencidos} · Programa de Referidos ATOM`;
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

  // ----- Pagos informados por el equipo comercial (falta registrar la activación)
  const fechaCorta = (iso: string) =>
    new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "long", timeZone: "America/Bogota" }).format(new Date(iso));
  const lineasPagos = r.pagosInformados.map((p) => `${escapar(p.referido)} · informado el ${fechaCorta(p.informadoEn)}`);
  const urlPagos = `${urlSitio()}/admin/comercial?vista=pago_informado`;
  const pagosInformados = r.pagosInformados.length
    ? `<h2 ${H2}>🧾 Pagos informados: registra la activación</h2>` +
      `<p ${P}>El equipo comercial informó que ${plural(r.pagosInformados.length, "referido ya pagó", "referidos ya pagaron")}. Registra cada activación desde su ficha (los datos quedan llenos).</p>` +
      `<ul style="margin:0 0 8px;padding-left:20px;font-size:14px;line-height:1.5;color:#1d2935">${lineasPagos
        .map((l) => `<li style="margin:0 0 6px">${l}</li>`)
        .join("")}</ul>` +
      `<p ${P}><a href="${urlPagos}" style="color:#1d2935">Ver los pagos informados</a></p>`
    : "";

  // ----- Gestión comercial: vencidos primero y referidos sin asignar
  const ETAPA: Record<string, string> = {
    nuevo: "Nuevo (escribirle)", contactado: "Contactado (agendar)", agendado: "Agendado (marcar presentación)",
    en_activacion: "En activación",
  };
  const urlComercial = `${urlSitio()}/admin/comercial?vista=vencidos`;
  const com = r.comercial;
  const avisoSinAsignar = com.sinAsignar
    ? `<p ${P}><strong style="color:#b4233a">${plural(com.sinAsignar, "referido sin asignar", "referidos sin asignar")}.</strong> ${
        com.porDefectoActivo
          ? "Asígnalos desde su ficha."
          : com.porDefecto
            ? `El comercial por defecto (${escapar(com.porDefecto.split("@")[0])}) no tiene el rol comercial activo: dáselo en /admin o cambia el comercial por defecto en Reglas.`
            : "No hay comercial por defecto: configúralo en Reglas → Gestión comercial."
      }</p>`
    : "";
  const comercial = hayAlertasComerciales(r)
    ? `<h2 ${H2}>💬 Gestión comercial</h2>` +
      (com.vencidosPorComercial.length
        ? `<p ${P}>Vencidos por comercial: ${com.vencidosPorComercial
            .map((v) => `${v.responsable ? escapar(v.responsable) : `<strong style="color:#b4233a">sin asignar</strong>`} ${v.n}`)
            .join(" · ")}</p>`
        : "") +
      (com.vencidos.length
        ? `<p ${P}>${plural(com.vencidos.length, "plazo vencido", "plazos vencidos")} (vencer no cambia nada: solo es un aviso).</p>` +
          tabla(
            ["Referido", "Etapa", "Venció", "Responsable"],
            com.vencidos.slice(0, 30).map((v) => [
              escapar(v.referido),
              ETAPA[v.etapa] ?? escapar(v.etapa),
              fechaCorta(v.venceEn),
              v.responsable ? escapar(v.responsable) : `<strong style="color:#b4233a">Sin asignar</strong>`,
            ]),
            [],
          ) +
          (com.vencidos.length > 30 ? `<p ${P}>Y ${com.vencidos.length - 30} más.</p>` : "")
        : "") +
      avisoSinAsignar +
      (com.citasHoy.length
        ? `<p ${P}><strong>${plural(com.citasHoy.length, "cita hoy", "citas hoy")}</strong></p>` +
          tabla(
            ["Hora", "Referido", "Cita", "Responsable"],
            com.citasHoy.map((x) => [
              horaCita(x.inicio),
              escapar(x.referido),
              x.tipo === "capacitacion" ? "Capacitación" : "Presentación",
              x.responsable ? escapar(x.responsable) : "—",
            ]),
            [],
          )
        : "") +
      `<p ${P}><a href="${urlComercial}" style="color:#1d2935">Ir a la gestión comercial</a></p>`
    : "";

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
      `<li><strong>${plural(a.sinCruce7Dias, "referido", "referidos")}</strong> sin activación después de 7 días de registrarse.</li>`,
  ].filter(Boolean);
  // ----- e) Activaciones (módulo): cargas de ayer y pendientes
  const act = r.activaciones;
  const ESTADO_LOTE: Record<string, string> = {
    completo: "completo", parcial: "parcial", fallido: "fallido", procesando: "procesando (a medias)",
    validado: "validado, sin confirmar", aprobado: "aprobado, sin confirmar", pendiente_aprobacion: "pendiente de segunda aprobación",
    rechazado: "rechazado", descartado: "descartado", revertido: "revertido", validando: "validando",
    con_errores: "con errores (no se puede confirmar)",
  };
  const lineasActivaciones = [
    `<li><strong>${plural(act.cargadosAyer, "registro cargado", "registros cargados")}</strong> ayer` +
      (act.cargadosAyer > 0
        ? `: ${act.conReferenteAyer ?? 0} con referente y ${act.cargadosAyer - (act.conReferenteAyer ?? 0)} sin referente.</li>`
        : ".</li>"),
    ...act.lotesAyer.map(
      (l) =>
        `<li>Lote «${escapar(l.archivo)}»: ${ESTADO_LOTE[l.estado] ?? escapar(l.estado)} · ${plural(l.filas, "fila", "filas")}` +
        (l.guardadas ? `, ${l.guardadas} guardadas` : "") + `.</li>`,
    ),
    act.pendientesAprobacion &&
      `<li><strong>${plural(act.pendientesAprobacion, "lote espera", "lotes esperan")}</strong> la aprobación de un segundo super_admin.</li>`,
    act.revisionManual &&
      `<li><strong>${plural(act.revisionManual, "caso", "casos")} en revisión manual</strong> (no generan bono hasta revisarlos).</li>`,
  ].filter(Boolean);
  const activaciones = hayActividadActivaciones(act)
    ? `<h2 ${H2}>Activaciones</h2><ul style="margin:0 0 8px;padding-left:20px;font-size:14px;line-height:1.5;color:#1d2935">${lineasActivaciones
        .map((l) => String(l).replace("<li>", `<li style="margin:0 0 6px">`))
        .join("")}</ul>` +
      `<p ${P}><a href="${admin}/activaciones" style="color:#1d2935">Ir a Activaciones</a></p>`
    : "";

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
    pagosInformados + comercial + urgentes + porReferente + alertas + activaciones,
    "Recibes este resumen porque eres super_admin del programa de referidos de ATOM. Puedes desactivarlo en /admin.",
  );

  // ----- Versión en texto
  const texto = [
    opciones.prueba ? "ESTO ES UNA PRUEBA (se envió solo a ti).\n" : "",
    `Pagos pendientes · ${fechaLarga(r.fecha)}`,
    "",
    resumen.replace(/<[^>]+>/g, ""),
    ...(r.pagosInformados.length
      ? [
          "",
          "PAGOS INFORMADOS (registra la activación desde su ficha):",
          ...r.pagosInformados.map((p) => `- ${p.referido} · informado el ${fechaCorta(p.informadoEn)}`),
          `Ver: ${urlPagos}`,
        ]
      : []),
    ...(hayAlertasComerciales(r)
      ? [
          "",
          "GESTIÓN COMERCIAL:",
          ...(com.vencidosPorComercial.length
            ? [`Vencidos por comercial: ${com.vencidosPorComercial.map((v) => `${v.responsable ?? "sin asignar"} ${v.n}`).join(" · ")}`]
            : []),
          ...com.vencidos
            .slice(0, 30)
            .map((v) => `- ${v.referido} · ${ETAPA[v.etapa] ?? v.etapa} · venció el ${fechaCorta(v.venceEn)} · ${v.responsable ?? "sin asignar"}`),
          ...(avisoSinAsignar ? [avisoSinAsignar.replace(/<[^>]+>/g, "")] : []),
          ...(com.citasHoy.length
            ? [
                `Citas hoy (${com.citasHoy.length}):`,
                ...com.citasHoy.map(
                  (x) =>
                    `- ${horaCita(x.inicio)} · ${x.referido} · ${x.tipo === "capacitacion" ? "Capacitación" : "Presentación"} · ${x.responsable ?? "—"}`,
                ),
              ]
            : []),
          `Ver: ${urlComercial}`,
        ]
      : []),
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
    ...(activaciones
      ? ["", "ACTIVACIONES:", ...lineasActivaciones.map((l) => `- ${String(l).replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/g, "")}`)]
      : []),
    "",
    `Ir a pagos pendientes: ${url}`,
  ].join("\n");

  return { asunto, texto, html };
}
