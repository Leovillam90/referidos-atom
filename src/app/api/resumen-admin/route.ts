import { NextResponse, type NextRequest } from "next/server";
import { claveAutorizada } from "@/lib/clave-servidor";
import { registrarError } from "@/lib/registro";
import { enviarResumenDiario } from "@/lib/resumen-admin";

/** Tiempo máximo de la función en Vercel (segundos). */
export const maxDuration = 60;

/**
 * Correo diario de pagos pendientes para los super_admin (lo llama Vercel
 * Cron a las 9:00 a. m. hora Colombia, ver vercel.json). Vercel envía
 * "Authorization: Bearer CRON_SECRET"; sin esa clave nadie más puede
 * ejecutarlo. Si ya se envió hoy, no lo repite.
 */
export async function GET(request: NextRequest) {
  if (!claveAutorizada(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  try {
    const r = await enviarResumenDiario();
    if (r.estado === "error") {
      await registrarError("resumen diario", r.mensaje, { guardar: true });
      return NextResponse.json({ ok: false, error: "El resumen falló. El detalle está en /admin." }, { status: 500 });
    }
    console.log("[cron resumen]", r.estado === "enviado" ? JSON.stringify(r.cifras) : r.estado);
    return NextResponse.json({ ok: true, estado: r.estado });
  } catch (e) {
    await registrarError("resumen diario", e, { guardar: true });
    return NextResponse.json({ ok: false, error: "El resumen falló. El detalle está en /admin." }, { status: 500 });
  }
}
