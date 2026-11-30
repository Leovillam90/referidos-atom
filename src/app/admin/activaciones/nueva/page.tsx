import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { exigirSuperAdmin } from "@/lib/datos-admin";
import { hoyColombia } from "@/lib/activaciones/fechas";
import { traerListasValidacion, traerReferidosPendientes } from "@/lib/activaciones/servidor";
import { traerPlanes } from "@/lib/planes";
import { EncabezadoAdmin } from "../../encabezado";
import { Volver } from "../componentes";
import { FormularioNueva } from "./formulario-nueva";

export const metadata: Metadata = { title: "Nueva activación · Administración · Referidos ATOM" };

export default function PaginaNueva() {
  return (
    <EncabezadoAdmin>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        <Contenido />
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido() {
  const { supabase, datos } = await exigirSuperAdmin();
  const [planes, pendientes, listas] = await Promise.all([
    traerPlanes(supabase),
    traerReferidosPendientes(datos),
    traerListasValidacion(supabase),
  ]);
  return (
    <>
      <div className="grid gap-1">
        <Volver href="/admin/activaciones">Activaciones</Volver>
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Nueva activación</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Registra un cliente de ATOM. Antes de guardar verás qué pasará con el bono. Si ya existe un registro para esa
          persona (por correo, celular o cuenta Dropi), el sistema te avisa y no crea otro. El correo y el celular deben
          ser reales y válidos: no se aceptan correos de prueba, temporales o mal escritos, ni números fijos, inventados
          o bloqueados. El celular es obligatorio en una activación nueva.
        </p>
      </div>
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
