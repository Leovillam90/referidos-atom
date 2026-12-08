"use client";

import type { MiembroEquipo } from "@/lib/comercial/datos";
import { useEffect, useId, useMemo, useOptimistic, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import Link from "next/link";
import {
  BadgeDollarSign,
  BarChart3,
  CalendarClock,
  CircleCheck,
  ChevronRight,
  Download,
  Lock,
  MessageSquareText,
  RotateCcw,
  Search,
  Siren,
  TimerReset,
  X,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatoPesos } from "@/lib/formato";
import {
  COLUMNAS_EMBUDO,
  COLUMNAS_FUERA,
  COLUMNAS_TABLERO,
  MENSAJE_ACTIVADO,
  destinoReactivar,
  detalleEtapa,
  grupoEtapa,
  movimiento,
  numeroEtapa,
  puedeReactivar,
  soloConsulta,
  tituloCorto,
  tituloEtapa,
  type Etapa,
  type Movimiento,
} from "@/lib/comercial/etapas";
import {
  agruparPorColumna,
  aplicarFiltros,
  contadores,
  filtrosAUrl,
  resumenTablero,
  type Columna,
  type FilaComercial,
  type FiltrosComercial,
} from "@/lib/comercial/filtros";
import { avanzarEtapa } from "./acciones";
import { COLOR_ETAPA, selectClase } from "./componentes";
import { FormAgendar, FormNoEfectivo, FormReactivar, FormSinCapacitacion, Modal } from "./gestion";
import { ContenidoTarjeta, rutaFicha, type ContextoTarjeta } from "./tarjeta";

type Pendiente = { fila: FilaComercial; m: Exclude<Movimiento, { tipo: "directo" } | { tipo: "bloqueado" }> };

/** Elementos dentro de la tarjeta que no arrastran ni abren la ficha. */
const INTERACTIVO = "button, a, input, textarea, select, label, [data-sin-arrastre]";

function desdeLaTarjeta(e: React.SyntheticEvent) {
  const t = e.target as HTMLElement;
  // Los modales están en un portal: sus eventos de React suben hasta la tarjeta
  if (!(e.currentTarget as HTMLElement).contains(t)) return false;
  const control = t.closest(INTERACTIVO);
  return !control || control === e.currentTarget;
}

/** Con el teclado, las flechas saltan de columna en columna (y entre las dos filas de columnas). */
const coordenadasTeclado: KeyboardCoordinateGetter = (event, { context }) => {
  const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[event.code];
  const actual = context.collisionRect;
  if (!dir || !actual) return;
  event.preventDefault();
  const cx = actual.left + actual.width / 2;
  const cy = actual.top + Math.min(actual.height, 80) / 2;
  let mejor: { x: number; y: number; d: number } | null = null;
  for (const [, r] of context.droppableRects) {
    const rx = r.left + r.width / 2;
    const ry = r.top + 40;
    const dentro = cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
    if (dentro) continue;
    const mismaFila = cy >= r.top - 8 && cy <= r.bottom + 8;
    const ok = dir[0] !== 0 ? mismaFila && Math.sign(rx - cx) === dir[0] : Math.sign(ry - cy) === dir[1] && !mismaFila;
    if (!ok) continue;
    const d = dir[0] !== 0 ? Math.abs(rx - cx) : Math.abs(ry - cy) * 4 + Math.abs(rx - cx);
    if (!mejor || d < mejor.d) mejor = { x: r.left + (r.width - actual.width) / 2, y: r.top + 52, d };
  }
  return mejor ? { x: mejor.x, y: mejor.y } : undefined;
};

/** Con el mouse: donde está el puntero; con el teclado: la columna que más toca la tarjeta. */
const colision: CollisionDetection = (args) => {
  const p = pointerWithin(args);
  return p.length > 0 ? p : rectIntersection(args);
};

/** La columna siguiente (botón «Siguiente paso» del celular). */
function siguienteColumna(f: FilaComercial, esAdmin: boolean): { hacia: Etapa; texto: string } | null {
  switch (f.etapa) {
    case "contactado":
      return { hacia: "agendado", texto: "Agendar cita" };
    case "agendado":
      return { hacia: "presentacion_hecha", texto: "Presentación hecha" };
    case "presentacion_hecha":
      return { hacia: "en_activacion", texto: "Pasar a En activación" };
    case "activado":
      return { hacia: "capacitacion_agendada", texto: "Agendar capacitación" };
    case "capacitacion_agendada":
      return { hacia: "capacitado", texto: "Capacitación realizada" };
    default:
      return grupoEtapa(f.etapa) === "no_efectivo" && puedeReactivar(f.etapa, esAdmin)
        ? { hacia: destinoReactivar(f.etapa_previa), texto: "Reactivar" }
        : null;
  }
}

export function Embudo({
  filas,
  filtrosIniciales,
  equipo,
  contexto,
}: {
  filas: FilaComercial[];
  filtrosIniciales: FiltrosComercial;
  equipo: MiembroEquipo[];
  contexto: ContextoTarjeta;
}) {
  const router = useRouter();
  const ids = useId();
  const { esAdmin, ahora } = contexto;
  const [filtros, setFiltros] = useState(filtrosIniciales);
  // Un enlace (ej. «Pagos informados») cambió la URL: se toman sus filtros
  const claveInicial = filtrosAUrl(filtrosIniciales);
  const [previa, setPrevia] = useState(claveInicial);
  if (previa !== claveInicial) {
    setPrevia(claveInicial);
    setFiltros(filtrosIniciales);
  }
  const [optimistas, mover] = useOptimistic(filas, (estado, m: { id: string; etapa: Etapa }) =>
    estado.map((r) => (r.referido_id === m.id ? { ...r, etapa: m.etapa, etapa_desde: new Date().toISOString(), plazo_vence_en: null } : r)),
  );
  const [, iniciar] = useTransition();
  const [activo, setActivo] = useState<FilaComercial | null>(null);
  const [pendiente, setPendiente] = useState<Pendiente | null>(null);
  const [aviso, setAviso] = useState<{ texto: string; error: boolean } | null>(null);
  const [pestana, setPestana] = useState<Etapa | "fuera">("nuevo");
  const arrastrando = useRef(false);
  const ultimoArrastre = useRef(0);

  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => setAviso(null), 7000);
    return () => clearTimeout(t);
  }, [aviso]);

  const cambiarFiltros = (f: FiltrosComercial) => {
    setFiltros(f);
    window.history.replaceState(null, "", `/admin/comercial${filtrosAUrl(f)}`);
  };

  const visibles = useMemo(() => aplicarFiltros(optimistas, filtros, ahora), [optimistas, filtros, ahora]);
  // Contadores y resumen: con el buscador y el responsable, sin los filtros de los propios contadores
  const base = useMemo(() => aplicarFiltros(optimistas, { ...filtros, soloVencidos: false, citasHoy: false }, ahora),
    [optimistas, filtros, ahora]);
  const c = useMemo(() => contadores(base, ahora), [base, ahora]);
  const resumen = useMemo(
    () => resumenTablero(aplicarFiltros(base, { ...filtros, q: "", soloVencidos: false, citasHoy: false, pagoInformado: false }, ahora), ahora),
    [base, filtros, ahora],
  );
  const pagos = useMemo(() => optimistas.filter((r) => r.pago_informado_en).length, [optimistas]);
  const columnas = useMemo(() => agruparPorColumna(visibles, COLUMNAS_TABLERO, ahora), [visibles, ahora]);
  const columnasFuera = useMemo(() => agruparPorColumna(visibles, COLUMNAS_FUERA, ahora), [visibles, ahora]);
  // «Ya cliente» está fuera del embudo y solo lo ve el super admin
  const columnasCliente = useMemo(
    () => (esAdmin ? agruparPorColumna(visibles, ["ya_cliente"], ahora) : []),
    [visibles, ahora, esAdmin],
  );

  const abrir = (id: string) => {
    if (Date.now() - ultimoArrastre.current < 250) return;
    router.push(rutaFicha(id), { scroll: false });
  };

  /** Lo que pasa al soltar una tarjeta en otra columna (o al tocar «Siguiente paso»). */
  const intentar = (fila: FilaComercial, hacia: Etapa) => {
    const m = movimiento(fila, hacia, esAdmin);
    if (!m) return;
    const nombre = fila.nombre ?? fila.correo;
    if (m.tipo === "bloqueado") {
      setAviso({ texto: m.mensaje, error: true });
      return;
    }
    if (m.tipo === "directo") {
      if (m.etapa === "presentacion_hecha" || m.etapa === "capacitado") {
        if (!fila.cita_inicio || new Date(fila.cita_inicio).getTime() > Date.now()) {
          setAviso({ texto: "Se puede marcar después de la hora de la cita", error: true });
          return;
        }
      }
      iniciar(async () => {
        mover({ id: fila.referido_id, etapa: m.etapa });
        const r = await avanzarEtapa(fila.referido_id, m.etapa);
        setAviso({ texto: r.ok ? `${nombre}: ${r.mensaje}` : (r.mensaje ?? "No se pudo mover."), error: !r.ok });
      });
      return;
    }
    setPendiente({ fila, m });
  };

  const sensores = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: coordenadasTeclado,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const porId = useMemo(() => new Map(optimistas.map((r) => [r.referido_id, r])), [optimistas]);
  const nombreDe = (id: unknown) => {
    const r = porId.get(String(id));
    return r?.nombre ?? r?.correo ?? "la tarjeta";
  };

  const alEmpezar = (e: DragStartEvent) => {
    arrastrando.current = true;
    setActivo(porId.get(String(e.active.id)) ?? null);
  };
  const alSoltar = (e: DragEndEvent) => {
    arrastrando.current = false;
    ultimoArrastre.current = Date.now();
    setActivo(null);
    const fila = porId.get(String(e.active.id));
    if (fila && e.over) intentar(fila, e.over.id as Etapa);
  };

  const cerrarModal = () => setPendiente(null);
  const tituloModal = (p: Pendiente) => {
    const n = p.fila.nombre ?? p.fila.correo;
    switch (p.m.tipo) {
      case "cita":
        return p.m.cita === "capacitacion" ? `Agendar capacitación · ${n}` : `Agendar la presentación · ${n}`;
      case "no_efectivo":
        return `${tituloEtapa(p.m.estado)} · ${n}`;
      case "sin_capacitacion":
        return `No requiere capacitación · ${n}`;
      case "reactivar":
        return `Reactivar · ${n}`;
    }
  };

  const tarjetaProps = { c: contexto, abrir, arrastrando, desactivada: Boolean(pendiente) };

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      {/* Título con contadores y acciones a la derecha (siempre visibles, sin desplazarse) */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="grid min-w-0 gap-1">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">{esAdmin ? "Embudo comercial" : "Mis referidos"}</h1>
          <p className="text-sm text-muted-foreground">
            Solo WhatsApp. <span className="hidden md:inline">Arrastra la tarjeta a la etapa siguiente o tócala para ver su ficha.</span>
            <span className="md:hidden">Elige la etapa y toca la tarjeta para ver su ficha.</span>
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <div className="flex flex-wrap justify-end gap-2" role="group" aria-label="Contadores (tócalos para filtrar)">
            <Contador
              icono={<Siren className="size-4" aria-hidden />}
              titulo="Vencidos"
              n={c.vencidos}
              alerta
              activo={filtros.soloVencidos}
              onClick={() => cambiarFiltros({ ...filtros, soloVencidos: !filtros.soloVencidos })}
            />
            <Contador icono={<TimerReset className="size-4" aria-hidden />} titulo="Vencen hoy" n={c.vencenHoy} />
            <Contador
              icono={<CalendarClock className="size-4" aria-hidden />}
              titulo="Citas hoy"
              n={c.citasHoy}
              activo={filtros.citasHoy}
              onClick={() => cambiarFiltros({ ...filtros, citasHoy: !filtros.citasHoy })}
            />
            {esAdmin && (pagos > 0 || filtros.pagoInformado) && (
              <Contador
                icono={<BadgeDollarSign className="size-4" aria-hidden />}
                titulo="Pagos informados"
                n={pagos}
                destacado
                activo={filtros.pagoInformado}
                onClick={() => cambiarFiltros({ ...filtros, pagoInformado: !filtros.pagoInformado })}
              />
            )}
          </div>
          {esAdmin && (
            <div className="flex flex-wrap gap-2">
              <Link href="/admin/comercial/metricas" className={buttonVariants({ variant: "outline", size: "sm", className: "h-10" })}>
                <BarChart3 aria-hidden /> Métricas
              </Link>
              <Link href="/admin/comercial/plantillas" className={buttonVariants({ variant: "outline", size: "sm", className: "h-10" })}>
                <MessageSquareText aria-hidden /> Plantillas
              </Link>
              <a href={`/admin/comercial/exportar${filtrosAUrl(filtros)}`} className={buttonVariants({ variant: "outline", size: "sm", className: "h-10" })}>
                <Download aria-hidden /> Exportar
              </a>
            </div>
          )}
        </div>
      </div>

      {/* Filtros: buscador y responsable */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-56 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            aria-label="Buscar referido"
            placeholder="Buscar nombre, correo o celular"
            value={filtros.q}
            onChange={(e) => cambiarFiltros({ ...filtros, q: e.target.value.slice(0, 80) })}
            className="h-10 pl-9"
          />
        </div>
        {esAdmin && (
          <select
            aria-label="Responsable"
            value={filtros.responsable}
            onChange={(e) => cambiarFiltros({ ...filtros, responsable: e.target.value })}
            className={cn(selectClase, "h-10 w-auto max-w-full min-w-0 sm:min-w-44")}
          >
            <option value="todos">Todos los responsables</option>
            <option value="sin">Sin asignar</option>
            {equipo.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.nombre_visible ?? m.correo}
              </option>
            ))}
          </select>
        )}
      </div>

      <p
        role={aviso?.error ? "alert" : "status"}
        aria-live="polite"
        className={cn(
          "min-h-5 text-sm",
          aviso?.error ? "font-bold text-destructive" : "text-sea-green",
        )}
      >
        {aviso?.texto}
      </p>

      {/* Tableta y escritorio: cuadrícula numerada con arrastrar y soltar (mouse, toque y teclado), sin desplazamiento horizontal */}
      <div className="hidden min-w-0 gap-5 md:grid md:grid-cols-[minmax(0,1fr)]">
        <DndContext
          // Id estable: sin él, dnd-kit numera sus textos de ayuda con un contador global y no coinciden servidor y navegador
          id={`${ids}-dnd`}
          sensors={sensores}
          collisionDetection={colision}
          onDragStart={alEmpezar}
          onDragEnd={alSoltar}
          onDragCancel={() => {
            arrastrando.current = false;
            ultimoArrastre.current = Date.now();
            setActivo(null);
          }}
          accessibility={{
            screenReaderInstructions: {
              draggable:
                "Enter abre la ficha. Para moverla: Espacio la toma, las flechas cambian de columna, Espacio o Enter la sueltan y Escape cancela.",
            },
            announcements: {
              onDragStart: ({ active }) => `Tomaste a ${nombreDe(active.id)}.`,
              onDragOver: ({ active, over }) =>
                over ? `${nombreDe(active.id)} sobre «${tituloEtapa(String(over.id))}».` : `${nombreDe(active.id)} fuera de las columnas.`,
              onDragEnd: ({ active, over }) =>
                over ? `Soltaste a ${nombreDe(active.id)} en «${tituloEtapa(String(over.id))}».` : `Soltaste a ${nombreDe(active.id)}.`,
              onDragCancel: ({ active }) => `Cancelado: ${nombreDe(active.id)} no se movió.`,
            },
          }}
        >
          {/* ≥1280 px: 5 columnas por fila (1–5 arriba; 6–8, el otro cierre y el resumen abajo). 768–1279 px: 3 por fila. */}
          <section aria-label="Embudo" className="grid min-w-0 grid-cols-3 gap-3 xl:grid-cols-5">
            {columnas.map((col, i) => (
              <ColumnaDestino
                key={col.etapa}
                etapa={col.etapa}
                n={col.filas.length}
                bonos={esAdmin ? col.bonos : null}
                activo={activo}
                esAdmin={esAdmin}
                flecha={i < COLUMNAS_EMBUDO.length - 1 ? claseFlecha(i) : null}
                cierre={col.etapa === "no_requiere_capacitacion"}
              >
                {col.filas.map((r) => (
                  <TarjetaArrastrable key={r.referido_id} r={r} {...tarjetaProps} />
                ))}
              </ColumnaDestino>
            ))}
            <TarjetaResumen resumen={resumen} esAdmin={esAdmin} />
          </section>

          <FranjaNoEfectivos
            columnas={[...columnasFuera, ...columnasCliente]}
            activo={activo}
            esAdmin={esAdmin}
            tarjeta={tarjetaProps}
            reactivar={(r) => intentar(r, destinoReactivar(r.etapa_previa))}
          />

          <DragOverlay dropAnimation={null}>{activo ? <ContenidoTarjeta r={activo} c={contexto} arrastrando /> : null}</DragOverlay>
        </DndContext>
      </div>

      {/* Celular: pestañas numeradas por etapa (sin desplazamiento) y botón «Siguiente paso» (sin arrastrar) */}
      <div className="grid min-w-0 gap-3 md:hidden">
        <nav aria-label="Etapas">
          <div role="tablist" className="flex flex-wrap gap-1.5">
            {[...columnas.map((col) => ({ id: col.etapa as Etapa | "fuera", titulo: tituloCorto(col.etapa), n: col.filas.length })),
              { id: "fuera" as const, titulo: "No efectivos", n: [...columnasFuera, ...columnasCliente].reduce((s, col) => s + col.filas.length, 0) }].map((p) => {
              const sel = pestana === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={sel}
                  aria-controls={`${ids}-panel`}
                  onClick={() => setPestana(p.id)}
                  className={cn(
                    "flex h-9 items-center gap-1.5 rounded-full border px-2.5 text-sm whitespace-nowrap",
                    sel ? "border-sea-green bg-sea-green/15 font-bold" : "border-white/15",
                  )}
                >
                  {p.id !== "fuera" && <NumeroEtapa etapa={p.id} />}
                  {p.titulo}
                  {p.id === "activado" && <Lock className="size-3" aria-label="bloqueada" />}
                  <span className="tabular-nums opacity-70">{p.n}</span>
                </button>
              );
            })}
          </div>
        </nav>
        <div id={`${ids}-panel`} role="tabpanel" className="grid gap-3">
          {pestana === "activado" && <p className="text-xs text-muted-foreground">{MENSAJE_ACTIVADO}.</p>}
          {(pestana === "fuera" ? [...columnasFuera, ...columnasCliente] : columnas.filter((col) => col.etapa === pestana)).map((col) =>
            col.filas.length === 0 ? (
              pestana === "fuera" ? null : (
                <p key={col.etapa} className="py-8 text-center text-sm text-muted-foreground">
                  No hay referidos en «{tituloEtapa(col.etapa)}».
                </p>
              )
            ) : (
              <div key={col.etapa} className="grid gap-2">
                {pestana === "fuera" && <h3 className="text-sm font-bold">{tituloEtapa(col.etapa)} ({col.filas.length})</h3>}
                <ul className="grid gap-2">
                  {col.filas.map((r) => {
                    const sig = siguienteColumna(r, esAdmin);
                    return (
                      <li key={r.referido_id}>
                        <ContenidoTarjeta
                          r={r}
                          c={contexto}
                          pie={
                            sig && (
                              <Button size="xs" onClick={() => intentar(r, sig.hacia)}>
                                {sig.texto} <ChevronRight aria-hidden />
                              </Button>
                            )
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              </div>
            ),
          )}
          {pestana === "fuera" && [...columnasFuera, ...columnasCliente].every((col) => col.filas.length === 0) && (
            <p className="py-8 text-center text-sm text-muted-foreground">No hay referidos aquí.</p>
          )}
        </div>
        <TarjetaResumen resumen={resumen} esAdmin={esAdmin} />
      </div>

      {/* Datos que pide el movimiento (cita, motivo, nota) */}
      <Modal abierto={pendiente !== null} cerrar={cerrarModal} titulo={pendiente ? tituloModal(pendiente) : ""}>
        {pendiente?.m.tipo === "cita" && (
          <FormAgendar
            id={pendiente.fila.referido_id}
            tipo={pendiente.m.cita}
            enlacePorDefecto={contexto.enlaceCita}
            alTerminar={cerrarModal}
            cerrar={cerrarModal}
          />
        )}
        {pendiente?.m.tipo === "no_efectivo" && (
          <FormNoEfectivo
            id={pendiente.fila.referido_id}
            etapa={pendiente.fila.etapa}
            estadoInicial={pendiente.m.estado}
            fijo
            alTerminar={cerrarModal}
            cerrar={cerrarModal}
          />
        )}
        {pendiente?.m.tipo === "sin_capacitacion" && (
          <FormSinCapacitacion id={pendiente.fila.referido_id} alTerminar={cerrarModal} cerrar={cerrarModal} />
        )}
        {pendiente?.m.tipo === "reactivar" && (
          <FormReactivar id={pendiente.fila.referido_id} destino={pendiente.m.destino} alTerminar={cerrarModal} cerrar={cerrarModal} />
        )}
      </Modal>
    </div>
  );
}

/**
 * Contador del encabezado. Con onClick funciona como filtro (aria-pressed):
 * así «Vencidos» y «Citas hoy» aparecen una sola vez, con su número.
 */
function Contador({
  icono,
  titulo,
  n,
  alerta = false,
  destacado = false,
  activo = false,
  onClick,
}: {
  icono: React.ReactNode;
  titulo: string;
  n: number;
  alerta?: boolean;
  destacado?: boolean;
  activo?: boolean;
  onClick?: () => void;
}) {
  const clase = cn(
    "flex h-10 items-center gap-1.5 rounded-full border border-white/15 px-3 text-xs whitespace-nowrap transition-colors",
    alerta && n > 0 && "border-destructive/60 bg-destructive/10 text-destructive",
    destacado && n > 0 && "border-steel-pink/60 bg-steel-pink/10 text-[#f0a8f7]",
    onClick && "cursor-pointer hover:bg-white/8 focus-visible:ring-2 focus-visible:ring-sea-green focus-visible:outline-none",
    activo && "border-sea-green bg-sea-green/15 text-foreground ring-1 ring-sea-green",
  );
  const contenido = (
    <>
      {icono}
      <span className="text-base font-black tabular-nums">{n}</span>
      <span>{titulo}</span>
      {activo && <X className="size-3.5" aria-hidden />}
    </>
  );
  if (!onClick) return <div className={clase}>{contenido}</div>;
  return (
    <button
      type="button"
      className={clase}
      aria-pressed={activo}
      title={activo ? `Quitar el filtro «${titulo}»` : `Ver solo «${titulo}»`}
      onClick={onClick}
    >
      {contenido}
    </button>
  );
}

/**
 * Flecha entre una etapa y la siguiente (en el espacio entre columnas). No
 * se dibuja al final de una fila: con 3 columnas (768–1279 px) cada 3, con
 * 5 (≥1280 px) cada 5.
 */
function claseFlecha(i: number) {
  const finFila3 = (i + 1) % 3 === 0;
  const finFila5 = (i + 1) % 5 === 0;
  return cn("grid", finFila3 && "md:hidden xl:grid", finFila5 && "xl:hidden");
}

/** Número de la etapa en un círculo de su color (✓ para «No requiere capacitación»). */
function NumeroEtapa({ etapa, className }: { etapa: Etapa; className?: string }) {
  const n = numeroEtapa(etapa);
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-full text-[0.7rem] leading-none font-black tabular-nums",
        COLOR_ETAPA[etapa]?.punto,
        // Azul y magenta (oscuros): número blanco; verdes (claros): número oscuro
        grupoEtapa(etapa) === "proceso" ? "text-white" : "text-dark-gunmetal",
        className,
      )}
    >
      {n ?? <CircleCheck className="size-3.5" />}
    </span>
  );
}

/** Tarjetas que se ven sin desplegar la columna. */
const VISIBLES_POR_COLUMNA = 3;

function ColumnaDestino({
  etapa,
  n,
  bonos,
  activo,
  esAdmin,
  flecha = null,
  cierre = false,
  children,
}: {
  etapa: Etapa;
  n: number;
  bonos: number | null;
  activo: FilaComercial | null;
  esAdmin: boolean;
  /** Clases de la flecha hacia la etapa siguiente (null = sin flecha) */
  flecha?: string | null;
  /** Cierre exitoso junto a «Capacitado» (borde punteado) */
  cierre?: boolean;
  children: React.ReactNode[];
}) {
  const { setNodeRef, isOver } = useDroppable({ id: etapa });
  const [todas, setTodas] = useState(false);
  const m = activo ? movimiento(activo, etapa, esAdmin) : null;
  const valido = Boolean(m && m.tipo !== "bloqueado");
  const bloqueada = etapa === "activado";
  const numero = numeroEtapa(etapa);
  const ocultas = Math.max(0, children.length - VISIBLES_POR_COLUMNA);
  return (
    <div className="relative min-w-0">
      <div
        ref={setNodeRef}
        role="group"
        aria-label={`${numero ? `${numero}. ` : ""}${tituloEtapa(etapa)}: ${n}`}
        className={cn(
          "flex h-full min-w-0 flex-col rounded-3xl border border-white/8 bg-white/[0.03] transition-colors",
          cierre && "border-dashed border-sea-green/30",
          activo && valido && "border-sea-green/60 bg-sea-green/5",
          isOver && valido && "border-sea-green bg-sea-green/10",
          isOver && m?.tipo === "bloqueado" && "border-destructive/70 bg-destructive/10",
        )}
      >
        <header className="grid gap-1 border-b border-white/8 p-3">
          <div className="flex min-w-0 items-center gap-2">
            <NumeroEtapa etapa={etapa} />
            <h3 className="line-clamp-2 min-w-0 text-sm leading-tight font-black" title={tituloEtapa(etapa)}>
              {tituloEtapa(etapa)}
            </h3>
            {bloqueada && <Lock className="size-3.5 shrink-0 text-sea-green" aria-label="bloqueada" />}
            {etapa === "capacitado" && <CircleCheck className="size-3.5 shrink-0 text-sea-green" aria-label="cierre exitoso" />}
            <span className="ml-auto rounded-full bg-white/8 px-2 py-0.5 text-xs font-bold tabular-nums">{n}</span>
          </div>
          <p className={cn("line-clamp-2 text-xs text-muted-foreground", bloqueada && "text-sea-green/90")}>
            {bloqueada ? MENSAJE_ACTIVADO : detalleEtapa(etapa)}
          </p>
          {bonos !== null && bonos > 0 && (
            <p className="text-xs font-bold text-sea-green tabular-nums" title="Suma de bonos estimados (solo super admin)">
              Bonos: {formatoPesos(bonos)}
            </p>
          )}
        </header>
        {/* Se ven 3; «Ver N más» muestra el resto con desplazamiento vertical dentro de la columna */}
        <div
          className={cn(
            "grid content-start gap-2 p-2",
            todas && "max-h-[min(36rem,70dvh)] overflow-y-auto overscroll-contain",
          )}
        >
          {todas ? children : children.slice(0, VISIBLES_POR_COLUMNA)}
          {n === 0 && <p className="px-2 py-6 text-center text-xs text-muted-foreground">Sin referidos</p>}
        </div>
        {ocultas > 0 && (
          <div className="border-t border-white/8 p-1.5 text-center">
            <Button variant="ghost" size="xs" aria-expanded={todas} onClick={() => setTodas((t) => !t)}>
              {todas ? "Ver menos" : `Ver ${ocultas} más`}
            </Button>
          </div>
        )}
      </div>
      {flecha && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-5 -right-[0.95rem] z-10 hidden size-5 place-items-center rounded-full border border-white/15 bg-dark-gunmetal text-muted-foreground",
            flecha,
          )}
        >
          <ChevronRight className="size-3.5" />
        </span>
      )}
    </div>
  );
}

/** Ficha de la franja de no efectivos: contador, destino al soltar y botón que despliega su lista. */
function FichaNoEfectivo({
  etapa,
  n,
  activo,
  esAdmin,
  abierta,
  controla,
  onClick,
}: {
  etapa: Etapa;
  n: number;
  activo: FilaComercial | null;
  esAdmin: boolean;
  abierta: boolean;
  controla: string;
  onClick: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: etapa });
  const m = activo ? movimiento(activo, etapa, esAdmin) : null;
  const valido = Boolean(m && m.tipo !== "bloqueado");
  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={onClick}
      aria-expanded={abierta}
      aria-controls={abierta ? controla : undefined}
      title={detalleEtapa(etapa)}
      className={cn(
        "flex h-9 items-center gap-1.5 rounded-full border border-white/15 px-3 text-xs whitespace-nowrap transition-colors hover:bg-white/8 focus-visible:ring-2 focus-visible:ring-sea-green focus-visible:outline-none",
        n === 0 && !abierta && !(activo && valido) && "opacity-50",
        etapa === "ya_cliente" && "border-dashed",
        abierta && "border-sea-green bg-sea-green/15 font-bold",
        activo && valido && "border-sea-green/60 bg-sea-green/5 opacity-100",
        isOver && valido && "border-sea-green bg-sea-green/20",
        isOver && m?.tipo === "bloqueado" && "border-destructive/70 bg-destructive/10",
      )}
    >
      <span className={cn("size-2 rounded-full", COLOR_ETAPA[etapa].punto)} aria-hidden />
      {tituloCorto(etapa)}
      <span className="font-black tabular-nums">{n}</span>
    </button>
  );
}

type PropsTarjeta = Omit<React.ComponentProps<typeof TarjetaArrastrable>, "r" | "pie">;

/**
 * No efectivos: una franja de fichas con contador (atenuadas en 0). Se
 * puede soltar una tarjeta del embudo en una ficha (pide el motivo) y al
 * tocarla se despliega debajo su lista, con «Reactivar» cuando aplica.
 */
function FranjaNoEfectivos({
  columnas,
  activo,
  esAdmin,
  tarjeta,
  reactivar,
}: {
  columnas: Columna[];
  activo: FilaComercial | null;
  esAdmin: boolean;
  tarjeta: PropsTarjeta;
  reactivar: (r: FilaComercial) => void;
}) {
  const ids = useId();
  const [abierta, setAbierta] = useState<Etapa | null>(null);
  const listaAbierta = columnas.find((col) => col.etapa === abierta) ?? null;
  return (
              <section aria-labelledby={`${ids}-fuera`} className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`${ids}-fuera`} className="mr-1 text-xs font-black tracking-[0.14em] text-muted-foreground uppercase">
          No efectivos
        </h2>
        {columnas.map((col) => (
          <FichaNoEfectivo
            key={col.etapa}
            etapa={col.etapa}
            n={col.filas.length}
            activo={activo}
            esAdmin={esAdmin}
            abierta={abierta === col.etapa}
            controla={`${ids}-lista-fuera`}
            onClick={() => setAbierta((a) => (a === col.etapa ? null : col.etapa))}
          />
        ))}
      </div>
      {listaAbierta && (
        <div id={`${ids}-lista-fuera`} className="grid min-w-0 gap-2 rounded-3xl border border-white/8 bg-white/[0.03] p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="grid gap-0.5">
              <h3 className="text-sm font-black">
                {tituloEtapa(listaAbierta.etapa)} ({listaAbierta.filas.length})
              </h3>
              <p className="text-xs text-muted-foreground">{detalleEtapa(listaAbierta.etapa)}</p>
            </div>
            <Button variant="ghost" size="icon-sm" aria-label="Cerrar la lista" onClick={() => setAbierta(null)}>
              <X aria-hidden />
            </Button>
          </div>
          {listaAbierta.filas.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">Sin referidos</p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-2">
              {listaAbierta.filas.map((r) => (
                <TarjetaArrastrable
                  key={r.referido_id}
                  r={r}
                  {...tarjeta}
                  pie={
                    // «Reactivar»: vuelve a su etapa anterior (con nota)
                    puedeReactivar(r.etapa, esAdmin) && (
                      <Button size="xs" variant="outline" onClick={() => reactivar(r)}>
                        <RotateCcw aria-hidden /> Reactivar
                      </Button>
                    )
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Resumen del tablero: activados este mes, capacitados y conversión Nuevo → Activado (montos solo para el super admin). */
function TarjetaResumen({ resumen, esAdmin }: { resumen: ReturnType<typeof resumenTablero>; esAdmin: boolean }) {
  return (
    <section
      aria-label="Resumen"
      className="grid min-w-0 content-start gap-3 rounded-3xl border border-sea-green/25 bg-sea-green/[0.06] p-3"
    >
      <h3 className="text-xs font-black tracking-[0.14em] text-muted-foreground uppercase">Resumen</h3>
      <dl className="grid gap-2.5 text-sm">
        <div className="grid gap-0.5">
          <dt className="text-xs text-muted-foreground">Activados este mes</dt>
          <dd className="text-2xl leading-none font-black tabular-nums">{resumen.activadosMes}</dd>
          {esAdmin && resumen.bonosMes > 0 && (
            <dd className="text-xs font-bold text-sea-green tabular-nums" title="Bonos estimados (solo super admin)">
              Bonos: {formatoPesos(resumen.bonosMes)}
            </dd>
          )}
        </div>
        <div className="grid gap-0.5">
          <dt className="text-xs text-muted-foreground">Capacitados</dt>
          <dd className="text-lg leading-none font-black tabular-nums">{resumen.capacitados}</dd>
        </div>
        <div className="grid gap-0.5">
          <dt className="text-xs text-muted-foreground">Conversión Nuevo → Activado</dt>
          <dd className="text-lg leading-none font-black tabular-nums">
            {resumen.conversion === null ? "—" : `${resumen.conversion} %`}
          </dd>
          <dd className="text-xs text-muted-foreground tabular-nums">
            {resumen.activados} de {resumen.total}
          </dd>
        </div>
      </dl>
    </section>
  );
}

function TarjetaArrastrable({
  r,
  c,
  abrir,
  arrastrando,
  desactivada,
  pie,
}: {
  r: FilaComercial;
  c: ContextoTarjeta;
  abrir: (id: string) => void;
  arrastrando: React.RefObject<boolean>;
  desactivada: boolean;
  pie?: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: r.referido_id,
    disabled: soloConsulta(r.etapa) || desactivada,
  });
  // Solo arrastra desde la tarjeta misma (no desde sus botones ni desde un modal abierto encima)
  const escuchas = Object.fromEntries(
    Object.entries(listeners ?? {}).map(([k, fn]) => [
      k,
      (e: React.SyntheticEvent) => {
        if (desdeLaTarjeta(e)) (fn as (e: React.SyntheticEvent) => void)(e);
      },
    ]),
  );
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...escuchas}
      aria-roledescription="tarjeta"
      aria-label={`${r.nombre ?? r.correo}, ${tituloEtapa(r.etapa)}`}
      onClick={(e) => {
        if (desdeLaTarjeta(e)) abrir(r.referido_id);
      }}
      onKeyDown={(e) => {
        escuchas.onKeyDown?.(e);
        if (e.key === "Enter" && !arrastrando.current && desdeLaTarjeta(e) && !e.defaultPrevented) abrir(r.referido_id);
      }}
      className={cn(
        "min-w-0 cursor-grab touch-manipulation rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-sea-green active:cursor-grabbing",
        isDragging && "opacity-40",
      )}
    >
      <ContenidoTarjeta r={r} c={c} pie={pie} />
    </div>
  );
}
