import { NextResponse, type NextRequest } from "next/server";
import { claveAutorizada } from "@/lib/clave-servidor";
import { registrarError } from "@/lib/registro";
import { revisionDiaria } from "@/lib/revision-diaria";
import { tareasDiariasActivaciones } from "@/lib/activaciones/tareas";

/** Tiempo máximo de la función en Vercel (segundos). Plan Hobby: hasta 60 sin Fluid Compute. */
export const maxDuration = 60;

/**
 * Tareas diarias (las llama Vercel Cron una vez al día, ver vercel.json).
 * Vercel envía "Authorization: Bearer CRON_SECRET"; sin esa clave nadie
 * más puede ejecutarlas.
 *   1. Revisión de los referidos: vencimientos, pendientes sin confirmar
 *      y permanencias cumplidas (src/lib/revision-diaria.ts).
 *   2. Correos de bonos que pasaron a «por pagar» y borrado de los
 *      archivos de carga de activaciones de más de 90 días.
 * El resumen diario para los super_admin es otro cron (/api/resumen-admin).
 */
export async function GET(request: NextRequest) {
  if (!claveAutorizada(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  try {
    const r = await revisionDiaria();
    if (r.estado === "ocupado") {
      return NextResponse.json({ ok: true, omitido: "Ya había una revisión en curso" });
    }
    const tareas = await tareasDiariasActivaciones();
    console.log("[cron tareas diarias]", JSON.stringify(r.resumen), JSON.stringify(tareas));
    return NextResponse.json({ ok: true, resumen: r.resumen, tareas });
  } catch (e) {
    await registrarError("cron tareas diarias", e, { guardar: true });
    return NextResponse.json({ ok: false, error: "La revisión diaria falló. El detalle está en /admin." }, { status: 500 });
  }
}
