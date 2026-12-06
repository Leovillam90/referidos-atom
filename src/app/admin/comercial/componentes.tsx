import { AlertTriangle, BellOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { alertaFicha, tituloEtapa, type Etapa } from "@/lib/comercial/etapas";

/** Clases comunes de los campos de los formularios comerciales. */
export const selectClase =
  "h-11 w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 text-base md:text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
export const textareaClase =
  "w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 py-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm";

const COLOR_ETAPA: Record<Etapa, string> = {
  nuevo: "border-silver-lake-blue text-[#b9c7ea]",
  contactado: "border-silver-lake-blue bg-silver-lake-blue/15 text-[#b9c7ea]",
  agendado: "border-steel-pink text-[#f0a8f7]",
  presentacion_hecha: "border-steel-pink bg-steel-pink/15 text-[#f0a8f7]",
  en_activacion: "border-sea-green text-sea-green",
  activado: "bg-sea-green text-dark-gunmetal",
  capacitado: "bg-sea-green/70 text-dark-gunmetal",
  perdido: "border-[#7a8899] border-dashed text-muted-foreground",
  ya_cliente: "border-[#7a8899] bg-[#7a8899]/20 text-muted-foreground",
};

export function EtapaEtiqueta({ etapa, className }: { etapa: Etapa; className?: string }) {
  return (
    <Badge variant="outline" className={cn(COLOR_ETAPA[etapa], className)}>
      {tituloEtapa(etapa)}
    </Badge>
  );
}

/** Marca roja: acción vencida o más de 3 días sin gestión. */
export function MarcaAlerta({
  ficha,
  ahora,
}: {
  ficha: Parameters<typeof alertaFicha>[0];
  ahora: number;
}) {
  const a = alertaFicha(ficha, ahora);
  if (!a.roja) return null;
  const texto = a.vencida ? "Acción vencida" : "Más de 3 días sin gestión";
  return (
    <span className="inline-flex items-center gap-1 text-xs font-bold text-destructive" title={texto}>
      <AlertTriangle className="size-3.5" aria-hidden />
      {texto}
    </span>
  );
}

export function MarcaNoContactar() {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-bold text-muted-foreground" title="Pidió no ser contactado">
      <BellOff className="size-3.5" aria-hidden />
      No contactar
    </span>
  );
}
