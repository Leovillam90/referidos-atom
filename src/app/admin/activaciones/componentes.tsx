import Link from "next/link";
import { cn } from "@/lib/utils";
import { ESTADOS_LOTE, RESULTADOS, tituloResultado } from "@/lib/activaciones/textos";

/** Clases de los filtros tipo "píldora" (igual que en /admin). */
export function pildora(activa: boolean) {
  return cn(
    "rounded-full border px-3.5 py-1.5 text-xs font-bold transition-colors",
    activa ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
  );
}

const TONO_RESULTADO = {
  bono: "border-steel-pink bg-steel-pink/10 text-[#f0a8f7]",
  neutro: "border-[#7a8899] bg-transparent text-muted-foreground",
  alerta: "border-destructive bg-destructive/10 text-destructive",
} as const;

/** Etiqueta del resultado de las reglas (bono, ya cliente, revisión…). */
export function EtiquetaResultado({ resultado }: { resultado: string | null | undefined }) {
  const tono = (resultado && RESULTADOS[resultado]?.tono) || "neutro";
  return (
    <span className={cn("inline-flex h-6 w-fit items-center rounded-full border px-2.5 text-xs font-bold whitespace-nowrap", TONO_RESULTADO[tono])}>
      {tituloResultado(resultado)}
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
