import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { exigirSuperAdmin } from "@/lib/datos-admin";
import { nombrePlan } from "@/lib/estados";
import { formatoFecha, formatoFechaHoraIso, formatoPesos } from "@/lib/formato";
import { formatoTelefono } from "@/lib/telefono";
import { traerPlanes } from "@/lib/planes";
import { fechaEnPalabras } from "@/lib/activaciones/fechas";
import { referentesDeReferidos, traerActivacion, traerBitacora, traerNotasAjuste } from "@/lib/activaciones/servidor";
import { ESTADOS_ACTIVACION, explicarResultado, TIPOS_ACTIVACION } from "@/lib/activaciones/textos";
import { EncabezadoAdmin } from "../../encabezado";
import { Aviso, CeldaReferente, ResultadoActual, Volver } from "../componentes";
import { HistorialBitacora } from "../bitacora/historial";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { FormularioEdicionActivacion } from "./formulario-edicion";
import { NotasAjuste } from "./notas-ajuste";

export const metadata: Metadata = { title: "Activación · Administración · Referidos ATOM" };

export default function PaginaActivacion({ params }: PageProps<"/admin/activaciones/[id]">) {
  return (
    <EncabezadoAdmin>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {params.then(({ id }) => (
          <Contenido id={id} />
        ))}
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido({ id }: { id: string }) {
  const { supabase, datos } = await exigirSuperAdmin();
  if (!z.uuid().safeParse(id).success) return <NoEncontrado />;
  const [a, planes, historial, notas] = await Promise.all([
    traerActivacion(datos, id),
    traerPlanes(supabase),
    traerBitacora(datos, { activacion: id }, 500),
    traerNotasAjuste(datos, { activacionId: id }),
  ]);
  if (!a) return <NoEncontrado />;
  const referentes = await referentesDeReferidos(datos, historial.map((e) => e.referido_id));
  const candidatos = a.detalle?.candidatos ?? [];
  const hora = a.hora_activacion?.slice(0, 5) ?? null;

  return (
    <>
      <ActualizadorTiempoReal canal="admin-activacion" tablas={["activaciones", "referidos"]} />
      <div className="grid gap-1">
        <Volver href="/admin/activaciones">Activaciones</Volver>
        <div className="flex flex-wrap items-start gap-3">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">{a.nombre}</h1>
          <ResultadoActual actual={a.resultado_actual} alCargar={a.resultado} referido={a.referido} siempreAlCargar />
        </div>
        <p className="text-sm text-muted-foreground">
          {a.buyer_email}
          {a.celular && <> · {formatoTelefono(a.celular)}</>}
          {a.cuenta_dropi && <> · Dropi: {a.cuenta_dropi}</>} · {TIPOS_ACTIVACION[a.tipo]} ·{" "}
          {a.origen === "manual" ? "carga manual" : (
            <>
              carga masiva (<Link href={`/admin/activaciones/lotes/${a.lote_id}`} className="underline">ver lote</Link>)
            </>
          )}{" "}
          · registrado el {formatoFechaHoraIso(a.creado_en)}
        </p>
      </div>

      {a.estado === "anulado" && (
        <Aviso>
          <p>
            <span className="font-bold">Registro anulado.</span> No se borra: queda para la historia. Lo que había cambiado
            en el registro del referido vinculado volvió a como estaba. Si la persona sí es cliente, crea un registro nuevo.
          </p>
        </Aviso>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Resultado</CardTitle>
          <CardDescription>{explicarResultado({ ...(a.detalle ?? {}), resultado: a.resultado_actual, referido_nombre: a.referido?.nombre ?? a.referido?.correo, referente_nombre: a.referido?.referente?.nombre, bono: a.referido?.bono }, { futuro: false })}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
          <Dato titulo="Plan">{nombrePlan(planes, a.plan_id)}</Dato>
          <Dato titulo="Fecha de activación">{a.fecha_activacion ? fechaEnPalabras(a.fecha_activacion, hora) : "Sin fecha"}</Dato>
          <Dato titulo="Estado del cliente">
            {ESTADOS_ACTIVACION[a.estado]}
            {a.reactivado_en && <> (reactivado el {formatoFecha(a.reactivado_en)})</>}
          </Dato>
          <Dato titulo="Referente">
            {a.referido ? <CeldaReferente referido={a.referido} /> : "Sin referente (no llegó por el link de nadie)"}
            {a.referido_elegido && (
              <span className="block text-xs text-muted-foreground">
                {a.referido ? "Referido vinculado elegido por un super_admin" : "Un super_admin indicó que no tiene referente"}
              </span>
            )}
          </Dato>
          {a.referido && (
            <>
              <Dato titulo="Referido vinculado (registro del bono)">
                <Link href={`/admin/referidos/${a.referido.id}`} className="underline">
                  {a.referido.nombre ?? a.referido.correo}
                </Link>
              </Dato>
              <Dato titulo="Bono para el referente">{formatoPesos(a.referido.bono)}</Dato>
            </>
          )}
          {a.tipo === "cliente_previo" && (
            <Dato titulo="Referidos marcados como «ya era cliente»">{a.detalle?.marcados ?? 0}</Dato>
          )}
          {a.notas && <Dato titulo="Notas">{a.notas}</Dato>}
        </CardContent>
      </Card>

      {candidatos.length > 0 && (a.resultado_actual === "revision_manual" || !a.referido) && (
        <Card>
          <CardHeader>
            <CardTitle>Referidos que podrían ser esta persona</CardTitle>
            <CardDescription>Para resolver la revisión, elige el correcto abajo en «Editar» (con la justificación).</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-2 text-sm">
              {candidatos.map((c) => (
                <li key={c.id} className="rounded-2xl border bg-dark-gunmetal/40 p-3">
                  <Link href={`/admin/referidos/${c.id}`} className="font-medium underline">{c.nombre ?? "Sin nombre"}</Link>{" "}
                  <span className="text-muted-foreground">
                    · referente {c.referente ?? "—"} · registrado el {formatoFechaHoraIso(c.registrado)} · estado {c.estado_bono}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {notas.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Notas de ajuste para el siguiente pago</CardTitle>
            <CardDescription>El bono ya estaba pagado cuando se editó: el pago no se modificó.</CardDescription>
          </CardHeader>
          <CardContent>
            <NotasAjuste notas={notas} />
          </CardContent>
        </Card>
      )}

      {a.estado !== "anulado" && (
        <Card>
          <CardHeader>
            <CardTitle>Editar</CardTitle>
            <CardDescription>
              Puedes cambiar el plan, la fecha, la hora, el estado y el referente (eligiendo el registro de referido
              vinculado). La justificación es
              obligatoria y antes de guardar verás cómo cambia el bono. Un bono ya pagado no se modifica: queda una nota de
              ajuste. Para reactivar a un cliente inactivo o cancelado, cambia el estado a «Activo» (nunca genera un bono
              nuevo). Si lo marcas como reembolsado o cancelado dentro de los 30 días desde su activación y el bono no se ha
              pagado, el bono pasa a «no aplica» (bono $0, Términos 7.1 d); después de 30 días no cambia. Para anularlo,
              elige «Anulado».
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FormularioEdicionActivacion
              id={a.id}
              tipo={a.tipo}
              planes={planes.map((p) => ({ id: p.id, nombre: p.nombre, bono: p.bono }))}
              valores={{
                plan_id: a.plan_id,
                fecha: a.fecha_activacion ?? "",
                hora: hora ?? "",
                estado: a.estado,
                referido: a.referido_elegido ? (a.referido_id ?? "ninguno") : "auto",
              }}
              candidatos={candidatos.map((c) => ({ id: c.id, titulo: `referente ${c.referente ?? "—"} (referido ${c.nombre ?? "sin nombre"})` }))}
              referidoActual={
                a.referido
                  ? { id: a.referido.id, titulo: `referente ${a.referido.referente?.nombre ?? "—"} (referido ${a.referido.nombre ?? a.referido.correo})` }
                  : null
              }
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Historial completo</CardTitle>
          <CardDescription>Todo lo que ha pasado con este registro (bitácora: nadie la puede editar ni borrar).</CardDescription>
        </CardHeader>
        <CardContent>
          <HistorialBitacora entradas={historial} planes={planes} referentes={referentes} />
        </CardContent>
      </Card>
    </>
  );
}

function Dato({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-xs text-muted-foreground">{titulo}</span>
      <span>{children}</span>
    </div>
  );
}

function NoEncontrado() {
  return (
    <div className="grid gap-2">
      <Volver href="/admin/activaciones">Activaciones</Volver>
      <p className="text-sm text-muted-foreground">No encontramos este registro.</p>
    </div>
  );
}
