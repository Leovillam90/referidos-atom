"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatoPesos } from "@/lib/formato";
import { tituloEstado } from "@/lib/estados";
import { fechaEnPalabras } from "@/lib/activaciones/fechas";
import { guardarEdicion, previsualizarEdicion, type CambiosEdicion, type ReferidoResumen } from "../acciones";

const selectClase =
  "h-11 w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 text-base md:text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

type Props = {
  id: string;
  tipo: "cliente_previo" | "activacion_nueva";
  planes: { id: string; nombre: string; bono: number }[];
  valores: { plan_id: string; fecha: string; hora: string; estado: string; referido: string };
  candidatos: { id: string; titulo: string }[];
  referidoActual: { id: string; titulo: string } | null;
};

const linea = (r: ReferidoResumen) => `${r.nombre ?? "Referido"}: ${tituloEstado(r.estado_bono)} · ${formatoPesos(r.bono)}`;

export function FormularioEdicionActivacion({ id, tipo, planes, valores, candidatos, referidoActual }: Props) {
  const [v, setV] = useState(valores);
  const [justificacion, setJustificacion] = useState("");
  const [vista, setVista] = useState<{ clave: string; antes: ReferidoResumen[]; despues: ReferidoResumen[] } | null>(null);
  const [mensaje, setMensaje] = useState<{ ok: boolean; texto: string } | null>(null);
  const [trabajando, iniciar] = useTransition();

  // Solo se envía lo que cambió
  const cambios: CambiosEdicion = {};
  if (v.plan_id !== valores.plan_id) cambios.plan_id = v.plan_id;
  if (v.fecha !== valores.fecha) cambios.fecha = v.fecha;
  if (v.hora !== valores.hora) cambios.hora = v.hora;
  if (v.estado !== valores.estado) cambios.estado = v.estado;
  if (v.referido !== valores.referido) cambios.referido = v.referido;
  const clave = JSON.stringify(cambios);
  const hayCambios = clave !== "{}";
  const vistaVigente = vista?.clave === clave ? vista : null;

  const opcionesReferido = [
    ...(referidoActual && !candidatos.some((c) => c.id === referidoActual.id) ? [referidoActual] : []),
    ...candidatos,
  ];

  function cambiar(campo: keyof typeof v, valor: string) {
    setV((x) => ({ ...x, [campo]: valor }));
    setMensaje(null);
  }

  const verCambio = () =>
    iniciar(async () => {
      setMensaje(null);
      const r = await previsualizarEdicion(id, cambios);
      if (!r.ok) return setMensaje({ ok: false, texto: r.mensaje });
      setVista({ clave, antes: r.antes ?? [], despues: r.despues ?? [] });
    });

  const guardar = () =>
    iniciar(async () => {
      if (v.estado === "anulado" && !window.confirm("¿Anular este registro? Lo que cambió en los referidos volverá a como estaba.")) return;
      const r = await guardarEdicion(id, cambios, justificacion);
      setMensaje({ ok: r.ok, texto: r.ok ? (r.mensaje ?? "Guardado.") : r.mensaje });
      if (r.ok) {
        setJustificacion("");
        setVista(null);
      }
    });

  return (
    <div className="grid gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="plan_id">Plan</Label>
          <select id="plan_id" value={v.plan_id} onChange={(e) => cambiar("plan_id", e.target.value)} className={selectClase}>
            {planes.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nombre} · bono {formatoPesos(p.bono)}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="estado">Estado del cliente</Label>
          <select id="estado" value={v.estado} onChange={(e) => cambiar("estado", e.target.value)} className={selectClase}>
            <option value="activo">Activo</option>
            <option value="inactivo">Inactivo</option>
            <option value="cancelado">Cancelado</option>
            <option value="reembolsado">Reembolsado</option>
            <option value="anulado">Anulado (error de carga)</option>
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="fecha">Fecha de activación{tipo === "cliente_previo" ? " (opcional)" : ""}</Label>
          <Input id="fecha" type="date" value={v.fecha} onChange={(e) => cambiar("fecha", e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="hora">Hora (opcional, hora Colombia)</Label>
          <Input id="hora" type="time" value={v.hora} onChange={(e) => cambiar("hora", e.target.value)} />
        </div>
        {v.fecha && <p className="text-xs text-muted-foreground sm:col-span-2">Se entiende como: {fechaEnPalabras(v.fecha, v.hora || null)}.</p>}
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor="referido">Referente (por el registro de referido vinculado)</Label>
          <select id="referido" value={v.referido} onChange={(e) => cambiar("referido", e.target.value)} className={selectClase}>
            <option value="auto">Buscarlo automáticamente (correo, celular o cuenta Dropi)</option>
            <option value="ninguno">Sin referente: el cliente no llegó por el link de nadie</option>
            {opcionesReferido.map((c) => (
              <option key={c.id} value={c.id}>
                Este: {c.titulo}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="justificacion">Justificación (obligatoria, mínimo 15 caracteres)</Label>
        <textarea
          id="justificacion"
          rows={2}
          maxLength={2000}
          value={justificacion}
          onChange={(e) => setJustificacion(e.target.value)}
          placeholder="Ej. El cliente pagó el 5 de noviembre según el soporte de Dropi"
          className="w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 py-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
        />
      </div>

      {vistaVigente && (
        <div role="status" className="grid gap-2 rounded-3xl border bg-dark-gunmetal/40 p-4 text-sm">
          <p className="font-bold">Cómo cambia el bono (todavía no se ha guardado)</p>
          {vistaVigente.antes.length === 0 && vistaVigente.despues.length === 0 ? (
            <p>Sin referente (no hay un referido vinculado): no cambia ningún bono.</p>
          ) : (
            <div className="grid gap-1 sm:grid-cols-2">
              <div>
                <p className="text-xs text-muted-foreground">Antes</p>
                {vistaVigente.antes.length ? vistaVigente.antes.map((r) => <p key={`a${r.id}`}>{linea(r)}</p>) : <p>Sin referente</p>}
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Después</p>
                {vistaVigente.despues.length ? vistaVigente.despues.map((r) => <p key={`d${r.id}`}>{linea(r)}</p>) : <p>Sin referente</p>}
              </div>
            </div>
          )}
        </div>
      )}

      {mensaje && (
        <p role={mensaje.ok ? "status" : "alert"} className={mensaje.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {mensaje.texto}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={verCambio} disabled={trabajando || !hayCambios}>
          Ver cómo cambia el bono
        </Button>
        <Button
          type="button"
          variant={v.estado === "anulado" ? "destructive" : "default"}
          onClick={guardar}
          disabled={trabajando || !vistaVigente || justificacion.trim().length < 15}
        >
          {trabajando ? "Guardando…" : v.estado === "anulado" ? "Anular" : "Guardar cambios"}
        </Button>
      </div>
    </div>
  );
}
