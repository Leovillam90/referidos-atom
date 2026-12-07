"use client";

import Link from "next/link";
import { useActionState, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { CalendarCheck, CalendarPlus, Clock, Hourglass, MessageCircle, MoreHorizontal, Rocket } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { linkWhatsAppTelefono } from "@/lib/telefono";
import {
  accionPrincipal,
  ETAPAS_ACTIVAS,
  MOTIVOS_PERDIDA,
  RESULTADOS_WHATSAPP,
  type Etapa,
  type ResultadoWhatsApp,
} from "@/lib/comercial/etapas";
import { cuando } from "@/lib/comercial/fechas";
import { llenarPlantilla, type ClavePlantilla, type Plantilla, type VariablesPlantilla } from "@/lib/comercial/plantillas";
import {
  agendarCita,
  avanzarEtapa,
  cambiarCita,
  cambiarEtapa,
  cambiarNoContactar,
  informarPago,
  registrarNota,
  registrarWhatsApp,
  type EstadoComercial,
} from "./acciones";
import { selectClase, textareaClase } from "./componentes";

const inicial: EstadoComercial = { ok: false };

function Mensaje({ estado }: { estado: EstadoComercial | null }) {
  if (!estado?.mensaje) return null;
  return (
    <p role={estado.ok ? "status" : "alert"} className={estado.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
      {estado.mensaje}
    </p>
  );
}

function ErrorCampo({ texto }: { texto?: string }) {
  return texto ? <p className="text-xs text-destructive">{texto}</p> : null;
}

// ---------------------------------------------------------------------
// WhatsApp: mensaje sugerido (editable) → abrir → «¿Qué pasó?»
// ---------------------------------------------------------------------

// «¿Qué pasó?» pendiente por referido: vive en sessionStorage (sobrevive a
// recargar la página o cambiar de pestaña) o, si no hay, en memoria.
const EVENTO_PENDIENTE = "atom-wa-pendiente";
const pendientesEnMemoria = new Set<string>();

function leerPendiente(clave: string) {
  try {
    return sessionStorage.getItem(clave) === "1";
  } catch {
    return pendientesEnMemoria.has(clave);
  }
}

function guardarPendiente(clave: string, si: boolean) {
  try {
    if (si) sessionStorage.setItem(clave, "1");
    else sessionStorage.removeItem(clave);
  } catch {
    if (si) pendientesEnMemoria.add(clave);
    else pendientesEnMemoria.delete(clave);
  }
  window.dispatchEvent(new Event(EVENTO_PENDIENTE));
}

function suscribirPendiente(avisar: () => void) {
  window.addEventListener(EVENTO_PENDIENTE, avisar);
  window.addEventListener("storage", avisar);
  return () => {
    window.removeEventListener(EVENTO_PENDIENTE, avisar);
    window.removeEventListener("storage", avisar);
  };
}

/**
 * «Escribir por WhatsApp». Muestra el mensaje sugerido para la etapa (se
 * puede editar), abre wa.me con el celular normalizado y, al volver,
 * pregunta «¿Qué pasó?» con cuatro opciones de un toque. La pregunta queda
 * pendiente aunque se recargue la página (sessionStorage).
 */
export function BotonWhatsApp({
  referidoId,
  telefono,
  mensaje,
  plantillas,
  sugerida,
  variables,
  principal = true,
}: {
  referidoId: string;
  telefono: string;
  /** Mensaje ya lleno (tarjeta). En la ficha se usan las plantillas. */
  mensaje?: string;
  plantillas?: Plantilla[];
  sugerida?: ClavePlantilla;
  variables?: VariablesPlantilla;
  principal?: boolean;
}) {
  const clavePendiente = `wa-pendiente-${referidoId}`;
  const [abierto, setAbierto] = useState(false);
  const [clave, setClave] = useState<ClavePlantilla | undefined>(sugerida);
  const base = plantillas?.find((p) => p.clave === clave)?.texto;
  const sugerido = useMemo(
    () => (base !== undefined && variables ? llenarPlantilla(base, variables) : (mensaje ?? "")),
    [base, variables, mensaje],
  );
  const [editado, setEditado] = useState<{ clave: string | undefined; texto: string } | null>(null);
  const texto = editado && editado.clave === clave ? editado.texto : sugerido;
  // En el servidor no hay sessionStorage: false (sin desajuste al hidratar)
  const pendiente = useSyncExternalStore(suscribirPendiente, () => leerPendiente(clavePendiente), () => false);
  const [resultado, setResultado] = useState<EstadoComercial | null>(null);
  const [guardando, iniciar] = useTransition();
  const link = linkWhatsAppTelefono(telefono, texto);

  const marcarPendiente = (si: boolean) => guardarPendiente(clavePendiente, si);

  const registrar = (r: ResultadoWhatsApp) =>
    iniciar(async () => {
      const res = await registrarWhatsApp(referidoId, r, texto);
      setResultado(res);
      if (res.ok) {
        marcarPendiente(false);
        setAbierto(false);
      }
    });

  if (!link) {
    return <p className="text-sm text-destructive">El celular no es válido: no se puede abrir WhatsApp.</p>;
  }

  if (pendiente) {
    return (
      <div role="group" aria-label="¿Qué pasó?" className="grid gap-2 rounded-2xl border border-primary/50 bg-primary/5 p-3">
        <p className="text-sm font-bold">¿Qué pasó?</p>
        <div className="grid grid-cols-2 gap-2">
          {RESULTADOS_WHATSAPP.map((r) => (
            <Button
              key={r.id}
              size="lg"
              variant={r.id === "respondio" || r.id === "interesado" ? "default" : "outline"}
              disabled={guardando}
              onClick={() => registrar(r.id)}
              className="h-12"
            >
              {r.titulo}
            </Button>
          ))}
        </div>
        <button
          type="button"
          className="justify-self-start text-xs text-muted-foreground underline-offset-4 hover:underline"
          onClick={() => marcarPendiente(false)}
        >
          No lo envié
        </button>
        <Mensaje estado={resultado} />
      </div>
    );
  }

  if (!abierto) {
    return (
      <div className="grid gap-2">
        <Button
          size="lg"
          variant={principal ? "default" : "outline"}
          className="h-12 w-full"
          onClick={() => {
            setAbierto(true);
            setResultado(null);
          }}
        >
          <MessageCircle aria-hidden /> Escribir por WhatsApp
        </Button>
        <Mensaje estado={resultado} />
      </div>
    );
  }

  return (
    <div className="grid gap-3 rounded-2xl border p-3">
      {plantillas && plantillas.length > 0 && (
        <div className="grid gap-1.5">
          <Label htmlFor={`plantilla-${referidoId}`}>Mensaje sugerido</Label>
          <select
            id={`plantilla-${referidoId}`}
            value={clave}
            onChange={(e) => setClave(e.target.value as ClavePlantilla)}
            className={selectClase}
          >
            {plantillas.map((p) => (
              <option key={p.clave} value={p.clave}>
                {p.titulo}
                {p.clave === sugerida ? " (para esta etapa)" : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={`mensaje-${referidoId}`}>Puedes editarlo antes de enviarlo</Label>
        <textarea
          id={`mensaje-${referidoId}`}
          rows={5}
          maxLength={1500}
          value={texto}
          onChange={(e) => setEditado({ clave, texto: e.target.value })}
          className={textareaClase}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => marcarPendiente(true)}
          className={cn(buttonVariants({ size: "lg" }), "h-12 flex-1")}
        >
          <MessageCircle aria-hidden /> Abrir WhatsApp
        </a>
        <Button variant="ghost" size="lg" className="h-12" onClick={() => setAbierto(false)}>
          Cancelar
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// Botón principal según la etapa
// ---------------------------------------------------------------------
export type DatosAccion = {
  id: string;
  etapa: Etapa;
  no_contactar: boolean;
  telefono: string;
  cita_inicio: string | null;
  pago_informado_en: string | null;
};

export function BotonPrincipal({
  r,
  mensaje,
  enlaceCita,
  esAdmin,
  ahora,
  plantillas,
  sugerida,
  variables,
}: {
  r: DatosAccion;
  mensaje?: string;
  enlaceCita: string;
  esAdmin: boolean;
  ahora: number;
  plantillas?: Plantilla[];
  sugerida?: ClavePlantilla;
  variables?: VariablesPlantilla;
}) {
  const accion = accionPrincipal(r, ahora);
  const [estado, setEstado] = useState<EstadoComercial | null>(null);
  const [enviando, iniciar] = useTransition();
  const avanzar = (etapa: "presentacion_hecha" | "en_activacion") =>
    iniciar(async () => setEstado(await avanzarEtapa(r.id, etapa)));

  switch (accion.tipo) {
    case "whatsapp":
      return (
        <BotonWhatsApp
          referidoId={r.id}
          telefono={r.telefono}
          mensaje={mensaje}
          plantillas={plantillas}
          sugerida={sugerida}
          variables={variables}
        />
      );
    case "agendar":
      return <FormularioAgendar id={r.id} enlacePorDefecto={enlaceCita} />;
    case "presentacion":
      return (
        <div className="grid gap-1.5">
          <Button size="lg" className="h-12 w-full" disabled={!accion.habilitada || enviando} onClick={() => avanzar("presentacion_hecha")}>
            <CalendarCheck aria-hidden /> {enviando ? "Guardando…" : accion.titulo}
          </Button>
          {r.cita_inicio && (
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <Clock className="size-3.5" aria-hidden /> Cita: {cuando(r.cita_inicio, ahora)}
              {accion.ayuda ? ` · ${accion.ayuda}` : ""}
            </p>
          )}
          <Mensaje estado={estado} />
        </div>
      );
    case "en_activacion":
      return (
        <div className="grid gap-1.5">
          <Button size="lg" className="h-12 w-full" disabled={enviando} onClick={() => avanzar("en_activacion")}>
            <Rocket aria-hidden /> {enviando ? "Guardando…" : accion.titulo}
          </Button>
          <Mensaje estado={estado} />
        </div>
      );
    case "esperando":
      return (
        <div className="grid gap-2">
          <div
            role="status"
            className="flex h-12 items-center justify-center gap-2 rounded-full border border-dashed border-sea-green/60 text-sm font-bold text-sea-green"
          >
            <Hourglass className="size-4" aria-hidden /> {accion.titulo}
          </div>
          {accion.pagoInformado ? (
            <p className="text-xs text-muted-foreground">Pago informado: falta que un super_admin registre la activación.</p>
          ) : esAdmin ? (
            <Link href={`/admin/activaciones/nueva?referido=${r.id}`} className={buttonVariants({ size: "sm", variant: "outline" })}>
              Registrar activación
            </Link>
          ) : (
            <InformarPago id={r.id} />
          )}
        </div>
      );
    default:
      return <p className="text-sm text-muted-foreground">{accion.titulo}</p>;
  }
}

/** Agendar la cita de presentación: fecha y hora + enlace. */
export function FormularioAgendar({ id, enlacePorDefecto }: { id: string; enlacePorDefecto: string }) {
  const [abierto, setAbierto] = useState(false);
  const [estado, accion, enviando] = useActionState(agendarCita, inicial);
  const e = estado.errores ?? {};
  if (!abierto) {
    return (
      <Button size="lg" className="h-12 w-full" onClick={() => setAbierto(true)}>
        <CalendarPlus aria-hidden /> Agendar cita
      </Button>
    );
  }
  return (
    <form action={accion} className="grid gap-3 rounded-2xl border p-3">
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-1.5">
        <Label htmlFor={`inicio-${id}`}>Fecha y hora (Colombia)</Label>
        <Input id={`inicio-${id}`} name="inicio" type="datetime-local" required />
        <ErrorCampo texto={e.inicio} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`enlace-${id}`}>Enlace de la reunión</Label>
        <Input id={`enlace-${id}`} name="enlace" type="url" maxLength={500} defaultValue={enlacePorDefecto} />
        <ErrorCampo texto={e.enlace} />
      </div>
      <Mensaje estado={estado} />
      <div className="flex gap-2">
        <Button type="submit" size="lg" className="h-12 flex-1" disabled={enviando}>
          {enviando ? "Agendando…" : "Agendar"}
        </Button>
        <Button type="button" variant="ghost" size="lg" className="h-12" onClick={() => setAbierto(false)}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

/** El comercial avisa que el referido «En activación» ya pagó (no crea la activación ni toca el bono). */
function InformarPago({ id }: { id: string }) {
  const [abierto, setAbierto] = useState(false);
  const [estado, accion, enviando] = useActionState(informarPago, inicial);
  if (!abierto) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setAbierto(true)}>
        Ya pagó: informar para activación
      </Button>
    );
  }
  return (
    <form action={accion} className="grid gap-2 rounded-2xl border p-3">
      <input type="hidden" name="id" value={id} />
      <Label htmlFor={`nota-pago-${id}`}>Nota para el super_admin (opcional)</Label>
      <textarea
        id={`nota-pago-${id}`}
        name="nota"
        rows={2}
        maxLength={500}
        className={textareaClase}
        placeholder="Ej. Pagó el Plan Experto por transferencia hoy."
      />
      <Mensaje estado={estado} />
      <div className="flex gap-2">
        <Button type="submit" disabled={enviando}>
          {enviando ? "Informando…" : "Informar pago"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setAbierto(false)}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------
// Menú secundario (⋯): nota, perdido, no contactar (y lo que aplique)
// ---------------------------------------------------------------------
type Opcion = "nota" | "perdido" | "no_contactar" | "cita_no_hecha" | "reabrir";

export function MenuSecundario({
  id,
  etapa,
  noContactar,
  citaId,
  esAdmin,
}: {
  id: string;
  etapa: Etapa;
  noContactar: boolean;
  /** Cita de presentación agendada (para «La cita no se hizo») */
  citaId: string | null;
  esAdmin: boolean;
}) {
  const [abierto, setAbierto] = useState(false);
  const [opcion, setOpcion] = useState<Opcion | null>(null);
  const activa = ETAPAS_ACTIVAS.includes(etapa);
  const terminada = etapa === "activado" || etapa === "capacitado";
  const opciones: { id: Opcion; titulo: string }[] = [
    ...(!terminada || esAdmin ? [{ id: "nota" as const, titulo: "Agregar nota" }] : []),
    ...(etapa === "agendado" && citaId ? [{ id: "cita_no_hecha" as const, titulo: "La cita no se hizo" }] : []),
    ...(activa ? [{ id: "perdido" as const, titulo: "Marcar perdido" }] : []),
    ...(!terminada && etapa !== "ya_cliente"
      ? [{ id: "no_contactar" as const, titulo: noContactar ? "Quitar «No contactar»" : "No contactar" }]
      : []),
    ...(esAdmin && etapa === "perdido" ? [{ id: "reabrir" as const, titulo: "Reabrir (vuelve a Nuevo)" }] : []),
  ];
  if (opciones.length === 0) return null;

  return (
    <div className="grid gap-2">
      <div className="relative justify-self-end">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Más opciones"
          aria-expanded={abierto}
          onClick={() => setAbierto((v) => !v)}
        >
          <MoreHorizontal aria-hidden />
        </Button>
        {abierto && (
          <ul
            role="menu"
            className="absolute right-0 z-20 mt-1 grid min-w-52 gap-0.5 rounded-2xl border bg-dark-gunmetal p-1.5 shadow-xl"
          >
            {opciones.map((o) => (
              <li key={o.id} role="none">
                <button
                  type="button"
                  role="menuitem"
                  className="w-full rounded-xl px-3 py-2.5 text-left text-sm hover:bg-white/8"
                  onClick={() => {
                    setOpcion(o.id);
                    setAbierto(false);
                  }}
                >
                  {o.titulo}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {opcion === "nota" && <FormNota id={id} cerrar={() => setOpcion(null)} />}
      {opcion === "perdido" && <FormPerdido id={id} cerrar={() => setOpcion(null)} />}
      {opcion === "no_contactar" && <FormNoContactar id={id} activo={noContactar} cerrar={() => setOpcion(null)} />}
      {opcion === "cita_no_hecha" && citaId && <FormCitaNoHecha cita={citaId} cerrar={() => setOpcion(null)} />}
      {opcion === "reabrir" && <Reabrir id={id} cerrar={() => setOpcion(null)} />}
    </div>
  );
}

function Pie({ enviando, texto, cerrar, variante = "default" }: {
  enviando: boolean; texto: string; cerrar: () => void; variante?: "default" | "destructive";
}) {
  return (
    <div className="flex gap-2">
      <Button type="submit" variant={variante} disabled={enviando}>
        {enviando ? "Guardando…" : texto}
      </Button>
      <Button type="button" variant="ghost" onClick={cerrar}>
        Cancelar
      </Button>
    </div>
  );
}

function FormNota({ id, cerrar }: { id: string; cerrar: () => void }) {
  const [estado, accion, enviando] = useActionState(registrarNota, inicial);
  return (
    <form action={accion} className="grid gap-2 rounded-2xl border p-3">
      <input type="hidden" name="id" value={id} />
      <Label htmlFor={`nota-${id}`}>Nota</Label>
      <textarea id={`nota-${id}`} name="texto" rows={3} maxLength={2000} required className={textareaClase}
        placeholder="Ej. Quiere ver los precios con su socio." />
      <ErrorCampo texto={estado.errores?.texto} />
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto="Guardar nota" cerrar={cerrar} />
    </form>
  );
}

function FormPerdido({ id, cerrar }: { id: string; cerrar: () => void }) {
  const [estado, accion, enviando] = useActionState(cambiarEtapa, inicial);
  const [motivo, setMotivo] = useState("");
  const e = estado.errores ?? {};
  return (
    <form action={accion} className="grid gap-2 rounded-2xl border p-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="etapa" value="perdido" />
      <Label htmlFor={`motivo-${id}`}>¿Por qué se perdió? (obligatorio)</Label>
      <select id={`motivo-${id}`} name="motivo" required value={motivo} onChange={(ev) => setMotivo(ev.target.value)} className={selectClase}>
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
      <Input name="detalle" maxLength={300} required={motivo === "otro"}
        placeholder={motivo === "otro" ? "¿Cuál? (obligatorio)" : "Detalle (opcional)"} aria-label="Detalle del motivo" />
      <ErrorCampo texto={e.detalle} />
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto="Marcar perdido" cerrar={cerrar} variante="destructive" />
    </form>
  );
}

function FormNoContactar({ id, activo, cerrar }: { id: string; activo: boolean; cerrar: () => void }) {
  const [estado, accion, enviando] = useActionState(cambiarNoContactar, inicial);
  return (
    <form action={accion} className="grid gap-2 rounded-2xl border p-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="activo" value={activo ? "no" : "si"} />
      <Label htmlFor={`nc-${id}`}>Motivo (obligatorio)</Label>
      <textarea id={`nc-${id}`} name="motivo" rows={2} required minLength={5} maxLength={500} className={textareaClase}
        placeholder={activo ? "Ej. Nos escribió que ya podemos contactarlo." : "Ej. Pidió por WhatsApp que no le escribamos más."} />
      <ErrorCampo texto={estado.errores?.motivo} />
      {!activo && <p className="text-xs text-muted-foreground">Se bloquean el WhatsApp y las citas, y pasa a «Perdidos».</p>}
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto={activo ? "Quitar «No contactar»" : "Marcar «No contactar»"} cerrar={cerrar}
        variante={activo ? "default" : "destructive"} />
    </form>
  );
}

function FormCitaNoHecha({ cita, cerrar }: { cita: string; cerrar: () => void }) {
  const [estado, accion, enviando] = useActionState(cambiarCita, inicial);
  return (
    <form action={accion} className="grid gap-2 rounded-2xl border p-3">
      <input type="hidden" name="cita" value={cita} />
      <Label htmlFor={`estado-${cita}`}>¿Qué pasó con la cita?</Label>
      <select id={`estado-${cita}`} name="estado" defaultValue="no_asistio" className={selectClase}>
        <option value="no_asistio">No asistió</option>
        <option value="cancelada">Se canceló</option>
      </select>
      <Input name="nota" maxLength={500} placeholder="Nota (opcional)" aria-label="Nota" />
      <p className="text-xs text-muted-foreground">Vuelve a «Contactado» para agendar otra cita.</p>
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto="Guardar" cerrar={cerrar} />
    </form>
  );
}

function Reabrir({ id, cerrar }: { id: string; cerrar: () => void }) {
  const [estado, setEstado] = useState<EstadoComercial | null>(null);
  const [enviando, iniciar] = useTransition();
  return (
    <div className="grid gap-2 rounded-2xl border p-3">
      <p className="text-sm">¿Reabrir este referido? Vuelve a «Nuevo» y su plazo empieza de nuevo.</p>
      <Mensaje estado={estado} />
      <div className="flex gap-2">
        <Button disabled={enviando} onClick={() => iniciar(async () => setEstado(await avanzarEtapa(id, "nuevo")))}>
          {enviando ? "Guardando…" : "Reabrir"}
        </Button>
        <Button variant="ghost" onClick={cerrar}>
          Cancelar
        </Button>
      </div>
    </div>
  );
}
