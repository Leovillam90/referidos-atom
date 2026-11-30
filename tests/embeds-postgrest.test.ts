/**
 * npm test — las uniones (embeds) de PostgREST en las consultas de la app
 * no pueden ser ambiguas.
 *
 * PostgREST falla con «Could not embed because more than one relationship
 * was found» cuando entre dos tablas hay más de un camino: dos llaves
 * foráneas, o una llave directa y una tabla intermedia (muchos a muchos,
 * cuyas llaves forman su llave primaria, como activaciones_vinculos).
 *
 * Esta prueba calcula esos caminos con supabase/schema.sql y revisa TODO
 * el código (src y scripts): si una tabla tiene una relación ambigua con
 * cualquier otra, cada unión con ella debe indicar la llave explícita
 * (tabla!nombre_de_la_llave) y esa llave debe existir.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { crearBasePrueba, type BasePrueba } from "./apoyo/base-prueba";

type Llave = { nombre: string; tabla: string; destino: string; columnas: string[] };

async function leerLlaves(b: BasePrueba) {
  return b.sql<Llave>(`
    select c.conname as nombre, t.relname as tabla, d.relname as destino,
           array(select a.attname::text from unnest(c.conkey) k join pg_attribute a
                  on a.attrelid = c.conrelid and a.attnum = k order by a.attname) as columnas
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_class d on d.oid = c.confrelid
     where c.contype = 'f' and t.relnamespace = 'public'::regnamespace and d.relnamespace = 'public'::regnamespace`);
}

async function leerLlavesPrimarias(b: BasePrueba) {
  const filas = await b.sql<{ tabla: string; columnas: string[] }>(`
    select t.relname as tabla,
           array(select a.attname::text from unnest(c.conkey) k join pg_attribute a
                  on a.attrelid = c.conrelid and a.attnum = k) as columnas
      from pg_constraint c join pg_class t on t.oid = c.conrelid
     where c.contype = 'p' and t.relnamespace = 'public'::regnamespace`);
  return new Map(filas.map((f) => [f.tabla, new Set(f.columnas)]));
}

/** Caminos que PostgREST ve entre cada par de tablas (clave "a|b", ordenada). */
function relaciones(llaves: Llave[], pks: Map<string, Set<string>>) {
  const caminos = new Map<string, string[]>();
  const agregar = (a: string, b: string, como: string) => {
    const clave = [a, b].sort().join("|");
    caminos.set(clave, [...(caminos.get(clave) ?? []), como]);
  };
  for (const l of llaves) agregar(l.tabla, l.destino, l.nombre);
  // Muchos a muchos: tabla intermedia con dos llaves que forman parte de su llave primaria
  for (const [tabla, pk] of pks) {
    const propias = llaves.filter((l) => l.tabla === tabla && l.columnas.every((c) => pk.has(c)));
    for (let i = 0; i < propias.length; i++)
      for (let j = i + 1; j < propias.length; j++)
        if (propias[i].destino !== propias[j].destino) agregar(propias[i].destino, propias[j].destino, `vía ${tabla}`);
  }
  return caminos;
}

function archivosDeCodigo(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return archivosDeCodigo(p);
    return /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

/** Uniones en el código: «alias:tabla(», «tabla!llave(» o «tabla(» dentro de un texto de select. */
function unionesEnCodigo(tablas: Set<string>) {
  const res: { archivo: string; linea: number; tabla: string; llave: string | null; texto: string }[] = [];
  const raiz = process.cwd();
  for (const archivo of [...archivosDeCodigo(join(raiz, "src")), ...archivosDeCodigo(join(raiz, "scripts"))]) {
    readFileSync(archivo, "utf8").split("\n").forEach((linea, i) => {
      // Solo dentro de textos entre comillas (así no se confunde con llamadas de funciones)
      for (const texto of linea.match(/(["'`])(?:(?!\1).)*\1/g) ?? []) {
        for (const m of texto.matchAll(/(?:^|[\s,"'`(:])([a-z_]+)(?:!([a-z_]+))?\(/g)) {
          if (!tablas.has(m[1])) continue;
          res.push({ archivo: relative(raiz, archivo), linea: i + 1, tabla: m[1], llave: m[2] ?? null, texto: m[0].trim() });
        }
      }
    });
  }
  return res;
}

test("las uniones de PostgREST con tablas de relación ambigua indican la llave explícita", async () => {
  const b = await crearBasePrueba();
  try {
    const llaves = await leerLlaves(b);
    const caminos = relaciones(llaves, await leerLlavesPrimarias(b));

    // La prueba detecta el caso real que falló en producción
    assert.ok(
      (caminos.get("activaciones|referidos") ?? []).length > 1,
      "se esperaba que activaciones y referidos tuvieran más de un camino (referido_id y activaciones_vinculos)",
    );

    const ambiguas = new Set<string>();
    for (const [clave, lista] of caminos) if (lista.length > 1) clave.split("|").forEach((t) => ambiguas.add(t));
    const tablas = new Set(llaves.flatMap((l) => [l.tabla, l.destino]));
    const nombresLlaves = new Map(llaves.map((l) => [l.nombre, l]));

    const uniones = unionesEnCodigo(tablas);
    assert.ok(uniones.length > 0, "no se encontró ninguna unión en el código (¿cambió el formato?)");

    const problemas: string[] = [];
    for (const u of uniones) {
      const donde = `${u.archivo}:${u.linea} «${u.texto}»`;
      if (u.llave) {
        const l = nombresLlaves.get(u.llave);
        if (!l) problemas.push(`${donde}: la llave «${u.llave}» no existe en schema.sql`);
        else if (l.tabla !== u.tabla && l.destino !== u.tabla)
          problemas.push(`${donde}: la llave «${u.llave}» no une con la tabla ${u.tabla}`);
      } else if (ambiguas.has(u.tabla)) {
        const con = [...caminos].filter(([k, v]) => v.length > 1 && k.split("|").includes(u.tabla)).map(([k, v]) => `${k}: ${v.join(", ")}`);
        problemas.push(`${donde}: «${u.tabla}» tiene relaciones ambiguas (${con.join("; ")}). Usa ${u.tabla}!nombre_de_la_llave(...)`);
      }
    }
    assert.deepEqual(problemas, []);
  } finally {
    await b.cerrar();
  }
});
