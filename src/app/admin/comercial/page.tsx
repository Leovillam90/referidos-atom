import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { BadgeDollarSign, Download, MessageSquareText, Phone, Sun } from "lucide-react";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatoTelefono } from "@/lib/telefono";
import { cn } from "@/lib/utils";
import { exigirAccesoComercial } from "@/lib/comercial/acceso";
import { ETAPAS, alertaFicha, sePuedeContactar, tituloMotivo } from "@/lib/comercial/etapas";
import { cuando, momentoConsulta } from "@/lib/comercial/fechas";
import {
  VISTAS,
  aplicarFiltros,
  filtrosAUrl,
  leerFiltros,
  ordenarParaTrabajar,
  type FilaComercial,
  type FiltrosComercial,
} from "@/lib/comercial/filtros";
import { nombreCorto, traerEquipo, traerFilasComerciales } from "@/lib/comercial/datos";
import { EncabezadoAdmin } from "../encabezado";
import { EtapaEtiqueta, MarcaAlerta, MarcaNoContactar, selectClase } from "./componentes";

export const metadata: Metadata = { title: "Gestión comercial · Referidos ATOM" };

export default function PaginaComercial({ searchParams }: PageProps<"/admin/comercial">) {
  return (
    <EncabezadoAdmin comercial>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {searchParams.then((sp) => (
          <Contenido filtros={leerFiltros(sp)} />
        ))}
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido({ filtros }: { filtros: FiltrosComercial }) {
  const { supabase, rol } = await exigirAccesoComercial();
  const esAdmin = rol === "super_admin";
  // La base solo devuelve lo que le corresponde a quien consulta (el comercial: sus asignados)
  const [filas, equipo] = await Promise.all([traerFilasComerciales(supabase), traerEquipo(supabase)]);
  const ahora = momentoConsulta();
  const correo = new Map(equipo.map((e) => [e.user_id, e.correo]));
  // Referentes y planes para los filtros: salen de las mismas filas (el comercial no lee esas tablas)
  const referentes = [...new Map(filas.map((r) => [r.referente_id, r.referente_nombre ?? "—"])).entries()].sort((a, b) =>
    a[1].localeCompare(b[1], "es"),
  );
  const planes = [...new Map(filas.filter((r) => r.plan_solicitado).map((r) => [r.plan_solicitado!, r.plan_nombre ?? r.plan_solicitado!])).entries()];

  // Los conteos de etapa y de vista respetan los demás filtros
  const sinEtapa = aplicarFiltros(filas, { ...filtros, etapa: "todas", vista: "todas" }, ahora);
  const visibles = ordenarParaTrabajar(aplicarFiltros(filas, filtros, ahora), ahora);
  const conteoVista = (v: FiltrosComercial["vista"]) => aplicarFiltros(sinEtapa, { ...filtros, etapa: "todas", vista: v }, ahora).length;
  const enRojo = sinEtapa.filter((r) => alertaFicha(r, ahora).roja).length;

  return (
    <>
      <ActualizadorTiempoReal
        tablas={["referidos", "comercial_referidos", "comercial_citas", "comercial_notas", "comercial_pagos_informados"]}
        canal="comercial-lista"
      />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Gestión comercial</h1>
          <p className="text-sm text-muted-foreground">
            {esAdmin
              ? "Llamar, agendar, activar y capacitar a cada referido. Solo lo ve el equipo de ATOM."
              : "Los referidos que tienes asignados: llámalos, agéndalos, acompaña su activación y capacítalos."}
            {enRojo > 0 && <span className="font-bold text-destructive"> {enRojo} en rojo.</span>}
          </p>
        </div>
        {esAdmin && (
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/comercial/plantillas" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <MessageSquareText aria-hidden /> Plantillas de WhatsApp
          </Link>
          <a
            href={`/admin/comercial/exportar${filtrosAUrl(filtros)}`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Download aria-hidden /> Exportar a Excel
          </a>
        </div>
        )}
      </div>

      <MiDia filas={filas} esAdmin={esAdmin} ahora={ahora} />

      <nav aria-label="Etapas" className="flex gap-2 overflow-x-auto pb-1">
        {[{ id: "todas" as const, titulo: "Todas" }, ...ETAPAS].map((e) => {
          // «Todas» = el embudo («Ya era cliente» va aparte, en su pestaña)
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
                (v.id === "vencidas" || v.id === "en_rojo") && n > 0 && !activa && "border-destructive/60 text-destructive",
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
            {esAdmin && (
            <div className="grid gap-1.5">
              <Label htmlFor="responsable">Responsable</Label>
              <select id="responsable" name="responsable" defaultValue={filtros.responsable} className={selectClase}>
                <option value="todos">Todos</option>
                <option value="sin">Sin responsable</option>
                {equipo.map((e) => (
                  <option key={e.user_id} value={e.user_id}>
                    {e.correo}
                    {e.rol === "comercial" ? " (comercial)" : ""}
                  </option>
                ))}
              </select>
            </div>
            )}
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
          <CardDescription>Primero los que están en rojo; después, los de acción o cita más próxima.</CardDescription>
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
                  <TableHead>Próximo paso</TableHead>
                  <TableHead>Responsable</TableHead>
                  <TableHead>Referente</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead className="text-right">Llamar</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibles.map((r) => {
                  const roja = alertaFicha(r, ahora).roja;
                  const cita = r.citas[0];
                  return (
                    <TableRow key={r.referido_id} className={cn(roja && "bg-destructive/10")}>
                      <TableCell data-label="Referido">
                        <Link href={`/admin/comercial/${r.referido_id}`} className="grid gap-0.5 hover:underline">
                          <span className="font-medium">{r.nombre ?? r.correo}</span>
                          <span className="text-xs text-muted-foreground">{formatoTelefono(r.telefono)}</span>
                          <MarcaAlerta ficha={r} ahora={ahora} />
                          {r.no_contactar && <MarcaNoContactar />}
                          {r.pago_informado_en && (
                            <span className="text-xs font-bold text-steel-pink">Pago informado: falta registrar la activación</span>
                          )}
                        </Link>
                      </TableCell>
                      <TableCell data-label="Etapa">
                        <div className="grid gap-0.5">
                          <EtapaEtiqueta etapa={r.etapa} />
                          {r.etapa === "perdido" && (
                            <span className="text-xs text-muted-foreground">{tituloMotivo(r.motivo_perdida)}</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell data-label="Próximo paso">
                        <div className="grid gap-0.5 text-sm">
                          {r.proxima_accion && r.proxima_accion_en ? (
                            <span className={cn(new Date(r.proxima_accion_en).getTime() < ahora && "font-bold text-destructive")}>
                              {r.proxima_accion} · {cuando(r.proxima_accion_en, ahora)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">Sin próxima acción</span>
                          )}
                          {cita && (
                            <span className="text-xs text-muted-foreground">
                              Cita de {cita.tipo === "presentacion" ? "presentación" : "capacitación"}: {cuando(cita.inicio, ahora)}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell data-label="Responsable">
                        {r.responsable_id ? nombreCorto(correo.get(r.responsable_id)) : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell data-label="Referente">{r.referente_nombre ?? "—"}</TableCell>
                      <TableCell data-label="Plan">{r.plan_nombre ?? "—"}</TableCell>
                      <TableCell data-label="Llamar" className="text-right">
                        {/* Este botón solo marca el número: el registro de la llamada se hace en la ficha */}
                        {!sePuedeContactar(r) ? (
                          <span className="text-xs text-muted-foreground">
                            {r.no_contactar ? "Bloqueado" : "Ya era cliente"}
                          </span>
                        ) : (
                          <a
                            href={`tel:+${r.telefono}`}
                            className={buttonVariants({ variant: "outline", size: "sm" })}
                            aria-label={`Llamar a ${r.nombre ?? r.correo}`}
                          >
                            <Phone aria-hidden /> Llamar
                          </a>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}

/**
 * «Mi día»: lo que hay que atender hoy. Arriba, los pagos que informó el
 * equipo comercial (el super_admin registra la activación); después, las
 * citas de hoy y las fichas atrasadas, con enlace a cada vista.
 */
function MiDia({ filas, esAdmin, ahora }: { filas: FilaComercial[]; esAdmin: boolean; ahora: number }) {
  const base = leerFiltros({});
  const contar = (vista: FiltrosComercial["vista"]) => aplicarFiltros(filas, { ...base, vista }, ahora).length;
  const pagos = filas
    .filter((r) => r.pago_informado_en)
    .sort((a, b) => a.pago_informado_en!.localeCompare(b.pago_informado_en!));
  const rapidas = [
    { vista: "citas_hoy" as const, titulo: "Citas de hoy", n: contar("citas_hoy"), alerta: false },
    { vista: "vencidas" as const, titulo: "Acciones vencidas", n: contar("vencidas"), alerta: true },
    { vista: "en_rojo" as const, titulo: "En rojo", n: contar("en_rojo"), alerta: true },
    { vista: "sin_contactar" as const, titulo: "Sin contactar", n: contar("sin_contactar"), alerta: false },
  ];
  const nada = pagos.length === 0 && rapidas.every((x) => x.n === 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Sun className="mr-1.5 inline size-5 align-[-3px]" aria-hidden />
          Mi día
        </CardTitle>
        <CardDescription>{nada ? "Todo al día: no hay nada pendiente." : "Lo que hay que atender hoy."}</CardDescription>
      </CardHeader>
      {!nada && (
        <CardContent className="grid gap-4">
          {pagos.length > 0 && (
            <section aria-labelledby="pagos-informados" className="grid gap-2">
              <h2 id="pagos-informados" className="text-sm font-bold">
                <BadgeDollarSign className="mr-1 inline size-4 align-[-3px] text-steel-pink" aria-hidden />
                {esAdmin ? "Pagos informados: registra su activación" : "Pagos informados: esperando que se registre la activación"} (
                {pagos.length})
              </h2>
              <ul className="grid gap-2">
                {pagos.map((r) => (
                  <li
                    key={r.referido_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-steel-pink/50 bg-steel-pink/10 p-3 text-sm"
                  >
                    <Link href={`/admin/comercial/${r.referido_id}`} className="grid hover:underline">
                      <span className="font-medium">{r.nombre ?? r.correo}</span>
                      <span className="text-xs text-muted-foreground">
                        Informado {cuando(r.pago_informado_en!, ahora)} · {r.plan_nombre ?? "sin plan de interés"}
                      </span>
                    </Link>
                    {esAdmin && (
                      <Link
                        href={`/admin/activaciones/nueva?referido=${r.referido_id}`}
                        className={buttonVariants({ size: "sm" })}
                      >
                        Registrar activación
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="flex flex-wrap gap-2">
            {rapidas
              .filter((x) => x.n > 0)
              .map((x) => (
                <Link
                  key={x.vista}
                  href={`/admin/comercial${filtrosAUrl({ vista: x.vista })}`}
                  className={cn(
                    buttonVariants({ variant: "outline", size: "sm" }),
                    x.alerta && "border-destructive/60 text-destructive",
                  )}
                >
                  {x.titulo} <span className="tabular-nums opacity-80">{x.n}</span>
                </Link>
              ))}
          </div>
        </CardContent>
      )}
    </Card>
  );
}
