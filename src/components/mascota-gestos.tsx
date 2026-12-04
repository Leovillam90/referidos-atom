"use client";

import { useEffect, useRef } from "react";

/** Duración del saludo (igual que la animación brazo-saludo en globals.css). */
const DURACION_SALUDO = 1500;
/** Primer saludo: cuando la entrada (rebote) ya terminó. */
const PRIMER_SALUDO = 1600;
/** Con celebración, el primer saludo llega cuando esta termina (espera 0,7 s + 2 s + pausa). */
const PRIMER_SALUDO_TRAS_CELEBRAR = 4200;
/** Fin de la celebración (espera 0,7 s + 2 s, ver globals.css) más un margen. */
const FIN_CELEBRACION = 2900;
/** Entre un saludo y el siguiente: 6–8 s (aleatorio, para que se vea natural). */
const INTERVALO_MIN = 6000;
const INTERVALO_MAX = 8000;

/*
 * Contenedor de la mascota que la hace saludar SOLA, en bucle: cada 6–8 s
 * levanta el brazo (data-gesto="saludar", lo anima el CSS). No escucha el
 * mouse, el teclado ni los toques: la animación no depende de la persona y
 * nunca interfiere con el formulario.
 *
 * La celebración de /gracias (data-celebrar) es solo CSS y corre una vez al
 * cargar; aquí se espera a que termine antes del primer saludo y luego se
 * quita el atributo, para que el CSS no la repita nunca.
 * Con prefers-reduced-motion no saluda; con la pestaña oculta, tampoco.
 */
export function MascotaGestos({
  className,
  style,
  puedeSaludar = true,
  celebrar = false,
  children,
}: {
  className?: string;
  style?: React.CSSProperties;
  /** false: no saluda (ej. la mascota triste o quieta de las páginas de error). */
  puedeSaludar?: boolean;
  celebrar?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !celebrar) return;
    const fin = window.setTimeout(() => delete el.dataset.celebrar, FIN_CELEBRACION);
    return () => clearTimeout(fin);
  }, [celebrar]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !puedeSaludar) return;
    const quieto = window.matchMedia("(prefers-reduced-motion: reduce)");
    let siguiente = 0;
    let fin = 0;

    function programar(espera: number) {
      siguiente = window.setTimeout(saludar, espera);
    }
    function saludar() {
      if (!quieto.matches && !document.hidden) {
        el!.dataset.gesto = "saludar";
        fin = window.setTimeout(() => delete el!.dataset.gesto, DURACION_SALUDO);
      }
      programar(INTERVALO_MIN + Math.random() * (INTERVALO_MAX - INTERVALO_MIN));
    }

    programar(celebrar ? PRIMER_SALUDO_TRAS_CELEBRAR : PRIMER_SALUDO);
    return () => {
      clearTimeout(siguiente);
      clearTimeout(fin);
      delete el.dataset.gesto;
    };
  }, [puedeSaludar, celebrar]);

  return (
    <div ref={ref} className={className} style={style} data-celebrar={celebrar ? "" : undefined}>
      {children}
    </div>
  );
}
