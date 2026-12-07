import type { SupabaseClient } from "@supabase/supabase-js";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatoFechaHoraIso, formatoPesos } from "@/lib/formato";
import { modoPruebaResumen } from "@/lib/resumen-admin";
import { cambiarResumenAdmin } from "./acciones";
import { BotonResumenPrueba } from "./boton-resumen-prueba";

type UltimoResumen = {
  fecha: string;
  estado: "enviando" | "enviado" | "sin_pendientes" | "error";
  prueba: boolean;
  destinatarios: string[];
  cifras: { bonos?: number; total?: number } | null;
  error: string | null;
  created_at: string;
};

const ESTADOS: Record<UltimoResumen["estado"], string> = {
  enviando: "enviándose",
  enviado: "enviado",
  sin_pendientes: "no se envió (no había pagos ni alertas)",
  error: "FALLÓ",
};

/**
 * Correo diario de pagos pendientes (9:00 a. m.): cada super_admin lo
 * activa o desactiva para sí mismo, y ve el último envío del día.
 */
export async function ResumenDiario({ supabase, usuarioId }: { supabase: SupabaseClient; usuarioId: string }) {
  const [{ data: yo }, { data: ultimo }] = await Promise.all([
    supabase.from("super_admins").select("recibe_resumen").eq("user_id", usuarioId).maybeSingle<{ recibe_resumen: boolean }>(),
    supabase
      .from("resumenes_admin")
      .select("fecha, estado, prueba, destinatarios, cifras, error, created_at")
      .eq("prueba", false)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<UltimoResumen>(),
  ]);
  const activo = yo?.recibe_resumen ?? true;

  return (
    <section
      aria-label="Correo diario de pagos pendientes"
      className="grid gap-3 rounded-3xl border border-border bg-dark-gunmetal/40 p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          <Mail className="mr-1.5 inline size-4 align-[-2px]" aria-hidden />
          <span className="font-bold">Correo diario de pagos pendientes (9:00 a. m.): </span>
          {activo ? "lo recibes." : "lo tienes desactivado."}
          <span className="block text-muted-foreground">
            Llega solo si hay bonos por pagar, alertas, movimiento en activaciones, pagos informados, plazos comerciales vencidos o referidos sin asignar. No incluye correos ni celulares de los referidos.
          </span>
        </p>
        <form action={cambiarResumenAdmin}>
          <input type="hidden" name="activo" value={activo ? "no" : "si"} />
          <Button type="submit" variant="outline" size="sm">
            {activo ? "Desactivar para mí" : "Activar para mí"}
          </Button>
        </form>
      </div>

      {ultimo && (
        <p className={ultimo.estado === "error" ? "text-destructive" : "text-muted-foreground"}>
          Último: {formatoFechaHoraIso(ultimo.created_at)} — {ESTADOS[ultimo.estado]}
          {ultimo.estado === "enviado" && ultimo.cifras && (
            <>
              {" "}
              a {ultimo.destinatarios.length === 1 ? "1 super_admin" : `${ultimo.destinatarios.length} super_admins`} (
              {ultimo.cifras.bonos ?? 0} bonos · {formatoPesos(ultimo.cifras.total ?? 0)})
            </>
          )}
          {ultimo.error && <span className="block">{ultimo.error}</span>}
        </p>
      )}

      {modoPruebaResumen() && (
        <div className="grid gap-1 border-t pt-3">
          <p className="text-muted-foreground">
            Modo prueba activo (RESUMEN_ADMIN_MODO_PRUEBA): puedes enviarte el resumen de hoy aunque no haya pendientes.
            No cuenta como el envío del día.
          </p>
          <BotonResumenPrueba />
        </div>
      )}
    </section>
  );
}
