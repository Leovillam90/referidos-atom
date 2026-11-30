/**
 * ¿El dominio de un correo EXISTE y recibe correos? Se pregunta al DNS
 * (registros MX; si no tiene, A o AAAA, que también sirven para recibir).
 * Solo se puede hacer en el servidor: el navegador y la base de datos no
 * consultan el DNS.
 *
 *   existe       → se acepta.
 *   no_existe    → el dominio no existe (NXDOMAIN), no tiene a dónde
 *                  entregar o declara que no recibe correo (MX nulo).
 *   desconocido  → el DNS no respondió a tiempo o falló: NO se rechaza
 *                  (un DNS lento no debe bloquear una carga correcta).
 *
 * Sin "server-only" para poder probarlo, pero importa node:dns: no se
 * debe importar desde componentes del navegador.
 */
import { Resolver } from "node:dns/promises";
import type { EstadoCorreoDominio } from "./correo-valido";

export type EstadoDominio = EstadoCorreoDominio;
export type ConsultaDominio = (dominio: string) => Promise<EstadoDominio>;

/** Proveedores conocidos: no hace falta preguntar. */
const CONOCIDOS = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.es", "outlook.com", "outlook.es", "live.com", "msn.com",
  "yahoo.com", "yahoo.es", "ymail.com", "icloud.com", "me.com", "aol.com", "protonmail.com", "proton.me",
]);

const NO_EXISTE = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

function codigo(e: unknown) {
  return typeof e === "object" && e && "code" in e ? String((e as { code: unknown }).code) : "";
}

/** Consulta real al DNS (2,5 s por intento, 2 intentos). */
export const consultarDns: ConsultaDominio = async (dominio) => {
  if (CONOCIDOS.has(dominio)) return "existe";
  const r = new Resolver({ timeout: 2500, tries: 2 });
  try {
    const mx = await r.resolveMx(dominio);
    // MX nulo (RFC 7505): "este dominio no recibe correo"
    if (mx.length > 0 && mx.every((m) => m.exchange === "" || m.exchange === ".")) return "no_existe";
    if (mx.length > 0) return "existe";
  } catch (e) {
    const c = codigo(e);
    if (c === "ENOTFOUND" || c === "NXDOMAIN") return "no_existe";
    if (c !== "ENODATA") return "desconocido";
  }
  // Sin MX: el correo se entrega a la dirección del dominio (A o AAAA)
  let sinDatos = 0;
  for (const tipo of ["resolve4", "resolve6"] as const) {
    try {
      if ((await r[tipo](dominio)).length > 0) return "existe";
      sinDatos++;
    } catch (e) {
      if (!NO_EXISTE.has(codigo(e))) return "desconocido";
      sinDatos++;
    }
  }
  return sinDatos === 2 ? "no_existe" : "desconocido";
};

// Respuestas recientes (la función del servidor puede quedar viva entre cargas)
const MEMORIA = new Map<string, { estado: EstadoDominio; hasta: number }>();
const DURACION_MEMORIA = 6 * 60 * 60 * 1000;

/**
 * Revisa varios dominios a la vez (máximo `paralelo` al tiempo) sin
 * pasarse de `presupuestoMs`: lo que no alcance a revisarse queda
 * "desconocido" (no se rechaza). Así una carga de 5.000 filas no se
 * pasa del tiempo máximo de la función.
 */
export async function revisarDominios(
  dominios: Iterable<string>,
  opciones: { consulta?: ConsultaDominio; paralelo?: number; presupuestoMs?: number; ahora?: () => number } = {},
): Promise<Map<string, EstadoDominio>> {
  const consulta = opciones.consulta ?? consultarDns;
  const ahora = opciones.ahora ?? Date.now;
  const limite = ahora() + (opciones.presupuestoMs ?? 20_000);
  const usarMemoria = !opciones.consulta;
  const resultado = new Map<string, EstadoDominio>();
  const pendientes: string[] = [];
  for (const d of new Set(dominios)) {
    const m = usarMemoria ? MEMORIA.get(d) : undefined;
    if (m && m.hasta > ahora()) resultado.set(d, m.estado);
    else pendientes.push(d);
  }

  const trabajador = async () => {
    for (let d = pendientes.shift(); d !== undefined; d = pendientes.shift()) {
      if (ahora() >= limite) {
        resultado.set(d, "desconocido");
        continue;
      }
      const restante = limite - ahora();
      let estado: EstadoDominio;
      try {
        estado = await Promise.race([
          consulta(d),
          new Promise<EstadoDominio>((listo) => setTimeout(() => listo("desconocido"), restante).unref?.()),
        ]);
      } catch {
        estado = "desconocido";
      }
      resultado.set(d, estado);
      if (usarMemoria && estado !== "desconocido") MEMORIA.set(d, { estado, hasta: ahora() + DURACION_MEMORIA });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opciones.paralelo ?? 8) }, trabajador));
  return resultado;
}
