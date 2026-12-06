import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Download, MessageSquareText, Phone } from "lucide-react";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { exigirSuperAdmin, traerReferentes } from "@/lib/datos-admin";
import { nombrePlan } from "@/lib/estados";
import { formatoTelefono } from "@/lib/telefono";
import { traerPlanes } from "@/lib/planes";
import { cn } from "@/lib/utils";
import { ETAPAS, alertaFicha, tituloMotivo } from "@/lib/comercial/etapas";
import { cuando, momentoConsulta } from "@/lib/comercial/fechas";
import {
  VISTAS,
  aplicarFiltros,
  filtrosAUrl,
  leerFiltros,
  ordenarParaTrabajar,
  type FiltrosComercial,
} from "@/lib/comercial/filtros";
import { nombreCorto, traerEquipo, traerFilasComerciales } from "@/lib/comercial/datos";
import { EncabezadoAdmin } from "../encabezado";
import { EtapaEtiqueta, MarcaAlerta, MarcaNoContactar, selectClase } from "./componentes";

export const metadata: Metadata = { title: "Gestión comercial · Referidos ATOM" };

export default function PaginaComercial({ searchParams }: PageProps<"/admin/comercial">) {
  return (
    <EncabezadoAdmin>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {searchParams.then((sp) => (
          <Contenido filtros={leerFiltros(sp)} />
        ))}
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido({ filtros }: { filtros: FiltrosComercial }) {
  const { supabase, datos } = await exigirSuperAdmin();
  const [filas, equipo, referentes, planes] = await Promise.all([
    traerFilasComerciales(datos),
    traerEquipo(supabase),
    traerReferentes(supabase),
    traerPlanes(supabase),
  ]);
  const ahora = momentoConsulta();
  const correo = new Map(equipo.map((e) => [e.user_id, e.correo]));

  // Los conteos de etapa y de vista respetan los demás filtros
  const sinEtapa = aplicarFiltros(filas, { ...filtros, etapa: "todas", vista: "todas" }, ahora);
  const visibles = ordenarParaTrabajar(aplicarFiltros(filas, filtros, ahora), ahora);
  const conteoVista = (v: FiltrosComercial["vista"]) => aplicarFiltros(sinEtapa, { ...filtros, etapa: "todas", vista: v }, ahora).length;
  const enRojo = sinEtapa.filter((r) => alertaFicha(r, ahora).roja).length;

  return (
    <>
      <ActualizadorTiempoReal
        tablas={["referidos", "comercial_referidos", "comercial_citas", "comercial_notas"]}
        canal="comercial-lista"
      />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Gestión comercial</h1>
          <p className="text-sm text-muted-foreground">
            Llamar, agendar, activar y capacitar a cada referido. Solo lo ve el equipo de ATOM.
            {enRojo > 0 && <span className="font-bold text-destructive"> {enRojo} en rojo.</span>}
          </p>
        </div>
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
      </div>

      <nav aria-label="Etapas" className="flex gap-2 overflow-x-auto pb-1">
        {[{ id: "todas" as const, titulo: "Todas" }, ...ETAPAS].map((e) => {
          const n = e.id === "todas" ? sinEtapa.length : sinEtapa.filter((r) => r.etapa === e.id).length;
          const activa = filtros.etapa === e.id;
          return (
            <Link
              key={e.id}
              href={`/admin/comercial${filtrosAUrl({ ...filtros, etapa: e.id })}`}
              aria-current={activa ? "page" : undefined}
              className={cn(
                "shrink-0 rounded-2xl border px-3 py-2 text-sm",
                activa ? "border-primary bg-primary/15 font-bold" : "border-border hover:bg-muted",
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
            <div className="grid gap-1.5">
              <Label htmlFor="responsable">Responsable</Label>
              <select id="responsable" name="responsable" defaultValue={filtros.responsable} className={selectClase}>
                <option value="todos">Todos</option>
                <option value="sin">Sin responsable</option>
                {equipo.map((e) => (
                  <option key={e.user_id} value={e.user_id}>
                    {e.correo}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="referente">Referente</Label>
              <select id="referente" name="referente" defaultValue={filtros.referente} className={selectClase}>
                <option value="todos">Todos</option>
                {referentes.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.nombre} ({f.codigo})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="plan">Plan de interés</Label>
              <select id="plan" name="plan" defaultValue={filtros.plan} className={selectClase}>
                <option value="todos">Todos</option>
                {planes.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nombre}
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
                      <TableCell data-label="Plan">{nombrePlan(planes, r.plan_solicitado) ?? "—"}</TableCell>
                      <TableCell data-label="Llamar" className="text-right">
                        {r.no_contactar ? (
                          <span className="text-xs text-muted-foreground">Bloqueado</span>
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
