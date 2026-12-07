/**
 * Embudo comercial: el tipo de cada fila, los filtros de arriba (buscador,
 * responsable, «Solo vencidos», «Citas hoy»), los contadores, el orden de
 * trabajo y las columnas (con su suma de bonos estimados). Sin imports de
 * servidor (lo usan las páginas, la exportación y las pruebas).
 */
import type { EstadoBono } from "@/lib/estados";
import { grupoEtapa, semaforo, type Etapa, type TipoCita } from "./etapas";
import { diaColombia } from "./fechas";

export type CitaResumen = { id: string; tipo: TipoCita; inicio: string; duracion_min: number; responsable_id: string | null };

export type FilaComercial = {
  referido_id: string;
  nombre: string | null;
  correo: string;
  telefono: string;
  tipo: "proveedor" | "marca" | null;
  plan_solicitado: string | null;
  plan_nombre: string | null;
  /** Solo para el super_admin (el rol comercial no ve nada del bono): null para el comercial */
  estado_bono: EstadoBono | null;
  /** Bono estimado (solo super_admin; null para el comercial) */
  bono_estimado: number | null;
  registrado_en: string;
  referente_id: string;
  referente_nombre: string | null;
  etapa: Etapa;
  etapa_desde: string;
  /** Etapa en que estaba al pasar a un no efectivo */
  etapa_previa: Etapa | null;
  no_efectivo_motivo: string | null;
  responsable_id: string | null;
  ultimo_contacto_en: string | null;
  ultima_gestion_en: string | null;
  creado_en: string;
  /** El equipo informó que ya pagó y falta registrar la activación (null = no) */
  pago_informado_en: string | null;
  /** Desde cuándo corre el plazo de la etapa actual */
  plazo_desde: string;
  /** Hasta cuándo hay plazo en la etapa actual (lo calcula la base; null = sin plazo) */
  plazo_vence_en: string | null;
  /** Próxima cita agendada (presentación o capacitación) */
  cita_inicio: string | null;
  cita_tipo: TipoCita | null;
  /** WhatsApp sin respuesta en días distintos */
  intentos_sin_respuesta: number;
  /** El sistema sugiere «No contesta» (el comercial confirma) */
  sugerir_no_contesta: boolean;
  /** Cuándo quedó activado (activación nueva no anulada); null si no lo está */
  activado_en?: string | null;
  /** Citas agendadas, de la más próxima a la más lejana */
  citas: CitaResumen[];
};

export type FiltrosComercial = {
  q: string;
  /** id de un miembro del equipo, "sin" (sin responsable) o "todos" (solo super_admin) */
  responsable: string;
  soloVencidos: boolean;
  citasHoy: boolean;
  /** Solo los que tienen pago informado (enlace del resumen diario) */
  pagoInformado: boolean;
};

export const FILTROS_VACIOS: FiltrosComercial = {
  q: "", responsable: "todos", soloVencidos: false, citasHoy: false, pagoInformado: false,
};

type Parametros = Record<string, string | string[] | undefined> | URLSearchParams;

function uno(sp: Parametros, clave: string) {
  const v = sp instanceof URLSearchParams ? sp.get(clave) : sp[clave];
  return (Array.isArray(v) ? v[0] : v)?.trim() || "";
}

/**
 * Filtros desde la URL. Acepta los enlaces del resumen diario
 * (?vista=vencidos, ?vista=citas_hoy, ?vista=pago_informado, ?vista=sin_asignar).
 */
export function leerFiltros(sp: Parametros): FiltrosComercial {
  const vista = uno(sp, "vista");
  return {
    q: uno(sp, "q").slice(0, 80),
    responsable: vista === "sin_asignar" ? "sin" : uno(sp, "responsable") || "todos",
    soloVencidos: vista === "vencidos" || uno(sp, "vencidos") === "1",
    citasHoy: vista === "citas_hoy" || uno(sp, "citas") === "hoy",
    pagoInformado: vista === "pago_informado",
  };
}

/** Los filtros como texto de búsqueda (para la URL y la exportación). */
export function filtrosAUrl(f: FiltrosComercial) {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.responsable === "sin") p.set("vista", "sin_asignar");
  else if (f.responsable !== "todos") p.set("responsable", f.responsable);
  if (f.soloVencidos) p.set("vencidos", "1");
  if (f.citasHoy) p.set("citas", "hoy");
  if (f.pagoInformado) p.set("vista", "pago_informado");
  const s = p.toString();
  return s ? `?${s}` : "";
}

function sinTildes(t: string) {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** ¿El plazo vence hoy (Colombia) y todavía no venció? */
export function venceHoy(r: Pick<FilaComercial, "plazo_vence_en">, ahora = Date.now()) {
  return semaforo(r.plazo_vence_en, ahora) !== "rojo" && Boolean(r.plazo_vence_en) && diaColombia(r.plazo_vence_en!) === diaColombia(ahora);
}

export function tieneCitaHoy(r: Pick<FilaComercial, "citas">, ahora = Date.now()) {
  const hoy = diaColombia(ahora);
  return r.citas.some((c) => diaColombia(c.inicio) === hoy);
}

export function aplicarFiltros(filas: FilaComercial[], f: FiltrosComercial, ahora = Date.now()): FilaComercial[] {
  const q = sinTildes(f.q);
  const digitos = f.q.replace(/\D/g, "");
  return filas.filter((r) => {
    if (f.responsable === "sin" ? r.responsable_id !== null : f.responsable !== "todos" && r.responsable_id !== f.responsable)
      return false;
    if (f.soloVencidos && semaforo(r.plazo_vence_en, ahora) !== "rojo") return false;
    if (f.citasHoy && !tieneCitaHoy(r, ahora)) return false;
    if (f.pagoInformado && !r.pago_informado_en) return false;
    if (q) {
      const texto = sinTildes(`${r.nombre ?? ""} ${r.correo} ${r.referente_nombre ?? ""} ${r.plan_nombre ?? ""}`);
      if (!texto.includes(q) && !(digitos.length >= 4 && r.telefono.includes(digitos))) return false;
    }
    return true;
  });
}

/** Contadores de arriba: vencidos, vencen hoy y citas de hoy (solo lo que está en gestión). */
export function contadores(filas: FilaComercial[], ahora = Date.now()) {
  const enGestion = filas.filter((r) => {
    const g = grupoEtapa(r.etapa);
    return g === "proceso" || g === "activado";
  });
  return {
    vencidos: enGestion.filter((r) => semaforo(r.plazo_vence_en, ahora) === "rojo").length,
    vencenHoy: enGestion.filter((r) => venceHoy(r, ahora)).length,
    citasHoy: enGestion.filter((r) => tieneCitaHoy(r, ahora)).length,
  };
}

const ORDEN_SEMAFORO = { rojo: 0, amarillo: 1, verde: 2 } as const;

/**
 * Orden de trabajo dentro de cada columna: primero los vencidos (rojo),
 * luego los que vencen en menos de 24 h (amarillo), y dentro de cada
 * grupo el plazo más próximo. Sin plazo: la cita más próxima y luego los
 * que llevan más tiempo en la etapa.
 */
export function ordenarParaTrabajar(filas: FilaComercial[], ahora = Date.now()) {
  const grupo = (r: FilaComercial) => {
    const s = semaforo(r.plazo_vence_en, ahora);
    return s ? ORDEN_SEMAFORO[s] : 3;
  };
  const fecha = (r: FilaComercial) => {
    const f = r.plazo_vence_en ?? r.citas[0]?.inicio;
    return f ? new Date(f).getTime() : Number.POSITIVE_INFINITY;
  };
  return [...filas].sort((a, b) => {
    const ga = grupo(a);
    const gb = grupo(b);
    if (ga !== gb) return ga - gb;
    const fa = fecha(a);
    const fb = fecha(b);
    if (fa !== fb) return fa - fb;
    return enEtapaDesde(a) - enEtapaDesde(b);
  });
}

/**
 * Desde cuándo cuenta el tiempo en la etapa: el cambio de etapa o, si es
 * posterior, el inicio del plazo (asignación al comercial, migración). Así
 * un referido registrado hace días pero asignado hoy muestra "3 h", igual
 * que su plazo, y no el tiempo desde el registro.
 */
export function enEtapaDesde(r: { etapa_desde: string; plazo_desde?: string | null }) {
  const etapa = new Date(r.etapa_desde).getTime();
  const plazo = r.plazo_desde ? new Date(r.plazo_desde).getTime() : Number.NaN;
  return Number.isFinite(plazo) && plazo > etapa ? plazo : etapa;
}

export type Columna = { etapa: Etapa; filas: FilaComercial[]; bonos: number };

/** Las filas agrupadas por columna (en el orden pedido), ordenadas para trabajar y con la suma de bonos. */
export function agruparPorColumna(filas: FilaComercial[], columnas: Etapa[], ahora = Date.now()): Columna[] {
  return columnas.map((etapa) => {
    const deEsta = ordenarParaTrabajar(filas.filter((r) => r.etapa === etapa), ahora);
    return { etapa, filas: deEsta, bonos: deEsta.reduce((s, r) => s + (Number(r.bono_estimado) || 0), 0) };
  });
}

/**
 * Tarjeta de resumen del tablero (con las filas filtradas por buscador y
 * responsable): activados este mes (Colombia), capacitados y conversión
 * Nuevo → Activado (los que llegaron a «Activado» sobre todos los del
 * embudo, sin «Ya cliente»). bonosMes = bonos estimados de los activados
 * este mes (solo el super_admin los recibe; el comercial tiene null).
 */
export function resumenTablero(filas: FilaComercial[], ahora = Date.now()) {
  const mes = diaColombia(ahora).slice(0, 7);
  const embudo = filas.filter((r) => r.etapa !== "ya_cliente");
  const activados = embudo.filter((r) => {
    const g = grupoEtapa(r.etapa);
    return g === "activado" || g === "final";
  });
  // Sin fecha de activación (base sin actualizar): cuenta el cambio a «Activado»
  const delMes = activados.filter((r) => {
    const f = r.activado_en ?? (r.etapa === "activado" ? r.etapa_desde : null);
    return f ? diaColombia(f).slice(0, 7) === mes : false;
  });
  return {
    activadosMes: delMes.length,
    bonosMes: delMes.reduce((s, r) => s + (Number(r.bono_estimado) || 0), 0),
    capacitados: embudo.filter((r) => r.etapa === "capacitado").length,
    activados: activados.length,
    total: embudo.length,
    conversion: embudo.length ? Math.round((activados.length / embudo.length) * 100) : null,
  };
}

/** "Ana María Pérez" → "AP"; "ana.perez@atom.co" → "AP" */
export function iniciales(texto: string | null | undefined) {
  const base = (texto ?? "").split("@")[0].replace(/[._-]+/g, " ").trim();
  const partes = base.split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "?";
  const letras = partes.length === 1 ? partes[0].slice(0, 2) : partes[0][0] + partes[partes.length - 1][0];
  return letras.toUpperCase();
}
