import Link from "next/link";
import { cn } from "@/lib/utils";
import type { VariantProps } from "class-variance-authority";
import { badgeVariants } from "@/components/ui/badge";
import { detalleResultadoActual, ESTADOS_LOTE, RESULTADOS, tituloResultado } from "@/lib/activaciones/textos";
import { correoEnmascarado } from "@/lib/ocultar";

/** Clases de los filtros tipo "píldora" (igual que en /admin). */
export function pildora(activa: boolean) {
  return cn(
    "rounded-full border px-3.5 py-1.5 text-xs font-bold transition-colors",
    activa ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
  );
}

// Los estados del bono usan los mismos colores que en la ficha del referido
// (components/ui/badge.tsx); el resto, el color más cercano.
type Variante = NonNullable<VariantProps<typeof badgeVariants>["variant"]>;
const VARIANTE_BADGE = new Set<string>([
  "estimado", "en_verificacion", "por_pagar", "pagado", "no_aplica", "pendiente_confirmacion", "vencido", "ya_cliente",
  "posible_auto_referido", "afiliado_duplicado", "revision_manual",
] satisfies Variante[]);
const OTRAS_VARIANTES: Record<string, Variante> = {
  cliente_previo: "ya_cliente",
  sin_referido: "no_aplica",
  referido_pagado: "no_aplica",
  excepcion_manual: "no_aplica",
};
const APAGADO = "border-[#7a8899] bg-muted/60 text-muted-foreground";

/** Etiqueta del resultado (estado del bono, sin referente, anulada…), con un detalle pequeño opcional. */
export function EtiquetaResultado({ resultado, detalle }: { resultado: string | null | undefined; detalle?: string | null }) {
  const r = resultado ?? "";
  const clase =
    RESULTADOS[r]?.tono === "apagado"
      ? cn(badgeVariants({ variant: "outline" }), APAGADO)
      : badgeVariants({ variant: VARIANTE_BADGE.has(r) ? (r as Variante) : (OTRAS_VARIANTES[r] ?? "no_aplica") });
  const titulo = tituloResultado(resultado);
  // Nunca se parte en dos líneas: si no cabe en la columna, termina en «…» (el texto completo en el tooltip)
  const etiqueta = (
    <span className={cn(clase, "max-w-full justify-start")} title={titulo}>
      <span className="truncate">{titulo}</span>
    </span>
  );
  if (!detalle) return etiqueta;
  return (
    <span className="grid min-w-0 justify-items-start gap-0.5">
      {etiqueta}
      <span className="text-xs text-muted-foreground">{detalle}</span>
    </span>
  );
}

/** Referido embebido con lo necesario para el resultado actual. */
type ReferidoResultado = {
  estado_bono?: string | null;
  fecha_por_pagar?: string | null;
  pago?: { fecha_pago: string } | null;
} | null;

/**
 * Resultado ACTUAL (public.resultado_actual) con su fecha, y debajo, en
 * pequeño, el «Estado al cargar» cuando es distinto (o siempre, con `siempreAlCargar`).
 */
export function ResultadoActual({
  actual,
  alCargar,
  referido,
  siempreAlCargar = false,
}: {
  actual: string | null | undefined;
  alCargar?: string | null;
  referido?: ReferidoResultado;
  siempreAlCargar?: boolean;
}) {
  const detalle = detalleResultadoActual({
    resultado: actual,
    fechaPorPagar: referido?.fecha_por_pagar,
    fechaPago: referido?.pago?.fecha_pago,
    estadoBono: referido?.estado_bono,
  });
  const mostrarAlCargar = !!alCargar && (siempreAlCargar || alCargar !== actual);
  return (
    <span className="grid min-w-0 justify-items-start gap-0.5">
      <EtiquetaResultado resultado={actual} detalle={detalle} />
      {mostrarAlCargar && (
        <span className="text-[11px] text-muted-foreground/80">Estado al cargar: {tituloResultado(alCargar)}</span>
      )}
    </span>
  );
}

/**
 * Referente del cliente: nombre (enlace a su ficha), correo enmascarado
 * (lau…@gmail.com) y código; debajo, «ver referido» lleva al registro del
 * referido vinculado (donde está el bono). Sin referente: «—».
 */
export function CeldaReferente({
  referido,
}: {
  referido: { id: string; referente: { id: string; nombre: string; correo: string; codigo: string } | null } | null | undefined;
}) {
  const f = referido?.referente;
  if (!referido || !f) return <span className="block text-muted-foreground">—</span>;
  const correo = correoEnmascarado(f.correo);
  return (
    <span className="grid min-w-0 justify-items-start gap-0.5">
      {/* Máximo 2 líneas con «…»; el nombre completo en el tooltip */}
      <Link href={`/admin/referentes/${f.id}`} className="line-clamp-2 font-medium break-words hover:underline" title={f.nombre}>
        {f.nombre}
      </Link>
      <span className="block max-w-full truncate text-xs text-muted-foreground" title={`${correo} · ${f.codigo}`}>
        {correo} · <span className="font-mono">{f.codigo}</span>
      </span>
      <Link href={`/admin/referidos/${referido.id}`} className="text-xs text-muted-foreground underline hover:text-foreground">
        ver referido
      </Link>
    </span>
  );
}

const TONO_LOTE = {
  neutro: "border-[#7a8899] text-muted-foreground",
  ok: "border-sea-green/70 text-sea-green",
  alerta: "border-steel-pink text-[#f0a8f7]",
  error: "border-destructive bg-destructive/10 text-destructive",
} as const;

export function EtiquetaLote({ estado }: { estado: string }) {
  const e = ESTADOS_LOTE[estado] ?? { titulo: estado, tono: "neutro" as const };
  return (
    <span className={cn("inline-flex h-6 w-fit items-center rounded-full border px-2.5 text-xs font-bold whitespace-nowrap", TONO_LOTE[e.tono])}>
      {e.titulo}
    </span>
  );
}

/** Migas de pan sencillas para las páginas del módulo. */
export function Volver({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="text-sm text-muted-foreground hover:underline">
      ← {children}
    </Link>
  );
}

/** Cuadro de aviso (información, alerta o error). */
export function Aviso({ tono = "info", children }: { tono?: "info" | "alerta" | "ok"; children: React.ReactNode }) {
  return (
    <div
      role={tono === "alerta" ? "alert" : "status"}
      className={cn(
        "grid gap-2 rounded-3xl border p-4 text-sm",
        tono === "alerta" && "border-destructive/60 bg-destructive/10",
        tono === "info" && "bg-dark-gunmetal/40",
        tono === "ok" && "border-sea-green/50 bg-sea-green/10",
      )}
    >
      {children}
    </div>
  );
}
