/**
 * Textos del módulo de activaciones: nombres de estados y resultados, y
 * la explicación en lenguaje sencillo de lo que pasará con el bono.
 * Sin imports del servidor: se usa también en el navegador.
 */
import { pesosCOP } from "../formato";

export const TIPOS_ACTIVACION = {
  cliente_previo: "Cliente previo",
  activacion_nueva: "Activación nueva",
} as const;

export const ESTADOS_ACTIVACION = {
  activo: "Activo",
  inactivo: "Inactivo",
  cancelado: "Cancelado",
  reembolsado: "Reembolsado",
  anulado: "Anulado",
} as const;

export const ESTADOS_LOTE: Record<string, { titulo: string; tono: "neutro" | "ok" | "alerta" | "error" }> = {
  subiendo: { titulo: "Subiendo", tono: "neutro" },
  validando: { titulo: "Validando", tono: "neutro" },
  rechazado: { titulo: "Rechazado", tono: "error" },
  con_errores: { titulo: "Con errores: corrige y vuelve a subir", tono: "error" },
  validado: { titulo: "Validado: listo para confirmar", tono: "neutro" },
  pendiente_aprobacion: { titulo: "Pendiente de segunda aprobación", tono: "alerta" },
  aprobado: { titulo: "Aprobado: listo para confirmar", tono: "neutro" },
  procesando: { titulo: "Procesando", tono: "alerta" },
  completo: { titulo: "Completo", tono: "ok" },
  parcial: { titulo: "Parcial", tono: "alerta" },
  fallido: { titulo: "Fallido", tono: "error" },
  descartado: { titulo: "Descartado", tono: "neutro" },
  revertido: { titulo: "Revertido", tono: "neutro" },
};

/** Resultado de las reglas para una activación. */
export const RESULTADOS: Record<string, { titulo: string; tono: "bono" | "neutro" | "alerta" }> = {
  en_verificacion: { titulo: "Bono en verificación", tono: "bono" },
  por_pagar: { titulo: "Bono por pagar", tono: "bono" },
  estimado: { titulo: "Asociado, sin bono por ahora", tono: "neutro" },
  pendiente_confirmacion: { titulo: "Referido sin confirmar", tono: "alerta" },
  ya_cliente: { titulo: "Ya era cliente", tono: "neutro" },
  cliente_previo: { titulo: "Cliente previo", tono: "neutro" },
  vencido: { titulo: "Registro vencido", tono: "neutro" },
  revision_manual: { titulo: "Revisión manual", tono: "alerta" },
  posible_auto_referido: { titulo: "Posible auto-referido", tono: "alerta" },
  afiliado_duplicado: { titulo: "Cliente ya bonificado", tono: "alerta" },
  no_aplica: { titulo: "No aplica (referente suspendido)", tono: "neutro" },
  sin_referido: { titulo: "Activación sin referido", tono: "neutro" },
  referido_pagado: { titulo: "Referido ya pagado", tono: "neutro" },
  excepcion_manual: { titulo: "Referido con excepción manual", tono: "neutro" },
  anulado: { titulo: "Anulado", tono: "neutro" },
};

export function tituloResultado(r: string | null | undefined) {
  return (r && RESULTADOS[r]?.titulo) || "—";
}

export const ACCIONES_BITACORA: Record<string, string> = {
  creacion_manual: "Creación manual",
  creacion_carga_masiva: "Creación por carga masiva",
  edicion: "Edición",
  reactivacion: "Reactivación",
  anulacion: "Anulación",
  lote_subida: "Lote: subida",
  lote_validacion: "Lote: validación",
  lote_segunda_aprobacion: "Lote: segunda aprobación",
  lote_confirmacion: "Lote: confirmación",
  lote_procesado: "Lote: procesado",
  lote_reversion: "Lote: reversión",
  lote_descartado: "Lote: descartado",
  intento_rechazado: "Intento rechazado (datos inválidos)",
  cambio_automatico: "Cambio automático (reglas)",
  cambio_en_referido: "Cambio en el referido",
  nota_ajuste_resuelta: "Nota de ajuste resuelta",
  archivos_borrados: "Archivos borrados (90 días)",
  pago_informado: "Pago informado (equipo comercial)",
  pago_informado_atendido: "Pago informado: activación registrada",
  pago_informado_descartado: "Pago informado: descartado",
};

export function tituloAccion(a: string) {
  return ACCIONES_BITACORA[a] ?? a;
}

/** Lo que devuelve la base al simular o guardar una activación. */
export type Previsto = {
  resultado?: string | null;
  motivo?: string | null;
  referido_id?: string | null;
  referido_nombre?: string | null;
  referente_id?: string | null;
  referente_nombre?: string | null;
  estado_bono?: string | null;
  bono?: number | string | null;
  marcados?: number;
  intactos?: number;
  candidatos?: { id: string; nombre: string | null; referente: string | null; registrado: string; estado_bono: string }[];
  error?: string;
  mensaje?: string;
};

/** "Juan Carlos Pérez" → "Juan P." */
export function nombreCorto(nombre: string | null | undefined) {
  const partes = (nombre ?? "").trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "sin nombre";
  return partes.length > 1 ? `${partes[0]} ${partes[partes.length - 1].charAt(0).toUpperCase()}.` : partes[0];
}

/** Explicación de una línea de lo que pasa (o pasará) con el bono. */
export function explicarResultado(p: Previsto, opciones: { futuro?: boolean } = {}): string {
  if (p.error) return p.mensaje ?? "No se puede guardar";
  const quedara = opciones.futuro === false ? "quedó" : "quedará";
  const ref = p.referente_nombre ? `el referente ${nombreCorto(p.referente_nombre)}` : "su referente";
  const quien = p.referido_nombre ? `El referido ${nombreCorto(p.referido_nombre)}` : "El referido";
  const bono = p.bono === null || p.bono === undefined ? null : Number(p.bono);
  const motivo = p.motivo ? ` (${p.motivo.charAt(0).toLowerCase()}${p.motivo.slice(1)})` : "";
  switch (p.resultado) {
    case "en_verificacion":
      return `${quien} ${quedara} en verificación con bono ${pesosCOP(bono ?? 0)} para ${ref}. Pasa a «por pagar» al cumplir la permanencia.`;
    case "por_pagar":
      return `${quien} ${quedara} por pagar (ya cumplió la permanencia): bono ${pesosCOP(bono ?? 0)} para ${ref}.`;
    case "estimado":
      return `${quien} (de ${ref}) se asocia, pero el cliente no está activo: no genera bono por ahora.`;
    case "pendiente_confirmacion":
      return `${quien} (de ${ref}) no ha confirmado su registro por correo: no genera bono todavía.`;
    case "ya_cliente":
      return `${quien} ${quedara} como «ya era cliente» (bono $0)${motivo}.`;
    case "vencido":
      return `${quien} ${quedara} vencido (bono $0)${motivo}.`;
    case "revision_manual":
      return `${p.referido_nombre ? `${quien} ${quedara}` : "Quedará"} en revisión manual (bono $0 hasta revisar)${motivo}.`;
    case "posible_auto_referido":
      return `Alerta: posible auto-referido${motivo}. ${quien} ${quedara} con bono $0 hasta revisar.`;
    case "afiliado_duplicado":
      return `Este cliente ya generó bono con otro referido: ${quien.toLowerCase()} ${quedara} con bono $0 hasta revisar.`;
    case "no_aplica":
      return `El referente de ${quien.toLowerCase().replace("el referido ", "")} está suspendido: no aplica bono.`;
    case "sin_referido":
      return "No se encontró ningún referido: queda como activación sin referido (el cliente no vino por el programa).";
    case "referido_pagado":
      return `${quien} ya tiene el bono pagado: se asocia pero no se modifica.`;
    case "excepcion_manual":
      return `${quien} tiene una excepción manual: se asocia pero no se modifica.`;
    case "cliente_previo": {
      const n = p.marcados ?? 0;
      return n === 0
        ? "Cliente previo. Ningún referido coincide por ahora; si alguien lo refiere después, quedará como «ya era cliente»."
        : `Cliente previo: ${n === 1 ? "1 referido que coincide quedará" : `${n} referidos que coinciden quedarán`} como «ya era cliente» (bono $0).`;
    }
    case "anulado":
      return "Registro anulado: lo que había cambiado volvió a como estaba.";
    default:
      return p.resultado ? `Resultado: ${tituloResultado(p.resultado)}` : "—";
  }
}

/** ¿Este resultado genera bono? */
export function generaBono(p: Previsto) {
  return (p.resultado === "en_verificacion" || p.resultado === "por_pagar") && Number(p.bono ?? 0) > 0;
}
