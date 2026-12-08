"use client";

import { useActionState, useState } from "react";
import type { MiembroEquipo } from "@/lib/comercial/datos";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cambiarResponsable, descartarPagoInformado, type EstadoComercial } from "./acciones";
import { selectClase, textareaClase } from "./componentes";

const inicial: EstadoComercial = { ok: false };

function Mensaje({ estado }: { estado: EstadoComercial }) {
  if (!estado.mensaje) return null;
  return (
    <p role={estado.ok ? "status" : "alert"} className={estado.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
      {estado.mensaje}
    </p>
  );
}

function ErrorCampo({ texto }: { texto?: string }) {
  return texto ? <p className="text-xs text-destructive">{texto}</p> : null;
}

type Miembro = MiembroEquipo;

/** Super_admin: cambiar el responsable (o dejarlo sin asignar), con motivo. Queda en el historial. */
export function FormularioResponsable({ id, actual, equipo }: { id: string; actual: string | null; equipo: Miembro[] }) {
  const [estado, accion, enviando] = useActionState(cambiarResponsable, inicial);
  const e = estado.errores ?? {};
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-1.5">
        <Label htmlFor="responsable">Responsable</Label>
        <select id="responsable" name="responsable" defaultValue={actual ?? ""} className={selectClase}>
          <option value="">Sin asignar</option>
          {equipo.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {m.nombre_visible ? `${m.nombre_visible} · ${m.correo}` : m.correo}
              {m.rol === "comercial" ? " (comercial)" : ""}
            </option>
          ))}
        </select>
        <ErrorCampo texto={e.responsable} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="motivo-resp">Motivo del cambio (obligatorio)</Label>
        <textarea id="motivo-resp" name="motivo" rows={2} required minLength={5} maxLength={500} className={textareaClase}
          placeholder="Ej. Reparto de carga: el consultor está de vacaciones." />
        <ErrorCampo texto={e.motivo} />
      </div>
      <Mensaje estado={estado} />
      <Button type="submit" disabled={enviando} className="justify-self-start">
        {enviando ? "Guardando…" : "Cambiar responsable"}
      </Button>
    </form>
  );
}

/** Super_admin: descartar un pago informado (motivo obligatorio). */
export function FormularioDescartarPago({ pago }: { pago: string }) {
  const [abierto, setAbierto] = useState(false);
  const [estado, accion, enviando] = useActionState(descartarPagoInformado, inicial);
  if (!abierto) {
    return (
      <Button type="button" variant="ghost" size="sm" onClick={() => setAbierto(true)} className="justify-self-start">
        Descartar el aviso
      </Button>
    );
  }
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="pago" value={pago} />
      <div className="grid gap-1.5">
        <Label htmlFor="motivo-descarte">Motivo (obligatorio)</Label>
        <textarea
          id="motivo-descarte"
          name="motivo"
          rows={2}
          required
          minLength={5}
          maxLength={500}
          className={textareaClase}
          placeholder="Ej. El pago no aparece en la cuenta de ATOM."
        />
        <ErrorCampo texto={estado.errores?.motivo} />
      </div>
      <Mensaje estado={estado} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="outline" disabled={enviando}>
          {enviando ? "Descartando…" : "Descartar"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setAbierto(false)}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
