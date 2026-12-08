"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { aprobarCarga, confirmarCarga, descartarCarga, procesarCarga, revertirCarga, simularCarga } from "../../acciones";

type Props = {
  loteId: string;
  estado: string;
  esQuienSubio: boolean;
  requiereAprobacion: boolean;
  validas: number;
  conError: number;
  pendientesVista: boolean;
};

/** Botones del lote según su estado. Guardar y la vista previa van por partes, con progreso. */
export function AccionesLote({ loteId, estado, esQuienSubio, requiereAprobacion, validas, conError, pendientesVista }: Props) {
  const router = useRouter();
  const [mensaje, setMensaje] = useState<{ ok: boolean; texto: string } | null>(null);
  const [progreso, setProgreso] = useState<string | null>(null);
  const [justificacion, setJustificacion] = useState("");
  const [trabajando, iniciar] = useTransition();

  const terminar = (r: { ok: boolean; mensaje?: string }) => {
    setProgreso(null);
    setMensaje({ ok: r.ok, texto: r.mensaje ?? (r.ok ? "Listo." : "No se pudo.") });
    router.refresh();
  };

  async function guardarPorPartes() {
    for (let i = 0; i < 200; i++) {
      const r = await procesarCarga(loteId);
      if (!r.ok) return terminar(r);
      setProgreso(`Guardando por partes… ${r.guardadas} guardadas${r.fallidas ? `, ${r.fallidas} fallidas` : ""}, faltan ${r.pendientes}`);
      if (r.pendientes === 0) {
        return terminar({
          ok: r.estado !== "fallido",
          mensaje:
            r.estado === "completo"
              ? `Lote completo: ${r.guardadas} filas guardadas.`
              : r.estado === "parcial"
                ? `Lote parcial: ${r.guardadas} guardadas y ${r.fallidas} fallaron (mira el detalle por fila).`
                : "El lote falló: no se guardó ninguna fila.",
        });
      }
    }
  }

  const confirmar = () =>
    iniciar(async () => {
      setMensaje(null);
      const r = await confirmarCarga(loteId);
      if (!r.ok) return terminar(r);
      await guardarPorPartes();
    });

  const continuarGuardado = () => iniciar(guardarPorPartes);

  const continuarVista = () =>
    iniciar(async () => {
      for (let i = 0; i < 100; i++) {
        const r = await simularCarga(loteId);
        if (!r.ok) return terminar(r);
        setProgreso(`Aplicando las reglas (vista previa)… faltan ${r.pendientes} filas`);
        if (r.pendientes === 0) return terminar({ ok: true, mensaje: "Vista previa lista." });
      }
    });

  const aprobar = () => iniciar(async () => terminar(await aprobarCarga(loteId)));
  const descartar = () => {
    if (!window.confirm("¿Descartar este lote? No se guardará nada de él.")) return;
    iniciar(async () => terminar(await descartarCarga(loteId)));
  };
  const revertir = () => {
    if (!window.confirm("¿Revertir TODO el lote? Cada registro quedará anulado y los registros de referido vinculados volverán a como estaban.")) return;
    iniciar(async () => terminar(await revertirCarga(loteId, justificacion)));
  };

  // TODO O NADA: con una sola fila con error no se confirma (la base también lo impide)
  const puedeConfirmar = (estado === "validado" || estado === "aprobado") && validas > 0 && conError === 0;
  const puedeDescartar = ["validando", "rechazado", "validado", "pendiente_aprobacion", "aprobado", "con_errores"].includes(estado);

  return (
    <div className="grid gap-4">
      {pendientesVista && (
        <div className="grid gap-2">
          <p className="text-sm">La vista previa no terminó (¿se cerró la página?). Continúala para ver el resumen.</p>
          <Button type="button" onClick={continuarVista} disabled={trabajando} className="justify-self-start">
            Continuar la vista previa
          </Button>
        </div>
      )}

      {estado === "pendiente_aprobacion" &&
        (esQuienSubio ? (
          <p className="text-sm text-muted-foreground">
            Tú subiste este lote: la segunda aprobación la debe dar <strong>otro</strong> super_admin. Pídele que entre a
            esta página.
          </p>
        ) : (
          <Button type="button" onClick={aprobar} disabled={trabajando} className="justify-self-start">
            Aprobar (segunda aprobación)
          </Button>
        ))}

      {estado === "con_errores" && (
        <p className="text-sm">
          <strong>No se puede confirmar:</strong> {conError === 1 ? "una fila tiene" : `${conError} filas tienen`} error. Corrige
          el archivo y súbelo de nuevo; este lote puedes descartarlo.
        </p>
      )}

      {puedeConfirmar && (
        <div className="grid gap-2">
          <p className="text-sm">
            Se guardarán <strong>{validas}</strong> filas válidas{requiereAprobacion ? " (ya aprobado por un segundo super_admin)" : ""}.
            Las duplicadas (ya cargadas) no se repiten. Los correos al referente solo salen cuando un bono pase a «por
            pagar», nunca al cargar.
          </p>
          <Button type="button" onClick={confirmar} disabled={trabajando} className="justify-self-start">
            Confirmar y guardar
          </Button>
        </div>
      )}

      {estado === "procesando" && (
        <div className="grid gap-2">
          <p className="text-sm">El guardado quedó a medias (¿se cerró la página?). Puedes continuarlo: no se duplica nada.</p>
          <Button type="button" onClick={continuarGuardado} disabled={trabajando} className="justify-self-start">
            Continuar el guardado
          </Button>
        </div>
      )}

      {(estado === "completo" || estado === "parcial") && (
        <div className="grid gap-2 rounded-2xl border bg-dark-gunmetal/40 p-4">
          <p className="text-sm font-medium">Revertir el lote completo</p>
          <p className="text-xs text-muted-foreground">
            Anula todos los registros que creó este lote y deja los registros de referido vinculados como estaban. No se puede si algún bono que
            generó ya se pagó.
          </p>
          <Label htmlFor="justificacion">Justificación (obligatoria, mínimo 15 caracteres)</Label>
          <textarea
            id="justificacion"
            rows={2}
            maxLength={1000}
            value={justificacion}
            onChange={(e) => setJustificacion(e.target.value)}
            className="w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 py-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
          />
          <Button type="button" variant="destructive" onClick={revertir} disabled={trabajando || justificacion.trim().length < 15} className="justify-self-start">
            Revertir lote
          </Button>
        </div>
      )}

      {puedeDescartar && (
        <Button type="button" variant="ghost" onClick={descartar} disabled={trabajando} className="justify-self-start">
          Descartar este lote
        </Button>
      )}

      {progreso && (
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {progreso}
        </p>
      )}
      {mensaje && (
        <p role={mensaje.ok ? "status" : "alert"} className={mensaje.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {mensaje.texto}
        </p>
      )}
    </div>
  );
}
