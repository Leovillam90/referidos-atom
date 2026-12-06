import "server-only";
import nodemailer from "nodemailer";
import { urlSitio } from "@/lib/config-programa";
import { formatoPesos } from "@/lib/formato";
import { logError } from "@/lib/registro";
import { escapar, plantilla } from "@/lib/plantilla-correo";

/**
 * Envío de correos por SMTP. Todo se configura con variables de entorno
 * (ver .env.example); ninguna contraseña vive en el código.
 * Si SMTP_HOST no está configurado, los correos se omiten (y se avisa
 * en el registro del servidor) sin romper la app.
 */
function crearTransporte() {
  const host = process.env.SMTP_HOST?.trim();
  if (!host) return null;
  const puerto = Number(process.env.SMTP_PORT ?? 587);
  return nodemailer.createTransport({
    host,
    port: puerto,
    secure: puerto === 465, // 465 = SSL directo; 587 = STARTTLS
    // Tiempos de espera: si el servidor de correo no responde, se corta
    // y el error queda en /admin (el registro de la persona ya se guardó).
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD ?? "" }
      : undefined,
  });
}

const REMITENTE = () =>
  process.env.SMTP_FROM?.trim() || "ATOM Referidos <notificaciones@atomapp.com.co>";

export async function enviarCorreo(opciones: { para: string; asunto: string; texto: string; html: string }) {
  const transporte = crearTransporte();
  if (!transporte) {
    logError("[correo] SMTP_HOST no está configurado; no se envió un correo");
    return;
  }
  await transporte.sendMail({
    from: REMITENTE(),
    to: opciones.para,
    subject: opciones.asunto,
    text: opciones.texto,
    html: opciones.html,
  });
}


const primerNombre = (n: string) => n.trim().split(/\s+/)[0] ?? "";

export function correoNuevoReferido(d: {
  referenteNombre: string;
  referidoNombre: string;
  plan: string | null;
  bono: number | null;
  yaCliente: boolean;
  diasVigencia: number | null;
}) {
  const plan = d.plan ?? "Sin plan definido";
  const bono = d.bono !== null ? formatoPesos(d.bono) : "Por definir";
  const panel = `${urlSitio()}/panel`;
  const plazo = d.diasVigencia
    ? `Tiene ${d.diasVigencia} días para activarse en ATOM para que el bono cuente para ti.`
    : "El bono se confirma cuando tu referido quede activo en ATOM.";
  const lineas = d.yaCliente
    ? {
        texto: `Plan de interés: ${plan}

Esta persona ya era cliente de ATOM, por eso este registro no genera bono.`,
        html: [
          `Plan de interés: <strong>${escapar(plan)}</strong>`,
          `Esta persona <strong>ya era cliente de ATOM</strong>, por eso este registro no genera bono.`,
        ],
      }
    : {
        texto: `Plan de interés: ${plan}
Bono estimado: ${bono}

${plazo}`,
        html: [`Plan de interés: <strong>${escapar(plan)}</strong><br>Bono estimado: <strong>${bono}</strong>`, plazo],
      };
  return {
    asunto: `Nuevo referido: ${d.referidoNombre}`,
    texto:
      `Hola ${primerNombre(d.referenteNombre)},

` +
      `${d.referidoNombre} se registró con tu link de referido.
` +
      `${lineas.texto}
Ver tu panel: ${panel}`,
    html: plantilla(
      "¡Tienes un nuevo referido!",
      [
        `Hola ${escapar(primerNombre(d.referenteNombre))},`,
        `<strong>${escapar(d.referidoNombre)}</strong> se registró con tu link de referido.`,
        ...lineas.html,
      ],
      { texto: "Ver mi panel", url: panel },
    ),
  };
}

/** Al referido: confirmar que de verdad lo invitó ese referente. */
export function correoConfirmacionReferido(d: {
  referidoNombre: string;
  referenteNombre: string;
  url: string;
  diasVigencia: number;
}) {
  return {
    asunto: `Confirma tu registro en ATOM`,
    texto:
      `Hola ${primerNombre(d.referidoNombre)},

` +
      `Recibimos tu registro en el programa de referidos de ATOM.
` +
      `Confirma que te invitó ${d.referenteNombre} abriendo este link:
${d.url}

` +
      `El link sirve durante ${d.diasVigencia} días. Si no conoces a esta persona o no te registraste, ignora este correo.`,
    html: plantilla(
      "Confirma tu registro",
      [
        `Hola ${escapar(primerNombre(d.referidoNombre))},`,
        `Recibimos tu registro en el programa de referidos de ATOM.`,
        `Confirma que te invitó <strong>${escapar(d.referenteNombre)}</strong>.`,
        `El link sirve durante ${d.diasVigencia} días. Si no conoces a esta persona o no te registraste, ignora este correo.`,
      ],
      { texto: "Sí, confirmo mi registro", url: d.url },
    ),
  };
}

export function correoPagoRegistrado(d: {
  referenteNombre: string;
  valor: number;
  fecha: string; // ej. "26 nov 2026"
  referidos: number;
}) {
  const panel = `${urlSitio()}/panel`;
  const valor = formatoPesos(d.valor);
  const cubre = d.referidos === 1 ? "1 referido" : `${d.referidos} referidos`;
  return {
    asunto: `Registramos tu pago de ${valor}`,
    texto:
      `Hola ${primerNombre(d.referenteNombre)},\n\n` +
      `Registramos un pago de bonos de referidos a tu favor.\n` +
      `Valor: ${valor}\nFecha de pago: ${d.fecha}\nCubre: ${cubre}\n\n` +
      `Puedes ver el soporte en tu panel: ${panel}`,
    html: plantilla(
      "Registramos tu pago",
      [
        `Hola ${escapar(primerNombre(d.referenteNombre))},`,
        `Registramos un pago de bonos de referidos a tu favor.`,
        `Valor: <strong>${valor}</strong><br>Fecha de pago: <strong>${escapar(d.fecha)}</strong><br>Cubre: ${cubre}`,
        `Puedes ver el soporte del pago en tu panel.`,
      ],
      { texto: "Ver el soporte en mi panel", url: panel },
    ),
  };
}

/**
 * Al referente cuando el bono de un referido pasa a «por pagar» (cumplió
 * la permanencia). Es el ÚNICO aviso de bono: nunca se envía al cargar
 * una activación. Del referido solo va el nombre parcial ('Ana M.') o la pista del correo.
 */
export function correoBonoPorPagar(d: { referenteNombre: string; referidoNombre: string; bono: number | null }) {
  const panel = `${urlSitio()}/panel`;
  const bono = d.bono === null ? "Por definir" : formatoPesos(d.bono);
  return {
    asunto: `Tu bono por ${d.referidoNombre} está listo para pago`,
    texto:
      `Hola ${primerNombre(d.referenteNombre)},\n\n` +
      `${d.referidoNombre} cumplió la permanencia en ATOM: tu bono quedó «por pagar».\n` +
      `Bono: ${bono}\n\n` +
      `ATOM lo pagará dentro del plazo de los Términos del programa. Puedes verlo en tu panel: ${panel}`,
    html: plantilla(
      "¡Tu bono está listo para pago!",
      [
        `Hola ${escapar(primerNombre(d.referenteNombre))},`,
        `<strong>${escapar(d.referidoNombre)}</strong> cumplió la permanencia en ATOM: tu bono quedó <strong>por pagar</strong>.`,
        `Bono: <strong>${bono}</strong>`,
        `ATOM lo pagará dentro del plazo de los Términos del programa.`,
      ],
      { texto: "Ver mi panel", url: panel },
    ),
  };
}

/** Para /api/salud: ¿el servidor de correo acepta la conexión y el usuario? (no envía nada) */
export async function verificarConexionCorreo(): Promise<"ok" | "sin_configurar"> {
  const transporte = crearTransporte();
  if (!transporte) return "sin_configurar";
  await transporte.verify();
  transporte.close();
  return "ok";
}
