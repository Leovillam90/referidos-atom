/**
 * Lista de la gestión comercial: el tipo de cada fila, los filtros (vista
 * del super_admin), las pestañas y contadores (panel del comercial) y el
 * orden de trabajo. Sin imports de servidor (lo usan las páginas, la
 * exportación y las pruebas).
 */
import type { EstadoBono } from "@/lib/estados";
import { enEmbudo, esEtapa, pestanaDe, semaforo, type Etapa, type Pestana, type TipoCita } from "./etapas";
import { diaColombia, semanaColombia } from "./fechas";

export type CitaResumen = { id: string; tipo: TipoCita; inicio: string; duracion_min: number; responsable_id: string | null };

export type FilaComercial = {
  referido_id: string;
  nombre: string | null;
  correo: string;
  telefono: string;
  plan_solicitado: string | null;
  plan_nombre: string | null;
  /** Solo para el super_admin (el rol comercial no ve nada del bono): null para el comercial */
  estado_bono: EstadoBono | null;
  registrado_en: string;
  referente_id: string;
  referente_nombre: string | null;
  etapa: Etapa;
  etapa_desde: string;
  motivo_perdida: string | null;
  responsable_id: string | null;
  proxima_accion: string | null;
  proxima_accion_en: string | null;
  no_contactar: boolean;
  ultimo_contacto_en: string | null;
  ultima_gestion_en: string | null;
  creado_en: string;
  /** El equipo informó que ya pagó y falta registrar la activación (null = no) */
  pago_informado_en: string | null;
  /** Desde cuándo corre el plazo de la etapa actual */
  plazo_desde: string;
  /** Hasta cuándo hay plazo en la etapa actual (lo calcula la base; null = sin plazo) */
  plazo_vence_en: string | null;
  /** Cita de presentación agendada (la más próxima) */
  cita_inicio: string | null;
  /** Citas agendadas (no canceladas ni realizadas), de la más próxima a la más lejana */
  citas: CitaResumen[];
};

export type Vista = "todas" | "sin_asignar" | "vencidos" | "vencen_hoy" | "citas_hoy" | "citas_semana" | "pago_informado";

export const VISTAS: { id: Vista; titulo: string }[] = [
  { id: "todas", titulo: "Todos" },
  { id: "vencidos", titulo: "Vencidos" },
  { id: "vencen_hoy", titulo: "Vencen hoy" },
  { id: "sin_asignar", titulo: "Sin asignar" },
  { id: "citas_hoy", titulo: "Citas de hoy" },
  { id: "citas_semana", titulo: "Citas de esta semana" },
  { id: "pago_informado", titulo: "Pago informado" },
];

export type FiltrosComercial = {
  etapa: Etapa | "todas";
  /** id de un miembro del equipo, "sin" (sin responsable) o "todos" */
  responsable: string;
  referente: string; // id o "todos"
  plan: string; // id o "todos"
  vista: Vista;
  q: string;
};

type Parametros = Record<string, string | string[] | undefined> | URLSearchParams;

function uno(sp: Parametros, clave: string) {
  const v = sp instanceof URLSearchParams ? sp.get(clave) : sp[clave];
  return (Array.isArray(v) ? v[0] : v)?.trim() || "";
}

export function leerFiltros(sp: Parametros): FiltrosComercial {
  const etapa = uno(sp, "etapa");
  const vista = uno(sp, "vista");
  return {
    etapa: esEtapa(etapa) ? etapa : "todas",
    responsable: uno(sp, "responsable") || "todos",
    referente: uno(sp, "referente") || "todos",
    plan: uno(sp, "plan") || "todos",
    vista: VISTAS.some((v) => v.id === vista) ? (vista as Vista) : "todas",
    q: uno(sp, "q").slice(0, 80),
  };
}

/** Pestaña del panel del comercial (?pestana=…); por defecto «pendientes». */
export function leerPestana(sp: Parametros): Pestana {
  const p = uno(sp, "pestana");
  return p === "activados" || p === "perdidos" ? p : "pendientes";
}

/** Los filtros como texto de búsqueda (para los enlaces y la exportación). */
export function filtrosAUrl(f: Partial<FiltrosComercial>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    if (v && v !== "todas" && v !== "todos") p.set(k, v);
  }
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
  const { lunes, domingo } = semanaColombia(ahora);
  const q = sinTildes(f.q);
  const digitos = f.q.replace(/\D/g, "");

  return filas.filter((r) => {
    // «Ya era cliente» está fuera del embudo: solo aparece en su propia pestaña
    if (f.etapa === "todas" ? !enEmbudo(r.etapa) : r.etapa !== f.etapa) return false;
    if (f.responsable === "sin" ? r.responsable_id !== null : f.responsable !== "todos" && r.responsable_id !== f.responsable)
      return false;
    if (f.referente !== "todos" && r.referente_id !== f.referente) return false;
    if (f.plan !== "todos" && r.plan_solicitado !== f.plan) return false;
    if (q) {
      const texto = sinTildes(`${r.nombre ?? ""} ${r.correo} ${r.referente_nombre ?? ""}`);
      if (!texto.includes(q) && !(digitos.length >= 4 && r.telefono.includes(digitos))) return false;
    }
    switch (f.vista) {
      case "sin_asignar":
        return r.responsable_id === null && pestanaDe(r) === "pendientes";
      case "vencidos":
        return semaforo(r.plazo_vence_en, ahora) === "rojo";
      case "vencen_hoy":
        return venceHoy(r, ahora);
      case "pago_informado":
        return r.pago_informado_en !== null;
      case "citas_hoy":
        return tieneCitaHoy(r, ahora);
      case "citas_semana":
        return r.citas.some((c) => {
          const d = diaColombia(c.inicio);
          return d >= lunes && d <= domingo;
        });
      default:
        return true;
    }
  });
}

/** Los referidos de una pestaña del panel del comercial. */
export function filasDePestana(filas: FilaComercial[], pestana: Pestana) {
  return filas.filter((r) => pestanaDe(r) === pestana);
}

/** Contadores de arriba del panel: vencidos, vencen hoy y citas de hoy (solo pendientes). */
export function contadores(filas: FilaComercial[], ahora = Date.now()) {
  const pendientes = filasDePestana(filas, "pendientes");
  return {
    vencidos: pendientes.filter((r) => semaforo(r.plazo_vence_en, ahora) === "rojo").length,
    vencenHoy: pendientes.filter((r) => venceHoy(r, ahora)).length,
    citasHoy: pendientes.filter((r) => tieneCitaHoy(r, ahora)).length,
  };
}

const ORDEN_SEMAFORO = { rojo: 0, amarillo: 1, verde: 2 } as const;

/**
 * Orden de trabajo: primero los vencidos (rojo), luego los que vencen en
 * menos de 24 h (amarillo), y dentro de cada grupo el plazo más próximo.
 * Sin plazo: al final, primero la cita más próxima y luego los más antiguos.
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
    return new Date(a.registrado_en).getTime() - new Date(b.registrado_en).getTime();
  });
}
