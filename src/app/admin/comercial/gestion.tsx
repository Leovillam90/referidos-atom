"use client";

import Link from "next/link";
import { useActionState, useEffect, useId, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { Dialog } from "@base-ui/react/dialog";
import {
  CalendarCheck,
  CalendarPlus,
  CircleSlash,
  Hourglass,
  MessageCircle,
  MoreHorizontal,
  Rocket,
  RotateCcw,
  X,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { linkWhatsAppTelefono } from "@/lib/telefono";
import {
  DATO_NO_EFECTIVO,
  MOTIVOS_NO_INTERESADO,
  NO_EFECTIVOS,
  RESULTADOS_WHATSAPP,
  grupoEtapa,
  noEfectivoPermitido,
  siguientePaso,
  tituloEtapa,
  type DatosPaso,
  type Etapa,
  type EstadoNoEfectivo,
  type ResultadoWhatsApp,
} from "@/lib/comercial/etapas";
import { llenarPlantilla, type ClavePlantilla, type Plantilla, type VariablesPlantilla } from "@/lib/comercial/plantillas";
import {
  agendarCita,
  avanzarEtapa,
  cambiarCita,
  informarPago,
  pasarNoEfectivo,
  reactivar,
  registrarNota,
  registrarWhatsApp,
  type EstadoComercial,
} from "./acciones";
import { selectClase, textareaClase } from "./componentes";
import { FormularioResponsable } from "./formularios";

const inicial: EstadoComercial = { ok: false };

export function Mensaje({ estado }: { estado: EstadoComercial | null }) {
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

/** Llama `alTerminar` cuando la acción del formulario sale bien. */
function useAlTerminar(estado: EstadoComercial, alTerminar?: () => void) {
  useEffect(() => {
    if (estado.ok) alTerminar?.();
  }, [estado, alTerminar]);
}

// ---------------------------------------------------------------------
// Modal (accesible: atrapa el foco, Esc cierra, título y descripción)
// ---------------------------------------------------------------------
export function Modal({
  abierto,
  cerrar,
  titulo,
  descripcion,
  children,
}: {
  abierto: boolean;
  cerrar: () => void;
  titulo: string;
  descripcion?: string;
  children: React.ReactNode;
}) {
  return (
    <Dialog.Root open={abierto} onOpenChange={(v) => !v && cerrar()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-3xl border border-silver-lake-blue/40 bg-dark-gunmetal p-5 shadow-2xl transition-[scale,opacity] duration-150 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0">
          <div className="flex items-start justify-between gap-3">
            <div className="grid gap-1">
              <Dialog.Title className="text-lg font-black tracking-tight">{titulo}</Dialog.Title>
              {descripcion && <Dialog.Description className="text-sm text-muted-foreground">{descripcion}</Dialog.Description>}
            </div>
            <Dialog.Close className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "shrink-0")} aria-label="Cerrar">
              <X aria-hidden />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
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

/** ¿Hay un «¿Qué pasó?» pendiente para este referido? */
export function useWhatsAppPendiente(referidoId: string) {
  // En el servidor no hay sessionStorage: false (sin desajuste al hidratar)
  return useSyncExternalStore(suscribirPendiente, () => leerPendiente(`wa-pendiente-${referidoId}`), () => false);
}

export type DatosWhatsApp = {
  referidoId: string;
  etapa: Etapa;
  telefono: string;
  plantillas: Plantilla[];
  sugerida: ClavePlantilla;
  variables: VariablesPlantilla;
};

/**
 * Escribir por WhatsApp: muestra el mensaje sugerido para la etapa (se
 * puede cambiar de plantilla y editar), abre wa.me con el celular
 * normalizado y, al volver, pregunta «¿Qué pasó?» con cuatro opciones de
 * un toque. Si responde «No interesado» en el embudo, ofrece marcarlo con
 * su motivo.
 */
export function PanelWhatsApp({ d, alTerminar }: { d: DatosWhatsApp; alTerminar?: () => void }) {
  const ids = useId();
  const clavePendiente = `wa-pendiente-${d.referidoId}`;
  const [clave, setClave] = useState<ClavePlantilla>(d.sugerida);
  const base = d.plantillas.find((p) => p.clave === clave)?.texto ?? "";
  const sugerido = useMemo(() => llenarPlantilla(base, d.variables), [base, d.variables]);
  const [editado, setEditado] = useState<{ clave: string; texto: string } | null>(null);
  const texto = editado && editado.clave === clave ? editado.texto : sugerido;
  const pendiente = useWhatsAppPendiente(d.referidoId);
  const [resultado, setResultado] = useState<EstadoComercial | null>(null);
  const [preguntarMotivo, setPreguntarMotivo] = useState(false);
  const [guardando, iniciar] = useTransition();
  const link = linkWhatsAppTelefono(d.telefono, texto);

  const registrar = (r: ResultadoWhatsApp) =>
    iniciar(async () => {
      const res = await registrarWhatsApp(d.referidoId, r, texto);
      setResultado(res);
      if (!res.ok) return;
      guardarPendiente(clavePendiente, false);
      if (r === "no_interesado" && grupoEtapa(d.etapa) === "proceso") setPreguntarMotivo(true);
      else alTerminar?.();
    });

  if (preguntarMotivo) {
    return (
      <div className="grid gap-3">
        <p className="text-sm">Quedó registrado. ¿Lo pasas a «No interesado»? Elige el motivo:</p>
        <FormNoEfectivo id={d.referidoId} etapa="contactado" estadoInicial="no_interesado" fijo alTerminar={alTerminar} />
        <Button variant="ghost" onClick={alTerminar} className="justify-self-start">
          Ahora no
        </Button>
      </div>
    );
  }

  if (!link) return <p className="text-sm text-destructive">El celular no es válido: no se puede abrir WhatsApp.</p>;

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
          onClick={() => guardarPendiente(clavePendiente, false)}
        >
          No lo envié
        </button>
        <Mensaje estado={resultado} />
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {d.plantillas.length > 0 && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${ids}-plantilla`}>Mensaje sugerido</Label>
          <select id={`${ids}-plantilla`} value={clave} onChange={(e) => setClave(e.target.value as ClavePlantilla)} className={selectClase}>
            {d.plantillas.map((p) => (
              <option key={p.clave} value={p.clave}>
                {p.titulo}
                {p.clave === d.sugerida ? " (para esta etapa)" : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-mensaje`}>Puedes editarlo antes de enviarlo</Label>
        <textarea
          id={`${ids}-mensaje`}
          rows={5}
          maxLength={1500}
          value={texto}
          onChange={(e) => setEditado({ clave, texto: e.target.value })}
          className={textareaClase}
        />
      </div>
      <a
        href={link}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => guardarPendiente(clavePendiente, true)}
        className={cn(buttonVariants({ size: "lg" }), "h-12")}
      >
        <MessageCircle aria-hidden /> Abrir WhatsApp
      </a>
      <Mensaje estado={resultado} />
    </div>
  );
}

/** Botón «WhatsApp» que abre el modal (tarjetas y ficha). */
export function BotonWhatsApp({
  d,
  variante = "default",
  tamano = "default",
  className,
}: {
  d: DatosWhatsApp;
  variante?: "default" | "outline" | "ghost";
  tamano?: "default" | "sm" | "lg" | "xs";
  className?: string;
}) {
  const [abierto, setAbierto] = useState(false);
  const pendiente = useWhatsAppPendiente(d.referidoId);
  return (
    <>
      <Button
        variant={pendiente ? "default" : variante}
        size={tamano}
        className={className}
        onClick={(e) => {
          e.stopPropagation();
          setAbierto(true);
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <MessageCircle aria-hidden /> {pendiente ? "¿Qué pasó?" : "WhatsApp"}
      </Button>
      <Modal abierto={abierto} cerrar={() => setAbierto(false)} titulo="WhatsApp" descripcion="Único canal de contacto.">
        <PanelWhatsApp d={d} alTerminar={() => setAbierto(false)} />
      </Modal>
    </>
  );
}

// ---------------------------------------------------------------------
// Formularios de cada paso (también los abre el arrastre)
// ---------------------------------------------------------------------
function Pie({ enviando, texto, cerrar, variante = "default" }: {
  enviando: boolean; texto: string; cerrar?: () => void; variante?: "default" | "destructive";
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit" variant={variante} size="lg" disabled={enviando} className="h-12 flex-1">
        {enviando ? "Guardando…" : texto}
      </Button>
      {cerrar && (
        <Button type="button" variant="ghost" size="lg" className="h-12" onClick={cerrar}>
          Cancelar
        </Button>
      )}
    </div>
  );
}

/** Agendar la presentación o la capacitación: fecha y hora (Colombia) + enlace. */
export function FormAgendar({
  id,
  tipo,
  enlacePorDefecto,
  alTerminar,
  cerrar,
}: {
  id: string;
  tipo: "presentacion" | "capacitacion";
  enlacePorDefecto: string;
  alTerminar?: () => void;
  cerrar?: () => void;
}) {
  const ids = useId();
  const [estado, accion, enviando] = useActionState(agendarCita, inicial);
  useAlTerminar(estado, alTerminar);
  const e = estado.errores ?? {};
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="tipo" value={tipo} />
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-inicio`}>Fecha y hora (Colombia, obligatorio)</Label>
        <Input id={`${ids}-inicio`} name="inicio" type="datetime-local" required />
        <ErrorCampo texto={e.inicio} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-enlace`}>Enlace de la reunión</Label>
        <Input id={`${ids}-enlace`} name="enlace" type="url" maxLength={500} defaultValue={enlacePorDefecto} />
        <ErrorCampo texto={e.enlace} />
      </div>
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto={tipo === "capacitacion" ? "Agendar capacitación" : "Agendar cita"} cerrar={cerrar} />
    </form>
  );
}

/** Pasar a un estado no efectivo con los datos que exige cada uno. */
export function FormNoEfectivo({
  id,
  etapa,
  estadoInicial,
  fijo = false,
  alTerminar,
  cerrar,
}: {
  id: string;
  /** Etapa actual (para ofrecer solo los estados que aplican) */
  etapa: Etapa;
  estadoInicial?: EstadoNoEfectivo;
  /** El estado viene elegido (arrastre o «No interesado» del WhatsApp) */
  fijo?: boolean;
  alTerminar?: () => void;
  cerrar?: () => void;
}) {
  const ids = useId();
  const [estado, accion, enviando] = useActionState(pasarNoEfectivo, inicial);
  useAlTerminar(estado, alTerminar);
  const opciones = NO_EFECTIVOS.filter((x) => fijo || !noEfectivoPermitido(etapa, x));
  const [elegido, setElegido] = useState<EstadoNoEfectivo | "">(estadoInicial ?? "");
  const [motivo, setMotivo] = useState("");
  const dato = elegido ? DATO_NO_EFECTIVO[elegido] : null;
  const e = estado.errores ?? {};
  const notaObligatoria = dato?.dato === "nota" || (elegido === "no_interesado" && motivo === "otro");
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      {fijo && elegido ? (
        <input type="hidden" name="estado" value={elegido} />
      ) : (
        <div className="grid gap-1.5">
          <Label htmlFor={`${ids}-estado`}>Estado</Label>
          <select
            id={`${ids}-estado`}
            name="estado"
            required
            value={elegido}
            onChange={(ev) => setElegido(ev.target.value as EstadoNoEfectivo)}
            className={selectClase}
          >
            <option value="" disabled>
              Elige el estado
            </option>
            {opciones.map((x) => (
              <option key={x} value={x}>
                {tituloEtapa(x)}
              </option>
            ))}
          </select>
          <ErrorCampo texto={e.estado} />
        </div>
      )}
      {elegido === "no_interesado" && (
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-sm font-bold">¿Por qué no le interesa? (obligatorio)</legend>
          <div className="grid grid-cols-2 gap-2">
            {MOTIVOS_NO_INTERESADO.map((m) => (
              <label
                key={m.id}
                className={cn(
                  "flex h-12 cursor-pointer items-center justify-center rounded-2xl border px-3 text-center text-sm font-bold transition-colors",
                  motivo === m.id ? "border-sea-green bg-sea-green/15" : "border-input hover:bg-white/5",
                )}
              >
                <input
                  type="radio"
                  name="motivo"
                  value={m.id}
                  checked={motivo === m.id}
                  onChange={() => setMotivo(m.id)}
                  className="sr-only"
                  required
                />
                {m.titulo}
              </label>
            ))}
          </div>
          <ErrorCampo texto={e.motivo} />
        </fieldset>
      )}
      {dato && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${ids}-nota`}>
            {elegido === "no_interesado" ? (motivo === "otro" ? "¿Cuál otro motivo? (obligatorio)" : "Nota (opcional)") : dato.etiqueta}
          </Label>
          <textarea
            id={`${ids}-nota`}
            name="nota"
            rows={2}
            maxLength={500}
            required={notaObligatoria}
            minLength={notaObligatoria ? 3 : undefined}
            className={textareaClase}
            placeholder={dato.ayuda}
          />
          <ErrorCampo texto={e.nota} />
        </div>
      )}
      {elegido === "no_contactar" && (
        <p className="text-xs text-muted-foreground">Se bloquean el WhatsApp y las citas. Solo el super admin lo puede reactivar.</p>
      )}
      <p className="text-xs text-muted-foreground">Queda guardada la etapa en que estaba. Se puede «Reactivar» después.</p>
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto="Guardar" cerrar={cerrar} variante="destructive" />
    </form>
  );
}

/** «Reactivar» con nota obligatoria. */
export function FormReactivar({
  id,
  destino,
  alTerminar,
  cerrar,
}: {
  id: string;
  destino: Etapa;
  alTerminar?: () => void;
  cerrar?: () => void;
}) {
  const ids = useId();
  const [estado, accion, enviando] = useActionState(reactivar, inicial);
  useAlTerminar(estado, alTerminar);
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <p className="text-sm">
        Vuelve a «{tituloEtapa(destino)}» y su plazo empieza de nuevo.
      </p>
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-nota`}>¿Por qué se reactiva? (obligatorio)</Label>
        <textarea id={`${ids}-nota`} name="nota" rows={2} required minLength={5} maxLength={500} className={textareaClase}
          placeholder="Ej. Nos escribió que ya tiene el dinero." />
        <ErrorCampo texto={estado.errores?.nota} />
      </div>
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto="Reactivar" cerrar={cerrar} />
    </form>
  );
}

/** «No requiere capacitación» (cierre exitoso), nota opcional. */
export function FormSinCapacitacion({ id, alTerminar, cerrar }: { id: string; alTerminar?: () => void; cerrar?: () => void }) {
  const ids = useId();
  const [nota, setNota] = useState("");
  const [estado, setEstado] = useState<EstadoComercial | null>(null);
  const [enviando, iniciar] = useTransition();
  return (
    <form
      className="grid gap-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        iniciar(async () => {
          const r = await avanzarEtapa(id, "no_requiere_capacitacion", nota);
          setEstado(r);
          if (r.ok) alTerminar?.();
        });
      }}
    >
      <p className="text-sm">Es un cierre exitoso: la ficha queda en solo consulta.</p>
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-nota`}>Nota (opcional)</Label>
        <textarea id={`${ids}-nota`} rows={2} maxLength={500} value={nota} onChange={(e) => setNota(e.target.value)}
          className={textareaClase} placeholder="Ej. Ya conoce la herramienta." />
      </div>
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto="No requiere capacitación" cerrar={cerrar} />
    </form>
  );
}

function FormNota({ id, alTerminar, cerrar }: { id: string; alTerminar?: () => void; cerrar?: () => void }) {
  const ids = useId();
  const [estado, accion, enviando] = useActionState(registrarNota, inicial);
  useAlTerminar(estado, alTerminar);
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <Label htmlFor={`${ids}-nota`}>Nota</Label>
      <textarea id={`${ids}-nota`} name="texto" rows={3} maxLength={2000} required className={textareaClase}
        placeholder="Ej. Quiere ver los precios con su socio." />
      <ErrorCampo texto={estado.errores?.texto} />
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto="Guardar nota" cerrar={cerrar} />
    </form>
  );
}

function FormCitaNoHecha({ cita, alTerminar, cerrar }: { cita: string; alTerminar?: () => void; cerrar?: () => void }) {
  const ids = useId();
  const [estado, accion, enviando] = useActionState(cambiarCita, inicial);
  useAlTerminar(estado, alTerminar);
  return (
    <form action={accion} className="grid gap-3">
      <input type="hidden" name="cita" value={cita} />
      <Label htmlFor={`${ids}-estado`}>¿Qué pasó con la cita?</Label>
      <select id={`${ids}-estado`} name="estado" defaultValue="no_asistio" className={selectClase}>
        <option value="no_asistio">No asistió</option>
        <option value="cancelada">Se canceló</option>
      </select>
      <Input name="nota" maxLength={500} placeholder="Nota (opcional)" aria-label="Nota" />
      <p className="text-xs text-muted-foreground">
        Vuelve a la etapa anterior para agendar otra. Si no va a reagendar, pásalo a «No asistió a la cita».
      </p>
      <Mensaje estado={estado} />
      <Pie enviando={enviando} texto="Guardar" cerrar={cerrar} />
    </form>
  );
}

/** El comercial avisa que el referido «En activación» ya pagó (no crea la activación ni toca el bono). */
function InformarPago({ id }: { id: string }) {
  const ids = useId();
  const [abierto, setAbierto] = useState(false);
  const [estado, accion, enviando] = useActionState(informarPago, inicial);
  useAlTerminar(estado, () => setAbierto(false));
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setAbierto(true)} className="justify-self-start">
        Ya pagó: avisar al super admin
      </Button>
      <Modal abierto={abierto} cerrar={() => setAbierto(false)} titulo="Informar pago"
        descripcion="El super admin confirma el pago y registra la activación en Activaciones.">
        <form action={accion} className="grid gap-3">
          <input type="hidden" name="id" value={id} />
          <Label htmlFor={`${ids}-nota`}>Nota para el super admin (opcional)</Label>
          <textarea id={`${ids}-nota`} name="nota" rows={2} maxLength={500} className={textareaClase}
            placeholder="Ej. Pagó el Plan Experto por transferencia hoy." />
          <Mensaje estado={estado} />
          <Pie enviando={enviando} texto="Informar pago" cerrar={() => setAbierto(false)} />
        </form>
      </Modal>
    </>
  );
}

// ---------------------------------------------------------------------
// SIGUIENTE PASO: una frase + UN botón principal
// ---------------------------------------------------------------------
export type DatosFicha = DatosPaso & {
  id: string;
  /** Cita agendada (para «La cita no se hizo») */
  cita_id: string | null;
  responsable_id: string | null;
};

export function SiguientePaso({
  f,
  esAdmin,
  ahora,
  whatsapp,
  enlaceCita,
}: {
  f: DatosFicha;
  esAdmin: boolean;
  ahora: number;
  whatsapp: DatosWhatsApp;
  enlaceCita: string;
}) {
  const paso = siguientePaso(f, esAdmin, ahora);
  const [modal, setModal] = useState<"agendar" | "sin_capacitacion" | "reactivar" | null>(null);
  const [estado, setEstado] = useState<EstadoComercial | null>(null);
  const [enviando, iniciar] = useTransition();
  const cerrar = () => setModal(null);
  const avanzar = (etapa: "presentacion_hecha" | "en_activacion" | "capacitado") =>
    iniciar(async () => setEstado(await avanzarEtapa(f.id, etapa)));

  let boton: React.ReactNode = null;
  switch (paso.tipo) {
    case "whatsapp":
      boton = <BotonWhatsApp d={whatsapp} tamano="lg" className="h-12 w-full" />;
      break;
    case "agendar":
      boton = (
        <Button size="lg" className="h-12 w-full" onClick={() => setModal("agendar")}>
          <CalendarPlus aria-hidden /> {paso.boton}
        </Button>
      );
      break;
    case "marcar":
      boton = (
        <div className="grid gap-1.5">
          <Button size="lg" className="h-12 w-full" disabled={!paso.habilitada || enviando} onClick={() => avanzar(paso.etapa)}>
            <CalendarCheck aria-hidden /> {enviando ? "Guardando…" : paso.boton}
          </Button>
          {paso.ayuda && <p className="text-xs text-muted-foreground">{paso.ayuda}</p>}
        </div>
      );
      break;
    case "avanzar":
      boton = (
        <Button size="lg" className="h-12 w-full" disabled={enviando} onClick={() => avanzar(paso.etapa)}>
          <Rocket aria-hidden /> {enviando ? "Guardando…" : paso.boton}
        </Button>
      );
      break;
    case "esperando":
      boton = (
        <div className="grid gap-2">
          <div role="status" className="flex h-12 items-center justify-center gap-2 rounded-full border border-dashed border-sea-green/60 text-sm font-bold text-sea-green">
            <Hourglass className="size-4" aria-hidden /> {paso.pagoInformado ? "Pago informado: falta confirmarlo" : "Esperando activación"}
          </div>
          {esAdmin ? (
            <Link href={`/admin/activaciones/nueva?referido=${f.id}`} className={cn(buttonVariants({ variant: "outline" }), "h-11")}>
              Registrar activación en Activaciones
            </Link>
          ) : (
            !paso.pagoInformado && <InformarPago id={f.id} />
          )}
        </div>
      );
      break;
    case "capacitacion":
      boton = (
        <div className="grid gap-2 sm:grid-cols-2">
          <Button size="lg" className="h-12" onClick={() => setModal("agendar")}>
            <CalendarPlus aria-hidden /> {paso.boton}
          </Button>
          <Button size="lg" variant="outline" className="h-12" onClick={() => setModal("sin_capacitacion")}>
            <CircleSlash aria-hidden /> No requiere capacitación
          </Button>
        </div>
      );
      break;
    case "reactivar":
      boton = paso.puede ? (
        <Button size="lg" variant="outline" className="h-12 w-full" onClick={() => setModal("reactivar")}>
          <RotateCcw aria-hidden /> Reactivar
        </Button>
      ) : null;
      break;
  }

  return (
    <section aria-labelledby={`paso-${f.id}`} className="grid gap-3 rounded-3xl border border-sea-green/40 bg-sea-green/5 p-4">
      <h2 id={`paso-${f.id}`} className="text-xs font-black tracking-[0.14em] text-sea-green uppercase">
        Siguiente paso
      </h2>
      <p className="text-base font-bold">{paso.frase}</p>
      {boton}
      <Mensaje estado={estado} />
      <Modal
        abierto={modal === "agendar"}
        cerrar={cerrar}
        titulo={f.etapa === "activado" ? "Agendar capacitación" : "Agendar la presentación"}
      >
        <FormAgendar
          id={f.id}
          tipo={f.etapa === "activado" ? "capacitacion" : "presentacion"}
          enlacePorDefecto={enlaceCita}
          alTerminar={cerrar}
          cerrar={cerrar}
        />
      </Modal>
      <Modal abierto={modal === "sin_capacitacion"} cerrar={cerrar} titulo="No requiere capacitación">
        <FormSinCapacitacion id={f.id} alTerminar={cerrar} cerrar={cerrar} />
      </Modal>
      {paso.tipo === "reactivar" && (
        <Modal abierto={modal === "reactivar"} cerrar={cerrar} titulo="Reactivar">
          <FormReactivar id={f.id} destino={paso.destino} alTerminar={cerrar} cerrar={cerrar} />
        </Modal>
      )}
    </section>
  );
}

/** El sistema sugiere «No contesta» después de N intentos sin respuesta; el comercial confirma. */
export function SugerenciaNoContesta({ id, etapa, intentos }: { id: string; etapa: Etapa; intentos: number }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-400/50 bg-amber-400/10 p-3 text-sm">
      <p>
        <span className="font-bold">{intentos} WhatsApp sin respuesta</span> en días distintos. ¿Lo pasas a «No contesta»?
      </p>
      <Button size="sm" variant="outline" onClick={() => setAbierto(true)}>
        Pasar a No contesta
      </Button>
      <Modal abierto={abierto} cerrar={() => setAbierto(false)} titulo="No contesta">
        <FormNoEfectivo id={id} etapa={etapa} estadoInicial="no_contesta" fijo alTerminar={() => setAbierto(false)} cerrar={() => setAbierto(false)} />
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------
// Menú secundario (⋯): nota, no efectivo, cita no hecha, responsable
// ---------------------------------------------------------------------
type Opcion = "nota" | "no_efectivo" | "cita_no_hecha" | "responsable";

export function MenuSecundario({
  f,
  esAdmin,
  equipo,
}: {
  f: DatosFicha;
  esAdmin: boolean;
  equipo: { user_id: string; correo: string; rol: "super_admin" | "comercial" }[];
}) {
  const [abierto, setAbierto] = useState(false);
  const [opcion, setOpcion] = useState<Opcion | null>(null);
  const g = grupoEtapa(f.etapa);
  const cerrada = g === "final" || g === "ya_cliente";
  const opciones: { id: Opcion; titulo: string }[] = [
    ...(!cerrada ? [{ id: "nota" as const, titulo: "Agregar nota" }] : []),
    ...((f.etapa === "agendado" || f.etapa === "capacitacion_agendada") && f.cita_id
      ? [{ id: "cita_no_hecha" as const, titulo: "La cita no se hizo" }]
      : []),
    ...(g === "proceso" ? [{ id: "no_efectivo" as const, titulo: "Pasar a no efectivo" }] : []),
    ...(esAdmin && !cerrada ? [{ id: "responsable" as const, titulo: "Cambiar responsable" }] : []),
  ];
  if (opciones.length === 0) return null;
  const cerrar = () => setOpcion(null);
  const titulos: Record<Opcion, string> = {
    nota: "Agregar nota",
    no_efectivo: "Pasar a no efectivo",
    cita_no_hecha: "La cita no se hizo",
    responsable: "Cambiar responsable",
  };

  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Más opciones"
        aria-haspopup="menu"
        aria-expanded={abierto}
        onClick={() => setAbierto((v) => !v)}
        onKeyDown={(e) => e.key === "Escape" && setAbierto(false)}
      >
        <MoreHorizontal aria-hidden />
      </Button>
      {abierto && (
        <ul role="menu" className="absolute right-0 z-30 mt-1 grid min-w-56 gap-0.5 rounded-2xl border bg-dark-gunmetal p-1.5 shadow-xl">
          {opciones.map((o) => (
            <li key={o.id} role="none">
              <button
                type="button"
                role="menuitem"
                className="w-full rounded-xl px-3 py-2.5 text-left text-sm hover:bg-white/8 focus-visible:bg-white/8 focus-visible:outline-none"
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
      <Modal abierto={opcion !== null} cerrar={cerrar} titulo={opcion ? titulos[opcion] : ""}>
        {opcion === "nota" && <FormNota id={f.id} alTerminar={cerrar} cerrar={cerrar} />}
        {opcion === "no_efectivo" && <FormNoEfectivo id={f.id} etapa={f.etapa} alTerminar={cerrar} cerrar={cerrar} />}
        {opcion === "cita_no_hecha" && f.cita_id && <FormCitaNoHecha cita={f.cita_id} alTerminar={cerrar} cerrar={cerrar} />}
        {opcion === "responsable" && <FormularioResponsable id={f.id} actual={f.responsable_id} equipo={equipo} />}
      </Modal>
    </div>
  );
}
