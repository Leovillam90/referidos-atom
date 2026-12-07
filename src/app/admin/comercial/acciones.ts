"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { verificarAccesoComercial } from "@/lib/comercial/acceso";
import { logError } from "@/lib/registro";
import { erroresPorCampo } from "@/lib/validaciones";
import type { ResultadoWhatsApp } from "@/lib/comercial/etapas";
import {
  esquemaCambioCita,
  esquemaCita,
  esquemaDescartarPago,
  esquemaInformarPago,
  esquemaEtapa,
  esquemaNoEfectivo,
  esquemaNota,
  esquemaPlantilla,
  esquemaReactivar,
  esquemaResponsable,
  esquemaWhatsApp,
} from "@/lib/comercial/validaciones";

// Gestión comercial: super_admin o rol comercial (las plantillas, solo el
// super_admin). Cada acción se puede llamar desde fuera de la página, por
// eso vuelve a verificar el rol; y las funciones de la base lo verifican
// otra vez (también que el referido esté asignado al comercial) y dejan el
// historial con el usuario.

const SIN_PERMISO = "No tienes permiso para hacer esto.";

export type EstadoComercial = { ok: boolean; mensaje?: string; errores?: Record<string, string> };

function leer(fd: FormData, campo: string) {
  const v = fd.get(campo);
  return typeof v === "string" ? v : "";
}

function mensajeBD(error: { message?: string; code?: string }) {
  // Sin permiso: se muestra el motivo de la base (ej. "Este referido no está asignado a ti")
  if (error.code === "42501") return error.message?.startsWith("permission denied") ? SIN_PERMISO : (error.message ?? SIN_PERMISO);
  if (error.code === "22023" || error.code === "P0002") return error.message ?? "Datos no válidos.";
  return "No se pudo guardar. Intenta de nuevo.";
}

/** Verifica el rol, valida, llama la función de la base y refresca la página. */
async function ejecutar<T>(
  esquema: z.ZodType<T>,
  entrada: Record<string, unknown>,
  llamar: (d: T, supabase: SupabaseClient) => PromiseLike<{
    error: { message?: string; code?: string } | null;
  }>,
  exito: string,
  etiqueta: string,
  soloSuperAdmin = false,
): Promise<EstadoComercial> {
  const { supabase, rol } = await verificarAccesoComercial();
  if (!rol || (soloSuperAdmin && rol !== "super_admin")) return { ok: false, mensaje: SIN_PERMISO };
  const r = esquema.safeParse(entrada);
  if (!r.success) return { ok: false, errores: erroresPorCampo(r.error) };
  const { error } = await llamar(r.data, supabase);
  if (error) {
    logError(`[comercial] ${etiqueta}:`, error.code, error.message);
    return { ok: false, mensaje: mensajeBD(error) };
  }
  refresh();
  return { ok: true, mensaje: exito };
}

const EXITO_ETAPA: Record<string, string> = {
  contactado: "Pasó a «Contactado».",
  presentacion_hecha: "Presentación hecha.",
  en_activacion: "Pasó a «En activación».",
  capacitado: "Capacitación realizada: terminó la gestión.",
  no_requiere_capacitacion: "Cerrado sin capacitación.",
};

/**
 * Botón del siguiente paso o arrastre a la columna siguiente: Contactado,
 * Presentación hecha, En activación, Capacitado o No requiere capacitación
 * (nota opcional). La base valida el orden, la hora de la cita y el rol.
 */
export async function avanzarEtapa(
  id: string,
  etapa: "contactado" | "presentacion_hecha" | "en_activacion" | "capacitado" | "no_requiere_capacitacion",
  nota: string | null = null,
): Promise<EstadoComercial> {
  return ejecutar(
    esquemaEtapa,
    { id, etapa, nota: nota ?? "" },
    (d, s) => s.rpc("comercial_cambiar_etapa", { p_referido: d.id, p_etapa: d.etapa, p_motivo: null, p_detalle: null, p_nota: d.nota }),
    EXITO_ETAPA[etapa] ?? "Etapa actualizada.",
    "avanzar etapa",
  );
}

/** Pasar a un estado no efectivo (motivo o nota según el estado). */
export async function pasarNoEfectivo(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaNoEfectivo,
    { id: leer(fd, "id"), estado: leer(fd, "estado"), motivo: leer(fd, "motivo"), nota: leer(fd, "nota") },
    (d, s) => s.rpc("comercial_pasar_no_efectivo", { p_referido: d.id, p_estado: d.estado, p_motivo: d.motivo, p_nota: d.nota }),
    "Guardado como no efectivo.",
    "no efectivo",
  );
}

/** «Reactivar» (nota obligatoria): vuelve a la etapa en que estaba. */
export async function reactivar(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaReactivar,
    { id: leer(fd, "id"), nota: leer(fd, "nota") },
    (d, s) => s.rpc("comercial_reactivar", { p_referido: d.id, p_nota: d.nota }),
    "Reactivado: volvió al embudo.",
    "reactivar",
  );
}

/** Nota interna (menú ⋯). */
export async function registrarNota(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaNota,
    { id: leer(fd, "id"), texto: leer(fd, "texto") },
    (d, s) => s.rpc("comercial_registrar_nota", { p_referido: d.id, p_tipo: "nota", p_resultado: "otro", p_texto: d.texto }),
    "Nota guardada.",
    "registrar nota",
  );
}

/** «¿Qué pasó?» después de abrir WhatsApp (un toque). Si respondió por primera vez, la base lo pasa a «Contactado». */
export async function registrarWhatsApp(id: string, resultado: ResultadoWhatsApp, texto: string | null): Promise<EstadoComercial> {
  return ejecutar(
    esquemaWhatsApp,
    { id, resultado, texto: texto ?? "" },
    (d, s) =>
      s.rpc("comercial_registrar_nota", { p_referido: d.id, p_tipo: "whatsapp", p_resultado: d.resultado, p_texto: d.texto }),
    "Registrado.",
    "whatsapp",
  );
}

/** Solo el super_admin: cambiar el responsable, con motivo. */
export async function cambiarResponsable(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaResponsable,
    { id: leer(fd, "id"), responsable: leer(fd, "responsable"), motivo: leer(fd, "motivo") },
    (d, s) => s.rpc("comercial_cambiar_responsable", { p_referido: d.id, p_responsable: d.responsable, p_motivo: d.motivo }),
    "Responsable cambiado.",
    "cambiar responsable",
    true,
  );
}

/** Agendar la presentación (pasa a «Agendado») o la capacitación (pasa a «Capacitación agendada»). */
export async function agendarCita(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaCita,
    { id: leer(fd, "id"), tipo: leer(fd, "tipo"), inicio: leer(fd, "inicio"), enlace: leer(fd, "enlace") },
    (d, s) =>
      s.rpc("comercial_agendar_cita", {
        p_referido: d.id, p_tipo: d.tipo, p_inicio: d.inicio, p_duracion: 30, p_responsable: null,
        p_enlace: d.enlace, p_notas: null, p_avanzar_etapa: true,
      }),
    "Cita agendada. Puedes descargarla para tu calendario.",
    "agendar cita",
  );
}

/** La cita no se hizo: vuelve a la etapa anterior (Contactado o Activado) para agendar otra. */
export async function cambiarCita(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaCambioCita,
    { cita: leer(fd, "cita"), estado: leer(fd, "estado"), nota: leer(fd, "nota") },
    (d, s) => s.rpc("comercial_cambiar_cita", { p_cita: d.cita, p_estado: d.estado, p_nota: d.nota }),
    "Listo: ya puedes agendar otra cita.",
    "cambiar cita",
  );
}

export async function guardarPlantilla(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaPlantilla,
    { clave: leer(fd, "clave"), texto: leer(fd, "texto") },
    (d, s) => s.rpc("comercial_guardar_plantilla", { p_clave: d.clave, p_texto: d.texto }),
    "Plantilla guardada.",
    "plantilla",
    true,
  );
}

/** El referido «En activación» ya pagó: avisa a los super_admin (no crea la activación ni toca el bono). */
export async function informarPago(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaInformarPago,
    { id: leer(fd, "id"), nota: leer(fd, "nota") },
    (d, s) => s.rpc("comercial_informar_pago", { p_referido: d.id, p_nota: d.nota }),
    "Pago informado. Un super_admin registrará la activación.",
    "informar pago",
  );
}

export async function descartarPagoInformado(_a: EstadoComercial, fd: FormData): Promise<EstadoComercial> {
  return ejecutar(
    esquemaDescartarPago,
    { pago: leer(fd, "pago"), motivo: leer(fd, "motivo") },
    (d, s) => s.rpc("comercial_descartar_pago_informado", { p_id: d.pago, p_motivo: d.motivo }),
    "Pago informado descartado.",
    "descartar pago informado",
    true,
  );
}
