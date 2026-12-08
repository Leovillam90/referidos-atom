import { NextResponse, type NextRequest } from "next/server";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { nombrePlan, tituloEstado } from "@/lib/estados";
import { formatoFechaHoraIso } from "@/lib/formato";
import { traerPlanes } from "@/lib/planes";
import { libroExcel, respuestaExcel } from "@/lib/activaciones/excel";
import { traerTodasActivaciones } from "@/lib/activaciones/servidor";
import { ESTADOS_ACTIVACION, TIPOS_ACTIVACION, tituloResultado } from "@/lib/activaciones/textos";
import { filtroDesdeParametros } from "../filtro";

/**
 * Exporta las activaciones (con los mismos filtros de la lista) a Excel.
 * Cada fila es un CLIENTE; las columnas «Referente …» dicen por el link de
 * quién llegó (vacías = sin referente) y «Estado del bono», cómo va su bono hoy.
 */
export async function GET(request: NextRequest) {
  const { supabase, datos } = await verificarSuperAdmin();
  if (!datos) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const sp = request.nextUrl.searchParams;
  const filtro = { ...filtroDesdeParametros((k) => sp.get(k)), pagina: undefined };
  const [activaciones, planes] = await Promise.all([traerTodasActivaciones(datos, filtro), traerPlanes(supabase)]);

  const bytes = await libroExcel(
    "Activaciones",
    ["Cliente", "Correo del cliente", "Celular", "Tipo", "Plan", "Fecha de activación", "Hora", "Estado del cliente",
      "Resultado", "Estado al cargar", "Referente nombre", "Referente correo", "Referente código", "Estado del bono", "Bono",
      "Referido vinculado", "Id referido", "Registrado el (Colombia)", "Id registro"],
    activaciones.map((a) => [
      a.nombre,
      a.buyer_email,
      a.celular ?? "",
      TIPOS_ACTIVACION[a.tipo],
      nombrePlan(planes, a.plan_id) ?? a.plan_id,
      a.fecha_activacion ?? "",
      a.hora_activacion?.slice(0, 5) ?? "",
      ESTADOS_ACTIVACION[a.estado],
      tituloResultado(a.resultado_actual),
      tituloResultado(a.resultado),
      a.referido?.referente?.nombre ?? "",
      a.referido?.referente?.correo ?? "",
      a.referido?.referente?.codigo ?? "",
      a.referido ? tituloEstado(a.referido.estado_bono) : "",
      a.referido && a.referido.bono !== null ? Number(a.referido.bono) : null,
      a.referido ? (a.referido.nombre ?? a.referido.correo) : "",
      a.referido?.id ?? "",
      formatoFechaHoraIso(a.creado_en),
      a.id,
    ]),
    [26, 30, 16, 16, 14, 14, 8, 14, 18, 18, 26, 30, 14, 16, 12, 26, 38, 20, 38],
  );
  return respuestaExcel(bytes, `activaciones-${formatoFechaHoraIso(new Date().toISOString()).slice(0, 10)}`);
}
