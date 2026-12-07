import type { Metadata } from "next";
import { Suspense } from "react";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { LINK_AGENDA_CAPACITACION, LINK_VIDEOS_ACTIVACION } from "@/lib/config-programa";
import { exigirAccesoComercial } from "@/lib/comercial/acceso";
import { momentoConsulta } from "@/lib/comercial/fechas";
import { leerFiltros } from "@/lib/comercial/filtros";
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

  return (
    <>
      <ActualizadorTiempoReal
        tablas={["referidos", "comercial_referidos", "comercial_citas", "comercial_notas", "comercial_pagos_informados"]}
        canal="comercial-embudo"
      />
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
