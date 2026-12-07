import { NextResponse, type NextRequest } from "next/server";
import { claveAutorizada } from "@/lib/clave-servidor";
import { registrarError } from "@/lib/registro";
import { enviarResumenDiario } from "@/lib/resumen-admin";
import { enviarResumenesComerciales } from "@/lib/resumen-comercial";

/** Tiempo máximo de la función en Vercel (segundos). */
export const maxDuration = 60;

/**
 * Correos diarios (los llama Vercel Cron a las 9:00 a. m. hora Colombia,
 * ver vercel.json):
 *   1. Pagos pendientes para los super_admin.
 *   2. «Tu gestión de hoy» para cada comercial activo con algo pendiente.
 * Uno no depende del otro: si el primero falla, el segundo sale igual.
 * Vercel envía "Authorization: Bearer CRON_SECRET"; sin esa clave nadie
 * más puede ejecutarlo. Si ya se enviaron hoy, no se repiten.
 */
export async function GET(request: NextRequest) {
  if (!claveAutorizada(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  let ok = true;
  let estado: string | null = null;
  try {
    const r = await enviarResumenDiario();
    estado = r.estado;
    if (r.estado === "error") {
      ok = false;
      await registrarError("resumen diario", r.mensaje, { guardar: true });
    } else {
      console.log("[cron resumen]", r.estado === "enviado" ? JSON.stringify(r.cifras) : r.estado);
    }
  } catch (e) {
    ok = false;
    await registrarError("resumen diario", e, { guardar: true });
  }

  let comerciales: { enviados: number; sinPendientes: number; yaEnviados: number; errores: number } | null = null;
  try {
    const r = await enviarResumenesComerciales();
    comerciales = { enviados: r.enviados, sinPendientes: r.sinPendientes, yaEnviados: r.yaEnviados, errores: r.errores.length };
    console.log("[cron resumen comercial]", JSON.stringify(comerciales));
    if (r.errores.length) {
      ok = false;
      await registrarError("resumen comercial", `Falló el envío a ${r.errores.length}: ${r.errores.join(" · ")}`, { guardar: true });
    }
  } catch (e) {
    ok = false;
    await registrarError("resumen comercial", e, { guardar: true });
  }

  if (!ok) {
    return NextResponse.json({ ok: false, estado, comerciales, error: "Un resumen falló. El detalle está en /admin." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, estado, comerciales });
}
