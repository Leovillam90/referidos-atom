import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { exigirAccesoComercial } from "@/lib/comercial/acceso";
import { COLUMNAS_EMBUDO, NO_EFECTIVOS, duracion, tituloEtapa, tituloMotivo } from "@/lib/comercial/etapas";
import { diaColombia, momentoConsulta } from "@/lib/comercial/fechas";
import { traerEquipo, traerMetricas } from "@/lib/comercial/datos";
import { EncabezadoAdmin } from "../../encabezado";
import { selectClase } from "../componentes";

export const metadata: Metadata = { title: "Métricas comerciales · Referidos ATOM" };

type Parametros = Record<string, string | string[] | undefined>;

export default function PaginaMetricas({ searchParams }: PageProps<"/admin/comercial/metricas">) {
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

const DIA = /^\d{4}-\d{2}-\d{2}$/;
const uno = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

async function Contenido({ sp }: { sp: Parametros }) {
  const { supabase, rol } = await exigirAccesoComercial();
  if (rol !== "super_admin") notFound();

  const hoy = diaColombia(momentoConsulta());
  const desde = DIA.test(uno(sp.desde)) ? uno(sp.desde) : `${hoy.slice(0, 7)}-01`;
  const hasta = DIA.test(uno(sp.hasta)) ? uno(sp.hasta) : hoy;
  const equipo = await traerEquipo(supabase);
  const resp = equipo.some((e) => e.user_id === uno(sp.responsable)) ? uno(sp.responsable) : "";
  const m = desde <= hasta ? await traerMetricas(supabase, desde, hasta, resp || null) : null;

  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <Link href="/admin/comercial" className="text-sm text-muted-foreground hover:underline">
          ← Embudo comercial
        </Link>
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Métricas del embudo</h1>
        <p className="text-sm text-muted-foreground">
          Referidos registrados en el rango (sin «Ya cliente»), según hasta dónde llegaron. La etapa comercial no cambia el bono.
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="desde">Desde</Label>
          <Input id="desde" name="desde" type="date" defaultValue={desde} className="h-11" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="hasta">Hasta</Label>
          <Input id="hasta" name="hasta" type="date" defaultValue={hasta} className="h-11" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="responsable">Responsable</Label>
          <select id="responsable" name="responsable" defaultValue={resp} className={cn(selectClase, "min-w-52")}>
            <option value="">Todos</option>
            {equipo.map((e) => (
              <option key={e.user_id} value={e.user_id}>
                {e.nombre_visible ?? e.correo}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className={cn(buttonVariants(), "h-11")}>
          Ver
        </button>
      </form>

      {!m ? (
        <p role="alert" className="text-sm text-destructive">
          «Desde» debe ser antes de «Hasta».
        </p>
      ) : m.total === 0 ? (
        <p className="text-sm text-muted-foreground">No hay referidos registrados en este rango.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Cifra titulo="Referidos" valor={m.total} />
            <Cifra titulo="Activados" valor={m.activados} detalle={pct(m.activados, m.total)} />
            <Cifra titulo="Capacitados" valor={m.capacitados} detalle={`${pct(m.capacitados, m.activados)} de los activados`} />
            <Cifra titulo="Sin capacitación" valor={m.sin_capacitacion} detalle="cierre exitoso" />
          </div>

          <section aria-labelledby="conv" className="grid gap-3 rounded-3xl border border-white/10 p-4 sm:p-5">
            <h2 id="conv" className="font-bold">
              Conversión entre etapas
            </h2>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Etapa</TableHead>
                  <TableHead className="w-[40%]">Llegaron</TableHead>
                  <TableHead className="text-right">De la anterior</TableHead>
                  <TableHead className="text-right">Tiempo promedio</TableHead>
                  <TableHead className="text-right">Están hoy</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {COLUMNAS_EMBUDO.map((e, i) => {
                  const n = m.alcanzaron[e] ?? 0;
                  const antes = i === 0 ? m.total : (m.alcanzaron[COLUMNAS_EMBUDO[i - 1]] ?? 0);
                  const horas = m.horas_promedio[e];
                  return (
                    <TableRow key={e}>
                      <TableCell data-label="Etapa" className="font-medium">
                        {tituloEtapa(e)}
                      </TableCell>
                      <TableCell data-label="Llegaron">
                        <div className="flex items-center gap-2" title={`${tituloEtapa(e)}: ${n} de ${m.total} (${pct(n, m.total)})`}>
                          <div className="h-3 flex-1 rounded-r-[4px] bg-white/5">
                            <div
                              className="h-3 rounded-r-[4px] bg-sea-green"
                              style={{ width: `${m.total ? (n / m.total) * 100 : 0}%` }}
                              aria-hidden
                            />
                          </div>
                          <span className="w-10 text-right tabular-nums">{n}</span>
                        </div>
                      </TableCell>
                      <TableCell data-label="De la anterior" className="text-right tabular-nums">
                        {i === 0 ? "—" : pct(n, antes)}
                      </TableCell>
                      <TableCell data-label="Tiempo promedio" className="text-right tabular-nums">
                        {horas != null ? duracion(horas * 3_600_000) : "—"}
                      </TableCell>
                      <TableCell data-label="Están hoy" className="text-right tabular-nums">
                        {m.por_etapa[e] ?? 0}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </section>

          <section aria-labelledby="noef" className="grid gap-3 rounded-3xl border border-white/10 p-4 sm:p-5">
            <h2 id="noef" className="font-bold">
              No efectivos
            </h2>
            <div className="flex flex-wrap gap-2 text-sm">
              {NO_EFECTIVOS.map((x) => (
                <span key={x} className="rounded-full border border-white/15 px-3 py-1">
                  {tituloEtapa(x)}: <span className="font-bold tabular-nums">{m.por_etapa[x] ?? 0}</span>
                </span>
              ))}
            </div>
            {m.no_efectivos.length === 0 ? (
              <p className="text-sm text-muted-foreground">Ninguno en este rango.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Estado</TableHead>
                    <TableHead>Motivo</TableHead>
                    <TableHead>Etapa donde se cayó</TableHead>
                    <TableHead className="text-right">Referidos</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...m.no_efectivos].sort((a, b) => b.n - a.n).map((x, i) => (
                    <TableRow key={i}>
                      <TableCell data-label="Estado">{tituloEtapa(x.estado)}</TableCell>
                      <TableCell data-label="Motivo">{x.motivo ? tituloMotivo(x.motivo) : "—"}</TableCell>
                      <TableCell data-label="Etapa donde se cayó">{x.etapa_previa ? tituloEtapa(x.etapa_previa) : "—"}</TableCell>
                      <TableCell data-label="Referidos" className="text-right tabular-nums">
                        {x.n}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function pct(n: number, de: number) {
  return de > 0 ? `${Math.round((n / de) * 100)} %` : "—";
}

function Cifra({ titulo, valor, detalle }: { titulo: string; valor: number; detalle?: string }) {
  return (
    <div className="grid gap-0.5 rounded-3xl border border-white/10 p-4">
      <span className="text-xs text-muted-foreground">{titulo}</span>
      <span className="text-3xl font-black tabular-nums">{valor}</span>
      {detalle && <span className="text-xs text-muted-foreground">{detalle}</span>}
    </div>
  );
}
