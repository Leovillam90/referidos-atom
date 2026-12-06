import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { exigirSuperAdmin } from "@/lib/datos-admin";
import { traerPlantillas } from "@/lib/comercial/datos";
import { VARIABLES_PLANTILLA } from "@/lib/comercial/plantillas";
import { EncabezadoAdmin } from "../../encabezado";
import { FormularioPlantilla } from "./formulario";

export const metadata: Metadata = { title: "Plantillas de WhatsApp · Gestión comercial · Referidos ATOM" };

export default function PaginaPlantillas() {
  return (
    <EncabezadoAdmin comercial>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        <Contenido />
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido() {
  // Las plantillas son configuración: solo el super_admin (al comercial, exigirSuperAdmin lo devuelve a la lista)
  const { supabase } = await exigirSuperAdmin();
  const plantillas = await traerPlantillas(supabase);
  return (
    <>
      <div className="grid gap-1">
        <Link href="/admin/comercial" className="text-sm text-muted-foreground hover:underline">
          ← Gestión comercial
        </Link>
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Plantillas de WhatsApp</h1>
        <p className="text-sm text-muted-foreground">
          En la ficha de cada referido se sugiere la plantilla de su etapa, ya llena con sus datos, y se puede editar antes
          de enviar. Variables disponibles:{" "}
          {VARIABLES_PLANTILLA.map((v, i) => (
            <span key={v.clave}>
              {i > 0 && ", "}
              <code className="font-mono text-foreground">{`{${v.clave}}`}</code> ({v.detalle})
            </span>
          ))}
          .
        </p>
      </div>
      {plantillas.map((p) => (
        <Card key={p.clave}>
          <CardHeader>
            <CardTitle>{p.titulo}</CardTitle>
            <CardDescription>Se sugiere en: {SUGERIDA_EN[p.clave]}</CardDescription>
          </CardHeader>
          <CardContent>
            <FormularioPlantilla clave={p.clave} texto={p.texto} />
          </CardContent>
        </Card>
      ))}
    </>
  );
}

const SUGERIDA_EN: Record<string, string> = {
  primer_contacto: "Nuevo, Contactado y Perdido",
  recordatorio_cita: "Agendado y Activado (cita de capacitación)",
  enviar_videos: "Presentación hecha y En activación",
  despues_capacitacion: "Capacitado",
};
