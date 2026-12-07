"use client";

import { usePathname, useRouter } from "next/navigation";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Ficha lateral sobre el embudo (ruta interceptada): a la derecha en
 * escritorio y en pantalla completa en el celular. Al cerrar vuelve al
 * embudo con el historial del navegador.
 */
export function CajonFicha({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const ruta = usePathname();
  // Al navegar a otra página el espacio de la ficha se vacía; esto evita un parpadeo
  if (!ruta.startsWith("/admin/comercial/ficha/")) return null;
  const cerrar = () => {
    if (window.history.length > 1) router.back();
    else router.push("/admin/comercial", { scroll: false });
  };
  return (
    <Dialog.Root open onOpenChange={(v) => !v && cerrar()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/45 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup
          aria-label="Ficha del referido"
          className="fixed inset-0 z-40 overflow-y-auto overscroll-contain bg-dark-gunmetal shadow-2xl transition-transform duration-200 data-ending-style:translate-x-full data-starting-style:translate-x-full md:inset-y-0 md:right-0 md:left-auto md:w-[min(36rem,100vw)] md:border-l md:border-white/10"
        >
          <Dialog.Close
            aria-label="Cerrar la ficha"
            className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "absolute top-3 right-3 z-10")}
          >
            <X aria-hidden />
          </Dialog.Close>
          <div className="p-4 pt-5 sm:p-6">{children}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
