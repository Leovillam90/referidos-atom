import { NextResponse, type NextRequest } from "next/server";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { tituloEstado } from "@/lib/estados";
import { formatoFechaHoraIso } from "@/lib/formato";
import { libroExcel, respuestaExcel } from "@/lib/activaciones/excel";
import { semaforo, tituloEtapa, tituloMotivo } from "@/lib/comercial/etapas";
import { aplicarFiltros, leerFiltros, ordenarParaTrabajar } from "@/lib/comercial/filtros";
import { traerEquipo, traerFilasComerciales } from "@/lib/comercial/datos";

/**
 * Exporta la lista de gestión comercial (con los mismos filtros de la vista)
 * a Excel. SOLO el super_admin: el rol comercial no descarga bases de contactos.
 */
export async function GET(request: NextRequest) {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return NextResponse.json({ error: "No autorizado" }, { status: 403 });

  const filtros = leerFiltros(request.nextUrl.searchParams);
  const [filas, equipo] = await Promise.all([traerFilasComerciales(supabase), traerEquipo(supabase)]);
  const ahora = Date.now();
  const correo = new Map(equipo.map((e) => [e.user_id, e.correo]));
  const visibles = ordenarParaTrabajar(aplicarFiltros(filas, filtros, ahora), ahora);

  const bytes = await libroExcel(
    "Gestión comercial",
    [
      "Referido", "Celular", "Correo", "Referente", "Plan de interés", "Etapa", "En la etapa desde", "Estaba en (no efectivo)", "Motivo",
      "Responsable", "Plazo vence", "Semáforo", "Próxima cita", "Último WhatsApp", "Última gestión",
      "Intentos sin respuesta", "Bono estimado", "Estado del bono", "Registrado el",
    ],
    visibles.map((r) => {
      const s = semaforo(r.plazo_vence_en, ahora);
      return [
        r.nombre ?? "",
        r.telefono, // formato estándar sin "+" (573104827756), igual que el reporte de activaciones
        r.correo,
        r.referente_nombre ?? "",
        r.plan_nombre ?? "",
        tituloEtapa(r.etapa),
        formatoFechaHoraIso(r.etapa_desde),
        r.etapa_previa ? tituloEtapa(r.etapa_previa) : "",
        r.no_efectivo_motivo ? tituloMotivo(r.no_efectivo_motivo) : "",
        r.responsable_id ? (correo.get(r.responsable_id) ?? "") : r.etapa === "ya_cliente" ? "" : "Sin asignar",
        formatoFechaHoraIso(r.plazo_vence_en),
        s === "rojo" ? "Vencido" : s === "amarillo" ? "Vence en menos de 24 h" : s === "verde" ? "A tiempo" : "Sin plazo",
        formatoFechaHoraIso(r.cita_inicio),
        formatoFechaHoraIso(r.ultimo_contacto_en),
        formatoFechaHoraIso(r.ultima_gestion_en),
        r.intentos_sin_respuesta,
        r.bono_estimado ?? "",
        r.estado_bono ? tituloEstado(r.estado_bono) : "",
        formatoFechaHoraIso(r.registrado_en),
      ];
    }),
    [26, 18, 30, 24, 16, 18, 18, 20, 20, 28, 18, 22, 18, 18, 18, 12, 14, 18, 18],
  );
  return respuestaExcel(bytes, `gestion-comercial-${formatoFechaHoraIso(new Date().toISOString()).slice(0, 10)}`);
}
