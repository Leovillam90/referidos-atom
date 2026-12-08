import type { FiltroActivaciones } from "@/lib/activaciones/servidor";
import { ESTADOS_ACTIVACION, FILTROS_RESULTADO, TIPOS_ACTIVACION } from "@/lib/activaciones/textos";

/**
 * Filtro de /admin/activaciones a partir de la URL (lo usan la lista y la
 * exportación, así el Excel sale con lo mismo que se ve en pantalla).
 * Enlaces viejos con ?resultado=sin_referido se leen como «Sin referente».
 */
export function filtroDesdeParametros(leer: (clave: string) => string | null | undefined): FiltroActivaciones {
  const v = (k: string) => leer(k) || undefined;
  const tipo = v("tipo");
  const estado = v("estado");
  const resultado = v("resultado");
  const referente = v("referente") ?? (resultado === "sin_referido" ? "sin" : undefined);
  return {
    tipo: tipo && tipo in TIPOS_ACTIVACION ? tipo : undefined,
    estado: estado && estado in ESTADOS_ACTIVACION ? estado : undefined,
    resultado: (FILTROS_RESULTADO as readonly string[]).includes(resultado ?? "") ? resultado : undefined,
    referente: referente === "con" || referente === "sin" ? referente : undefined,
    ref: v("ref")?.slice(0, 80),
    q: v("q")?.slice(0, 80),
    pagina: Math.max(1, Number(v("pagina")) || 1),
  };
}

/** El filtro como parámetros de URL (sin los vacíos ni la página 1). */
export function parametrosFiltro(f: FiltroActivaciones) {
  const p = new URLSearchParams();
  for (const [k, val] of Object.entries(f)) {
    if (val !== undefined && val !== "" && !(k === "pagina" && val === 1)) p.set(k, String(val));
  }
  return p;
}
