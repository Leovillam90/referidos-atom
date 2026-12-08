import { NextResponse, type NextRequest } from "next/server";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { formatoFechaHoraIso } from "@/lib/formato";
import { traerPlanes } from "@/lib/planes";
import { libroExcel, respuestaExcel } from "@/lib/activaciones/excel";
import { referentesDeReferidos, traerBitacora } from "@/lib/activaciones/servidor";
import { tituloAccion } from "@/lib/activaciones/textos";
import { cambiosBitacora } from "../historial";

/** Exporta la bitácora (con los mismos filtros de la vista) a Excel. */
export async function GET(request: NextRequest) {
  const { supabase, datos } = await verificarSuperAdmin();
  if (!datos) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const sp = request.nextUrl.searchParams;
  const filtro = {
    desde: sp.get("desde") ?? undefined,
    hasta: sp.get("hasta") ?? undefined,
    accion: sp.get("accion") ?? undefined,
    usuario: sp.get("usuario") ?? undefined,
    lote: sp.get("lote") ?? undefined,
    activacion: sp.get("activacion") ?? undefined,
  };
  const [entradas, planes] = await Promise.all([traerBitacora(datos, filtro, null), traerPlanes(supabase)]);
  const referentes = await referentesDeReferidos(datos, entradas.map((e) => e.referido_id));
  const bytes = await libroExcel(
    "Bitácora",
    ["Fecha y hora (Colombia)", "Usuario", "Acción", "Cambios", "Justificación", "Id registro", "Id lote", "Referente nombre", "Referente correo", "Referente código", "Id referido",
      "IP", "Navegador", "Antes (completo)", "Después (completo)"],
    entradas.map((e) => [
      formatoFechaHoraIso(e.creado_en),
      e.usuario_correo ?? "Sistema",
      tituloAccion(e.accion),
      cambiosBitacora(e, planes).join(" | "),
      e.justificacion ?? "",
      e.activacion_id ?? "",
      e.lote_id ?? "",
      referentes.get(e.referido_id ?? "")?.nombre ?? "",
      referentes.get(e.referido_id ?? "")?.correo ?? "",
      referentes.get(e.referido_id ?? "")?.codigo ?? "",
      e.referido_id ?? "",
      e.ip ?? "",
      e.navegador ?? "",
      e.antes ? JSON.stringify(e.antes).slice(0, 32000) : "",
      e.despues ? JSON.stringify(e.despues).slice(0, 32000) : "",
    ]),
    [18, 28, 26, 60, 50, 38, 38, 26, 30, 14, 38, 16, 30, 40, 40],
  );
  return respuestaExcel(bytes, `bitacora-activaciones-${formatoFechaHoraIso(new Date().toISOString()).slice(0, 10)}`);
}
