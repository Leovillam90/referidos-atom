/**
 * Arma la función public.reglas_correo() de supabase/schema.sql con las
 * MISMAS listas que usa la app (src/lib/correo-valido.ts): formato,
 * correos de prueba, dominios mal escritos, proveedores y la lista
 * inicial de dominios temporales. Así la base valida igual que la app.
 *
 *   npm run generar-sql-correo   → reescribe el bloque en schema.sql
 *   npm test                     → falla si el bloque quedó desactualizado
 */
import { REGLAS_CORREO, TEMPORALES_INICIALES } from "./correo-valido";

export const INICIO_BLOQUE_CORREO = "-- >>> REGLAS DE CORREO (generado con: npm run generar-sql-correo; no editar a mano)";
export const FIN_BLOQUE_CORREO = "-- <<< REGLAS DE CORREO";

export function bloqueSqlCorreo(): string {
  // Una línea por lista para que el bloque se pueda leer en el SQL Editor
  const reglas = { ...REGLAS_CORREO, temporales_iniciales: TEMPORALES_INICIALES };
  const legible = `{\n${Object.entries(reglas)
    .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
    .join(",\n")}\n  }`;
  if (legible.includes("'") || legible.includes("$$")) throw new Error("Las reglas de correo tienen caracteres inesperados (' o $$)");
  return [
    INICIO_BLOQUE_CORREO,
    "create or replace function public.reglas_correo()",
    "returns jsonb",
    "language sql",
    "immutable",
    "set search_path = public, pg_catalog",
    "as $$",
    `  select '${legible}'::jsonb;`,
    "$$;",
    FIN_BLOQUE_CORREO,
  ].join("\n");
}

const CRLF = String.fromCharCode(13, 10);
const LF = String.fromCharCode(10);

/** Reemplaza el bloque dentro del texto de schema.sql (respeta los saltos de línea CRLF de Windows). */
export function reemplazarBloqueCorreo(schema: string): string {
  const i = schema.indexOf(INICIO_BLOQUE_CORREO);
  const f = schema.indexOf(FIN_BLOQUE_CORREO);
  if (i < 0 || f < i) throw new Error("No se encontró el bloque de reglas de correo en supabase/schema.sql");
  const bloque = schema.includes(CRLF) ? bloqueSqlCorreo().split(LF).join(CRLF) : bloqueSqlCorreo();
  return schema.slice(0, i) + bloque + schema.slice(f + FIN_BLOQUE_CORREO.length);
}

/** El bloque que hoy está en schema.sql (para la prueba), con saltos de línea LF. */
export function bloqueActualCorreo(schema: string): string | null {
  const i = schema.indexOf(INICIO_BLOQUE_CORREO);
  const f = schema.indexOf(FIN_BLOQUE_CORREO);
  return i < 0 || f < i ? null : schema.slice(i, f + FIN_BLOQUE_CORREO.length).split(CRLF).join(LF);
}
