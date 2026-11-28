"use client";

import { useEffect, useRef } from "react";

/** Duración del saludo (igual que la animación brazo-saludo en globals.css). */
const DURACION_SALUDO = 1500;
/** Al cargar, saluda cuando la entrada (rebote) ya casi terminó. */
const ESPERA_AL_CARGAR = 800;

/*
 * Contenedor de la mascota que dispara el saludo con el brazo:
 *  - al cargar (si saludarAlCargar),
 *  - al pasar el mouse por la mascota o al tocarla en el celular,
 *  - al pasar por un botón .dispara-saludo de la misma .zona-saludo
 *    (ej. "Quiero ser referente"), o al enfocarlo con el teclado.
 * El saludo se marca con data-gesto="saludar" y lo anima el CSS.
 * Con prefers-reduced-motion no saluda (los brazos se quedan quietos).
 */
export function MascotaGestos({
  className,
  saludarAlCargar = false,
  puedeSaludar = true,
  celebrar = false,
  children,
}: {
  className?: string;
  saludarAlCargar?: boolean;
  /** false: no saluda (ej. la mascota triste de la página de error). */
  puedeSaludar?: boolean;
  /** Celebración continua (/gracias): la anima el CSS con data-gesto="celebrar". */
  celebrar?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || celebrar || !puedeSaludar) return;
    const quieto = window.matchMedia("(prefers-reduced-motion: reduce)");
    let fin = 0;
    let inicio = 0;

    function saludar() {
      if (quieto.matches || el!.dataset.gesto === "saludar") return;
      el!.dataset.gesto = "saludar";
      fin = window.setTimeout(() => delete el!.dataset.gesto, DURACION_SALUDO);
    }
    function alEntrar(e: PointerEvent) {
      if (e.pointerType === "mouse") saludar();
    }
    function alTocar(e: PointerEvent) {
      if (e.pointerType !== "mouse") saludar();
    }

    if (saludarAlCargar) inicio = window.setTimeout(saludar, ESPERA_AL_CARGAR);
    el.addEventListener("pointerenter", alEntrar);
    el.addEventListener("pointerdown", alTocar);

    const botones = Array.from(el.closest(".zona-saludo")?.querySelectorAll<HTMLElement>(".dispara-saludo") ?? []);
    for (const b of botones) {
      b.addEventListener("pointerenter", alEntrar);
      b.addEventListener("focusin", saludar);
    }

    return () => {
      clearTimeout(inicio);
      clearTimeout(fin);
      el.removeEventListener("pointerenter", alEntrar);
      el.removeEventListener("pointerdown", alTocar);
      for (const b of botones) {
        b.removeEventListener("pointerenter", alEntrar);
        b.removeEventListener("focusin", saludar);
      }
    };
  }, [saludarAlCargar, puedeSaludar, celebrar]);

  return (
    <div ref={ref} className={className} data-gesto={celebrar ? "celebrar" : undefined}>
      {children}
    </div>
  );
}
