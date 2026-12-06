/**
 * Lista de la gestión comercial: el tipo de cada fila y los filtros.
 * Sin imports de servidor (lo usan la página, la exportación y las pruebas).
 */
import type { EstadoBono } from "@/lib/estados";
import { alertaFicha, enEmbudo, esEtapa, type Etapa, type TipoCita } from "./etapas";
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
  /** Citas agendadas (no canceladas ni realizadas), de la más próxima a la más lejana */
  citas: CitaResumen[];
};

export type Vista = "todas" | "sin_contactar" | "vencidas" | "en_rojo" | "citas_hoy" | "citas_semana" | "pago_informado";

export const VISTAS: { id: Vista; titulo: string }[] = [
  { id: "todas", titulo: "Todos" },
  { id: "sin_contactar", titulo: "Sin contactar" },
  { id: "vencidas", titulo: "Acción vencida" },
  { id: "en_rojo", titulo: "En rojo" },
  { id: "citas_hoy", titulo: "Citas de hoy" },
  { id: "citas_semana", titulo: "Citas de esta semana" },
  { id: "pago_informado", titulo: "Pago informado" },
];

export type FiltrosComercial = {
  etapa: Etapa | "todas";
  /** id de un super_admin, "sin" (sin responsable) o "todos" */
  responsable: string;
  referente: string; // id o "todos"
  plan: string; // id o "todos"
  vista: Vista;
  q: string;
};

type Parametros = Record<string, string | string[] | undefined> | URLSearchParams;

export function leerFiltros(sp: Parametros): FiltrosComercial {
  const uno = (clave: string) => {
    const v = sp instanceof URLSearchParams ? sp.get(clave) : sp[clave];
    return (Array.isArray(v) ? v[0] : v)?.trim() || "";
  };
  const etapa = uno("etapa");
  const vista = uno("vista");
  return {
    etapa: esEtapa(etapa) ? etapa : "todas",
    responsable: uno("responsable") || "todos",
    referente: uno("referente") || "todos",
    plan: uno("plan") || "todos",
    vista: VISTAS.some((v) => v.id === vista) ? (vista as Vista) : "todas",
    q: uno("q").slice(0, 80),
  };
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

export function aplicarFiltros(filas: FilaComercial[], f: FiltrosComercial, ahora = Date.now()): FilaComercial[] {
  const hoy = diaColombia(ahora);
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
      case "sin_contactar":
        return r.ultimo_contacto_en === null && r.etapa !== "perdido";
      case "vencidas":
        return alertaFicha(r, ahora).vencida;
      case "en_rojo":
        return alertaFicha(r, ahora).roja;
      case "pago_informado":
        return r.pago_informado_en !== null;
      case "citas_hoy":
        return r.citas.some((c) => diaColombia(c.inicio) === hoy);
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

/**
 * Orden de trabajo: primero los que están en rojo, luego los que tienen
 * la acción o la cita más próxima, y al final los más antiguos sin gestión.
 */
export function ordenarParaTrabajar(filas: FilaComercial[], ahora = Date.now()) {
  const siguiente = (r: FilaComercial) => {
    const fechas = [r.proxima_accion_en, r.citas[0]?.inicio].filter(Boolean).map((x) => new Date(x!).getTime());
    return fechas.length ? Math.min(...fechas) : Number.POSITIVE_INFINITY;
  };
  return [...filas].sort((a, b) => {
    const ra = alertaFicha(a, ahora).roja ? 0 : 1;
    const rb = alertaFicha(b, ahora).roja ? 0 : 1;
    if (ra !== rb) return ra - rb;
    const sa = siguiente(a);
    const sb = siguiente(b);
    if (sa !== sb) return sa - sb;
    return new Date(a.registrado_en).getTime() - new Date(b.registrado_en).getTime();
  });
}
