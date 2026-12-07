/**
 * Correos para cada comercial: el resumen diario de SUS pendientes y el
 * recordatorio 1 hora antes de una cita. Solo cálculos y HTML (sin base de
 * datos ni envío) para poder probarlo: los datos los trae
 * src/lib/resumen-comercial.ts.
 *
 * Privacidad: el correo queda en un buzón, por eso NO lleva celulares,
 * correos, bonos ni montos, y el nombre va parcial ("Ana P."). Cada
 * referido tiene un enlace a su ficha, donde está todo después de iniciar
 * sesión.
 */
import { siguientePaso, textoPlazo, tituloEtapa, type Etapa } from "./comercial/etapas";
import { horaCita } from "./comercial/fechas";
import { diaColombia } from "./dias-habiles";
import { escapar, FUENTE, plantilla } from "./plantilla-correo";
import { nombreParcial } from "./resumen-admin-correo";
import { urlSitio } from "./sitio";

/** Cuántos referidos se listan por sección (el resto: «y N más» con el enlace al embudo). */
export const MAX_POR_SECCION = 25;

/** Un referido pendiente, tal como lo devuelve comercial_resumen_de(). */
export type PendienteEntrada = {
  referido_id: string;
  nombre: string | null;
  etapa: string;
  vence_en: string | null;
  cita_inicio: string | null;
  pago_informado: boolean;
};

export type CitaEntrada = {
  cita_id: string;
  referido_id: string;
  nombre: string | null;
  etapa: string;
  tipo: string;
  inicio: string;
  duracion_min: number;
};

export type EntradaResumenComercial = {
  vencidos: PendienteEntrada[];
  vencen_hoy: PendienteEntrada[];
  nuevos: PendienteEntrada[];
  citas_hoy: CitaEntrada[];
};

export type ItemPendiente = { id: string; nombre: string; etapa: string; accion: string; url: string };
export type ItemCita = { id: string; nombre: string; etapa: string; tipo: string; hora: string; url: string };

export type ResumenComercial = {
  fecha: string; // AAAA-MM-DD (Colombia)
  vencidos: ItemPendiente[];
  vencenHoy: ItemPendiente[];
  nuevos: ItemPendiente[];
  citasHoy: ItemCita[];
  /** Referidos pendientes (vencidos + vencen hoy + nuevos sin contactar; cada uno cuenta una vez) */
  pendientes: number;
  citas: number;
};

export const urlFicha = (id: string) => `${urlSitio()}/admin/comercial/ficha/${encodeURIComponent(id)}`;
export const urlEmbudo = () => `${urlSitio()}/admin/comercial`;

const tituloCita = (tipo: string) => (tipo === "capacitacion" ? "Capacitación" : "Presentación");
const plural = (n: number, uno: string, varios: string) => (n === 1 ? `1 ${uno}` : `${n} ${varios}`);

/** Qué hay que hacer con el referido (la misma frase del «siguiente paso» de la ficha), con el plazo. */
export function accionPendiente(p: PendienteEntrada, ahora = Date.now()): string {
  const plazo = textoPlazo(p.vence_en, ahora);
  const conPlazo = (t: string) => (plazo ? `${t} (${plazo})` : t);
  if (p.etapa === "en_activacion") {
    return p.pago_informado
      ? "Ya informaste el pago: falta que el super admin registre la activación"
      : conPlazo("Acompáñalo a registrarse y pagar; cuando pague, toca «Ya pagó: avisar al super admin»");
  }
  const paso = siguientePaso(
    { etapa: p.etapa as Etapa, plazo_vence_en: p.vence_en, cita_inicio: p.cita_inicio },
    false,
    ahora,
  );
  switch (paso.tipo) {
    case "whatsapp":
    case "agendar":
      return paso.frase; // ya trae el plazo
    case "marcar":
      return paso.habilitada ? conPlazo(`${paso.boton} · ${paso.frase}`) : paso.frase;
    default:
      return conPlazo(paso.frase);
  }
}

export function armarResumenComercial(e: EntradaResumenComercial, ahora = new Date()): ResumenComercial {
  const t = ahora.getTime();
  const item = (p: PendienteEntrada): ItemPendiente => ({
    id: p.referido_id,
    nombre: nombreParcial(p.nombre),
    etapa: tituloEtapa(p.etapa),
    accion: accionPendiente(p, t),
    url: urlFicha(p.referido_id),
  });
  const vencidos = e.vencidos.map(item);
  const vencenHoy = e.vencen_hoy.map(item);
  const nuevos = e.nuevos.map(item);
  return {
    fecha: diaColombia(ahora),
    vencidos,
    vencenHoy,
    nuevos,
    citasHoy: [...e.citas_hoy]
      .sort((a, b) => a.inicio.localeCompare(b.inicio))
      .map((c) => ({
        id: c.cita_id,
        nombre: nombreParcial(c.nombre),
        etapa: tituloEtapa(c.etapa),
        tipo: tituloCita(c.tipo),
        hora: horaCita(c.inicio),
        url: urlFicha(c.referido_id),
      })),
    pendientes: new Set([...vencidos, ...vencenHoy, ...nuevos].map((x) => x.id)).size,
    citas: e.citas_hoy.length,
  };
}

/** ¿Hay algo que avisar? (si no, el correo no se envía) */
export function hayPendientesComercial(r: ResumenComercial) {
  return r.pendientes > 0 || r.citas > 0;
}

/** Cifras para el registro de envíos (sin nombres ni datos personales). */
export function cifrasResumenComercial(r: ResumenComercial) {
  return {
    pendientes: r.pendientes,
    vencidos: r.vencidos.length,
    vencenHoy: r.vencenHoy.length,
    nuevos: r.nuevos.length,
    citasHoy: r.citas,
  };
}

/** "Tu gestión de hoy: 3 pendientes y 1 cita" */
export function asuntoResumenComercial(r: ResumenComercial) {
  return `Tu gestión de hoy: ${plural(r.pendientes, "pendiente", "pendientes")} y ${plural(r.citas, "cita", "citas")}`;
}

const fechaLarga = (dia: string) =>
  new Intl.DateTimeFormat("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(`${dia}T12:00:00Z`),
  );

// Estilos en línea (los correos no admiten hojas de estilo)
const H2 = `style="margin:24px 0 8px;font-family:${FUENTE};font-size:18px;line-height:1.3;font-weight:900;color:#1d2935"`;
const P = `style="margin:0 0 10px;font-size:14px;line-height:1.5;color:#1d2935"`;
const UL = `style="margin:0 0 8px;padding-left:20px;font-size:14px;line-height:1.5;color:#1d2935"`;
const LI = `style="margin:0 0 8px"`;
const LINK = `style="color:#1d2935;font-weight:700"`;
const SUAVE = `style="color:#5b6675"`;

type Seccion<T> = { titulo: string; ayuda: string; items: T[] };

function seccionHtml<T extends { url: string; nombre: string }>(s: Seccion<T>, linea: (x: T) => string) {
  if (s.items.length === 0) return "";
  const resto = s.items.length - MAX_POR_SECCION;
  return (
    `<h2 ${H2}>${s.titulo} (${s.items.length})</h2>` +
    `<p ${P}><span ${SUAVE}>${s.ayuda}</span></p>` +
    `<ul ${UL}>${s.items
      .slice(0, MAX_POR_SECCION)
      .map((x) => `<li ${LI}><a href="${x.url}" ${LINK}>${escapar(x.nombre)}</a> · ${linea(x)}</li>`)
      .join("")}</ul>` +
    (resto > 0 ? `<p ${P}>Y ${resto} más en <a href="${urlEmbudo()}" style="color:#1d2935">tu embudo</a>.</p>` : "")
  );
}

function seccionTexto<T extends { url: string; nombre: string }>(s: Seccion<T>, linea: (x: T) => string) {
  if (s.items.length === 0) return [];
  const resto = s.items.length - MAX_POR_SECCION;
  return [
    "",
    `${s.titulo.toUpperCase()} (${s.items.length}): ${s.ayuda}`,
    ...s.items.slice(0, MAX_POR_SECCION).map((x) => `- ${x.nombre} · ${linea(x)}\n  ${x.url}`),
    ...(resto > 0 ? [`Y ${resto} más en tu embudo.`] : []),
  ];
}

export function correoResumenComercial(r: ResumenComercial) {
  const asunto = asuntoResumenComercial(r);
  const pendiente = (x: ItemPendiente) => `${escapar(x.etapa)} — ${escapar(x.accion)}`;
  const pendienteTexto = (x: ItemPendiente) => `${x.etapa} — ${x.accion}`;
  const cita = (x: ItemCita) => `${x.hora} · ${x.tipo} (${escapar(x.etapa)})`;
  const citaTexto = (x: ItemCita) => `${x.hora} · ${x.tipo} (${x.etapa})`;

  const secciones = {
    vencidos: { titulo: "🔴 Vencidos", ayuda: "El plazo ya pasó: son lo primero.", items: r.vencidos },
    vencenHoy: { titulo: "🟡 Vencen hoy", ayuda: "Todavía estás a tiempo.", items: r.vencenHoy },
    nuevos: { titulo: "🆕 Nuevos sin contactar", ayuda: "Todavía no les has escrito por WhatsApp.", items: r.nuevos },
  };
  const citas: Seccion<ItemCita> = { titulo: "📅 Citas de hoy", ayuda: "Presentaciones y capacitaciones, por hora.", items: r.citasHoy };

  const intro = `Hoy tienes <strong>${plural(r.pendientes, "referido pendiente", "referidos pendientes")}</strong> y <strong>${plural(
    r.citas,
    "cita",
    "citas",
  )}</strong>.`;

  const html = plantilla(
    "Tu gestión de hoy",
    [`${fechaLarga(r.fecha).replace(/^./, (c) => c.toLocaleUpperCase("es-CO"))}.`, intro],
    { texto: "Abrir mi embudo", url: urlEmbudo() },
    seccionHtml(secciones.vencidos, pendiente) +
      seccionHtml(secciones.vencenHoy, pendiente) +
      seccionHtml(secciones.nuevos, pendiente) +
      seccionHtml(citas, cita) +
      `<p ${P}><span ${SUAVE}>Los datos de contacto están en cada ficha después de iniciar sesión.</span></p>`,
    "Recibes este correo porque eres del equipo comercial del programa de referidos de ATOM. Si no quieres recibirlo, pídele a un super admin que lo desactive.",
  );

  const texto = [
    `Tu gestión de hoy · ${fechaLarga(r.fecha)}`,
    "",
    intro.replace(/<[^>]+>/g, ""),
    ...seccionTexto(secciones.vencidos, pendienteTexto),
    ...seccionTexto(secciones.vencenHoy, pendienteTexto),
    ...seccionTexto(secciones.nuevos, pendienteTexto),
    ...seccionTexto(citas, citaTexto),
    "",
    `Abrir mi embudo: ${urlEmbudo()}`,
  ].join("\n");

  return { asunto, texto, html };
}

// ---------------------------------------------------------------------
// Recordatorio 1 hora antes de una cita
// ---------------------------------------------------------------------
export type CitaRecordatorio = {
  cita_id: string;
  inicio: string;
  tipo: string;
  duracion_min: number;
  referido_id: string;
  nombre: string | null;
  etapa: string;
};

export function correoRecordatorioCita(c: CitaRecordatorio) {
  const nombre = nombreParcial(c.nombre);
  const tipo = tituloCita(c.tipo);
  const hora = horaCita(c.inicio);
  const asunto = `📅 A las ${hora}: ${tipo.toLocaleLowerCase("es-CO")} con ${nombre}`;
  const parrafos = [
    `Tu <strong>${escapar(tipo.toLocaleLowerCase("es-CO"))}</strong> con <strong>${escapar(nombre)}</strong> empieza a las <strong>${hora}</strong> (${c.duracion_min} min).`,
    `Etapa: ${escapar(tituloEtapa(c.etapa))}. El enlace de la reunión y los datos de contacto están en su ficha.`,
  ];
  const html = plantilla(
    `${tipo} a las ${hora}`,
    parrafos,
    { texto: "Abrir la ficha", url: urlFicha(c.referido_id) },
    "",
    "Recibes este recordatorio porque eres del equipo comercial del programa de referidos de ATOM. Si no quieres recibirlo, pídele a un super admin que lo desactive.",
  );
  const texto = [...parrafos.map((p) => p.replace(/<[^>]+>/g, "")), "", `Abrir la ficha: ${urlFicha(c.referido_id)}`].join("\n");
  return { asunto, texto, html };
}
