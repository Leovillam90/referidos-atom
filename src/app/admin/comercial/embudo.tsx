"use client";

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
import { CalendarClock, ChevronRight, Lock, Search, Siren, TimerReset, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatoPesos } from "@/lib/formato";
import {
  COLUMNAS_EMBUDO,
  COLUMNAS_FUERA,
  MENSAJE_ACTIVADO,
  destinoReactivar,
  detalleEtapa,
  grupoEtapa,
  movimiento,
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
  equipo: { user_id: string; correo: string; rol: "super_admin" | "comercial" }[];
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
  const c = useMemo(() => contadores(aplicarFiltros(optimistas, { ...filtros, soloVencidos: false, citasHoy: false }, ahora), ahora),
    [optimistas, filtros, ahora]);
  const fuera = COLUMNAS_FUERA.filter((e) => e !== "ya_cliente" || esAdmin);
  const columnas = useMemo(() => agruparPorColumna(visibles, COLUMNAS_EMBUDO, ahora), [visibles, ahora]);
  const columnasFuera = useMemo(() => agruparPorColumna(visibles, fuera, ahora), [visibles, ahora, fuera.length]); // eslint-disable-line react-hooks/exhaustive-deps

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
    <div className="grid gap-4">
      {/* Barra superior: buscador, responsable, filtros rápidos y contadores */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-52 flex-1 sm:max-w-xs">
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
            className={cn(selectClase, "h-10 w-auto min-w-44")}
          >
            <option value="todos">Todos los responsables</option>
            <option value="sin">Sin asignar</option>
            {equipo.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.correo}
              </option>
            ))}
          </select>
        )}
        <Interruptor activo={filtros.soloVencidos} onClick={() => cambiarFiltros({ ...filtros, soloVencidos: !filtros.soloVencidos })}>
          Solo vencidos
        </Interruptor>
        <Interruptor activo={filtros.citasHoy} onClick={() => cambiarFiltros({ ...filtros, citasHoy: !filtros.citasHoy })}>
          Citas hoy
        </Interruptor>
        {filtros.pagoInformado && (
          <Interruptor activo onClick={() => cambiarFiltros({ ...filtros, pagoInformado: false })}>
            Pago informado <X className="size-3.5" aria-hidden />
          </Interruptor>
        )}
        <div className="ml-auto flex gap-2" aria-label="Contadores" role="group">
          <Contador icono={<Siren className="size-4" aria-hidden />} titulo="Vencidos" n={c.vencidos} alerta />
          <Contador icono={<TimerReset className="size-4" aria-hidden />} titulo="Vencen hoy" n={c.vencenHoy} />
          <Contador icono={<CalendarClock className="size-4" aria-hidden />} titulo="Citas hoy" n={c.citasHoy} />
        </div>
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

      {/* Escritorio: tablero con arrastrar y soltar (mouse, toque y teclado) */}
      <div className="hidden md:block">
        <DndContext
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
          <section aria-label="Embudo" className="-mx-1 overflow-x-auto px-1 pb-3">
            <div className="flex min-w-max gap-3">
              {columnas.map((col) => (
                <ColumnaDestino key={col.etapa} etapa={col.etapa} n={col.filas.length} bonos={esAdmin ? col.bonos : null} activo={activo} esAdmin={esAdmin}>
                  {col.filas.map((r) => (
                    <TarjetaArrastrable key={r.referido_id} r={r} {...tarjetaProps} />
                  ))}
                </ColumnaDestino>
              ))}
            </div>
          </section>

          <section aria-labelledby={`${ids}-fuera`} className="grid gap-2">
            <h2 id={`${ids}-fuera`} className="text-xs font-black tracking-[0.14em] text-muted-foreground uppercase">
              No efectivos y cierres sin capacitación
            </h2>
            <div className="-mx-1 overflow-x-auto px-1 pb-3">
              <div className="flex min-w-max gap-3">
                {columnasFuera.map((col) => (
                  <ColumnaDestino key={col.etapa} etapa={col.etapa} n={col.filas.length} bonos={null} activo={activo} esAdmin={esAdmin} angosta>
                    {col.filas.map((r) => (
                      <TarjetaArrastrable key={r.referido_id} r={r} {...tarjetaProps} />
                    ))}
                  </ColumnaDestino>
                ))}
              </div>
            </div>
          </section>

          <DragOverlay dropAnimation={null}>{activo ? <ContenidoTarjeta r={activo} c={contexto} arrastrando /> : null}</DragOverlay>
        </DndContext>
      </div>

      {/* Celular: pestañas por etapa y botón «Siguiente paso» (sin arrastrar) */}
      <div className="grid gap-3 md:hidden">
        <nav aria-label="Etapas" className="-mx-4 snap-x overflow-x-auto px-4 pb-1">
          <div role="tablist" className="flex w-max gap-1.5">
            {[...columnas.map((col) => ({ id: col.etapa as Etapa | "fuera", titulo: tituloCorto(col.etapa), n: col.filas.length })),
              { id: "fuera" as const, titulo: "No efectivos", n: columnasFuera.reduce((s, col) => s + col.filas.length, 0) }].map((p) => {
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
                    "flex h-10 snap-start items-center gap-1.5 rounded-full border px-3.5 text-sm whitespace-nowrap",
                    sel ? "border-sea-green bg-sea-green/15 font-bold" : "border-white/15",
                  )}
                >
                  {p.id !== "fuera" && <span className={cn("size-2 rounded-full", COLOR_ETAPA[p.id].punto)} aria-hidden />}
                  {p.id === "activado" && <Lock className="size-3" aria-hidden />}
                  {p.titulo} <span className="tabular-nums opacity-70">{p.n}</span>
                </button>
              );
            })}
          </div>
        </nav>
        <div id={`${ids}-panel`} role="tabpanel" className="grid gap-3">
          {pestana === "activado" && <p className="text-xs text-muted-foreground">{MENSAJE_ACTIVADO}.</p>}
          {(pestana === "fuera" ? columnasFuera : columnas.filter((col) => col.etapa === pestana)).map((col) =>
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
          {pestana === "fuera" && columnasFuera.every((col) => col.filas.length === 0) && (
            <p className="py-8 text-center text-sm text-muted-foreground">No hay referidos aquí.</p>
          )}
        </div>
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

function Interruptor({ activo, onClick, children }: { activo: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Button variant={activo ? "default" : "outline"} size="sm" aria-pressed={activo} onClick={onClick} className="h-10">
      {children}
    </Button>
  );
}

function Contador({ icono, titulo, n, alerta = false }: { icono: React.ReactNode; titulo: string; n: number; alerta?: boolean }) {
  return (
    <div
      className={cn(
        "flex h-10 items-center gap-1.5 rounded-full border border-white/15 px-3 text-xs",
        alerta && n > 0 && "border-destructive/60 bg-destructive/10 text-destructive",
      )}
    >
      {icono}
      <span className="text-base font-black tabular-nums">{n}</span>
      <span>{titulo}</span>
    </div>
  );
}

function ColumnaDestino({
  etapa,
  n,
  bonos,
  activo,
  esAdmin,
  angosta = false,
  children,
}: {
  etapa: Etapa;
  n: number;
  bonos: number | null;
  activo: FilaComercial | null;
  esAdmin: boolean;
  angosta?: boolean;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: etapa });
  const m = activo ? movimiento(activo, etapa, esAdmin) : null;
  const valido = Boolean(m && m.tipo !== "bloqueado");
  const bloqueada = etapa === "activado";
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-label={`${tituloEtapa(etapa)}: ${n}`}
      className={cn(
        "flex max-h-[calc(100dvh-14rem)] flex-col rounded-3xl border border-white/8 bg-white/[0.03] transition-colors",
        angosta ? "w-60" : "w-72",
        activo && valido && "border-sea-green/60 bg-sea-green/5",
        isOver && valido && "border-sea-green bg-sea-green/10",
        isOver && m?.tipo === "bloqueado" && "border-destructive/70 bg-destructive/10",
      )}
    >
      <header className="grid gap-1 border-b border-white/8 p-3">
        <div className="flex items-center gap-2">
          <span className={cn("size-2.5 shrink-0 rounded-full", COLOR_ETAPA[etapa].punto)} aria-hidden />
          <h3 className="truncate text-sm font-black">{tituloEtapa(etapa)}</h3>
          {bloqueada && <Lock className="size-3.5 text-sea-green" aria-hidden />}
          <span className="ml-auto rounded-full bg-white/8 px-2 py-0.5 text-xs font-bold tabular-nums">{n}</span>
        </div>
        <p className={cn("text-xs text-muted-foreground", bloqueada && "text-sea-green/90")}>
          {bloqueada ? MENSAJE_ACTIVADO : detalleEtapa(etapa)}
        </p>
        {bonos !== null && bonos > 0 && (
          <p className="text-xs font-bold text-sea-green tabular-nums" title="Suma de bonos estimados (solo super admin)">
            Bonos estimados: {formatoPesos(bonos)}
          </p>
        )}
      </header>
      <div className="grid content-start gap-2 overflow-y-auto p-2">
        {children}
        {n === 0 && <p className="px-2 py-6 text-center text-xs text-muted-foreground">Sin referidos</p>}
      </div>
    </div>
  );
}

function TarjetaArrastrable({
  r,
  c,
  abrir,
  arrastrando,
  desactivada,
}: {
  r: FilaComercial;
  c: ContextoTarjeta;
  abrir: (id: string) => void;
  arrastrando: React.RefObject<boolean>;
  desactivada: boolean;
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
        "cursor-grab touch-manipulation rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-sea-green active:cursor-grabbing",
        isDragging && "opacity-40",
      )}
    >
      <ContenidoTarjeta r={r} c={c} />
    </div>
  );
}
