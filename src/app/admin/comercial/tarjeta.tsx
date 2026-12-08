"use client";

import Link from "next/link";
import { CalendarClock, Clock3, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import { duracion, grupoEtapa, sePuedeEscribir, semaforo, siguientePaso, tituloEtapa, tituloMotivo } from "@/lib/comercial/etapas";
import { cuando, fechaCita, horaCita } from "@/lib/comercial/fechas";
import { enEtapaDesde, type FilaComercial } from "@/lib/comercial/filtros";
import { PLANTILLA_POR_ETAPA, primerNombre, type Plantilla } from "@/lib/comercial/plantillas";
import { Avatar, COLOR_ETAPA, SemaforoPlazo } from "./componentes";
import { BotonWhatsApp, type DatosWhatsApp } from "./gestion";

/** Lo que necesitan las tarjetas para armar el mensaje de WhatsApp. */
export type ContextoTarjeta = {
  ahora: number;
  esAdmin: boolean;
  plantillas: Plantilla[];
  asesor: string;
  enlaceCita: string;
  videos: string;
  /** user_id → nombre del equipo (nombre visible o la parte del correo antes de la @) */
  nombres: Record<string, string>;
};

export const rutaFicha = (id: string) => `/admin/comercial/ficha/${id}`;

function datosWhatsApp(r: FilaComercial, c: ContextoTarjeta): DatosWhatsApp {
  return {
    referidoId: r.referido_id,
    etapa: r.etapa,
    telefono: r.telefono,
    plantillas: c.plantillas,
    sugerida: PLANTILLA_POR_ETAPA[r.etapa],
    variables: {
      nombre: primerNombre(r.nombre),
      referente: r.referente_nombre ?? "",
      plan: r.plan_nombre ?? "plan de ATOM",
      asesor: c.asesor,
      fecha_cita: r.cita_inicio ? fechaCita(r.cita_inicio) : "",
      hora_cita: r.cita_inicio ? horaCita(r.cita_inicio) : "",
      enlace: c.enlaceCita,
      videos: c.videos,
    },
  };
}

/** Próxima acción de la tarjeta (corta). */
function proximaAccion(r: FilaComercial, c: ContextoTarjeta) {
  const g = grupoEtapa(r.etapa);
  if (g === "no_efectivo") {
    return r.no_efectivo_motivo ? `Motivo: ${tituloMotivo(r.no_efectivo_motivo)}` : `Estaba en «${tituloEtapa(r.etapa_previa)}»`;
  }
  return siguientePaso(r, c.esAdmin, c.ahora).frase;
}

/**
 * Contenido de la tarjeta del embudo: nombre, proveedor/marca, plan,
 * responsable, tiempo en la etapa, semáforo, próxima acción y WhatsApp.
 * El arrastre lo pone el tablero (`embudo.tsx`).
 */
export function ContenidoTarjeta({
  r,
  c,
  arrastrando = false,
  pie,
}: {
  r: FilaComercial;
  c: ContextoTarjeta;
  arrastrando?: boolean;
  /** Botón extra abajo (celular: «Siguiente paso») */
  pie?: React.ReactNode;
}) {
  const rojo = semaforo(r.plazo_vence_en, c.ahora) === "rojo";
  const escribir = sePuedeEscribir(r.etapa) && r.etapa !== "en_activacion";
  const cita = r.cita_inicio ? cuando(r.cita_inicio, c.ahora) : null;
  return (
    <div
      className={cn(
        "relative grid gap-2 rounded-2xl border border-white/10 bg-[#223142] p-3 text-left shadow-sm transition-[box-shadow,border-color]",
        rojo && "border-destructive/70",
        arrastrando && "rotate-1 shadow-2xl ring-2 ring-sea-green",
      )}
    >
      <span aria-hidden className={cn("absolute inset-y-3 left-0 w-1 rounded-r-full", COLOR_ETAPA[r.etapa]?.barra)} />
      <div className="flex items-start justify-between gap-2 pl-1.5">
        <div className="grid min-w-0 gap-0.5">
          <Link
            href={rutaFicha(r.referido_id)}
            scroll={false}
            className="truncate text-sm font-bold hover:underline focus-visible:underline"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            draggable={false}
          >
            {r.nombre ?? r.correo}
          </Link>
          <span className="truncate text-xs text-muted-foreground">
            {r.tipo === "marca" ? "Marca" : r.tipo === "proveedor" ? "Proveedor" : "—"} · {r.plan_nombre ?? "sin plan de interés"}
          </span>
        </div>
        <Avatar nombre={r.responsable_id ? (c.nombres[r.responsable_id] ?? "?") : null} />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1" title="Tiempo en esta etapa">
          <Clock3 className="size-3.5" aria-hidden />
          <span className="sr-only">En esta etapa hace</span>
          {duracion(c.ahora - enEtapaDesde(r), true)}
        </span>
        <SemaforoPlazo venceEn={r.plazo_vence_en} ahora={c.ahora} />
        {r.etapa === "activado" && <Lock className="size-3.5" aria-label="Lo confirmó el super admin" />}
      </div>

      <p className="pl-1.5 text-xs leading-snug">
        <span className="text-muted-foreground">Próximo: </span>
        {proximaAccion(r, c)}
      </p>
      {cita && r.etapa !== "agendado" && r.etapa !== "capacitacion_agendada" && (
        <p className="inline-flex items-center gap-1 pl-1.5 text-xs text-muted-foreground">
          <CalendarClock className="size-3.5" aria-hidden /> Cita {cita}
        </p>
      )}
      {r.pago_informado_en && (
        <p className="pl-1.5 text-xs font-bold text-steel-pink">Pago informado {cuando(r.pago_informado_en, c.ahora)}</p>
      )}
      {r.sugerir_no_contesta && (
        <p className="pl-1.5 text-xs font-bold text-amber-300">{r.intentos_sin_respuesta} intentos sin respuesta: ¿«No contesta»?</p>
      )}

      {(escribir || pie) && (
        <div className="flex flex-wrap gap-2 pl-1.5">
          {escribir && <BotonWhatsApp d={datosWhatsApp(r, c)} variante="outline" tamano="xs" />}
          {pie}
        </div>
      )}
    </div>
  );
}
