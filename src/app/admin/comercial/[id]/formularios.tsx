"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ETAPAS,
  MOTIVOS_PERDIDA,
  RESULTADOS_NOTA,
  TIPOS_CITA,
  TIPOS_NOTA,
  etapasDisponibles,
  tituloEtapa,
  type Etapa,
  type EtapaAutomatica,
  type EstadoCita,
} from "@/lib/comercial/etapas";
import {
  agendarCita,
  cambiarCita,
  cambiarEtapa,
  cambiarNoContactar,
  descartarPagoInformado,
  guardarSeguimiento,
  informarPago,
  registrarNota,
  type EstadoComercial,
} from "../acciones";
import { selectClase, textareaClase } from "../componentes";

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

type Miembro = { user_id: string; correo: string; rol: "super_admin" | "comercial" };

// ---------------------------------------------------------------------
// Etapa
// ---------------------------------------------------------------------
export function FormularioEtapa({
  id,
  actual,
  automatica,
}: {
  id: string;
  actual: Etapa;
  automatica: EtapaAutomatica | null;
}) {
  const [estado, accion, enviando] = useActionState(cambiarEtapa, inicial);
  const opciones = etapasDisponibles(actual, automatica);
  const [etapa, setEtapa] = useState<Etapa | "">("");
  const [motivo, setMotivo] = useState("");
  const e = estado.errores ?? {};
  if (automatica === "ya_cliente") {
    return (
      <p className="text-sm text-muted-foreground">
        Ya era cliente de ATOM (lo registraron como cliente previo en Activaciones): está fuera del embudo, su etapa no se
        cambia y el equipo no lo llama. Si el registro de Activaciones se anula, vuelve a la etapa en que estaba.
      </p>
    );
  }

  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-1.5">
        <Label htmlFor="etapa">Pasar a</Label>
        <select
          id="etapa"
          name="etapa"
          required
          value={etapa}
          onChange={(ev) => setEtapa(ev.target.value as Etapa)}
          className={selectClase}
        >
          <option value="" disabled>
            Elige la nueva etapa
          </option>
          {ETAPAS.filter((x) => opciones.includes(x.id)).map((x) => (
            <option key={x.id} value={x.id}>
              {x.titulo} — {x.detalle}
            </option>
          ))}
        </select>
        <ErrorCampo texto={e.etapa} />
        <p className="text-xs text-muted-foreground">
          {automatica
            ? "Tiene su activación registrada: solo puede estar en «Activado» o «Capacitado»."
            : "«Activado» se pone solo cuando se registra su activación en el módulo de Activaciones."}
        </p>
      </div>
      {etapa === "perdido" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="motivo">Motivo (obligatorio)</Label>
            <select id="motivo" name="motivo" required value={motivo} onChange={(ev) => setMotivo(ev.target.value)} className={selectClase}>
              <option value="" disabled>
                Elige el motivo
              </option>
              {MOTIVOS_PERDIDA.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.titulo}
                </option>
              ))}
            </select>
            <ErrorCampo texto={e.motivo} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="detalle">{motivo === "otro" ? "¿Cuál? (obligatorio)" : "Detalle (opcional)"}</Label>
            <Input id="detalle" name="detalle" maxLength={300} required={motivo === "otro"} />
            <ErrorCampo texto={e.detalle} />
          </div>
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="nota-etapa">Nota (opcional)</Label>
        <Input id="nota-etapa" name="nota" maxLength={500} placeholder="Ej. Ya vio la presentación y quiere el plan Experto" />
      </div>
      <Mensaje estado={estado} />
      <Button type="submit" disabled={enviando || !etapa} className="justify-self-start">
        {enviando ? "Guardando…" : etapa ? `Pasar a ${tituloEtapa(etapa)}` : "Cambiar etapa"}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------
// Responsable y próxima acción
// ---------------------------------------------------------------------
export function FormularioSeguimiento({
  id,
  equipo,
  valores,
  puedeAsignar,
}: {
  id: string;
  equipo: Miembro[];
  valores: { responsable: string | null; accion: string | null; accion_en: string };
  /** Solo el super_admin asigna el responsable (la base lo vuelve a verificar) */
  puedeAsignar: boolean;
}) {
  const [estado, accion, enviando] = useActionState(guardarSeguimiento, inicial);
  const e = estado.errores ?? {};
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      {puedeAsignar ? (
        <div className="grid gap-1.5">
          <Label htmlFor="responsable">Responsable</Label>
          <select id="responsable" name="responsable" defaultValue={valores.responsable ?? ""} className={selectClase}>
            <option value="">Sin responsable</option>
            {equipo.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.correo}
                {m.rol === "comercial" ? " (comercial)" : ""}
              </option>
            ))}
          </select>
          <ErrorCampo texto={e.responsable} />
        </div>
      ) : (
        <input type="hidden" name="responsable" value={valores.responsable ?? ""} />
      )}
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <div className="grid gap-1.5">
          <Label htmlFor="accion">Próxima acción</Label>
          <Input id="accion" name="accion" maxLength={300} defaultValue={valores.accion ?? ""} placeholder="Ej. Llamar para confirmar la cita" />
          <ErrorCampo texto={e.accion} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="accion_en">Fecha y hora</Label>
          <Input id="accion_en" name="accion_en" type="datetime-local" defaultValue={valores.accion_en} />
          <ErrorCampo texto={e.accion_en} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Hora de Colombia. Deja la acción vacía para quitarla.</p>
      <Mensaje estado={estado} />
      <Button type="submit" disabled={enviando} className="justify-self-start">
        {enviando ? "Guardando…" : "Guardar seguimiento"}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------
// Agendar cita
// ---------------------------------------------------------------------
export function FormularioCita({
  id,
  equipo,
  yo,
  enlacePorDefecto,
  etapa,
}: {
  id: string;
  equipo: Miembro[];
  yo: string;
  enlacePorDefecto: string;
  etapa: Etapa;
}) {
  const [estado, accion, enviando] = useActionState(agendarCita, inicial);
  const [tipo, setTipo] = useState<string>(etapa === "activado" ? "capacitacion" : "presentacion");
  const e = estado.errores ?? {};
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="tipo-cita">Tipo de cita</Label>
          <select id="tipo-cita" name="tipo" value={tipo} onChange={(ev) => setTipo(ev.target.value)} className={selectClase}>
            {TIPOS_CITA.map((t) => (
              <option key={t.id} value={t.id}>
                {t.titulo}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="responsable-cita">Responsable</Label>
          <select id="responsable-cita" name="responsable" defaultValue={yo} className={selectClase}>
            {equipo.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.correo}
              </option>
            ))}
          </select>
          <ErrorCampo texto={e.responsable} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="inicio">Fecha y hora (Colombia)</Label>
          <Input id="inicio" name="inicio" type="datetime-local" required />
          <ErrorCampo texto={e.inicio} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="duracion">Duración (minutos)</Label>
          <Input id="duracion" name="duracion" type="number" min={5} max={480} step={5} defaultValue={tipo === "capacitacion" ? 60 : 30} key={tipo} />
          <ErrorCampo texto={e.duracion} />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="enlace">Enlace de la reunión</Label>
        <Input id="enlace" name="enlace" type="url" maxLength={500} defaultValue={enlacePorDefecto} />
        <ErrorCampo texto={e.enlace} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="notas-cita">Notas (opcional)</Label>
        <Input id="notas-cita" name="notas" maxLength={1000} />
      </div>
      {tipo === "presentacion" && (etapa === "nuevo" || etapa === "contactado") && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="avanzar" value="si" defaultChecked className="size-4 accent-primary" />
          Pasar a la etapa «Agendado»
        </label>
      )}
      <Mensaje estado={estado} />
      <Button type="submit" disabled={enviando} className="justify-self-start">
        {enviando ? "Agendando…" : "Agendar cita"}
      </Button>
    </form>
  );
}

/** Botones de una cita agendada: realizada, no asistió, cancelar. */
export function AccionesCita({ cita, estadoActual }: { cita: string; estadoActual: EstadoCita }) {
  const [estado, accion, enviando] = useActionState(cambiarCita, inicial);
  const opciones: { id: EstadoCita; titulo: string; variante: "default" | "outline" | "ghost" }[] =
    estadoActual === "agendada"
      ? [
          { id: "realizada", titulo: "Realizada", variante: "default" },
          { id: "no_asistio", titulo: "No asistió", variante: "outline" },
          { id: "cancelada", titulo: "Cancelar", variante: "ghost" },
        ]
      : [{ id: "agendada", titulo: "Volver a agendada", variante: "ghost" }];
  return (
    <form action={accion} className="grid gap-2">
      <input type="hidden" name="cita" value={cita} />
      <div className="flex flex-wrap gap-2">
        {opciones.map((o) => (
          <Button key={o.id} type="submit" name="estado" value={o.id} size="sm" variant={o.variante} disabled={enviando}>
            {o.titulo}
          </Button>
        ))}
      </div>
      <Mensaje estado={estado} />
    </form>
  );
}

// ---------------------------------------------------------------------
// Nota de interacción
// ---------------------------------------------------------------------
export function FormularioNota({ id, noContactar }: { id: string; noContactar: boolean }) {
  const [estado, accion, enviando] = useActionState(registrarNota, inicial);
  const e = estado.errores ?? {};
  const tipos = noContactar ? TIPOS_NOTA.filter((t) => t.id !== "llamada" && t.id !== "whatsapp") : TIPOS_NOTA;
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="tipo-nota">Tipo</Label>
          <select id="tipo-nota" name="tipo" defaultValue={tipos[0].id} className={selectClase}>
            {tipos.map((t) => (
              <option key={t.id} value={t.id}>
                {t.titulo}
              </option>
            ))}
          </select>
          <ErrorCampo texto={e.tipo} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="resultado">Resultado</Label>
          <select id="resultado" name="resultado" defaultValue="contesto" className={selectClase}>
            {RESULTADOS_NOTA.map((r) => (
              <option key={r.id} value={r.id}>
                {r.titulo}
              </option>
            ))}
          </select>
          <ErrorCampo texto={e.resultado} />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="texto">Qué pasó</Label>
        <textarea id="texto" name="texto" rows={3} maxLength={2000} className={textareaClase} placeholder="Ej. Le interesa, pero quiere ver los precios con su socio." />
        <ErrorCampo texto={e.texto} />
      </div>
      <Mensaje estado={estado} />
      <Button type="submit" disabled={enviando} className="justify-self-start">
        {enviando ? "Guardando…" : "Guardar nota"}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------
// No contactar
// ---------------------------------------------------------------------
export function FormularioNoContactar({ id, activo }: { id: string; activo: boolean }) {
  const [estado, accion, enviando] = useActionState(cambiarNoContactar, inicial);
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="activo" value={activo ? "no" : "si"} />
      <div className="grid gap-1.5">
        <Label htmlFor="motivo-nc">Motivo (obligatorio)</Label>
        <textarea
          id="motivo-nc"
          name="motivo"
          rows={2}
          required
          minLength={5}
          maxLength={500}
          className={textareaClase}
          placeholder={activo ? "Ej. Nos escribió que ya podemos llamarlo." : "Ej. En la llamada pidió que no lo volvamos a contactar."}
        />
        <ErrorCampo texto={estado.errores?.motivo} />
      </div>
      <Mensaje estado={estado} />
      <Button type="submit" variant={activo ? "outline" : "destructive"} disabled={enviando} className="justify-self-start">
        {activo ? "Quitar «No contactar»" : "Marcar «No contactar»"}
      </Button>
    </form>
  );
}

/** Equipo comercial: el referido «En activación» ya pagó → avisa a los super_admin. */
export function FormularioInformarPago({ id }: { id: string }) {
  const [estado, accion, enviando] = useActionState(informarPago, inicial);
  return (
    <form
      action={accion}
      onSubmit={(ev) => {
        if (!window.confirm("¿Informar a los super_admin que este referido ya pagó para activar su cuenta?")) ev.preventDefault();
      }}
      className="grid gap-3"
    >
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-1.5">
        <Label htmlFor="nota-pago">Nota para el super_admin (opcional)</Label>
        <textarea
          id="nota-pago"
          name="nota"
          rows={2}
          maxLength={500}
          className={textareaClase}
          placeholder="Ej. Pagó el Plan Experto por transferencia hoy; la cuenta Dropi es la misma del registro."
        />
        <ErrorCampo texto={estado.errores?.nota} />
      </div>
      <Mensaje estado={estado} />
      <Button type="submit" disabled={enviando} className="justify-self-start">
        {enviando ? "Informando…" : "Informar pago para activación"}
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
