import Image from "next/image";
import { CaraMascota, Destellos, type Expresion } from "@/components/cara-mascota";
import { MascotaGestos } from "@/components/mascota-gestos";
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
 *   halo (respira) · entrada (rebote) · flotación · salto de celebración ·
 *   gesto (rebote leve al saludar) · brazos (respiración + saludo/celebración)
 *   · cara (ojos y boca en SVG).
 *
 * Todo es autónomo (no depende del mouse) y se anima SOLO con transform y
 * opacity. El contenedor tiene tamaño fijo (aspect-ratio): el halo, el brillo
 * y el confeti se dibujan fuera de él sin cambiar su tamaño ni recibir clics.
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
  halo = true,
  haloEnMovil = true,
  alt = "Mascota de ATOM",
  expresion = "normal",
  celebrar = false,
}: {
  /** Ancho de la mascota (ej. "w-64 lg:w-[30rem]"). */
  className?: string;
  /** Ancho real en pantalla, para que el celular descargue imágenes pequeñas. */
  sizes: string;
  prioridad?: boolean;
  movimiento?: "flotar" | "quieta";
  halo?: boolean;
  /** false: el halo solo se ve en PC (si el contenedor recorta la mascota en el celular). */
  haloEnMovil?: boolean;
  alt?: string;
  /** Expresión de la cara (ej. "triste" en errores, "confundida" en la página 404). */
  expresion?: Expresion;
  /**
   * Celebración de una sola vez al cargar (/gracias, ~2 s): salto, ojos
   * felices, brazos arriba, destello y confeti. Luego sigue el bucle normal.
   */
  celebrar?: boolean;
}) {
  const animada = movimiento !== "quieta";
  const imagen = (
    <div className="anim-entrada">
      <div className={cn(animada && "anim-flotar")}>
        <div className="celebra-salto">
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
            <CaraMascota expresion={expresion} />
            {celebrar && <Destellos />}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <MascotaGestos
      className={cn("mascota relative isolate", className)}
      style={{ aspectRatio: `${MASCOTA.ancho} / ${MASCOTA.alto}` }}
      puedeSaludar={animada && (expresion === "normal" || expresion === "feliz")}
      celebrar={celebrar}
    >
      {halo && (
        <div
          aria-hidden
          className={cn("anim-halo pointer-events-none absolute -inset-[6%] -z-10 bg-[radial-gradient(closest-side_at_35%_55%,rgb(200_31_218/0.55),transparent_70%),radial-gradient(closest-side_at_50%_40%,rgb(104_132_197/0.45),transparent_75%),radial-gradient(closest-side_at_68%_50%,rgb(13_232_192/0.45),transparent_70%)]", !haloEnMovil && "hidden lg:block")}
        />
      )}
      {celebrar && <BrilloCelebracion />}
      {/* Sombra bajo los pies (degradado, sin filtros: más liviano que drop-shadow) */}
      <div aria-hidden className="celebra-sombra pointer-events-none absolute inset-x-[18%] bottom-[-2%] -z-10 h-[6%]">
        <div
          className={cn(
            "size-full rounded-[50%] bg-[radial-gradient(closest-side,rgb(0_0_0/0.55),transparent)]",
            animada && "anim-sombra",
          )}
        />
      </div>
      {imagen}
      {celebrar && <Confeti />}
    </MascotaGestos>
  );
}

/** Destello con los colores de la marca detrás de la mascota (solo en la celebración). */
function BrilloCelebracion() {
  return (
    <div
      aria-hidden
      className="celebra-brillo pointer-events-none absolute -inset-[12%] -z-10 rounded-full bg-[radial-gradient(closest-side,rgb(255_255_255/0.5),transparent_35%),conic-gradient(from_0deg,#c81fda,#6884c5,#0de8c0,#c81fda)] [mask-image:radial-gradient(closest-side,#000_25%,transparent_72%)]"
    />
  );
}

/*
 * Confeti sutil de la celebración: piezas pequeñas que salen de la cabeza
 * hacia arriba y a los lados y se desvanecen. --x/--y en % del ancho de la
 * mascota (unidades cqw), así se ve igual en el celular y en PC.
 */
const CONFETI = [
  { x: -46, y: -38, r: 220, c: "#c81fda", d: 0 },
  { x: -30, y: -55, r: -160, c: "#0de8c0", d: 40 },
  { x: -14, y: -64, r: 300, c: "#6884c5", d: 90 },
  { x: 4, y: -70, r: -240, c: "#c81fda", d: 20 },
  { x: 20, y: -60, r: 180, c: "#0de8c0", d: 70 },
  { x: 36, y: -48, r: -300, c: "#6884c5", d: 10 },
  { x: 50, y: -30, r: 260, c: "#c81fda", d: 110 },
  { x: -54, y: -14, r: -200, c: "#6884c5", d: 130 },
  { x: 56, y: -8, r: 200, c: "#0de8c0", d: 150 },
  { x: -38, y: -66, r: 140, c: "#0de8c0", d: 170 },
  { x: 30, y: -74, r: -120, c: "#c81fda", d: 190 },
  { x: -6, y: -50, r: 320, c: "#6884c5", d: 210 },
] as const;

function Confeti() {
  return (
    <div aria-hidden className="celebra-confeti pointer-events-none absolute inset-0">
      {CONFETI.map((p, i) => (
        <span
          key={i}
          className={cn("celebra-pieza", i % 3 === 0 && "rounded-full")}
          style={
            {
              "--x": p.x,
              "--y": p.y,
              "--r": `${p.r}deg`,
              background: p.c,
              animationDelay: `calc(var(--celebra-espera) + ${p.d}ms)`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}
