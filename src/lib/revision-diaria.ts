import "server-only";
import { crearClienteAdmin } from "@/lib/supabase/admin";
import { logError, ocultarDatos, textoError } from "@/lib/registro";

/**
 * REVISIÓN DIARIA de los referidos (la corre el cron de /api/tareas-diarias).
 * Los datos de activación los pone el módulo de activaciones
 * (/admin/activaciones), que es la única fuente de clientes; aquí solo:
 *   1. Los referidos sin activación quedan "revisados" hoy (así vencen al
 *      pasar el plazo de vigencia).
 *   2. Vencimientos, pendientes sin confirmar y permanencias cumplidas
 *      (en verificación → por pagar).
 * Cada ejecución queda en la tabla ejecuciones_cruce (se ve en /admin) y
 * nunca corren dos a la vez.
 */

export type ResumenRevision = {
  revisados: number; // referidos sin activación revisados hoy
  vencidos: number; // pasaron a "vencido" en esta revisión
  enRevision: number; // en revisión del super_admin (no generan bono)
  pagadosConRiesgo: number; // alertas "pagado con riesgo" sin revisar
};

async function revisarReferidos(): Promise<ResumenRevision> {
  const supabase = crearClienteAdmin();
  const inicio = new Date().toISOString();
  const { data: revisados, error } = await supabase.rpc("marcar_revision_sin_hoja");
  if (error) throw new Error(`No se pudo hacer la revisión diaria: ${error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);
  const { error: errorV } = await supabase.rpc("revisar_vencimientos");
  if (errorV) throw new Error(`No se pudieron revisar los vencimientos: ${errorV.message}`);
  const [{ count: vencidos }, { count: enRevision }, { count: conRiesgo }] = await Promise.all([
    supabase.from("referidos").select("id", { count: "exact", head: true }).gte("vencido_en", inicio),
    supabase.from("referidos").select("id", { count: "exact", head: true })
      .in("estado_bono", ["posible_auto_referido", "afiliado_duplicado", "revision_manual"]),
    supabase.from("referidos").select("id", { count: "exact", head: true })
      .not("pagado_con_riesgo_en", "is", null).is("riesgo_revisado_en", null),
  ]);
  return {
    revisados: Number(revisados) || 0,
    vencidos: vencidos ?? 0,
    enRevision: enRevision ?? 0,
    pagadosConRiesgo: conRiesgo ?? 0,
  };
}

export type ResultadoRevision = { estado: "ok"; resumen: ResumenRevision } | { estado: "ocupado" };

/**
 * Revisión completa con turno: si ya hay otra en curso no hace nada
 * ("ocupado"). El resultado o el error (sin datos personales) queda en
 * ejecuciones_cruce.
 */
export async function revisionDiaria(): Promise<ResultadoRevision> {
  const supabase = crearClienteAdmin();
  const { data: id, error } = await supabase.rpc("iniciar_cruce", { p_origen: "cron" });
  if (error) throw new Error(`No se pudo iniciar la revisión diaria: ${error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);
  if (id === null) return { estado: "ocupado" };

  try {
    const resumen = await revisarReferidos();
    await supabase.rpc("terminar_cruce", { p_id: id, p_ok: true, p_resumen: resumen, p_error: null });
    return { estado: "ok", resumen };
  } catch (e) {
    const { error: errorFin } = await supabase.rpc("terminar_cruce", {
      p_id: id,
      p_ok: false,
      p_resumen: null,
      p_error: ocultarDatos(textoError(e)),
    });
    if (errorFin) logError("[revisión diaria] no se pudo registrar el error:", errorFin.message);
    throw e;
  }
}
