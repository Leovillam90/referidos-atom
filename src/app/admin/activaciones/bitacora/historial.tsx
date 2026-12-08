import Link from "next/link";
import type { PlanBasico } from "@/lib/estados";
import { tituloEstado } from "@/lib/estados";
import { formatoFechaHoraIso, formatoPesos } from "@/lib/formato";
import type { EntradaBitacora, ReferenteActivacion } from "@/lib/activaciones/servidor";
import { correoEnmascarado } from "@/lib/ocultar";
import { ESTADOS_ACTIVACION, tituloAccion, tituloResultado } from "@/lib/activaciones/textos";

/** Campos que se muestran en "antes → después" (con su nombre en español). */
const CAMPOS: Record<string, string> = {
  plan_id: "Plan",
  fecha_activacion: "Fecha",
  hora_activacion: "Hora",
  estado: "Estado",
  referido_id: "Referido vinculado",
  resultado: "Resultado en ese momento",
  estado_bono: "Estado del bono",
  bono: "Bono",
  notas: "Notas",
};

function valor(campo: string, v: unknown, planes: PlanBasico[]): string {
  if (v === null || v === undefined || v === "") return "—";
  if (campo === "plan_id") return planes.find((p) => p.id === v)?.nombre ?? String(v);
  if (campo === "estado") return ESTADOS_ACTIVACION[v as keyof typeof ESTADOS_ACTIVACION] ?? String(v);
  if (campo === "estado_bono") return tituloEstado(String(v));
  if (campo === "resultado") return tituloResultado(String(v));
  if (campo === "bono") return formatoPesos(v as number);
  if (campo === "referido_id") return "otro referido";
  return String(v);
}

const MOTIVOS: Record<string, string> = {
  vacio: "vacío", espacios: "con espacios", formato: "formato no válido", prueba: "de prueba",
  mal_escrito: "mal escrito", temporal: "correo temporal", inexistente: "dominio inexistente",
  invalido: "no válido", otro_pais: "de otro país", fijo: "número fijo", falso: "número inventado", bloqueado: "bloqueado",
};

/**
 * Intento rechazado: qué campos fallaron y por qué (los valores llegan
 * tapados, ej. a•••@gmial.com; en la carga masiva no se guardan).
 */
export function detalleRechazo(e: Pick<EntradaBitacora, "accion" | "despues">): string[] {
  if (e.accion !== "intento_rechazado" || !e.despues) return [];
  const d = e.despues as {
    origen?: string;
    campos?: Record<string, { motivo?: string; valor?: string }>;
    filas_con_error?: number;
    por_campo?: Record<string, number>;
  };
  if (d.origen === "carga_masiva") {
    const campos = Object.entries(d.por_campo ?? {}).map(([c, n]) => `${c}: ${n}`).join(" · ");
    return [`Carga masiva: ${d.filas_con_error ?? 0} fila(s) con error${campos ? ` (${campos})` : ""}. El lote no se puede confirmar.`];
  }
  return Object.entries(d.campos ?? {}).map(
    ([c, x]) => `${c[0].toUpperCase()}${c.slice(1)}: ${MOTIVOS[x.motivo ?? ""] ?? x.motivo ?? "no válido"}${x.valor ? ` (${x.valor})` : ""}`,
  );
}

/** Lista de cambios "campo: antes → después" (solo lo que cambió). */
export function cambiosBitacora(e: Pick<EntradaBitacora, "antes" | "despues">, planes: PlanBasico[]) {
  const antes = e.antes ?? {};
  const despues = e.despues ?? {};
  return Object.keys(CAMPOS)
    .filter((c) => c in despues && JSON.stringify(antes[c] ?? null) !== JSON.stringify(despues[c] ?? null))
    .map((c) => `${CAMPOS[c]}: ${valor(c, antes[c], planes)} → ${valor(c, despues[c], planes)}`);
}

/** Historial de la bitácora (detalle de un registro o vista general). */
export function HistorialBitacora({
  entradas,
  planes,
  conEnlaces = false,
  referentes,
}: {
  entradas: EntradaBitacora[];
  planes: PlanBasico[];
  conEnlaces?: boolean;
  /** Referente de cada referido (referido_id → referente), para mostrar de quién es el cliente. */
  referentes?: Map<string, ReferenteActivacion>;
}) {
  if (entradas.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">No hay movimientos.</p>;
  return (
    <ol className="grid gap-2 text-sm">
      {entradas.map((e) => {
        const cambios = [...cambiosBitacora(e, planes), ...detalleRechazo(e)];
        const resumen = e.despues && typeof e.despues === "object" && "resumen" in e.despues ? (e.despues.resumen as Record<string, number>) : null;
        const referente = e.referido_id ? referentes?.get(e.referido_id) : undefined;
        return (
          <li key={e.id} className="grid gap-1 rounded-2xl border bg-dark-gunmetal/40 p-3">
            <p className="flex flex-wrap items-center gap-x-2">
              <span className="font-bold">{tituloAccion(e.accion)}</span>
              <span className="text-xs text-muted-foreground">
                {formatoFechaHoraIso(e.creado_en)} · {e.usuario_correo ?? "Sistema"}
                {e.ip && <> · IP {e.ip}</>}
              </span>
            </p>
            {cambios.length > 0 && (
              <ul className="list-disc pl-5 text-xs">
                {cambios.map((c) => <li key={c}>{c}</li>)}
              </ul>
            )}
            {resumen && (
              <p className="text-xs text-muted-foreground">
                {resumen.total} filas · {resumen.validas} válidas · {resumen.errores} con error · {resumen.duplicadas} duplicadas ·{" "}
                {resumen.bonos} bonos ({formatoPesos(resumen.valor_bonos)})
              </p>
            )}
            {referente && (
              <p className="text-xs text-muted-foreground">
                Referente: {referente.nombre} · {correoEnmascarado(referente.correo)} · {referente.codigo}
              </p>
            )}
            {e.justificacion && <p className="text-xs">Justificación: {e.justificacion}</p>}
            {conEnlaces && (e.activacion_id || e.lote_id || e.referido_id) && (
              <p className="flex flex-wrap gap-x-3 text-xs">
                {e.activacion_id && <Link href={`/admin/activaciones/${e.activacion_id}`} className="underline">Ver registro</Link>}
                {e.lote_id && <Link href={`/admin/activaciones/lotes/${e.lote_id}`} className="underline">Ver lote</Link>}
                {referente && <Link href={`/admin/referentes/${referente.id}`} className="underline">Ver referente</Link>}
                {e.referido_id && <Link href={`/admin/referidos/${e.referido_id}`} className="underline">Ver referido</Link>}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
