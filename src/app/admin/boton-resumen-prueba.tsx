"use client";

import { useActionState } from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { probarResumenAdmin, type EstadoAccion } from "./acciones";

const inicial: EstadoAccion = { ok: false };

/** Solo con RESUMEN_ADMIN_MODO_PRUEBA=true: envía el resumen de hoy a quien lo pide. */
export function BotonResumenPrueba() {
  const [estado, accion, enviando] = useActionState(probarResumenAdmin, inicial);
  return (
    <form action={accion} className="grid gap-2">
      <Button type="submit" variant="outline" size="sm" disabled={enviando} className="justify-self-start">
        <Send aria-hidden />
        {enviando ? "Enviando…" : "Enviarme una prueba ahora"}
      </Button>
      {estado.mensaje && (
        <p role={estado.ok ? "status" : "alert"} className={estado.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {estado.mensaje}
        </p>
      )}
    </form>
  );
}
