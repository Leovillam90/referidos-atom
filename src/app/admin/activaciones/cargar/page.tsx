import type { Metadata } from "next";
import { Suspense } from "react";
import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { exigirSuperAdmin } from "@/lib/datos-admin";
import { EncabezadoAdmin } from "../../encabezado";
import { Volver } from "../componentes";
import { FormularioCarga } from "./formulario-carga";

export const metadata: Metadata = { title: "Carga masiva · Activaciones · Referidos ATOM" };

// Leer y validar un archivo de hasta 5.000 filas puede tardar: hasta 60 s
// (máximo del plan Hobby de Vercel sin Fluid Compute). La vista previa y
// el guardado se hacen por partes, cada una muy por debajo de ese límite.
export const maxDuration = 60;

export default function PaginaCargar() {
  return (
    <EncabezadoAdmin>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        <Contenido />
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido() {
  await exigirSuperAdmin();
  return (
    <>
      <div className="grid gap-1">
        <Volver href="/admin/activaciones">Activaciones</Volver>
        <h1 className="text-2xl font-black tracking-tight sm:text-3xl">Carga masiva</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Sube un Excel (.xlsx), un .csv o un .zip con varios. Nada se guarda hasta que revises la vista previa y la
          confirmes.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Cómo funciona</CardTitle>
          <CardDescription>
            <span className="block">1. <strong>Subir:</strong> el archivo va directo a un almacenamiento privado.</span>
            <span className="block">
              2. <strong>Validar y previsualizar:</strong> se revisa cada fila y verás un resumen (válidas, con error,
              duplicadas, bonos, ya clientes, revisión manual, sin referente) y el detalle por fila.
            </span>
            <span className="block">
              3. <strong>Confirmar:</strong> se guardan las filas. Es de <strong>todo o nada</strong>: si una sola fila
              tiene un error (correo o celular inválido, plan que no existe, fecha…), no se puede confirmar; descarga el
              reporte, corrige el archivo y súbelo de nuevo. Si el lote genera más de 20 bonos o más de $1.000.000, primero
              lo debe aprobar <strong>otro</strong> super_admin.
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <a href="/admin/activaciones/cargar/plantilla" className={buttonVariants({ variant: "outline", size: "sm" }) + " justify-self-start"} download>
            <Download aria-hidden /> Descargar plantilla de Excel
          </a>
          <p className="text-xs text-muted-foreground">
            Límites: 10 MB por archivo, 5.000 filas por carga, .zip con máximo 20 archivos (sin carpetas) y 50 MB
            descomprimido. No se aceptan archivos con macros (.xlsm). Fechas: DD/MM/AAAA, AAAA-MM-DD o fecha de Excel.
            Correo: real (no de prueba, temporal ni mal escrito, y de un dominio que exista). Celular con indicativo:
            obligatorio en activaciones nuevas; en clientes previos es opcional, pero si viene debe ser un celular válido.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Subir archivo</CardTitle>
        </CardHeader>
        <CardContent>
          <FormularioCarga />
        </CardContent>
      </Card>
    </>
  );
}
