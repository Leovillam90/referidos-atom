import type { BasePrueba } from "./base-prueba";

/** Funciones, columnas, restricciones, políticas, disparadores y permisos de public. */
export async function catalogo(b: BasePrueba) {
  const consultas = {
    funciones: `select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as k,
                       pg_get_functiondef(p.oid) || coalesce(array_to_string(p.proacl, ','), '') as v
                  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`,
    columnas: `select table_name || '.' || column_name as k,
                      data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') as v
                 from information_schema.columns where table_schema = 'public'`,
    restricciones: `select conrelid::regclass::text || '.' || conname as k, pg_get_constraintdef(oid) as v
                      from pg_constraint where connamespace = 'public'::regnamespace`,
    politicas: `select tablename || '.' || policyname as k, coalesce(qual, '') || coalesce(with_check, '') as v
                  from pg_policies where schemaname = 'public'`,
    disparadores: `select tgrelid::regclass::text || '.' || tgname as k, pg_get_triggerdef(oid) as v
                     from pg_trigger where not tgisinternal and tgrelid::regclass::text not like 'storage.%'`,
  };
  const r: Record<string, Record<string, string>> = {};
  for (const [nombre, q] of Object.entries(consultas)) {
    const filas = await b.sql<{ k: string; v: string }>(q);
    r[nombre] = Object.fromEntries(filas.map((f) => [f.k, f.v]));
  }
  return r;
}
