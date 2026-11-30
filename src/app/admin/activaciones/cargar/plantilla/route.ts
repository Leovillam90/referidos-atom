import { NextResponse } from "next/server";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { plantillaExcel, respuestaExcel } from "@/lib/activaciones/excel";
import { traerPlanesCarga } from "@/lib/activaciones/servidor";

/** Plantilla de Excel para la carga masiva (columnas, ejemplo e instrucciones). */
export async function GET() {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const bytes = await plantillaExcel(await traerPlanesCarga(supabase));
  return respuestaExcel(bytes, "plantilla-activaciones-atom");
}
