/**
 * npm run generar-sql-correo
 * Reescribe en supabase/schema.sql la función public.reglas_correo() con
 * las listas de src/lib/correo-valido.ts. Úsalo después de cambiar esas
 * listas y vuelve a ejecutar schema.sql en Supabase.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reemplazarBloqueCorreo } from "../src/lib/correo-sql";

const ruta = join(process.cwd(), "supabase", "schema.sql");
const antes = readFileSync(ruta, "utf8");
const despues = reemplazarBloqueCorreo(antes);

if (antes === despues) {
  console.log("✅ supabase/schema.sql ya tenía las reglas de correo al día.");
} else {
  writeFileSync(ruta, despues);
  console.log("✅ Reglas de correo actualizadas en supabase/schema.sql.");
  console.log("   → Ejecuta de nuevo supabase/schema.sql en Supabase (SQL Editor).");
}
