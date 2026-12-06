import { NextResponse, type NextRequest } from "next/server";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { tituloEstado } from "@/lib/estados";
import { formatoFechaHoraIso } from "@/lib/formato";
import { formatoTelefono } from "@/lib/telefono";
import { libroExcel, respuestaExcel } from "@/lib/activaciones/excel";
import { alertaFicha, titulo, TIPOS_CITA, tituloEtapa, tituloMotivo } from "@/lib/comercial/etapas";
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
      "Referido", "Celular", "Correo", "Referente", "Plan de interés", "Etapa", "En la etapa desde", "Motivo de pérdida",
      "Responsable", "Próxima acción", "Próxima acción (fecha)", "Próxima cita", "Tipo de cita", "Último contacto",
      "Última gestión", "Alerta", "No contactar", "Estado del bono", "Registrado el",
    ],
    visibles.map((r) => {
      const a = alertaFicha(r, ahora);
      return [
        r.nombre ?? "",
        formatoTelefono(r.telefono),
        r.correo,
        r.referente_nombre ?? "",
        r.plan_nombre ?? "",
        tituloEtapa(r.etapa),
        formatoFechaHoraIso(r.etapa_desde),
        r.etapa === "perdido" ? tituloMotivo(r.motivo_perdida) : "",
        r.responsable_id ? (correo.get(r.responsable_id) ?? "") : "",
        r.proxima_accion ?? "",
        formatoFechaHoraIso(r.proxima_accion_en),
        formatoFechaHoraIso(r.citas[0]?.inicio),
        r.citas[0] ? titulo(TIPOS_CITA, r.citas[0].tipo) : "",
        formatoFechaHoraIso(r.ultimo_contacto_en),
        formatoFechaHoraIso(r.ultima_gestion_en),
        a.vencida ? "Acción vencida" : a.sinGestion ? "Más de 3 días sin gestión" : "",
        r.no_contactar ? "Sí" : "No",
        r.estado_bono ? tituloEstado(r.estado_bono) : "",
        formatoFechaHoraIso(r.registrado_en),
      ];
    }),
    [26, 18, 30, 24, 16, 18, 18, 20, 28, 34, 18, 18, 14, 18, 18, 24, 12, 18, 18],
  );
  return respuestaExcel(bytes, `gestion-comercial-${formatoFechaHoraIso(new Date().toISOString()).slice(0, 10)}`);
}
