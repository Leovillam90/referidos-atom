import type { Metadata } from "next";
import Link from "next/link";
import { Fragment, Suspense } from "react";
import { Download, FilePlus2, History, Upload } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TarjetaResumen } from "@/components/tarjeta-resumen";
import { exigirSuperAdmin } from "@/lib/datos-admin";
import { formatoFecha, formatoPesos } from "@/lib/formato";
import { fechaCorta, fechaEnPalabras } from "@/lib/activaciones/fechas";
import {
  contarActivaciones,
  POR_PAGINA,
  traerActivaciones,
  traerLotes,
  type FiltroActivaciones,
} from "@/lib/activaciones/servidor";
import { ESTADOS_ACTIVACION, FILTROS_RESULTADO, RESULTADOS, TIPOS_ACTIVACION } from "@/lib/activaciones/textos";
import { traerPlanes } from "@/lib/planes";
import { nombrePlan } from "@/lib/estados";
import { EncabezadoAdmin } from "../encabezado";
import { Aviso, CeldaReferente, EtiquetaLote, pildora, ResultadoActual } from "./componentes";
import { filtroDesdeParametros, parametrosFiltro } from "./filtro";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";

export const metadata: Metadata = { title: "Activaciones · Administración · Referidos ATOM" };

export default function PaginaActivaciones({ searchParams }: PageProps<"/admin/activaciones">) {
  return (
    <EncabezadoAdmin>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {searchParams.then((sp) => {
          const uno = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
          const filtro = filtroDesdeParametros((k) => uno(sp[k]));
          return <Contenido filtro={filtro} />;
        })}
      </Suspense>
    </EncabezadoAdmin>
  );
}

function enlace(f: FiltroActivaciones, cambio: Partial<FiltroActivaciones>) {
  const q = parametrosFiltro({ ...f, pagina: undefined, ...cambio }).toString();
  return `/admin/activaciones${q ? `?${q}` : ""}`;
}

async function Contenido({ filtro }: { filtro: FiltroActivaciones }) {
  const { supabase, datos } = await exigirSuperAdmin();
  const [{ activaciones, total }, cifras, lotes, planes] = await Promise.all([
    traerActivaciones(datos, filtro),
    contarActivaciones(datos),
    traerLotes(datos, 10),
    traerPlanes(supabase),
  ]);
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));

  return (
    <>
      <ActualizadorTiempoReal canal="admin-activaciones" tablas={["activaciones", "referidos"]} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Activaciones</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Cada fila es un cliente de ATOM y cuándo se activó. Al guardar, el sistema revisa si llegó por un referente
            (busca su registro de referido por correo, celular o cuenta Dropi) y aplica las reglas del bono. Todo queda en
            la bitácora.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/activaciones/nueva" className={buttonVariants({ size: "sm" })}>
            <FilePlus2 aria-hidden /> Nueva
          </Link>
          <Link href="/admin/activaciones/cargar" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Upload aria-hidden /> Carga masiva
          </Link>
          <Link href="/admin/activaciones/bitacora" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <History aria-hidden /> Bitácora
          </Link>
        </div>
      </div>


      {cifras.lotesPorAprobar > 0 && (
        <Aviso tono="alerta">
          <p>
            <span className="font-bold">
              {cifras.lotesPorAprobar === 1 ? "1 lote espera" : `${cifras.lotesPorAprobar} lotes esperan`} la aprobación de un
              segundo super_admin
            </span>{" "}
            (más de 20 bonos o más de $1.000.000). Ábrelo en la lista de cargas de abajo.
          </p>
        </Aviso>
      )}

      {cifras.notasPendientes > 0 && (
        <Aviso tono="alerta">
          <p>
            <span className="font-bold">
              {cifras.notasPendientes === 1 ? "1 nota de ajuste pendiente" : `${cifras.notasPendientes} notas de ajuste pendientes`}
            </span>
            : se editó una activación cuyo bono ya estaba pagado. Tenlas en cuenta en el siguiente pago del referente
            (aparecen en su página).
          </p>
        </Aviso>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        <TarjetaResumen titulo="Registros" valor={String(cifras.total)} detalle="Sin contar los anulados" />
        <TarjetaResumen titulo="Clientes previos" valor={String(cifras.previos)} />
        <TarjetaResumen titulo="Activaciones nuevas" valor={String(cifras.nuevas)} />
        <TarjetaResumen titulo="En revisión" valor={String(cifras.revision)} detalle="Revisión manual o auto-referido" />
        <TarjetaResumen titulo="Sin referente" valor={String(cifras.sinReferente)} detalle="No llegaron por el link de nadie" />
      </div>

      <Card>
        <CardHeader className="gap-4">
          <CardTitle>Registros</CardTitle>
          <form action="/admin/activaciones" className="flex flex-wrap gap-2">
            {filtro.tipo && <input type="hidden" name="tipo" value={filtro.tipo} />}
            {filtro.estado && <input type="hidden" name="estado" value={filtro.estado} />}
            {filtro.resultado && <input type="hidden" name="resultado" value={filtro.resultado} />}
            {filtro.referente && <input type="hidden" name="referente" value={filtro.referente} />}
            <label htmlFor="q" className="sr-only">Buscar cliente</label>
            <Input id="q" name="q" defaultValue={filtro.q} placeholder="Cliente: nombre, correo o celular" className="max-w-xs" />
            <label htmlFor="ref" className="sr-only">Buscar referente</label>
            <Input id="ref" name="ref" defaultValue={filtro.ref} placeholder="Referente: nombre, correo o código" className="max-w-xs" />
            <button type="submit" className={buttonVariants({ variant: "outline", size: "sm" })}>Buscar</button>
            {(filtro.q || filtro.ref) && (
              <Link href={enlace(filtro, { q: undefined, ref: undefined })} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                Limpiar búsqueda
              </Link>
            )}
          </form>
          <nav aria-label="Filtrar por referente" className="flex flex-wrap gap-1">
            <Link href={enlace(filtro, { referente: undefined })} className={pildora(!filtro.referente)}>Con y sin referente</Link>
            <Link href={enlace(filtro, { referente: "con" })} className={pildora(filtro.referente === "con")}>Con referente</Link>
            <Link href={enlace(filtro, { referente: "sin" })} className={pildora(filtro.referente === "sin")}>Sin referente</Link>
          </nav>
          <nav aria-label="Filtrar por tipo" className="flex flex-wrap gap-1">
            <Link href={enlace(filtro, { tipo: undefined })} className={pildora(!filtro.tipo)}>Todos los tipos</Link>
            {Object.entries(TIPOS_ACTIVACION).map(([id, t]) => (
              <Link key={id} href={enlace(filtro, { tipo: id })} className={pildora(filtro.tipo === id)}>{t}</Link>
            ))}
          </nav>
          <nav aria-label="Filtrar por estado" className="flex flex-wrap gap-1">
            <Link href={enlace(filtro, { estado: undefined })} className={pildora(!filtro.estado)}>Todos los estados</Link>
            {Object.entries(ESTADOS_ACTIVACION).map(([id, t]) => (
              <Link key={id} href={enlace(filtro, { estado: id })} className={pildora(filtro.estado === id)}>{t}</Link>
            ))}
          </nav>
          <nav aria-label="Filtrar por resultado" className="flex flex-wrap gap-1">
            <Link href={enlace(filtro, { resultado: undefined })} className={pildora(!filtro.resultado)}>Todos los resultados</Link>
            {FILTROS_RESULTADO.map((id) => (
              <Link key={id} href={enlace(filtro, { resultado: id })} className={pildora(filtro.resultado === id)}>
                {RESULTADOS[id].titulo}
              </Link>
            ))}
          </nav>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardDescription>{total === 1 ? "1 registro" : `${total} registros`} con este filtro.</CardDescription>
            {total > 0 && (
              <a href={`/admin/activaciones/exportar?${parametrosFiltro({ ...filtro, pagina: undefined }).toString()}`} className={buttonVariants({ variant: "outline", size: "sm" })} download>
                <Download aria-hidden /> Exportar (Excel)
              </a>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {activaciones.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No hay registros con este filtro.</p>
          ) : (
            <Table className="tabla-activaciones">
              <TableHeader>
                <TableRow>
                  <TableHead>Cliente</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead>Activación</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>Resultado</TableHead>
                  <TableHead>Referente</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {activaciones.map((a) => {
                  const hora = a.hora_activacion?.slice(0, 5);
                  return (
                    <TableRow key={a.id} className={a.estado === "anulado" ? "opacity-60" : undefined}>
                      <TableCell data-label="Cliente">
                        <Link href={`/admin/activaciones/${a.id}`} className="grid min-w-0 hover:underline">
                          <span className="line-clamp-2 font-medium break-words" title={a.nombre}>{a.nombre}</span>
                          <span className="truncate text-xs text-muted-foreground" title={a.buyer_email}>{a.buyer_email}</span>
                        </Link>
                      </TableCell>
                      <TableCell data-label="Tipo">{TIPOS_ACTIVACION[a.tipo]}</TableCell>
                      <TableCell data-label="Plan">{nombrePlan(planes, a.plan_id)}</TableCell>
                      <TableCell data-label="Activación">
                        {a.fecha_activacion ? (
                          <time dateTime={a.fecha_activacion} title={fechaEnPalabras(a.fecha_activacion, hora)}>
                            {/* Si no cabe en una línea, se parte solo en el «·» */}
                            {fechaCorta(a.fecha_activacion, hora).split(" · ").map((parte, i, todas) => (
                              <Fragment key={i}>
                                <span className="whitespace-nowrap">{parte}{i < todas.length - 1 && " ·"}</span>
                                {i < todas.length - 1 && " "}
                              </Fragment>
                            ))}
                          </time>
                        ) : (
                          <span className="text-muted-foreground">Sin fecha</span>
                        )}
                      </TableCell>
                      <TableCell data-label="Estado">{ESTADOS_ACTIVACION[a.estado]}</TableCell>
                      <TableCell data-label="Resultado">
                        <ResultadoActual actual={a.resultado_actual} alCargar={a.resultado} referido={a.referido} />
                      </TableCell>
                      <TableCell data-label="Referente">
                        <CeldaReferente referido={a.referido} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          {paginas > 1 && (
            <nav aria-label="Páginas" className="mt-4 flex items-center justify-center gap-3 text-sm">
              {(filtro.pagina ?? 1) > 1 && (
                <Link href={enlace(filtro, { pagina: (filtro.pagina ?? 1) - 1 })} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                  ← Anterior
                </Link>
              )}
              <span className="text-muted-foreground">Página {filtro.pagina ?? 1} de {paginas}</span>
              {(filtro.pagina ?? 1) < paginas && (
                <Link href={enlace(filtro, { pagina: (filtro.pagina ?? 1) + 1 })} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                  Siguiente →
                </Link>
              )}
            </nav>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Cargas masivas recientes</CardTitle>
          <CardDescription>Cada archivo es un lote: entra para ver su vista previa, confirmarlo, aprobarlo o revertirlo.</CardDescription>
        </CardHeader>
        <CardContent>
          {lotes.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Todavía no hay cargas masivas.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Archivo</TableHead>
                  <TableHead>Tipo de lote</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="text-right">Filas</TableHead>
                  <TableHead className="text-right">Bonos previstos</TableHead>
                  <TableHead>Subido</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lotes.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell data-label="Archivo">
                      <Link href={`/admin/activaciones/lotes/${l.id}`} className="font-medium hover:underline">
                        {l.archivo_nombre}
                      </Link>
                    </TableCell>
                    <TableCell data-label="Tipo de lote">{l.tipo === "cliente_previo" ? "Clientes previos" : "Activaciones nuevas"}</TableCell>
                    <TableCell data-label="Estado"><EtiquetaLote estado={l.estado} /></TableCell>
                    <TableCell data-label="Filas" className="text-right tabular-nums">{l.resumen?.total ?? "—"}</TableCell>
                    <TableCell data-label="Bonos previstos" className="text-right tabular-nums">
                      {l.bonos_previstos} · {formatoPesos(l.valor_bonos_previsto)}
                    </TableCell>
                    <TableCell data-label="Subido">{formatoFecha(l.creado_en)}</TableCell>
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
