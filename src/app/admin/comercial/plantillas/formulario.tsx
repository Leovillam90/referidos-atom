"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { guardarPlantilla, type EstadoComercial } from "../acciones";
import { textareaClase } from "../componentes";

const inicial: EstadoComercial = { ok: false };

export function FormularioPlantilla({ clave, texto }: { clave: string; texto: string }) {
  const [estado, accion, enviando] = useActionState(guardarPlantilla, inicial);
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="clave" value={clave} />
      <textarea
        name="texto"
        aria-label="Texto de la plantilla"
        rows={4}
        required
        minLength={5}
        maxLength={1000}
        defaultValue={texto}
        key={texto}
        className={textareaClase}
      />
      {estado.errores?.texto && <p className="text-xs text-destructive">{estado.errores.texto}</p>}
      {estado.mensaje && (
        <p role={estado.ok ? "status" : "alert"} className={estado.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {estado.mensaje}
        </p>
      )}
      <Button type="submit" disabled={enviando} className="justify-self-start">
        {enviando ? "Guardando…" : "Guardar"}
      </Button>
    </form>
  );
}
