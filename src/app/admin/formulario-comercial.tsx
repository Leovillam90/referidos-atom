"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { asignarComercial, cambiarComercial, cambiarNombreComercial, type EstadoAccion, type EstadoEdicion } from "./acciones";

function Mensaje({ estado }: { estado: { ok: boolean; mensaje?: string } }) {
  if (!estado.mensaje) return null;
  return (
    <p role={estado.ok ? "status" : "alert"} className={estado.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
      {estado.mensaje}
    </p>
  );
}

/** Dar el rol comercial a un correo. */
export function FormularioAsignarComercial() {
  const [estado, accion, enviando] = useActionState<EstadoEdicion, FormData>(asignarComercial, { ok: false });
  const e = estado.errores ?? {};
  return (
    <form action={accion} className="grid gap-3 rounded-2xl border border-dashed p-4">
      <div className="grid gap-1.5">
        <Label htmlFor="correo-comercial">Agregar al equipo comercial</Label>
        <Input id="correo-comercial" name="correo" type="email" required maxLength={254} placeholder="asesor@atom.com.co" />
        {e.correo && <p className="text-xs text-destructive">{e.correo}</p>}
      </div>
      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <input type="checkbox" name="ve_todos" value="si" className="mt-0.5 size-4 shrink-0 accent-primary" />
        <span className="text-muted-foreground">
          Que vea TODOS los referidos (si no lo marcas, solo ve los que le asignes)
        </span>
      </label>
      <Mensaje estado={estado} />
      <Button type="submit" disabled={enviando} className="justify-self-start">
        {enviando ? "Guardando…" : "Dar acceso comercial"}
      </Button>
    </form>
  );
}

/**
 * Un botón: «que vea todos», «solo sus asignados», quitar o devolver el
 * acceso, o activar/desactivar sus correos.
 */
export function AccionComercial({
  usuario,
  accion,
  texto,
  confirmar,
}: {
  usuario: string;
  accion:
    | "quitar"
    | "reactivar"
    | "ver_todos"
    | "solo_asignados"
    | "resumen_si"
    | "resumen_no"
    | "recordatorio_si"
    | "recordatorio_no";
  texto: string;
  confirmar?: string;
}) {
  const [estado, enviar, enviando] = useActionState<EstadoAccion, FormData>(cambiarComercial, { ok: false });
  return (
    <form
      action={enviar}
      onSubmit={(ev) => {
        if (confirmar && !window.confirm(confirmar)) ev.preventDefault();
      }}
      className="grid gap-1"
    >
      <input type="hidden" name="usuario" value={usuario} />
      <input type="hidden" name="accion" value={accion} />
      <Button type="submit" size="sm" variant={accion === "quitar" ? "outline" : "ghost"} disabled={enviando}>
        {enviando ? "…" : texto}
      </Button>
      {!estado.ok && <Mensaje estado={estado} />}
    </form>
  );
}

/** Nombre visible del comercial (ej. «Consultor ATOM»). Vacío = se muestra su correo. */
export function FormularioNombreComercial({ usuario, actual }: { usuario: string; actual: string | null }) {
  const [estado, enviar, enviando] = useActionState<EstadoAccion, FormData>(cambiarNombreComercial, { ok: false });
  const id = `nombre-visible-${usuario}`;
  return (
    <form action={enviar} className="grid gap-1.5">
      <input type="hidden" name="usuario" value={usuario} />
      <Label htmlFor={id} className="text-xs font-bold">
        Nombre visible (embudo, fichas, historial y encabezado)
      </Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          name="nombre_visible"
          defaultValue={actual ?? ""}
          maxLength={60}
          placeholder="Ej. Consultor ATOM (vacío = su correo)"
          className="h-9 max-w-xs"
        />
        <Button type="submit" size="sm" variant="ghost" disabled={enviando}>
          {enviando ? "…" : "Guardar nombre"}
        </Button>
      </div>
      <Mensaje estado={estado} />
    </form>
  );
}
