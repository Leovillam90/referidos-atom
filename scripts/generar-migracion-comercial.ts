/**
 * npm run migracion-comercial
 * Reescribe supabase/migracion-comercial-embudo.sql a partir de los
 * bloques marcados en supabase/schema.sql.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVO_MIGRACION_COMERCIAL, armarMigracionComercial } from "./migracion-comercial";

const raiz = process.cwd();
const esquema = readFileSync(join(raiz, "supabase", "schema.sql"), "utf8");
const ruta = join(raiz, "supabase", ARCHIVO_MIGRACION_COMERCIAL);
writeFileSync(ruta, armarMigracionComercial(esquema));
console.log(`✅ supabase/${ARCHIVO_MIGRACION_COMERCIAL} actualizado.`);
