"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { agregarDominioTemporal, quitarDominioTemporal, type EstadoEdicion } from "../acciones";

const inicial: EstadoEdicion = { ok: false };

export type DominioTemporal = { dominio: string; nota: string | null; created_at: string };

/** Lista de dominios de correos temporales: agregar y quitar (solo super_admin). */
export function DominiosTemporales({ lista }: { lista: DominioTemporal[] }) {
  const [estado, accion, guardando] = useActionState(agregarDominioTemporal, inicial);
  const e = estado.errores ?? {};

  return (
    <div className="grid gap-5">
      <form action={accion} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="temporal-dominio">Dominio</Label>
          <Input
            id="temporal-dominio"
            name="dominio"
            placeholder="ej. yopmail.com"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={e.dominio ? true : undefined}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="temporal-nota">Nota (opcional)</Label>
          <Input id="temporal-nota" name="nota" maxLength={200} placeholder="Ej. visto en cargas falsas" />
        </div>
        <Button type="submit" disabled={guardando}>
          {guardando ? "Guardando…" : "Agregar"}
        </Button>
      </form>
      {(e.dominio || estado.mensaje) && (
        <p role={estado.ok ? "status" : "alert"} className={estado.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {e.dominio ?? estado.mensaje}
        </p>
      )}

      {lista.length === 0 ? (
        <p className="text-sm text-muted-foreground">No hay dominios en la lista.</p>
      ) : (
        <details className="grid gap-2">
          <summary className="cursor-pointer text-sm font-medium">Ver los {lista.length} dominios de la lista</summary>
          <ul className="mt-2 grid gap-2 sm:grid-cols-2">
            {lista.map((d) => (
              <li
                key={d.dominio}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border bg-dark-gunmetal/40 px-3.5 py-2 text-sm"
              >
                <span>
                  <span className="font-bold">{d.dominio}</span>
                  {d.nota && d.nota !== "Valor inicial" && <span className="text-muted-foreground"> · {d.nota}</span>}
                </span>
                <form action={quitarDominioTemporal}>
                  <input type="hidden" name="dominio" value={d.dominio} />
                  <Button type="submit" variant="ghost" size="sm">
                    Quitar
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
