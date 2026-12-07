/**
 * npm run migracion-comercial
 * Reescribe supabase/migracion-comercial-whatsapp.sql a partir de los
 * bloques marcados en supabase/schema.sql.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { armarMigracionComercial } from "./migracion-comercial";

const raiz = process.cwd();
const esquema = readFileSync(join(raiz, "supabase", "schema.sql"), "utf8");
const ruta = join(raiz, "supabase", "migracion-comercial-whatsapp.sql");
writeFileSync(ruta, armarMigracionComercial(esquema));
console.log("✅ supabase/migracion-comercial-whatsapp.sql actualizado.");
