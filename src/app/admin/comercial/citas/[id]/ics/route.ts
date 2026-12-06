import { NextResponse, type NextRequest } from "next/server";
import { verificarAccesoComercial } from "@/lib/comercial/acceso";
import { traerCita } from "@/lib/comercial/datos";
import { eventoIcs } from "@/lib/comercial/ics";

/**
 * Descarga una cita como evento de calendario (.ics). Super_admin, o el
 * comercial si el referido le corresponde (lo decide la base: comercial_cita_ics).
 */
export async function GET(_request: NextRequest, { params }: RouteContext<"/admin/comercial/citas/[id]/ics">) {
  const { supabase, rol } = await verificarAccesoComercial();
  if (!rol) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  const cita = await traerCita(supabase, id);
  if (!cita) return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  const quien = cita.referido_nombre ?? "referido";
  const tipo = cita.tipo === "capacitacion" ? "Capacitación ATOM" : "Presentación ATOM";
  const ics = eventoIcs({
    uid: cita.id,
    inicio: cita.inicio,
    duracionMin: cita.duracion_min,
    titulo: `${tipo} · ${quien}`,
    descripcion: cita.notas,
    enlace: cita.enlace,
  });
  return new NextResponse(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="cita-${cita.tipo}-${cita.id.slice(0, 8)}.ics"`,
      "Cache-Control": "no-store",
    },
  });
}
