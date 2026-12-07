import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { BadgeDollarSign, CalendarClock, Download, LayoutList, MessageSquareText, Siren, TimerReset } from "lucide-react";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatoTelefono } from "@/lib/telefono";
import { cn } from "@/lib/utils";
import { LINK_AGENDA_CAPACITACION, LINK_VIDEOS_ACTIVACION } from "@/lib/config-programa";
import { exigirAccesoComercial } from "@/lib/comercial/acceso";
import { ETAPAS, PESTANAS, pestanaDe, semaforo, tituloMotivo, type Pestana } from "@/lib/comercial/etapas";
import { cuando, fechaCita, horaCita, momentoConsulta } from "@/lib/comercial/fechas";
import {
  VISTAS,
  aplicarFiltros,
  contadores,
  filasDePestana,
  filtrosAUrl,
  leerFiltros,
  leerPestana,
  ordenarParaTrabajar,
  type FilaComercial,
  type FiltrosComercial,
} from "@/lib/comercial/filtros";
import { llenarPlantilla, PLANTILLA_POR_ETAPA, primerNombre, type Plantilla } from "@/lib/comercial/plantillas";
import { nombreCorto, traerEquipo, traerFilasComerciales, traerPlantillas } from "@/lib/comercial/datos";
import { EncabezadoAdmin } from "../encabezado";
import { EtapaEtiqueta, MarcaNoContactar, SemaforoPlazo, selectClase } from "./componentes";
import { BotonPrincipal, MenuSecundario } from "./gestion";

export const metadata: Metadata = { title: "Gestión comercial · Referidos ATOM" };

type Parametros = Record<string, string | string[] | undefined>;

export default function PaginaComercial({ searchParams }: PageProps<"/admin/comercial">) {
  return (
    <EncabezadoAdmin comercial>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {searchParams.then((sp) => (
          <Contenido sp={sp as Parametros} />
        ))}
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido({ sp }: { sp: Parametros }) {
  const { supabase, usuario, rol } = await exigirAccesoComercial();
  const esAdmin = rol === "super_admin";
  // La base solo devuelve lo que le corresponde a quien consulta (el comercial: sus asignados)
  const [filas, equipo, plantillas] = await Promise.all([
    traerFilasComerciales(supabase),
    traerEquipo(supabase),
    traerPlantillas(supabase),
  ]);
  const ahora = momentoConsulta();
  const tiempoReal = (
    <ActualizadorTiempoReal
      tablas={["referidos", "comercial_referidos", "comercial_citas", "comercial_notas", "comercial_pagos_informados"]}
      canal="comercial-lista"
    />
  );

  // El comercial (y el super_admin que lo pida) ve el panel simple
  if (!esAdmin || sp.modo === "simple") {
    return (
      <>
        {tiempoReal}
        <MisReferidos
          filas={filas}
          pestana={leerPestana(sp)}
          ahora={ahora}
          esAdmin={esAdmin}
          plantillas={plantillas}
          asesor={nombreCorto(usuario.email)}
        />
      </>
    );
  }
  return (
    <>
      {tiempoReal}
      <VistaAdmin filas={filas} filtros={leerFiltros(sp)} equipo={equipo} ahora={ahora} />
    </>
  );
}

// ---------------------------------------------------------------------
// Panel del comercial: «Mis referidos» (pensado para celular)
// ---------------------------------------------------------------------
function MisReferidos({
  filas,
  pestana,
  ahora,
  esAdmin,
  plantillas,
  asesor,
}: {
  filas: FilaComercial[];
  pestana: Pestana;
  ahora: number;
  esAdmin: boolean;
  plantillas: Plantilla[];
  asesor: string;
}) {
  const c = contadores(filas, ahora);
  const visibles = ordenarParaTrabajar(filasDePestana(filas, pestana), ahora);
  const base = esAdmin ? "/admin/comercial?modo=simple&" : "/admin/comercial?";
  const texto = new Map(plantillas.map((p) => [p.clave, p.texto]));
  const mensaje = (r: FilaComercial) =>
    llenarPlantilla(texto.get(PLANTILLA_POR_ETAPA[r.etapa]) ?? "", {
      nombre: primerNombre(r.nombre),
      referente: r.referente_nombre ?? "",
      plan: r.plan_nombre ?? "plan de ATOM",
      asesor,
      fecha_cita: r.cita_inicio ? fechaCita(r.cita_inicio) : "",
      hora_cita: r.cita_inicio ? horaCita(r.cita_inicio) : "",
      enlace: LINK_AGENDA_CAPACITACION,
      videos: LINK_VIDEOS_ACTIVACION,
    });

  return (
    <div className="mx-auto grid w-full max-w-2xl gap-5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Mis referidos</h1>
        {esAdmin && (
          <Link href="/admin/comercial" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <LayoutList aria-hidden /> Vista completa
          </Link>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <Contador icono={<Siren className="size-4" aria-hidden />} titulo="Vencidos" n={c.vencidos} alerta />
        <Contador icono={<TimerReset className="size-4" aria-hidden />} titulo="Vencen hoy" n={c.vencenHoy} />
        <Contador icono={<CalendarClock className="size-4" aria-hidden />} titulo="Citas hoy" n={c.citasHoy} />
      </div>

      <nav aria-label="Pestañas" className="grid grid-cols-3 gap-1 rounded-full border p-1">
        {PESTANAS.map((p) => {
          const activa = p.id === pestana;
          const n = filasDePestana(filas, p.id).length;
          return (
            <Link
              key={p.id}
              href={`${base}pestana=${p.id}`}
              aria-current={activa ? "page" : undefined}
              className={cn(
                "rounded-full px-2 py-2 text-center text-sm",
                activa ? "bg-primary font-bold text-primary-foreground" : "hover:bg-muted",
              )}
            >
              {p.titulo} <span className="tabular-nums opacity-75">{n}</span>
            </Link>
          );
        })}
      </nav>

      {visibles.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {pestana === "pendientes" ? "No tienes referidos pendientes. ¡Todo al día!" : "No hay referidos aquí."}
        </p>
      ) : (
        <ul className="grid gap-3">
          {visibles.map((r) => (
            <li key={r.referido_id}>
              <Tarjeta r={r} ahora={ahora} esAdmin={esAdmin} mensaje={mensaje(r)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Contador({ icono, titulo, n, alerta = false }: { icono: React.ReactNode; titulo: string; n: number; alerta?: boolean }) {
  return (
    <div
      className={cn(
        "grid gap-0.5 rounded-2xl border p-3 text-center",
        alerta && n > 0 && "border-destructive/60 bg-destructive/10 text-destructive",
      )}
    >
      <span className="text-2xl font-black tabular-nums">{n}</span>
      <span className="flex items-center justify-center gap-1 text-xs">
        {icono} {titulo}
      </span>
    </div>
  );
}

function Tarjeta({ r, ahora, esAdmin, mensaje }: { r: FilaComercial; ahora: number; esAdmin: boolean; mensaje: string }) {
  const pestana = pestanaDe(r);
  const rojo = semaforo(r.plazo_vence_en, ahora) === "rojo";
  const cita = r.citas.find((x) => x.tipo === "presentacion");
  return (
    <article className={cn("grid gap-3 rounded-3xl border bg-card p-4", rojo && "border-destructive/60")}>
      <div className="flex items-start justify-between gap-2">
        <Link href={`/admin/comercial/${r.referido_id}`} className="grid min-w-0 gap-1 hover:underline">
          <span className="truncate text-base font-bold">{r.nombre ?? r.correo}</span>
          <span className="text-sm text-muted-foreground">{r.plan_nombre ?? "Sin plan de interés"}</span>
        </Link>
        {pestana !== "activados" && (
          <MenuSecundario
            id={r.referido_id}
            etapa={r.etapa}
            noContactar={r.no_contactar}
            citaId={cita?.id ?? null}
            esAdmin={esAdmin}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <EtapaEtiqueta etapa={r.etapa} />
        <SemaforoPlazo venceEn={r.plazo_vence_en} ahora={ahora} />
        {r.no_contactar && <MarcaNoContactar />}
        {r.etapa === "perdido" && <span className="text-xs text-muted-foreground">{tituloMotivo(r.motivo_perdida)}</span>}
      </div>
      {pestana === "pendientes" && (
        <BotonPrincipal
          r={{
            id: r.referido_id,
            etapa: r.etapa,
            no_contactar: r.no_contactar,
            telefono: r.telefono,
            cita_inicio: r.cita_inicio,
            pago_informado_en: r.pago_informado_en,
          }}
          mensaje={mensaje}
          enlaceCita={LINK_AGENDA_CAPACITACION}
          esAdmin={esAdmin}
          ahora={ahora}
        />
      )}
    </article>
  );
}

// ---------------------------------------------------------------------
// Vista del super_admin: tabla con filtros, responsables y exportación
// ---------------------------------------------------------------------
function VistaAdmin({
  filas,
  filtros,
  equipo,
  ahora,
}: {
  filas: FilaComercial[];
  filtros: FiltrosComercial;
  equipo: { user_id: string; correo: string; rol: string }[];
  ahora: number;
}) {
  const correo = new Map(equipo.map((e) => [e.user_id, e.correo]));
  const referentes = [...new Map(filas.map((r) => [r.referente_id, r.referente_nombre ?? "—"])).entries()].sort((a, b) =>
    a[1].localeCompare(b[1], "es"),
  );
  const planes = [...new Map(filas.filter((r) => r.plan_solicitado).map((r) => [r.plan_solicitado!, r.plan_nombre ?? r.plan_solicitado!])).entries()];
  const sinEtapa = aplicarFiltros(filas, { ...filtros, etapa: "todas", vista: "todas" }, ahora);
  const visibles = ordenarParaTrabajar(aplicarFiltros(filas, filtros, ahora), ahora);
  const conteoVista = (v: FiltrosComercial["vista"]) => aplicarFiltros(sinEtapa, { ...filtros, etapa: "todas", vista: v }, ahora).length;
  const pagos = filas.filter((r) => r.pago_informado_en).sort((a, b) => a.pago_informado_en!.localeCompare(b.pago_informado_en!));

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Gestión comercial</h1>
          <p className="text-sm text-muted-foreground">
            Solo WhatsApp, con plazos por etapa. Los vencidos salen primero. Solo lo ve el equipo de ATOM.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/comercial?modo=simple" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Panel del comercial
          </Link>
          <Link href="/admin/comercial/plantillas" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <MessageSquareText aria-hidden /> Plantillas de WhatsApp
          </Link>
          <a href={`/admin/comercial/exportar${filtrosAUrl(filtros)}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Download aria-hidden /> Exportar a Excel
          </a>
        </div>
      </div>

      {pagos.length > 0 && (
        <Card className="border-steel-pink/60">
          <CardHeader>
            <CardTitle>
              <BadgeDollarSign className="mr-1.5 inline size-5 align-[-3px] text-steel-pink" aria-hidden />
              Pagos informados: registra su activación ({pagos.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-2">
              {pagos.map((r) => (
                <li key={r.referido_id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border p-3 text-sm">
                  <Link href={`/admin/comercial/${r.referido_id}`} className="grid hover:underline">
                    <span className="font-medium">{r.nombre ?? r.correo}</span>
                    <span className="text-xs text-muted-foreground">
                      Informado {cuando(r.pago_informado_en!, ahora)} · {r.plan_nombre ?? "sin plan de interés"}
                    </span>
                  </Link>
                  <Link href={`/admin/activaciones/nueva?referido=${r.referido_id}`} className={buttonVariants({ size: "sm" })}>
                    Registrar activación
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <nav aria-label="Etapas" className="flex gap-2 overflow-x-auto pb-1">
        {[{ id: "todas" as const, titulo: "Todas" }, ...ETAPAS].map((e) => {
          const n = aplicarFiltros(filas, { ...filtros, etapa: e.id, vista: "todas" }, ahora).length;
          const activa = filtros.etapa === e.id;
          return (
            <Link
              key={e.id}
              href={`/admin/comercial${filtrosAUrl({ ...filtros, etapa: e.id })}`}
              aria-current={activa ? "page" : undefined}
              className={cn(
                "shrink-0 rounded-2xl border px-3 py-2 text-sm",
                activa ? "border-primary bg-primary/15 font-bold" : "border-border hover:bg-muted",
                e.id === "ya_cliente" && "border-dashed",
              )}
            >
              {e.titulo} <span className="tabular-nums text-muted-foreground">{n}</span>
            </Link>
          );
        })}
      </nav>

      <nav aria-label="Vistas rápidas" className="flex flex-wrap gap-2">
        {VISTAS.map((v) => {
          const activa = filtros.vista === v.id;
          const n = conteoVista(v.id);
          return (
            <Link
              key={v.id}
              href={`/admin/comercial${filtrosAUrl({ ...filtros, vista: v.id })}`}
              aria-current={activa ? "page" : undefined}
              className={cn(
                buttonVariants({ variant: activa ? "default" : "outline", size: "sm" }),
                (v.id === "vencidos" || v.id === "sin_asignar") && n > 0 && !activa && "border-destructive/60 text-destructive",
              )}
            >
              {v.titulo} <span className="tabular-nums opacity-80">{n}</span>
            </Link>
          );
        })}
      </nav>

      <Card>
        <CardContent className="pt-6">
          <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {filtros.etapa !== "todas" && <input type="hidden" name="etapa" value={filtros.etapa} />}
            {filtros.vista !== "todas" && <input type="hidden" name="vista" value={filtros.vista} />}
            <div className="grid gap-1.5">
              <Label htmlFor="q">Buscar</Label>
              <Input id="q" name="q" defaultValue={filtros.q} placeholder="Nombre, correo o celular" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="responsable">Responsable</Label>
              <select id="responsable" name="responsable" defaultValue={filtros.responsable} className={selectClase}>
                <option value="todos">Todos</option>
                <option value="sin">Sin asignar</option>
                {equipo.map((e) => (
                  <option key={e.user_id} value={e.user_id}>
                    {e.correo}
                    {e.rol === "comercial" ? " (comercial)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="referente">Referente</Label>
              <select id="referente" name="referente" defaultValue={filtros.referente} className={selectClase}>
                <option value="todos">Todos</option>
                {referentes.map(([id, nombre]) => (
                  <option key={id} value={id}>
                    {nombre}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="plan">Plan de interés</Label>
              <select id="plan" name="plan" defaultValue={filtros.plan} className={selectClase}>
                <option value="todos">Todos</option>
                {planes.map(([id, nombre]) => (
                  <option key={id} value={id}>
                    {nombre}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end gap-2">
              <button type="submit" className={cn(buttonVariants(), "h-11 flex-1")}>
                Filtrar
              </button>
              <Link href="/admin/comercial" className={cn(buttonVariants({ variant: "ghost" }), "h-11")}>
                Limpiar
              </Link>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            {visibles.length} {visibles.length === 1 ? "referido" : "referidos"}
          </CardTitle>
          <CardDescription>Primero los vencidos; después, los que vencen antes.</CardDescription>
        </CardHeader>
        <CardContent>
          {visibles.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">No hay referidos con estos filtros.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Referido</TableHead>
                  <TableHead>Etapa</TableHead>
                  <TableHead>Plazo</TableHead>
                  <TableHead>Responsable</TableHead>
                  <TableHead>Referente</TableHead>
                  <TableHead>Plan</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibles.map((r) => (
                  <TableRow key={r.referido_id} className={cn(semaforo(r.plazo_vence_en, ahora) === "rojo" && "bg-destructive/10")}>
                    <TableCell data-label="Referido">
                      <Link href={`/admin/comercial/${r.referido_id}`} className="grid gap-0.5 hover:underline">
                        <span className="font-medium">{r.nombre ?? r.correo}</span>
                        <span className="text-xs text-muted-foreground">{formatoTelefono(r.telefono)}</span>
                        {r.no_contactar && <MarcaNoContactar />}
                        {r.pago_informado_en && (
                          <span className="text-xs font-bold text-steel-pink">Pago informado: falta registrar la activación</span>
                        )}
                      </Link>
                    </TableCell>
                    <TableCell data-label="Etapa">
                      <div className="grid gap-0.5">
                        <EtapaEtiqueta etapa={r.etapa} />
                        {r.etapa === "perdido" && <span className="text-xs text-muted-foreground">{tituloMotivo(r.motivo_perdida)}</span>}
                      </div>
                    </TableCell>
                    <TableCell data-label="Plazo">
                      {r.plazo_vence_en ? (
                        <SemaforoPlazo venceEn={r.plazo_vence_en} ahora={ahora} />
                      ) : (
                        <span className="text-xs text-muted-foreground">Sin plazo</span>
                      )}
                      {r.cita_inicio && (
                        <span className="block text-xs text-muted-foreground">Cita: {cuando(r.cita_inicio, ahora)}</span>
                      )}
                    </TableCell>
                    <TableCell data-label="Responsable">
                      {r.responsable_id ? (
                        nombreCorto(correo.get(r.responsable_id))
                      ) : r.etapa === "ya_cliente" ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span className="font-bold text-destructive">Sin asignar</span>
                      )}
                    </TableCell>
                    <TableCell data-label="Referente">{r.referente_nombre ?? "—"}</TableCell>
                    <TableCell data-label="Plan">{r.plan_nombre ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
