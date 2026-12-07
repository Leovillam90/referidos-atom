import { NextResponse, type NextRequest } from "next/server";
import { claveAutorizada } from "@/lib/clave-servidor";
import { registrarError } from "@/lib/registro";
import { enviarRecordatoriosCitas } from "@/lib/resumen-comercial";

/** Tiempo máximo de la función en Vercel (segundos). */
export const maxDuration = 60;

/**
 * Recordatorio 1 hora antes de cada cita, para los comerciales que lo
 * tienen activado (/admin → Equipo comercial). Hay que llamarlo cada 15
 * minutos con "Authorization: Bearer CRON_SECRET". El plan Hobby de Vercel
 * solo permite cron diarios: el README explica cómo programarlo con
 * Supabase (pg_cron). Cada cita se recuerda una sola vez (otra vez si se
 * cambia la hora).
 */
export async function GET(request: NextRequest) {
  if (!claveAutorizada(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  try {
    const r = await enviarRecordatoriosCitas();
    if (r.errores.length) {
      await registrarError("recordatorio de citas", `Falló el envío a ${r.errores.length}: ${r.errores.join(" · ")}`, { guardar: true });
      return NextResponse.json({ ok: false, enviados: r.enviados, errores: r.errores.length }, { status: 500 });
    }
    if (r.enviados) console.log("[recordatorios citas]", JSON.stringify({ enviados: r.enviados }));
    return NextResponse.json({ ok: true, enviados: r.enviados, yaEnviados: r.yaEnviados });
  } catch (e) {
    await registrarError("recordatorio de citas", e, { guardar: true });
    return NextResponse.json({ ok: false, error: "Los recordatorios fallaron. El detalle está en /admin." }, { status: 500 });
  }
}
