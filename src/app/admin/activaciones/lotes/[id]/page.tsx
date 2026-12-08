import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";
import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TarjetaResumen } from "@/components/tarjeta-resumen";
import { exigirSuperAdmin } from "@/lib/datos-admin";
import { formatoFecha, formatoFechaHoraIso, formatoPesos } from "@/lib/formato";
import { nombrePlan } from "@/lib/estados";
import { traerPlanes } from "@/lib/planes";
import { correosUsuarios, resultadosActualesLote, traerFilasLote, traerLote, type FilaLote } from "@/lib/activaciones/servidor";
import { explicarResultado, nombreCorto } from "@/lib/activaciones/textos";
import { EncabezadoAdmin } from "../../../encabezado";
import { Aviso, CeldaReferente, EtiquetaLote, EtiquetaResultado, pildora, ResultadoActual, Volver } from "../../componentes";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { AccionesLote } from "./acciones-lote";

export const metadata: Metadata = { title: "Lote · Activaciones · Referidos ATOM" };

// Confirmar guarda por partes (cada parte, una acción corta de esta página)
export const maxDuration = 60;

const VISTAS = {
  todas: { titulo: "Todas", estados: undefined },
  errores: { titulo: "Con error", estados: ["error", "fallida"] },
  duplicadas: { titulo: "Duplicadas", estados: ["duplicada"] },
  validas: { titulo: "Válidas", estados: ["valida", "guardada"] },
} as const satisfies Record<string, { titulo: string; estados: FilaLote["estado"][] | undefined }>;
type Vista = keyof typeof VISTAS;

const MAX_FILAS_PANTALLA = 500;

export default function PaginaLote({ params, searchParams }: PageProps<"/admin/activaciones/lotes/[id]">) {
  return (
    <EncabezadoAdmin>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {Promise.all([params, searchParams]).then(([{ id }, sp]) => {
          const v = Array.isArray(sp.ver) ? sp.ver[0] : sp.ver;
          return <Contenido id={id} vista={v && v in VISTAS ? (v as Vista) : null} repetido={sp.repetido === "1"} />;
        })}
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido({ id, vista: vistaPedida, repetido }: { id: string; vista: Vista | null; repetido: boolean }) {
  const { supabase, datos, usuario } = await exigirSuperAdmin();
  if (!z.uuid().safeParse(id).success) return <NoEncontrado />;
  const [lote, planes] = await Promise.all([traerLote(datos, id), traerPlanes(supabase)]);
  if (!lote) return <NoEncontrado />;
  // Un lote con errores abre mostrando las filas con error
  const vista: Vista = vistaPedida ?? (lote.estado === "con_errores" ? "errores" : "todas");
  const [filas, correos, actuales] = await Promise.all([
    traerFilasLote(datos, id, VISTAS[vista].estados ? [...VISTAS[vista].estados!] : undefined),
    correosUsuarios(datos, [lote.creado_por, lote.aprobado_por]),
    resultadosActualesLote(datos, id),
  ]);
  const r = lote.resumen ?? {};
  const pendientesVista = lote.estado === "validando";

  return (
    <>
      {actuales.size > 0 && <ActualizadorTiempoReal canal="admin-lote" tablas={["activaciones", "referidos"]} />}
      <div className="grid gap-1">
        <Volver href="/admin/activaciones">Activaciones</Volver>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">{lote.archivo_nombre}</h1>
          <EtiquetaLote estado={lote.estado} />
        </div>
        <p className="text-sm text-muted-foreground">
          {lote.tipo === "cliente_previo" ? "Clientes previos" : "Activaciones nuevas"} · subido el{" "}
          {formatoFechaHoraIso(lote.creado_en)} por {correos.get(lote.creado_por ?? "") ?? "—"}
          {lote.aprobado_en && <> · aprobado por {correos.get(lote.aprobado_por ?? "") ?? "—"} el {formatoFechaHoraIso(lote.aprobado_en)}</>}
          {lote.terminado_en && <> · procesado el {formatoFechaHoraIso(lote.terminado_en)}</>}
          {lote.archivo_borrado_en && <> · el archivo se borró el {formatoFecha(lote.archivo_borrado_en)} (90 días)</>}
        </p>
      </div>

      {(repetido || lote.archivo_repetido_de) && (
        <Aviso tono="alerta">
          <p>
            <span className="font-bold">Este mismo archivo ya se había cargado</span>
            {lote.archivo_repetido_de && (
              <>
                {" "}
                (<Link href={`/admin/activaciones/lotes/${lote.archivo_repetido_de}`} className="underline">ver el lote anterior</Link>)
              </>
            )}
            . No se duplica nada: las personas ya cargadas salen como «duplicadas».
          </p>
        </Aviso>
      )}

      {lote.estado === "rechazado" && lote.error && (
        <Aviso tono="alerta">
          <p className="font-bold">El archivo no se pudo usar:</p>
          <p>{lote.error}</p>
          <Link href="/admin/activaciones/cargar" className="font-bold underline">Corregirlo y volver a subirlo</Link>
        </Aviso>
      )}

      {lote.estado === "con_errores" && (
        <Aviso tono="alerta">
          <p className="font-bold">
            {r.errores === 1 ? "Una fila tiene" : `${r.errores ?? 0} filas tienen`} error: este lote NO se puede confirmar.
          </p>
          <p>
            La carga es de todo o nada: no se guardó ninguna fila. Abajo ves cada fila con error y su motivo. Descarga el
            reporte, corrige el archivo y súbelo de nuevo.
          </p>
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            <a href={`/admin/activaciones/lotes/${lote.id}/errores`} className="font-bold underline" download>
              Descargar el reporte de errores (Excel)
            </a>
            <Link href="/admin/activaciones/cargar" className="font-bold underline">Subir el archivo corregido</Link>
          </span>
        </Aviso>
      )}

      {lote.estado === "pendiente_aprobacion" && (
        <Aviso tono="alerta">
          <p>
            <span className="font-bold">Necesita una segunda aprobación:</span> este lote genera {lote.bonos_previstos} bonos por{" "}
            {formatoPesos(lote.valor_bonos_previsto)} (más de 20 bonos o más de $1.000.000). Debe aprobarlo un super_admin
            distinto de quien lo subió.
          </p>
        </Aviso>
      )}

      {lote.estado === "revertido" && (
        <Aviso>
          <p>
            <span className="font-bold">Lote revertido</span> el {formatoFechaHoraIso(lote.revertido_en)}. Motivo: {lote.motivo_reversion}
          </p>
        </Aviso>
      )}

      {!["subiendo", "rechazado"].includes(lote.estado) && (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <TarjetaResumen titulo="Filas" valor={String(r.total ?? 0)} detalle={`${r.validas ?? 0} válidas`} />
          <TarjetaResumen titulo="Con error" valor={String(r.errores ?? 0)} detalle={`${r.duplicadas ?? 0} duplicadas (no se repiten)`} />
          <TarjetaResumen titulo="Generarán bono" valor={String(r.bonos ?? 0)} detalle={formatoPesos(r.valor_bonos ?? 0)} />
          <TarjetaResumen titulo="Ya clientes" valor={String(r.ya_cliente ?? 0)} detalle="Bono $0" />
          <TarjetaResumen titulo="Revisión manual" valor={String(r.revision_manual ?? 0)} detalle="Incluye posibles auto-referidos" />
          <TarjetaResumen titulo="Sin referente" valor={String(r.sin_referido ?? 0)} detalle="No llegaron por el link de nadie" />
          <TarjetaResumen titulo="Vencidos" valor={String(r.vencidos ?? 0)} detalle="Se activaron fuera de plazo" />
          {["completo", "parcial", "fallido", "procesando", "revertido"].includes(lote.estado) && (
            <TarjetaResumen titulo="Guardadas" valor={String(lote.filas_guardadas)} detalle={`${lote.filas_fallidas} fallaron al guardar`} />
          )}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Acciones</CardTitle>
          <CardDescription>Todo queda en la bitácora con tu usuario, la fecha, la IP y el navegador.</CardDescription>
        </CardHeader>
        <CardContent>
          <AccionesLote
            loteId={lote.id}
            estado={lote.estado}
            esQuienSubio={lote.creado_por === usuario.id}
            requiereAprobacion={lote.requiere_aprobacion}
            validas={(r.validas ?? 0) - (r.guardadas ?? 0) - (r.fallidas ?? 0)}
            conError={r.errores ?? 0}
            pendientesVista={pendientesVista}
          />
        </CardContent>
      </Card>

      {filas.length > 0 || vista !== "todas" ? (
        <Card>
          <CardHeader className="gap-4">
            <CardTitle>Filas del archivo</CardTitle>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <nav aria-label="Filtrar filas" className="flex flex-wrap gap-1">
                {Object.entries(VISTAS).map(([idVista, v]) => (
                  <Link key={idVista} href={`/admin/activaciones/lotes/${lote.id}?ver=${idVista}`} className={pildora(vista === idVista)}>
                    {v.titulo}
                  </Link>
                ))}
              </nav>
              {(r.errores ?? 0) + (r.duplicadas ?? 0) + (lote.filas_fallidas ?? 0) > 0 && (
                <a href={`/admin/activaciones/lotes/${lote.id}/errores`} className={buttonVariants({ variant: "outline", size: "sm" })} download>
                  <Download aria-hidden /> Reporte de errores (Excel)
                </a>
              )}
            </div>
            {filas.length > MAX_FILAS_PANTALLA && (
              <CardDescription>
                Se muestran las primeras {MAX_FILAS_PANTALLA} de {filas.length}. Usa los filtros o el reporte de Excel.
              </CardDescription>
            )}
          </CardHeader>
          <CardContent>
            {filas.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No hay filas con este filtro.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fila</TableHead>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Plan</TableHead>
                    <TableHead>Fecha interpretada</TableHead>
                    <TableHead>Referente</TableHead>
                    <TableHead>Resultado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filas.slice(0, MAX_FILAS_PANTALLA).map((f) => (
                    <TableRow key={f.id}>
                      <TableCell data-label="Fila" className="tabular-nums">
                        {f.archivo && <span className="block text-xs text-muted-foreground">{f.archivo}</span>}
                        {f.fila}
                      </TableCell>
                      <TableCell data-label="Cliente">
                        <span className="grid">
                          <span className="font-medium">{f.datos?.nombre ?? f.original?.nombre ?? "—"}</span>
                          <span className="text-xs text-muted-foreground">{f.datos?.buyer_email ?? f.original?.correo ?? ""}</span>
                        </span>
                      </TableCell>
                      <TableCell data-label="Plan">{f.datos?.plan_id ? nombrePlan(planes, f.datos.plan_id) : (f.original?.plan ?? "—")}</TableCell>
                      <TableCell data-label="Fecha interpretada">{f.datos?.fecha_texto ?? f.original?.fecha ?? "—"}</TableCell>
                      <TableCell data-label="Referente">
                        {f.estado === "guardada" && f.activacion_id && actuales.has(f.activacion_id) ? (
                          // Ya guardada: el referente de HOY (con su ficha y el referido vinculado)
                          <CeldaReferente referido={actuales.get(f.activacion_id)!.referido} />
                        ) : f.previsto?.referente_nombre ? (
                          <span className="grid">
                            <span>{f.previsto.referente_nombre}</span>
                            <span className="text-xs text-muted-foreground">
                              referido {nombreCorto(f.previsto.referido_nombre)}
                              {f.previsto.bono !== undefined && f.previsto.bono !== null && <> · bono {formatoPesos(f.previsto.bono)}</>}
                            </span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell data-label="Resultado">
                        {f.estado === "error" || f.estado === "fallida" || f.estado === "duplicada" ? (
                          <span className="grid gap-1">
                            <span className={f.estado === "duplicada" ? "text-xs font-bold text-muted-foreground" : "text-xs font-bold text-destructive"}>
                              {f.estado === "duplicada" ? "Duplicada" : f.estado === "fallida" ? "Falló al guardar" : "Con error"}
                            </span>
                            <ul className="list-disc pl-4 text-xs">
                              {f.errores.map((e) => <li key={e}>{e}</li>)}
                            </ul>
                          </span>
                        ) : f.estado === "guardada" && f.activacion_id && actuales.has(f.activacion_id) ? (
                          // Ya guardada: el resultado de HOY; la vista previa queda como «Estado al cargar»
                          <span className="grid gap-1">
                            <ResultadoActual
                              actual={actuales.get(f.activacion_id)!.resultado_actual}
                              alCargar={f.previsto?.resultado}
                              referido={actuales.get(f.activacion_id)!.referido}
                              siempreAlCargar
                            />
                            <Link href={`/admin/activaciones/${f.activacion_id}`} className="text-xs underline">ver activación</Link>
                          </span>
                        ) : f.previsto ? (
                          <span className="grid gap-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <EtiquetaResultado resultado={f.previsto.resultado} />
                              {f.estado === "guardada" && f.activacion_id && (
                                <Link href={`/admin/activaciones/${f.activacion_id}`} className="text-xs underline">guardada</Link>
                              )}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {explicarResultado(f.previsto, { futuro: f.estado !== "guardada" })}
                            </span>
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">Pendiente de vista previa</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}

function NoEncontrado() {
  return (
    <div className="grid gap-2">
      <Volver href="/admin/activaciones">Activaciones</Volver>
      <p className="text-sm text-muted-foreground">No encontramos este lote.</p>
    </div>
  );
}
