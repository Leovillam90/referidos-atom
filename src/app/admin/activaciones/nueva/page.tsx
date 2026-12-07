import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { exigirSuperAdmin, type ClienteSuperAdmin } from "@/lib/datos-admin";
import { formatoFechaHoraIso } from "@/lib/formato";
import { hoyColombia } from "@/lib/activaciones/fechas";
import { traerListasValidacion, traerReferidosPendientes } from "@/lib/activaciones/servidor";
import { traerPlanes } from "@/lib/planes";
import { EncabezadoAdmin } from "../../encabezado";
import { Volver } from "../componentes";
import { FormularioNueva, type InicialNueva } from "./formulario-nueva";

export const metadata: Metadata = { title: "Nueva activación · Administración · Referidos ATOM" };

export default function PaginaNueva({ searchParams }: PageProps<"/admin/activaciones/nueva">) {
  return (
    <EncabezadoAdmin>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {searchParams.then((sp) => {
          // ?referido=<id>: viene de «Registrar activación» en la gestión comercial
          const r = Array.isArray(sp.referido) ? sp.referido[0] : sp.referido;
          return <Contenido referidoId={z.uuid().safeParse(r).success ? r! : null} />;
        })}
      </Suspense>
    </EncabezadoAdmin>
  );
}

type ReferidoParaActivar = {
  id: string;
  nombre: string | null;
  correo: string;
  telefono: string;
  cuenta_dropi: string;
  plan_solicitado: string | null;
  estado_bono: string;
  created_at: string;
  referente: { nombre: string } | null;
};

type PagoInformadoPendiente = { nota: string | null; informado_por_correo: string | null; informado_en: string };

/** El referido que se quiere activar, si existe y todavía no tiene una activación asociada. */
async function traerParaActivar(datos: ClienteSuperAdmin, id: string) {
  const [referido, vinculo, pago] = await Promise.all([
    datos
      .from("referidos")
      .select("id, nombre, correo, telefono, cuenta_dropi, plan_solicitado, estado_bono, created_at, referente:referentes(nombre)")
      .eq("id", id)
      .maybeSingle<ReferidoParaActivar>(),
    datos.from("activaciones_vinculos").select("activacion_id").eq("referido_id", id).limit(1).maybeSingle<{ activacion_id: string }>(),
    datos
      .from("comercial_pagos_informados")
      .select("nota, informado_por_correo, informado_en")
      .eq("referido_id", id)
      .eq("estado", "pendiente")
      .maybeSingle<PagoInformadoPendiente>(),
  ]);
  for (const r of [referido, vinculo, pago]) if (r.error) throw new Error(`No se pudo leer el referido: ${r.error.message}`);
  return { referido: referido.data, activacionId: vinculo.data?.activacion_id ?? null, pago: pago.data };
}

async function Contenido({ referidoId }: { referidoId: string | null }) {
  const { supabase, datos } = await exigirSuperAdmin();
  const [planes, pendientes, listas, paraActivar] = await Promise.all([
    traerPlanes(supabase),
    traerReferidosPendientes(datos),
    traerListasValidacion(supabase),
    referidoId ? traerParaActivar(datos, referidoId) : null,
  ]);

  // Datos del referido ya llenos: el correo de su cuenta Dropi (si la escribió como correo; si no, el de su
  // registro), su celular y el plan que le interesa. El super_admin completa el plan real, la fecha y confirma.
  const x = paraActivar?.referido;
  const inicial: InicialNueva | undefined =
    x && !paraActivar.activacionId
      ? {
          referido: {
            id: x.id,
            nombre: x.nombre,
            correo: x.correo,
            telefono: x.telefono,
            cuenta_dropi: x.cuenta_dropi,
            estado: x.estado_bono,
            registrado: x.created_at,
            referente: x.referente?.nombre ?? null,
          },
          valores: {
            nombre: x.nombre ?? "",
            correo: x.cuenta_dropi.includes("@") ? x.cuenta_dropi.trim().toLowerCase() : x.correo,
            celular: x.telefono,
            ...(x.plan_solicitado && planes.some((p) => p.id === x.plan_solicitado) ? { plan: x.plan_solicitado } : {}),
          },
        }
      : undefined;

  return (
    <>
      <div className="grid gap-1">
        {referidoId && x ? (
          <Volver href={`/admin/comercial/ficha/${x.id}`}>Ficha comercial</Volver>
        ) : (
          <Volver href="/admin/activaciones">Activaciones</Volver>
        )}
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Nueva activación</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Registra un cliente de ATOM. Antes de guardar verás qué pasará con el bono. Si ya existe un registro para esa
          persona (por correo, celular o cuenta Dropi), el sistema te avisa y no crea otro. El correo y el celular deben
          ser reales y válidos: no se aceptan correos de prueba, temporales o mal escritos, ni números fijos, inventados
          o bloqueados. El celular es obligatorio en una activación nueva.
        </p>
      </div>
      {referidoId && !x && (
        <p role="alert" className="rounded-3xl border border-destructive/60 bg-destructive/10 p-4 text-sm">
          No se encontró el referido del enlace. Puedes buscarlo abajo.
        </p>
      )}
      {x && paraActivar?.activacionId && (
        <p role="alert" className="rounded-3xl border border-destructive/60 bg-destructive/10 p-4 text-sm">
          {x.nombre ?? x.correo} ya tiene una activación registrada.{" "}
          <Link href={`/admin/activaciones/${paraActivar.activacionId}`} className="font-bold underline">
            Ver la activación
          </Link>
          . Si algo cambió, edítala en lugar de crear otra.
        </p>
      )}
      {inicial && (
        <div role="status" className="grid gap-1 rounded-3xl border border-sea-green/60 bg-sea-green/10 p-4 text-sm">
          <p>
            Datos tomados de la ficha de <strong>{x!.nombre ?? x!.correo}</strong>: correo de la cuenta Dropi, celular y
            plan de interés. <strong>Revisa el plan real, completa la fecha y confirma.</strong>
          </p>
          {paraActivar?.pago && (
            <p className="text-muted-foreground">
              Pago informado por {paraActivar.pago.informado_por_correo ?? "el equipo comercial"} el{" "}
              {formatoFechaHoraIso(paraActivar.pago.informado_en)}
              {paraActivar.pago.nota ? `: «${paraActivar.pago.nota}»` : "."} Al guardar la activación, el aviso queda
              atendido.
            </p>
          )}
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Datos del cliente</CardTitle>
          <CardDescription>
            Fecha y hora en hora Colombia. La hora es opcional, pero evita la revisión manual cuando el cliente se activó el
            mismo día en que se registró como referido.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FormularioNueva
            planes={planes.map((p) => ({ id: p.id, nombre: p.nombre, bono: p.bono }))}
            hoy={hoyColombia()}
            temporales={listas.temporales}
            inicial={inicial}
            pendientes={pendientes.map((r) => ({
              id: r.id,
              nombre: r.nombre,
              correo: r.correo,
              telefono: r.telefono,
              cuenta_dropi: r.cuenta_dropi,
              estado: r.estado_bono,
              registrado: r.created_at,
              referente: r.referente?.nombre ?? null,
            }))}
          />
        </CardContent>
      </Card>
    </>
  );
}
