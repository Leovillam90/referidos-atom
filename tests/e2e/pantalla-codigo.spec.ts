/**
 * Después de pedir el acceso (/ingresar) o de registrarse (/registro),
 * la app DEBE mostrar "Revisa tu correo" con el campo para escribir el
 * código y el botón para entrar. Si esto se rompe, la persona recibe el
 * correo pero no tiene dónde escribir el código.
 *
 * Para que el envío salga bien sin una base real, la prueba levanta un
 * Supabase FALSO en 127.0.0.1:54321 (la dirección que usa
 * scripts/servidor-e2e.ts cuando no hay .env.e2e) y un api.js de
 * Turnstile falso. Con .env.e2e (base de pruebas real) o con Supabase
 * local corriendo en ese puerto, se omite: ese caso ya lo cubre
 * flujos-con-base.spec.ts.
 */
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const PUERTO_SUPABASE = 54321;
const CON_BASE_REAL = existsSync(join(__dirname, "..", "..", ".env.e2e"));

/** Lo mínimo que piden enviarLinkIngreso y registrarReferente para terminar bien. */
const REGLAS = {
  dias_vigencia_registro: 30,
  dias_permanencia_para_pagar: 30,
  confirmacion_referido_por_correo: false,
  dominios_excluidos: "",
  max_registros_por_link_por_hora: 10,
  valor_smmlv: 1423500,
  updated_at: "2026-01-01T00:00:00Z",
};

function responder(url: string): unknown {
  if (url.startsWith("/auth/v1/otp")) return {}; // correo "enviado"
  if (url.startsWith("/rest/v1/rpc/registrar_intento")) return true;
  if (url.startsWith("/rest/v1/rpc/estado_identidad_referente")) return "libre";
  if (url.startsWith("/rest/v1/reglas_programa")) return REGLAS;
  return [];
}

let supabase: Server | null = null;

test.beforeAll(async () => {
  test.skip(CON_BASE_REAL, "Con .env.e2e lo cubre flujos-con-base.spec.ts");
  supabase = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(responder(req.url ?? "")));
    });
  });
  const libre = await new Promise<boolean>((resolve) => {
    supabase!.once("error", () => resolve(false));
    supabase!.listen(PUERTO_SUPABASE, "127.0.0.1", () => resolve(true));
  });
  if (!libre) supabase = null;
  test.skip(!libre, `El puerto ${PUERTO_SUPABASE} está ocupado (¿Supabase local corriendo?)`);
});

test.afterAll(() => {
  supabase?.close();
});

/** api.js falso: entrega un token al instante y cuenta reset/remove. */
const TURNSTILE_FALSO = `(() => {
  const w = { renders: 0, resets: 0, removes: 0 };
  window.__ts = w;
  window.turnstile = {
    render(el, o) { const id = "w" + (++w.renders); setTimeout(() => o.callback("tok-" + id), 50); return id; },
    reset() { w.resets++; },
    remove() { w.removes++; },
  };
})();`;

async function prepararTurnstile(page: Page) {
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js**", (r) =>
    r.fulfill({ contentType: "text/javascript", body: TURNSTILE_FALSO }),
  );
}

async function revisarPantallaCodigo(page: Page, correo: string) {
  await expect(page.getByText("Revisa tu correo")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(correo).first()).toBeVisible();
  const campo = page.getByLabel("¿Prefieres usar un código?");
  await expect(campo).toBeVisible();
  await expect(campo).toBeEditable();
  await expect(campo).toHaveAttribute("autocomplete", "one-time-code");
  await expect(page.getByRole("button", { name: "Entrar con el código" })).toBeEnabled();

  // El formulario ya no está: su Turnstile se quita (no se reinicia sin contenedor)
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveCount(0);
  await expect.poll(() => page.evaluate("window.__ts.removes")).toBe(1);
  expect(await page.evaluate("window.__ts.resets")).toBe(0);

  // Y sigue ahí: nada la reemplaza después (temporizadores, reinicios)
  await page.waitForTimeout(1500);
  await expect(campo).toBeVisible();
}

test.describe("pantalla del código tras enviar el correo", () => {
  test("/ingresar: tras pedir el acceso aparece el campo del código", async ({ page }) => {
    await prepararTurnstile(page);
    const correo = "persona@ejemplo.com";
    await page.goto("/ingresar");
    await page.getByLabel("Correo").fill(correo);
    const boton = page.getByRole("button", { name: "Enviarme el link de acceso" });
    await expect(boton).toBeEnabled();
    await boton.click();
    await revisarPantallaCodigo(page, correo);
  });

  test("/registro: tras registrarse aparece el campo del código", async ({ page }) => {
    await prepararTurnstile(page);
    const correo = "nueva-persona@ejemplo.com";
    await page.goto("/registro");
    await page.getByLabel("Nombre completo").fill("Persona de Prueba");
    await page.getByLabel("Correo").fill(correo);
    await page.locator("input[name=telefono]").fill("3104827756");
    await page.getByLabel("Cuenta Dropi").fill("persona-prueba");
    await page.locator("input[name=autoriza_datos]").check();
    await page.locator("input[name=acepta_terminos]").check();
    const boton = page.getByRole("button", { name: "Registrarme" });
    await expect(boton).toBeEnabled();
    await boton.click();
    await revisarPantallaCodigo(page, correo);
  });
});
