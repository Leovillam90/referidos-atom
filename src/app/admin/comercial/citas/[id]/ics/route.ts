import { NextResponse, type NextRequest } from "next/server";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { traerCita } from "@/lib/comercial/datos";
import { eventoIcs } from "@/lib/comercial/ics";

/** Descarga una cita como evento de calendario (.ics). Solo super_admin. */
export async function GET(_request: NextRequest, { params }: RouteContext<"/admin/comercial/citas/[id]/ics">) {
  const { datos } = await verificarSuperAdmin();
  if (!datos) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  const cita = await traerCita(datos, id);
  if (!cita) return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  const quien = cita.referido?.nombre ?? "referido";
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
