/**
 * npm test — lenguaje del módulo de activaciones: cada fila es un CLIENTE
 * y lo que importa es si llegó por un REFERENTE (solo textos y filtros;
 * los valores de la base, como sin_referido, no cambian).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { correoEnmascarado } from "../src/lib/ocultar";
import { explicarResultado, FILTROS_RESULTADO, tituloResultado } from "../src/lib/activaciones/textos";
import { filtroDesdeParametros, parametrosFiltro } from "../src/app/admin/activaciones/filtro";

test("correo del referente enmascarado: 3 letras y el dominio", () => {
  assert.equal(correoEnmascarado("Laura.Gomez@gmail.com"), "lau…@gmail.com");
  assert.equal(correoEnmascarado("ana@x.co"), "an…@x.co");
  assert.equal(correoEnmascarado("a@x.co"), "a…@x.co");
  assert.equal(correoEnmascarado(""), "");
  assert.equal(correoEnmascarado(null), "");
  assert.equal(correoEnmascarado("sin-arroba"), "…");
});

test("«sin_referido» se muestra como «Sin referente»", () => {
  assert.equal(tituloResultado("sin_referido"), "Sin referente");
  assert.match(explicarResultado({ resultado: "sin_referido" }), /^Sin referente/);
  assert.doesNotMatch(explicarResultado({ resultado: "sin_referido" }), /sin referido/i);
  // Tiene su propio filtro (Con / Sin referente): no se repite entre los resultados
  assert.ok(!(FILTROS_RESULTADO as readonly string[]).includes("sin_referido"));
});

test("filtro de la URL: con / sin referente y búsqueda por referente", () => {
  const leer = (q: string) => {
    const p = new URLSearchParams(q);
    return filtroDesdeParametros((k) => p.get(k));
  };
  assert.equal(leer("referente=con").referente, "con");
  assert.equal(leer("referente=sin").referente, "sin");
  assert.equal(leer("referente=otro").referente, undefined);
  // Enlaces viejos
  assert.equal(leer("resultado=sin_referido").referente, "sin");
  assert.equal(leer("resultado=sin_referido").resultado, undefined);
  assert.equal(leer("ref=LAURA123").ref, "LAURA123");
  assert.equal(leer("ref=" + "x".repeat(200)).ref?.length, 80);
  assert.equal(leer("tipo=raro&estado=activo").tipo, undefined);
  // Ida y vuelta (sin vacíos ni la página 1)
  const f = leer("referente=con&ref=lau&q=ana&pagina=1&resultado=pagado");
  assert.equal(parametrosFiltro(f).toString(), "resultado=pagado&referente=con&ref=lau&q=ana");
});
