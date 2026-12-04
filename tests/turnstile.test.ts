/**
 * npm test — reglas de Cloudflare Turnstile: interruptor TURNSTILE_ACTIVO,
 * códigos de error de siteverify y mensajes para cada causa.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { clasificarCodigos, MENSAJES_TURNSTILE, turnstileEncendido } from "../src/lib/turnstile-reglas";

test("TURNSTILE_ACTIVO: vacío o true = encendido; false/0/no/off = apagado", () => {
  for (const v of [undefined, "", "  ", "true", "TRUE", "1", "si"]) assert.equal(turnstileEncendido(v), true, String(v));
  for (const v of ["false", "FALSE", " false ", "0", "no", "off"]) assert.equal(turnstileEncendido(v), false, v);
});

test("siteverify: cada código se interpreta según su causa", () => {
  assert.deepEqual(clasificarCodigos(["timeout-or-duplicate"]), { tipo: "rechazo", motivo: "vencido" });
  assert.deepEqual(clasificarCodigos(["missing-input-response"]), { tipo: "rechazo", motivo: "sin-token" });
  assert.deepEqual(clasificarCodigos(["invalid-input-response"]), { tipo: "rechazo", motivo: "invalido" });
  assert.deepEqual(clasificarCodigos(["bad-request"]), { tipo: "rechazo", motivo: "invalido" });
  assert.deepEqual(clasificarCodigos([]), { tipo: "rechazo", motivo: "invalido" });
  assert.deepEqual(clasificarCodigos(["codigo-nuevo-desconocido"]), { tipo: "rechazo", motivo: "invalido" });
  // Fallas de nuestro lado o de Cloudflare: no se culpa a la persona
  assert.deepEqual(clasificarCodigos(["invalid-input-secret"]), { tipo: "nuestra" });
  assert.deepEqual(clasificarCodigos(["missing-input-secret"]), { tipo: "nuestra" });
  assert.deepEqual(clasificarCodigos(["internal-error"]), { tipo: "cloudflare" });
});

test("mensajes distintos por causa, sin el viejo 'Confirma la verificación'", () => {
  const textos = Object.values(MENSAJES_TURNSTILE);
  assert.equal(new Set(textos).size, textos.length);
  for (const t of textos) assert.ok(!/^Confirma la verificación/.test(t), t);
});
