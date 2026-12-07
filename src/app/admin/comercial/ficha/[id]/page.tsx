import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { EncabezadoAdmin } from "../../../encabezado";
import { CargandoFicha, FichaContenido } from "../../ficha";

export const metadata: Metadata = { title: "Ficha comercial · Referidos ATOM" };

/** La ficha como página completa (enlace directo, resumen diario, recarga). */
export default function PaginaFicha({ params }: PageProps<"/admin/comercial/ficha/[id]">) {
  return (
    <EncabezadoAdmin comercial>
      <div className="mx-auto grid w-full max-w-2xl gap-4">
        <Link href="/admin/comercial" className="text-sm text-muted-foreground hover:underline">
          ← Embudo comercial
        </Link>
        <Suspense fallback={<CargandoFicha />}>
          {params.then(({ id }) => (
            <>
              <ActualizadorTiempoReal
                tablas={["comercial_referidos", "comercial_notas", "comercial_citas", "comercial_pagos_informados", "referidos"]}
                canal={`comercial-${id}`}
              />
              <FichaContenido id={id} />
            </>
          ))}
        </Suspense>
      </div>
    </EncabezadoAdmin>
  );
}
