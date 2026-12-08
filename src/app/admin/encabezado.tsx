import Link from "next/link";
import { Suspense } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { MarcoApp } from "@/components/marco-app";
import { verificarAccesoComercial } from "@/lib/comercial/acceso";
import { cerrarSesion } from "../panel/acciones";

function CerrarSesion() {
  return (
    <form action={cerrarSesion}>
      <Button type="submit" variant="ghost" size="sm">
        Cerrar sesión
      </Button>
    </form>
  );
}

function AccionesAdmin() {
  return (
    <>
      <Link href="/admin/comercial" className={buttonVariants({ variant: "ghost", size: "sm" })}>
        Comercial
      </Link>
      <Link href="/admin/activaciones" className={buttonVariants({ variant: "ghost", size: "sm" })}>
        Activaciones
      </Link>
      <Link href="/admin/reglas" className={buttonVariants({ variant: "ghost", size: "sm" })}>
        Reglas
      </Link>
      <Link href="/admin/estado" prefetch={false} className={buttonVariants({ variant: "ghost", size: "sm" })}>
        Estado
      </Link>
      <Link href="/panel" className={buttonVariants({ variant: "ghost", size: "sm" })}>
        Mi panel
      </Link>
      <CerrarSesion />
    </>
  );
}

/** En la gestión comercial: el super_admin ve todo el menú; el rol comercial solo «Comercial». */
async function AccionesSegunRol() {
  const { rol, usuario, nombreVisible } = await verificarAccesoComercial();
  if (rol === "super_admin") return <AccionesAdmin />;
  const quien = nombreVisible ?? usuario?.email?.split("@")[0];
  return (
    <>
      {quien && (
        <span className="px-2 text-sm text-muted-foreground">
          <span className="font-bold text-foreground">{quien}</span> · Comercial
        </span>
      )}
      <Link href="/admin/comercial" className={buttonVariants({ variant: "ghost", size: "sm" })}>
        Comercial
      </Link>
      <CerrarSesion />
    </>
  );
}

/**
 * Barra superior y contenedor común de las páginas de administración.
 * comercial = página de /admin/comercial, a la que también entra el rol comercial.
 */
export function EncabezadoAdmin({ children, comercial = false }: { children: React.ReactNode; comercial?: boolean }) {
  return (
    <MarcoApp
      inicio={comercial ? "/admin/comercial" : "/admin"}
      etiqueta={comercial ? "Gestión comercial" : "Super admin"}
      acciones={
        comercial ? (
          <Suspense fallback={<CerrarSesion />}>
            <AccionesSegunRol />
          </Suspense>
        ) : (
          <AccionesAdmin />
        )
      }
    >
      {children}
    </MarcoApp>
  );
}
