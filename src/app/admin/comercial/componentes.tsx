import { AlertTriangle, BellOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { semaforo, tituloEtapa, type Etapa, type Semaforo } from "@/lib/comercial/etapas";
import { cuando } from "@/lib/comercial/fechas";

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

const ESTILO_SEMAFORO: Record<Semaforo, { punto: string; texto: string }> = {
  verde: { punto: "bg-sea-green", texto: "text-sea-green" },
  amarillo: { punto: "bg-amber-400", texto: "text-amber-300" },
  rojo: { punto: "bg-destructive", texto: "text-destructive" },
};

/** Semáforo del plazo: verde (a tiempo), amarillo (vence en menos de 24 h), rojo (vencido). Nada si no hay plazo. */
export function SemaforoPlazo({ venceEn, ahora, className }: { venceEn: string | null; ahora: number; className?: string }) {
  const s = semaforo(venceEn, ahora);
  if (!s || !venceEn) return null;
  const texto = s === "rojo" ? `Vencido ${cuando(venceEn, ahora)}` : `Vence ${cuando(venceEn, ahora)}`;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-bold", ESTILO_SEMAFORO[s].texto, className)} title={texto}>
      {s === "rojo" ? (
        <AlertTriangle className="size-3.5" aria-hidden />
      ) : (
        <span className={cn("inline-block size-2.5 rounded-full", ESTILO_SEMAFORO[s].punto)} aria-hidden />
      )}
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
