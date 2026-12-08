import { AlertTriangle, Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { semaforo, tituloEtapa, type Etapa, type Semaforo } from "@/lib/comercial/etapas";
import { iniciales } from "@/lib/comercial/filtros";
import { cuando } from "@/lib/comercial/fechas";

/** Clases comunes de los campos de los formularios comerciales. */
export const selectClase =
  "h-11 w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 text-base md:text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
export const textareaClase =
  "w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 py-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm";

/**
 * Color de cada etapa (paleta ATOM): azul lavanda al inicio, magenta en
 * la presentación, verde agua desde la activación; grises y rojos para
 * los no efectivos; verde suave para el cierre sin capacitación.
 */
export const COLOR_ETAPA: Record<Etapa, { etiqueta: string; barra: string; punto: string }> = {
  nuevo: { etiqueta: "border-silver-lake-blue text-[#b9c7ea]", barra: "bg-silver-lake-blue/60", punto: "bg-silver-lake-blue/60" },
  contactado: { etiqueta: "border-silver-lake-blue bg-silver-lake-blue/15 text-[#b9c7ea]", barra: "bg-silver-lake-blue", punto: "bg-silver-lake-blue" },
  agendado: { etiqueta: "border-steel-pink text-[#f0a8f7]", barra: "bg-steel-pink/70", punto: "bg-steel-pink/70" },
  presentacion_hecha: { etiqueta: "border-steel-pink bg-steel-pink/15 text-[#f0a8f7]", barra: "bg-steel-pink", punto: "bg-steel-pink" },
  en_activacion: { etiqueta: "border-sea-green text-sea-green", barra: "bg-sea-green/50", punto: "bg-sea-green/50" },
  activado: { etiqueta: "bg-sea-green text-dark-gunmetal", barra: "bg-sea-green", punto: "bg-sea-green" },
  capacitacion_agendada: { etiqueta: "border-sea-green bg-sea-green/15 text-sea-green", barra: "bg-sea-green/80", punto: "bg-sea-green/80" },
  capacitado: { etiqueta: "bg-sea-green/80 text-dark-gunmetal", barra: "bg-sea-green", punto: "bg-sea-green" },
  no_requiere_capacitacion: { etiqueta: "border-sea-green/50 border-dashed text-sea-green/90", barra: "bg-sea-green/40", punto: "bg-sea-green/40" },
  no_contesta: { etiqueta: "border-[#7a8899] text-muted-foreground", barra: "bg-[#7a8899]", punto: "bg-[#7a8899]" },
  no_interesado: { etiqueta: "border-[#7a8899] bg-[#7a8899]/15 text-muted-foreground", barra: "bg-[#7a8899]", punto: "bg-[#7a8899]" },
  no_asistio: { etiqueta: "border-[#7a8899] border-dashed text-muted-foreground", barra: "bg-[#7a8899]/70", punto: "bg-[#7a8899]/70" },
  no_se_activo: { etiqueta: "border-destructive/60 text-[#f3a1a1]", barra: "bg-destructive/60", punto: "bg-destructive/60" },
  datos_invalidos: { etiqueta: "border-destructive/60 border-dashed text-[#f3a1a1]", barra: "bg-destructive/50", punto: "bg-destructive/50" },
  no_contactar: { etiqueta: "border-destructive bg-destructive/15 text-[#f3a1a1]", barra: "bg-destructive", punto: "bg-destructive" },
  ya_cliente: { etiqueta: "border-[#7a8899] bg-[#7a8899]/20 text-muted-foreground", barra: "bg-[#7a8899]/50", punto: "bg-[#7a8899]/50" },
};

export function EtapaEtiqueta({ etapa, className }: { etapa: Etapa; className?: string }) {
  return (
    <Badge variant="outline" className={cn(COLOR_ETAPA[etapa]?.etiqueta, className)}>
      {etapa === "activado" && <Lock className="size-3" aria-hidden />}
      {tituloEtapa(etapa)}
    </Badge>
  );
}

const ESTILO_SEMAFORO: Record<Semaforo, { punto: string; texto: string; titulo: string }> = {
  verde: { punto: "bg-sea-green", texto: "text-sea-green", titulo: "A tiempo" },
  amarillo: { punto: "bg-amber-400", texto: "text-amber-300", titulo: "Vence en menos de 24 h" },
  rojo: { punto: "bg-destructive", texto: "text-destructive", titulo: "Vencido" },
};

/** Semáforo del plazo: verde (a tiempo), amarillo (vence en menos de 24 h), rojo (vencido). Nada si no hay plazo. */
export function SemaforoPlazo({
  venceEn,
  ahora,
  className,
  compacto = false,
}: {
  venceEn: string | null;
  ahora: number;
  className?: string;
  /** Solo el punto (con el texto para lectores de pantalla) */
  compacto?: boolean;
}) {
  const s = semaforo(venceEn, ahora);
  if (!s || !venceEn) return null;
  const texto = s === "rojo" ? `Vencido ${cuando(venceEn, ahora)}` : `Vence ${cuando(venceEn, ahora)}`;
  if (compacto) {
    return (
      <span className={cn("inline-flex items-center", className)} title={texto}>
        <span className={cn("inline-block size-2.5 rounded-full", ESTILO_SEMAFORO[s].punto)} aria-hidden />
        <span className="sr-only">{`${ESTILO_SEMAFORO[s].titulo}: ${texto}`}</span>
      </span>
    );
  }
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

/** Avatar con las iniciales del responsable («Sin asignar» con un guion). */
export function Avatar({ nombre, className }: { nombre: string | null | undefined; className?: string }) {
  const sin = !nombre;
  return (
    <span
      title={sin ? "Sin asignar" : `Responsable: ${nombre}`}
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[0.65rem] font-black tracking-wide",
        sin ? "border border-dashed border-muted-foreground/60 text-muted-foreground" : "bg-silver-lake-blue/30 text-[#d6def3]",
        className,
      )}
    >
      <span aria-hidden>{sin ? "–" : iniciales(nombre)}</span>
      <span className="sr-only">{sin ? "Sin asignar" : `Responsable: ${nombre}`}</span>
    </span>
  );
}
