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
import Link from "next/link";
import {
  BadgeDollarSign,
  BarChart3,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Download,
  Lock,
  MessageSquareText,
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
  COLUMNAS_FUERA,
  COLUMNAS_TABLERO,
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
                {m.correo}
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

      {/* Escritorio: tablero con arrastrar y soltar (mouse, toque y teclado) */}
      <div className="hidden min-w-0 gap-4 md:grid md:grid-cols-[minmax(0,1fr)]">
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
          <section aria-label="Embudo">
            <Desplazable etiqueta="columnas del embudo">
              {columnas.map((col) => (
                <ColumnaDestino
                  key={col.etapa}
                  etapa={col.etapa}
                  n={col.filas.length}
                  bonos={esAdmin ? col.bonos : null}
                  activo={activo}
                  esAdmin={esAdmin}
                  angosta={col.etapa === "no_requiere_capacitacion"}
                  cierre={col.etapa === "no_requiere_capacitacion"}
                >
                  {col.filas.map((r) => (
                    <TarjetaArrastrable key={r.referido_id} r={r} {...tarjetaProps} />
                  ))}
                </ColumnaDestino>
              ))}
            </Desplazable>
          </section>

          <section aria-labelledby={`${ids}-fuera`} className="grid min-w-0 gap-2">
            <h2 id={`${ids}-fuera`} className="text-xs font-black tracking-[0.14em] text-muted-foreground uppercase">
              No efectivos{esAdmin && " · fuera del embudo"}
            </h2>
            <Desplazable etiqueta="columnas de no efectivos">
              {columnasFuera.map((col) => (
                <ColumnaDestino key={col.etapa} etapa={col.etapa} n={col.filas.length} bonos={null} activo={activo} esAdmin={esAdmin} angosta>
                  {col.filas.map((r) => (
                    <TarjetaArrastrable key={r.referido_id} r={r} {...tarjetaProps} />
                  ))}
                </ColumnaDestino>
              ))}
              {columnasCliente.map((col) => (
                <div key={col.etapa} className="flex gap-3 border-l border-dashed border-white/15 pl-3">
                  <ColumnaDestino etapa={col.etapa} n={col.filas.length} bonos={null} activo={activo} esAdmin={esAdmin} angosta>
                    {col.filas.map((r) => (
                      <TarjetaArrastrable key={r.referido_id} r={r} {...tarjetaProps} />
                    ))}
                  </ColumnaDestino>
                </div>
              ))}
            </Desplazable>
          </section>

          <DragOverlay dropAnimation={null}>{activo ? <ContenidoTarjeta r={activo} c={contexto} arrastrando /> : null}</DragOverlay>
        </DndContext>
      </div>

      {/* Celular: pestañas por etapa y botón «Siguiente paso» (sin arrastrar) */}
      <div className="grid min-w-0 gap-3 md:hidden">
        <nav aria-label="Etapas" className="-mx-4 snap-x overflow-x-auto px-4 pb-1">
          <div role="tablist" className="flex w-max gap-1.5">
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
 * Fila de columnas que se desplaza SOLA en horizontal (la página no se
 * mueve). Flechas ‹ › y sombras en los bordes cuando hay más columnas;
 * también con la rueda + Shift, el trackpad y el teclado.
 */
function Desplazable({ etiqueta, children }: { etiqueta: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [bordes, setBordes] = useState({ izq: false, der: false });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const medir = () => {
      const izq = el.scrollLeft > 2;
      const der = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setBordes((b) => (b.izq === izq && b.der === der ? b : { izq, der }));
    };
    // Rueda + Shift en navegadores que no la convierten solos en desplazamiento horizontal
    const rueda = (e: WheelEvent) => {
      if (!e.shiftKey || e.deltaX !== 0 || e.deltaY === 0 || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    medir();
    el.addEventListener("scroll", medir, { passive: true });
    el.addEventListener("wheel", rueda, { passive: false });
    const observador = new ResizeObserver(medir);
    observador.observe(el);
    if (el.firstElementChild) observador.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", medir);
      el.removeEventListener("wheel", rueda);
      observador.disconnect();
    };
  }, []);

  const mover = (sentido: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: sentido * Math.max(300, el.clientWidth * 0.8), behavior: "smooth" });
  };

  return (
    <div className="relative min-w-0">
      <div
        ref={ref}
        tabIndex={0}
        role="region"
        aria-label={`${etiqueta} (desplázate a los lados para ver más)`}
        className="overflow-x-auto overscroll-x-contain rounded-3xl pb-3 outline-none focus-visible:ring-2 focus-visible:ring-sea-green"
      >
        <div className="flex w-max gap-3">{children}</div>
      </div>
      {/* Sombras de los bordes: hay más columnas hacia ese lado */}
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 left-0 w-12 rounded-l-3xl bg-gradient-to-r from-dark-gunmetal/90 to-transparent transition-opacity",
          bordes.izq ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 right-0 w-12 rounded-r-3xl bg-gradient-to-l from-dark-gunmetal/90 to-transparent transition-opacity",
          bordes.der ? "opacity-100" : "opacity-0",
        )}
      />
      {bordes.izq && (
        <FlechaDesplazar lado="izq" onClick={() => mover(-1)} />
      )}
      {bordes.der && (
        <FlechaDesplazar lado="der" onClick={() => mover(1)} />
      )}
    </div>
  );
}

function FlechaDesplazar({ lado, onClick }: { lado: "izq" | "der"; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={lado === "izq" ? "Ver columnas anteriores" : "Ver más columnas"}
      className={cn(
        "absolute top-6 z-10 grid size-9 place-items-center rounded-full border border-white/20 bg-[#223142]/95 shadow-lg backdrop-blur hover:bg-[#2b3d52] focus-visible:ring-2 focus-visible:ring-sea-green focus-visible:outline-none",
        lado === "izq" ? "left-1" : "right-1",
      )}
    >
      {lado === "izq" ? <ChevronLeft className="size-5" aria-hidden /> : <ChevronRight className="size-5" aria-hidden />}
    </button>
  );
}

function ColumnaDestino({
  etapa,
  n,
  bonos,
  activo,
  esAdmin,
  angosta = false,
  cierre = false,
  children,
}: {
  etapa: Etapa;
  n: number;
  bonos: number | null;
  activo: FilaComercial | null;
  esAdmin: boolean;
  angosta?: boolean;
  /** Cierre exitoso junto a «Capacitado» (borde punteado) */
  cierre?: boolean;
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
        cierre && "border-dashed border-sea-green/30",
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
