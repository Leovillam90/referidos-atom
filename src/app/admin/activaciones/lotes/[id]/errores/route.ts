import { NextResponse, type NextRequest } from "next/server";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { libroExcel, respuestaExcel } from "@/lib/activaciones/excel";
import { COLUMNAS } from "@/lib/activaciones/filas";
import { traerFilasLote, traerLote } from "@/lib/activaciones/servidor";

/** Reporte de errores de un lote en Excel: cada fila con error, su motivo y los datos como venían. */
export async function GET(_request: NextRequest, { params }: RouteContext<"/admin/activaciones/lotes/[id]/errores">) {
  const { datos } = await verificarSuperAdmin();
  if (!datos) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  const lote = await traerLote(datos, id);
  if (!lote) return NextResponse.json({ error: "No encontrado" }, { status: 404 });

  const filas = await traerFilasLote(datos, id, ["error", "duplicada", "fallida"]);
  const bytes = await libroExcel(
    "Errores",
    ["Archivo", "Fila", "Estado", "Motivo", ...COLUMNAS.map((c) => c.titulo)],
    filas.map((f) => [
      f.archivo ?? lote.archivo_nombre,
      f.fila,
      f.estado === "duplicada" ? "Duplicada" : f.estado === "fallida" ? "Falló al guardar" : "Con error",
      f.errores.join(" | "),
      ...COLUMNAS.map((c) => f.original?.[c.campo] ?? ""),
    ]),
    [24, 8, 16, 70, 24, 30, 16, 16, 14, 18, 8, 12, 24],
  );
  return respuestaExcel(bytes, `errores-${lote.archivo_nombre.replace(/\.[a-z]+$/i, "")}`);
}
