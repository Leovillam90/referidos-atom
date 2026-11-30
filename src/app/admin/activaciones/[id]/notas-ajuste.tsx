"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { formatoFechaHoraIso } from "@/lib/formato";
import type { NotaAjuste } from "@/lib/activaciones/servidor";
import { resolverNotaAjuste } from "../acciones";

/** Notas de ajuste (bonos ya pagados) con el botón para marcarlas como resueltas. */
export function NotasAjuste({ notas }: { notas: NotaAjuste[] }) {
  return (
    <ul className="grid gap-2 text-sm">
      {notas.map((n) => (
        <Nota key={n.id} nota={n} />
      ))}
    </ul>
  );
}

function Nota({ nota }: { nota: NotaAjuste }) {
  const [resolucion, setResolucion] = useState("");
  const [mensaje, setMensaje] = useState<{ ok: boolean; texto: string } | null>(null);
  const [trabajando, iniciar] = useTransition();
  return (
    <li className="grid gap-2 rounded-2xl border bg-dark-gunmetal/40 p-3">
      <p>{nota.nota}</p>
      <p className="text-xs text-muted-foreground">Creada el {formatoFechaHoraIso(nota.creado_en)}</p>
      {nota.resuelta_en ? (
        <p className="text-xs text-sea-green">
          Resuelta el {formatoFechaHoraIso(nota.resuelta_en)}: {nota.resolucion}
        </p>
      ) : (
        <div className="grid gap-2">
          <label htmlFor={`res-${nota.id}`} className="text-xs font-medium">
            Qué se decidió (mínimo 15 caracteres)
          </label>
          <textarea
            id={`res-${nota.id}`}
            rows={2}
            maxLength={1000}
            value={resolucion}
            onChange={(e) => setResolucion(e.target.value)}
            placeholder="Ej. Se descontó del pago del 15 de diciembre"
            className="w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 py-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="justify-self-start"
            disabled={trabajando || resolucion.trim().length < 15}
            onClick={() => iniciar(async () => {
              const r = await resolverNotaAjuste(nota.id, resolucion);
              setMensaje({ ok: r.ok, texto: r.mensaje });
            })}
          >
            Marcar como resuelta
          </Button>
          {mensaje && <p role={mensaje.ok ? "status" : "alert"} className={mensaje.ok ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>{mensaje.texto}</p>}
        </div>
      )}
    </li>
  );
}
