import "server-only";
import { correoBonoPorPagar, enviarCorreo } from "@/lib/correo";
import { crearClienteAdmin } from "@/lib/supabase/admin";
import { logError, registrarError } from "@/lib/registro";
import { BUCKET_CARGAS } from "./servidor";

/**
 * Tareas diarias (las corre el cron de /api/tareas-diarias, después de la revisión diaria):
 *   1. Correo al referente por cada bono que pasó a «por pagar» (una sola
 *      vez por bono). Es el único correo de bonos: cargar una activación
 *      NUNCA envía correos.
 *   2. Borra del bucket los archivos de carga de más de 90 días (y sus
 *      filas con datos personales). La bitácora se conserva.
 */

type PorAvisar = {
  id: string;
  nombre_parcial: string | null;
  correo_oculto: string | null;
  bono: number | string | null;
  referente: { nombre: string; correo: string } | null;
};

export async function avisarBonosPorPagar(): Promise<{ enviados: number; fallidos: number }> {
  const supabase = crearClienteAdmin();
  const { data, error } = await supabase
    .from("referidos")
    .select("id, nombre_parcial, correo_oculto, bono, referente:referentes(nombre, correo)")
    .eq("estado_bono", "por_pagar")
    .is("aviso_por_pagar_en", null)
    .order("created_at", { ascending: true })
    .limit(200)
    .returns<PorAvisar[]>();
  if (error) throw new Error(`No se pudieron leer los bonos por pagar: ${error.message}. ¿Ejecutaste de nuevo supabase/schema.sql?`);

  let enviados = 0;
  let fallidos = 0;
  for (const r of data ?? []) {
    if (!r.referente) continue;
    // Se "reserva" primero: si dos tareas coinciden, solo una envía el correo
    const { data: reservado } = await supabase
      .from("referidos")
      .update({ aviso_por_pagar_en: new Date().toISOString() })
      .eq("id", r.id)
      .is("aviso_por_pagar_en", null)
      .select("id");
    if (!reservado?.length) continue;
    try {
      await enviarCorreo({
        para: r.referente.correo,
        ...correoBonoPorPagar({
          referenteNombre: r.referente.nombre,
          // Al referente solo su nombre parcial ('Ana M.'), nunca el completo
          referidoNombre: r.nombre_parcial ?? r.correo_oculto ?? "Tu referido",
          bono: r.bono === null ? null : Number(r.bono),
        }),
      });
      enviados++;
    } catch (e) {
      fallidos++;
      // Se libera para intentarlo de nuevo mañana
      await supabase.from("referidos").update({ aviso_por_pagar_en: null }).eq("id", r.id);
      await registrarError("correo bono por pagar", e, { guardar: true });
    }
  }
  return { enviados, fallidos };
}

export async function borrarArchivosViejos(): Promise<number> {
  const supabase = crearClienteAdmin();
  const { data, error } = await supabase.rpc("archivos_activaciones_por_borrar");
  if (error) throw new Error(`No se pudieron leer los archivos viejos: ${error.message}`);
  const lotes = (data ?? []) as { lote_id: string; archivo_path: string | null }[];
  if (lotes.length === 0) return 0;
  const rutas = lotes.map((l) => l.archivo_path).filter((p): p is string => Boolean(p));
  if (rutas.length) {
    const { error: errorBorrar } = await supabase.storage.from(BUCKET_CARGAS).remove(rutas);
    if (errorBorrar) {
      logError("[activaciones] borrar archivos:", errorBorrar.message);
      throw new Error("No se pudieron borrar los archivos de más de 90 días");
    }
  }
  const { data: n, error: errorMarcar } = await supabase.rpc("marcar_archivos_borrados", { p_lotes: lotes.map((l) => l.lote_id) });
  if (errorMarcar) throw new Error(`No se pudieron marcar los archivos borrados: ${errorMarcar.message}`);
  return Number(n) || 0;
}

/** Las dos tareas; un error en una no impide la otra (quedan en /admin). */
export async function tareasDiariasActivaciones() {
  const resultado: { avisos?: { enviados: number; fallidos: number }; archivosBorrados?: number } = {};
  try {
    resultado.avisos = await avisarBonosPorPagar();
  } catch (e) {
    await registrarError("avisos por pagar", e, { guardar: true });
  }
  try {
    resultado.archivosBorrados = await borrarArchivosViejos();
  } catch (e) {
    await registrarError("archivos de activaciones", e, { guardar: true });
  }
  return resultado;
}
