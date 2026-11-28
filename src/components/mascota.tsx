import Image from "next/image";
import { CaraMascota, Destellos, type Expresion } from "@/components/cara-mascota";
import { MascotaGestos } from "@/components/mascota-gestos";
import { ParallaxMouse } from "@/components/parallax-mouse";
import { cn } from "@/lib/utils";

/*
 * Mascota de ATOM armada por piezas (animación "cutout", sin video).
 * Nunca se deforma ni se recolorea: el tamaño se controla con el ancho del
 * contenedor y todo conserva la proporción del marco original (965×1200).
 *
 * Piezas (public/brand/mascota/*.webp, con .png de respaldo), recortadas de
 * la imagen original con scripts/mascota/piezas.py. En reposo, armadas, se
 * ven idénticas a la mascota completa (public/brand/mascota.webp):
 *   cuerpo · brazo izquierdo (puño) · brazo derecho (manga, gira desde el
 *   hombro) · mano derecha con su puño claro (gira desde el codo) · aro cian
 *   del hombro (va delante del brazo y esconde la unión al girar).
 *
 * Capas de movimiento (cada una con su propia animación, para que no choquen):
 *   halo (respira) · parallax (mouse, solo PC) · entrada (rebote) ·
 *   flotación o salto · vida · gesto (rebote leve al saludar) · brazos
 *   (respiración + saludo/celebración) · cara (ojos y boca en SVG).
 */
export const MASCOTA = { src: "/brand/mascota.webp", ancho: 965, alto: 1200 } as const;

/** Posición de cada pieza y pivotes, en píxeles del marco 965×1200. */
const PIEZAS = {
  cuerpo: { src: "/brand/mascota/cuerpo.webp", x: 178, y: 0, w: 783, h: 1200 },
  brazoIzq: { src: "/brand/mascota/brazo-izquierdo.webp", x: 709, y: 553, w: 256, h: 239 },
  brazoDer: { src: "/brand/mascota/brazo-derecho.webp", x: 270, y: 467, w: 263, h: 197 },
  manoDer: { src: "/brand/mascota/mano-derecha.webp", x: 0, y: 345, w: 407, h: 336 },
  aro: { src: "/brand/mascota/aro-hombro.webp", x: 442, y: 454, w: 130, h: 211 },
} as const;
const PIVOTES = { hombroDer: [466, 560], codoDer: [352, 556], hombroIzq: [722, 712] } as const;

const pct = (v: number, total: number) => `${((v / total) * 100).toFixed(4)}%`;
const origen = ([x, y]: readonly [number, number]) => `${pct(x, MASCOTA.ancho)} ${pct(y, MASCOTA.alto)}`;

/** Escala los anchos de "sizes" (ej. "(min-width: 1024px) 512px, 58vw") a una pieza más angosta. */
function sizesPieza(sizes: string, ancho: number) {
  const f = ancho / MASCOTA.ancho;
  return sizes
    .split(",")
    .map((parte) =>
      parte.replace(/(\d+(?:\.\d+)?)(px|vw)\s*$/, (_, n: string, u: string) => `${Math.ceil(Number(n) * f)}${u}`),
    )
    .join(",");
}

function Pieza({
  pieza,
  sizes,
  prioridad,
  alt = "",
}: {
  pieza: (typeof PIEZAS)[keyof typeof PIEZAS];
  sizes: string;
  prioridad: boolean;
  alt?: string;
}) {
  return (
    <Image
      src={pieza.src}
      width={pieza.w}
      height={pieza.h}
      sizes={sizesPieza(sizes, pieza.w)}
      alt={alt}
      // Las piezas del cuerpo se piden juntas: que no aparezca sin brazos
      loading={prioridad ? "eager" : undefined}
      draggable={false}
      className="absolute block h-auto max-w-none select-none"
      style={{
        left: pct(pieza.x, MASCOTA.ancho),
        top: pct(pieza.y, MASCOTA.alto),
        width: pct(pieza.w, MASCOTA.ancho),
      }}
    />
  );
}

export function Mascota({
  className,
  sizes,
  prioridad = false,
  movimiento = "flotar",
  parallax = false,
  halo = true,
  haloEnMovil = true,
  alt = "Mascota de ATOM",
  expresion = "normal",
  celebrar = false,
  saludarAlCargar = false,
}: {
  /** Ancho de la mascota (ej. "w-64 lg:w-[30rem]"). */
  className?: string;
  /** Ancho real en pantalla, para que el celular descargue imágenes pequeñas. */
  sizes: string;
  prioridad?: boolean;
  movimiento?: "flotar" | "saltar" | "quieta";
  parallax?: boolean;
  halo?: boolean;
  /** false: el halo solo se ve en PC (si el contenedor recorta la mascota en el celular). */
  haloEnMovil?: boolean;
  alt?: string;
  /** Expresión de la cara (ej. "feliz" en /gracias, "triste" en errores). */
  expresion?: Expresion;
  /** Celebración: brazos arriba al saltar, destellos y brillo más intenso en los ojos. */
  celebrar?: boolean;
  /** Saluda con el brazo al cargar la página (además de al pasar el mouse o tocarla). */
  saludarAlCargar?: boolean;
}) {
  const imagen = (
    <div className="anim-entrada">
      <div className={cn(movimiento === "flotar" && "anim-flotar", movimiento === "saltar" && "anim-salto")}>
        <div className={cn(movimiento !== "quieta" && "anim-vida")}>
          <div className="anim-saludo relative" style={{ aspectRatio: `${MASCOTA.ancho} / ${MASCOTA.alto}` }}>
            <Image
              src={PIEZAS.cuerpo.src}
              width={PIEZAS.cuerpo.w}
              height={PIEZAS.cuerpo.h}
              sizes={sizesPieza(sizes, PIEZAS.cuerpo.w)}
              alt={alt}
              preload={prioridad}
              draggable={false}
              className="absolute block h-auto max-w-none select-none"
              style={{
                left: pct(PIEZAS.cuerpo.x, MASCOTA.ancho),
                top: 0,
                width: pct(PIEZAS.cuerpo.w, MASCOTA.ancho),
              }}
            />
            {/* Brazo izquierdo (puño): gira desde el hombro */}
            <div className="brazo-respira brazo-izq absolute inset-0" style={{ transformOrigin: origen(PIVOTES.hombroIzq) }}>
              <div className="brazo-gesto absolute inset-0" style={{ transformOrigin: origen(PIVOTES.hombroIzq) }}>
                <Pieza pieza={PIEZAS.brazoIzq} sizes={sizes} prioridad={prioridad} />
              </div>
            </div>
            {/* Brazo derecho (mano abierta): la manga gira desde el hombro y la mano desde el codo */}
            <div className="brazo-respira brazo-der absolute inset-0" style={{ transformOrigin: origen(PIVOTES.hombroDer) }}>
              <div className="brazo-gesto absolute inset-0" style={{ transformOrigin: origen(PIVOTES.hombroDer) }}>
                <Pieza pieza={PIEZAS.brazoDer} sizes={sizes} prioridad={prioridad} />
                <div className="mano-gesto absolute inset-0" style={{ transformOrigin: origen(PIVOTES.codoDer) }}>
                  <Pieza pieza={PIEZAS.manoDer} sizes={sizes} prioridad={prioridad} />
                </div>
              </div>
            </div>
            <Pieza pieza={PIEZAS.aro} sizes={sizes} prioridad={prioridad} />
            <CaraMascota expresion={expresion} celebrar={celebrar} />
            {celebrar && <Destellos />}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <MascotaGestos
      className={cn("mascota relative isolate", className)}
      saludarAlCargar={saludarAlCargar}
      puedeSaludar={expresion === "normal" || expresion === "feliz"}
      celebrar={celebrar}
    >
      {halo && (
        <div
          aria-hidden
          className={cn("anim-halo absolute -inset-[6%] -z-10 bg-[radial-gradient(closest-side_at_35%_55%,rgb(200_31_218/0.55),transparent_70%),radial-gradient(closest-side_at_50%_40%,rgb(104_132_197/0.45),transparent_75%),radial-gradient(closest-side_at_68%_50%,rgb(13_232_192/0.45),transparent_70%)]", !haloEnMovil && "hidden lg:block")}
        />
      )}
      {/* Sombra bajo los pies (degradado, sin filtros: más liviano que drop-shadow) */}
      <div
        aria-hidden
        className={cn(
          "absolute inset-x-[18%] bottom-[-2%] -z-10 h-[6%] rounded-[50%] bg-[radial-gradient(closest-side,rgb(0_0_0/0.55),transparent)]",
          movimiento === "flotar" && "anim-sombra",
          movimiento === "saltar" && "anim-sombra-salto",
        )}
      />
      {parallax ? <ParallaxMouse>{imagen}</ParallaxMouse> : imagen}
    </MascotaGestos>
  );
}
