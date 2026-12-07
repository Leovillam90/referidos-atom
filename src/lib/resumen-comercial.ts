import "server-only";
import { crearClienteAdmin } from "@/lib/supabase/admin";
import { enviarCorreo } from "@/lib/correo";
import { diaColombia } from "@/lib/dias-habiles";
import { ocultarDatos, textoError } from "@/lib/registro";
import {
  armarResumenComercial,
  cifrasResumenComercial,
  correoRecordatorioCita,
  correoResumenComercial,
  hayPendientesComercial,
  type CitaRecordatorio,
  type EntradaResumenComercial,
} from "@/lib/resumen-comercial-correo";

/**
 * Correos para el equipo comercial (el contenido está en
 * src/lib/resumen-comercial-correo.ts):
 *   • Resumen diario (9:00 a. m., en el mismo cron del resumen del
 *     super_admin): a cada comercial activo con el correo activado, solo si
 *     tiene algo pendiente en SUS referidos asignados.
 *   • Recordatorio 1 hora antes de cada cita (/api/recordatorios-citas),
 *     a los comerciales que lo tengan activado.
 * Cada envío y cada falla quedan en correos_comerciales; la base impide
 * dos resúmenes el mismo día por persona y dos recordatorios por cita.
 */

/** Una reserva «enviando» más vieja que esto se dio por interrumpida (la función se cortó). */
const RESERVA_COLGADA_MS = 15 * 60_000;
/** Los recordatorios salen para las citas que empiezan dentro de este margen (llamando cada 15 min ≈ 1 h antes). */
export const VENTANA_RECORDATORIO_MS = 75 * 60_000;

type Correo = { asunto: string; texto: string; html: string };

export type ResultadoComerciales = {
  enviados: number;
  sinPendientes: number;
  yaEnviados: number;
  /** Mensajes de las fallas (sin datos personales) */
  errores: string[];
};

const mensajeError = (e: unknown) => ocultarDatos(textoError(e)).slice(0, 1000);

async function terminar(id: number, cambios: Record<string, unknown>) {
  const { error } = await crearClienteAdmin()
    .from("correos_comerciales")
    .update({ ...cambios, terminado_en: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(`No se pudo registrar el envío: ${error.message}`);
}

/** Reserva un envío. null = ya hay uno (enviado o en curso) para ese día o esa cita. */
async function reservar(fila: Record<string, unknown>): Promise<number | null> {
  const { data, error } = await crearClienteAdmin()
    .from("correos_comerciales")
    .insert({ ...fila, estado: "enviando" })
    .select("id")
    .single<{ id: number }>();
  if (error) {
    if (error.code === "23505") return null;
    throw new Error(`No se pudo registrar el envío: ${error.message}. ¿Ejecutaste supabase/migracion-comercial-embudo.sql?`);
  }
  return data.id;
}

/** Libera las reservas que quedaron «enviando» (la función se cortó) y borra el registro de más de un año. */
async function limpiar(ahora: Date) {
  const supabase = crearClienteAdmin();
  await supabase
    .from("correos_comerciales")
    .update({ estado: "error", error: "Interrumpido: la función se cortó antes de terminar", terminado_en: ahora.toISOString() })
    .eq("estado", "enviando")
    .lt("created_at", new Date(ahora.getTime() - RESERVA_COLGADA_MS).toISOString());
  await supabase
    .from("correos_comerciales")
    .delete()
    .lt("created_at", new Date(ahora.getTime() - 365 * 86_400_000).toISOString());
}

/** Envía y registra; si falla, lo deja como error (se puede volver a intentar). */
async function enviarRegistrado(id: number, para: string, correo: () => Promise<{ correo: Correo; cifras: unknown } | null>) {
  try {
    const armado = await correo();
    if (!armado) {
      await terminar(id, { estado: "sin_pendientes" });
      return "sin_pendientes" as const;
    }
    if (!process.env.SMTP_HOST?.trim()) throw new Error("SMTP_HOST no está configurado: no se puede enviar el correo");
    await enviarCorreo({ para, ...armado.correo });
    await terminar(id, { estado: "enviado", cifras: armado.cifras });
    return "enviado" as const;
  } catch (e) {
    const mensaje = mensajeError(e);
    await terminar(id, { estado: "error", error: mensaje }).catch(() => {});
    return { error: mensaje };
  }
}

/** Resumen diario de cada comercial (cron de las 9:00). Nunca dos veces el mismo día a la misma persona. */
export async function enviarResumenesComerciales(ahora = new Date()): Promise<ResultadoComerciales> {
  const supabase = crearClienteAdmin();
  const r: ResultadoComerciales = { enviados: 0, sinPendientes: 0, yaEnviados: 0, errores: [] };
  await limpiar(ahora);

  const { data: lista, error } = await supabase.rpc("comercial_destinatarios_resumen");
  if (error) {
    throw new Error(`No se pudo leer el equipo comercial: ${error.message}. ¿Ejecutaste supabase/migracion-comercial-embudo.sql?`);
  }
  const fecha = diaColombia(ahora);

  for (const d of (lista ?? []) as { user_id: string; correo: string }[]) {
    const id = await reservar({ tipo: "resumen", user_id: d.user_id, fecha });
    if (id === null) {
      r.yaEnviados++;
      continue;
    }
    const resultado = await enviarRegistrado(id, d.correo, async () => {
      const { data, error: e } = await supabase.rpc("comercial_resumen_de", { p_usuario: d.user_id });
      if (e) throw new Error(`No se pudieron leer sus pendientes: ${e.message}`);
      const resumen = armarResumenComercial(data as EntradaResumenComercial, ahora);
      if (!hayPendientesComercial(resumen)) return null;
      return { correo: correoResumenComercial(resumen), cifras: cifrasResumenComercial(resumen) };
    });
    if (resultado === "enviado") r.enviados++;
    else if (resultado === "sin_pendientes") r.sinPendientes++;
    else r.errores.push(`${d.correo.split("@")[0]}: ${resultado.error}`);
  }
  return r;
}

/** Recordatorio de las citas que empiezan en la próxima hora y cuarto (una vez por cita y hora). */
export async function enviarRecordatoriosCitas(ahora = new Date()): Promise<ResultadoComerciales> {
  const supabase = crearClienteAdmin();
  const r: ResultadoComerciales = { enviados: 0, sinPendientes: 0, yaEnviados: 0, errores: [] };
  await limpiar(ahora);

  const { data, error } = await supabase.rpc("comercial_recordatorios_pendientes", {
    p_hasta: new Date(ahora.getTime() + VENTANA_RECORDATORIO_MS).toISOString(),
  });
  if (error) {
    throw new Error(`No se pudieron leer las citas: ${error.message}. ¿Ejecutaste supabase/migracion-comercial-embudo.sql?`);
  }

  for (const c of (data ?? []) as (CitaRecordatorio & { user_id: string; correo: string })[]) {
    const id = await reservar({
      tipo: "recordatorio",
      user_id: c.user_id,
      fecha: diaColombia(c.inicio),
      cita_id: c.cita_id,
      cita_inicio: c.inicio,
    });
    if (id === null) {
      r.yaEnviados++;
      continue;
    }
    const resultado = await enviarRegistrado(id, c.correo, async () => ({
      correo: correoRecordatorioCita(c),
      cifras: { tipo: c.tipo },
    }));
    if (resultado === "enviado") r.enviados++;
    else if (resultado !== "sin_pendientes") r.errores.push(`${c.correo.split("@")[0]}: ${resultado.error}`);
  }
  return r;
}
