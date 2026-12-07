import { Suspense } from "react";
import { redirect } from "next/navigation";

/** Enlace de la versión anterior (correos, Activaciones): la ficha ahora vive en /admin/comercial/ficha/[id]. */
export default function FichaAnterior({ params }: PageProps<"/admin/comercial/[id]">) {
  return (
    <Suspense fallback={null}>
      <Redirigir params={params} />
    </Suspense>
  );
}

async function Redirigir({ params }: { params: Promise<{ id: string }> }): Promise<React.ReactNode> {
  const { id } = await params;
  redirect(`/admin/comercial/ficha/${encodeURIComponent(id)}`);
}
