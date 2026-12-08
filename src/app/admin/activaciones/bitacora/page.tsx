import type { Metadata } from "next";
import { Suspense } from "react";
import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { exigirSuperAdmin } from "@/lib/datos-admin";
import { traerPlanes } from "@/lib/planes";
import { referentesDeReferidos, traerBitacora, type FiltroBitacora } from "@/lib/activaciones/servidor";
import { ACCIONES_BITACORA } from "@/lib/activaciones/textos";
import { EncabezadoAdmin } from "../../encabezado";
import { Volver } from "../componentes";
import { HistorialBitacora } from "./historial";

export const metadata: Metadata = { title: "Bitácora · Activaciones · Referidos ATOM" };

const selectClase =
  "h-11 w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 text-base md:text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

export default function PaginaBitacora({ searchParams }: PageProps<"/admin/activaciones/bitacora">) {
  return (
    <EncabezadoAdmin>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {searchParams.then((sp) => {
          const uno = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
          const filtro: FiltroBitacora = {
            desde: uno(sp.desde),
            hasta: uno(sp.hasta),
            accion: uno(sp.accion) && uno(sp.accion)! in ACCIONES_BITACORA ? uno(sp.accion) : undefined,
            usuario: uno(sp.usuario)?.slice(0, 80),
            lote: uno(sp.lote),
            activacion: uno(sp.activacion),
          };
          return <Contenido filtro={filtro} />;
        })}
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido({ filtro }: { filtro: FiltroBitacora }) {
  const { supabase, datos } = await exigirSuperAdmin();
  const [entradas, planes] = await Promise.all([traerBitacora(datos, filtro, 300), traerPlanes(supabase)]);
  const referentes = await referentesDeReferidos(datos, entradas.map((e) => e.referido_id));
  const parametros = new URLSearchParams(Object.entries(filtro).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <>
      <div className="grid gap-1">
        <Volver href="/admin/activaciones">Activaciones</Volver>
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Bitácora</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Todo lo que pasa en el módulo: creaciones, cargas masivas (subida, validación, confirmación, segunda aprobación,
          reversión), ediciones, reactivaciones, anulaciones y cambios automáticos de las reglas. Es de solo lectura: nadie
          puede editarla ni borrarla, ni siquiera un super_admin (lo garantiza la base de datos).
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Filtros</CardTitle>
        </CardHeader>
        <CardContent>
          <form action="/admin/activaciones/bitacora" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="grid gap-1.5">
              <Label htmlFor="desde">Desde</Label>
              <Input id="desde" name="desde" type="date" defaultValue={filtro.desde} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="hasta">Hasta</Label>
              <Input id="hasta" name="hasta" type="date" defaultValue={filtro.hasta} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="accion">Acción</Label>
              <select id="accion" name="accion" defaultValue={filtro.accion ?? ""} className={selectClase}>
                <option value="">Todas</option>
                {Object.entries(ACCIONES_BITACORA).map(([id, t]) => (
                  <option key={id} value={id}>{t}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="usuario">Usuario (correo)</Label>
              <Input id="usuario" name="usuario" defaultValue={filtro.usuario} placeholder="ej. ana@" />
            </div>
            {filtro.lote && <input type="hidden" name="lote" value={filtro.lote} />}
            {filtro.activacion && <input type="hidden" name="activacion" value={filtro.activacion} />}
            <div className="flex items-end gap-2">
              <button type="submit" className={buttonVariants({ size: "sm" })}>Filtrar</button>
              <a href={`/admin/activaciones/bitacora/exportar${parametros ? `?${parametros}` : ""}`} className={buttonVariants({ variant: "outline", size: "sm" })} download>
                <Download aria-hidden /> Excel
              </a>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Movimientos</CardTitle>
          <CardDescription>
            {entradas.length >= 300 ? "Se muestran los 300 más recientes; usa los filtros o exporta a Excel para ver todo." : `${entradas.length} movimientos.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <HistorialBitacora entradas={entradas} planes={planes} conEnlaces referentes={referentes} />
        </CardContent>
      </Card>
    </>
  );
}
