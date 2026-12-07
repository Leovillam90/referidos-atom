import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { BarChart3, Download, MessageSquareText } from "lucide-react";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { buttonVariants } from "@/components/ui/button";
import { LINK_AGENDA_CAPACITACION, LINK_VIDEOS_ACTIVACION } from "@/lib/config-programa";
import { exigirAccesoComercial } from "@/lib/comercial/acceso";
import { momentoConsulta } from "@/lib/comercial/fechas";
import { filtrosAUrl, leerFiltros } from "@/lib/comercial/filtros";
import { nombreCorto, traerEquipo, traerFilasComerciales, traerPlantillas } from "@/lib/comercial/datos";
import { EncabezadoAdmin } from "../encabezado";
import { Embudo } from "./embudo";

export const metadata: Metadata = { title: "Embudo comercial · Referidos ATOM" };

type Parametros = Record<string, string | string[] | undefined>;

export default function PaginaComercial({ searchParams }: PageProps<"/admin/comercial">) {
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

async function Contenido({ sp }: { sp: Parametros }) {
  const { supabase, usuario, rol } = await exigirAccesoComercial();
  const esAdmin = rol === "super_admin";
  // La base solo devuelve lo que le corresponde a quien consulta (el comercial: sus asignados, salvo «ve todos»)
  const [filas, equipo, plantillas] = await Promise.all([
    traerFilasComerciales(supabase),
    traerEquipo(supabase),
    traerPlantillas(supabase),
  ]);
  const filtros = leerFiltros(sp);
  const pagos = filas.filter((r) => r.pago_informado_en).length;

  return (
    <>
      <ActualizadorTiempoReal
        tablas={["referidos", "comercial_referidos", "comercial_citas", "comercial_notas", "comercial_pagos_informados"]}
        canal="comercial-embudo"
      />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">{esAdmin ? "Embudo comercial" : "Mis referidos"}</h1>
          <p className="text-sm text-muted-foreground">
            Solo WhatsApp. Arrastra la tarjeta a la etapa siguiente o tócala para ver su ficha.
          </p>
        </div>
        {esAdmin && (
          <div className="flex flex-wrap gap-2">
            {pagos > 0 && !filtros.pagoInformado && (
              <Link href="/admin/comercial?vista=pago_informado" className={buttonVariants({ size: "sm" })}>
                Pagos informados: {pagos}
              </Link>
            )}
            <Link href="/admin/comercial/metricas" className={buttonVariants({ variant: "outline", size: "sm" })}>
              <BarChart3 aria-hidden /> Métricas
            </Link>
            <Link href="/admin/comercial/plantillas" className={buttonVariants({ variant: "outline", size: "sm" })}>
              <MessageSquareText aria-hidden /> Plantillas
            </Link>
            <a href={`/admin/comercial/exportar${filtrosAUrl(filtros)}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              <Download aria-hidden /> Exportar
            </a>
          </div>
        )}
      </div>
      <Embudo
        filas={filas}
        filtrosIniciales={filtros}
        equipo={equipo}
        contexto={{
          ahora: momentoConsulta(),
          esAdmin,
          plantillas,
          asesor: nombreCorto(usuario.email),
          enlaceCita: LINK_AGENDA_CAPACITACION,
          videos: LINK_VIDEOS_ACTIVACION,
          correos: Object.fromEntries(equipo.map((e) => [e.user_id, e.correo])),
        }}
      />
    </>
  );
}
