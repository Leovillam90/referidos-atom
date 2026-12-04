/**
 * Turnstile en el navegador, con un api.js FALSO (no depende de
 * Cloudflare): el token es de un solo uso, vence, puede fallar y el
 * script puede no cargar. El servidor de pruebas usa las claves de
 * prueba de Cloudflare (siempre pasan), ver scripts/servidor-e2e.ts.
 */
import { expect, test, type Page } from "@playwright/test";

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js**";

/** api.js falso: render/reset/remove y tokens "tok-<widget>-<n>". */
const FALSO = `(() => {
  const w = { renders: 0, resets: 0, removes: 0, vivos: {}, automatico: !window.__tsManual };
  window.__ts = w;
  const emitir = (id) => { const o = w.vivos[id]; if (o) { o.__n = (o.__n || 0) + 1; o.callback("tok-" + id + "-" + o.__n); } };
  w.ultimo = () => Object.keys(w.vivos).at(-1);
  w.emitir = () => emitir(w.ultimo());
  w.opciones = () => w.vivos[w.ultimo()];
  window.turnstile = {
    render(el, o) {
      const id = "w" + (++w.renders);
      w.vivos[id] = o;
      w.elementos = w.elementos || {};
      w.elementos[id] = el;
      el.innerHTML = '<div data-falso="' + id + '" style="height:65px">verificación falsa</div>';
      if (w.automatico) setTimeout(() => emitir(id), 100);
      return id;
    },
    reset(id) { w.resets++; if (w.automatico) setTimeout(() => emitir(id), 100); },
    remove(id) { w.removes++; delete w.vivos[id]; if (w.elementos[id]) w.elementos[id].innerHTML = ""; },
  };
})();`;

async function usarFalso(page: Page) {
  const cargas = { n: 0 };
  await page.route(SCRIPT, (r) => {
    cargas.n++;
    return r.fulfill({ contentType: "text/javascript", body: FALSO });
  });
  return cargas;
}

const ts = <T,>(page: Page, f: string) => page.evaluate(`window.__ts.${f}`) as Promise<T>;
const botonIngreso = (page: Page) => page.getByRole("button", { name: /Enviarme el link de acceso|Verificando…|Enviando…/ });
const token = (page: Page) => page.locator('input[name="cf-turnstile-response"]');

test.describe("Turnstile", () => {
  test("el botón espera el token: dice 'Verificando…' y luego se habilita", async ({ page }) => {
    await page.addInitScript(() => ((window as unknown as { __tsManual: boolean }).__tsManual = true));
    await usarFalso(page);
    await page.goto("/ingresar");
    await expect(botonIngreso(page)).toHaveText("Verificando…");
    await expect(botonIngreso(page)).toBeDisabled();
    await page.waitForFunction("window.__ts && window.__ts.renders === 1");
    await ts(page, "emitir()");
    await expect(botonIngreso(page)).toHaveText("Enviarme el link de acceso");
    await expect(botonIngreso(page)).toBeEnabled();
    await expect(token(page)).toHaveValue("tok-w1-1");
  });

  test("envío fallido → se pide un token NUEVO antes de reintentar", async ({ page }) => {
    await usarFalso(page);
    const enviados: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/ingresar")) enviados.push(r.postData()?.match(/tok-w\d+-\d+/)?.[0] ?? "(sin token)");
    });
    await page.goto("/ingresar");
    await page.getByLabel("Correo").fill("persona@ejemplo.com");
    await expect(botonIngreso(page)).toBeEnabled();
    await page.evaluate("window.__ts.automatico = false");

    // Sin Supabase en las pruebas, el envío falla ("No pudimos enviar el correo")
    await botonIngreso(page).click();
    await expect(page.getByRole("alert")).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => ts<number>(page, "resets")).toBe(1);
    await expect(botonIngreso(page)).toHaveText("Verificando…");
    await expect(botonIngreso(page)).toBeDisabled();
    await expect(token(page)).toHaveValue("");

    await ts(page, "emitir()");
    await expect(botonIngreso(page)).toBeEnabled();
    await botonIngreso(page).click();
    await expect.poll(() => enviados.length, { timeout: 20_000 }).toBe(2);
    expect(enviados).toEqual(["tok-w1-1", "tok-w1-2"]);
  });

  test("token vencido (300 s) → el botón vuelve a esperar hasta el token renovado", async ({ page }) => {
    await usarFalso(page);
    await page.goto("/ingresar");
    await expect(botonIngreso(page)).toBeEnabled();
    await page.evaluate(`window.__ts.opciones()["expired-callback"]()`);
    await expect(botonIngreso(page)).toHaveText("Verificando…");
    await expect(token(page)).toHaveValue("");
    await ts(page, "emitir()"); // Turnstile lo renueva solo (refresh-expired: auto)
    await expect(botonIngreso(page)).toBeEnabled();
    await expect(token(page)).toHaveValue("tok-w1-2");
  });

  test("error del widget → aviso y 'Reintentar' dibuja uno nuevo", async ({ page }) => {
    await usarFalso(page);
    await page.goto("/registro");
    const boton = page.getByRole("button", { name: /Registrarme|Verificando…/ });
    await expect(boton).toBeEnabled();
    await page.evaluate(`window.__ts.opciones()["error-callback"]("300030")`);
    await expect(page.getByText("La verificación de seguridad no terminó")).toBeVisible();
    await expect(boton).toBeDisabled(); // /registro no tiene respaldo
    await page.getByRole("button", { name: "Reintentar" }).click();
    await expect(boton).toBeEnabled();
    expect(await ts<number>(page, "renders")).toBe(2);
    expect(await ts<number>(page, "removes")).toBe(1);
  });

  test("script bloqueado → mensaje claro; /ingresar permite el respaldo; 'Reintentar' lo recupera", async ({ page }) => {
    await page.route(SCRIPT, (r) => r.abort("blockedbyclient"));
    await page.goto("/ingresar");
    await expect(page.getByText("No pudimos cargar la verificación de seguridad")).toBeVisible({ timeout: 15_000 });
    await expect(botonIngreso(page)).toHaveText("Enviarme el link de acceso");
    await expect(botonIngreso(page)).toBeEnabled();
    await expect(page.locator('input[name="turnstile_respaldo"]')).toHaveValue("1");

    await page.unroute(SCRIPT);
    await usarFalso(page);
    await page.getByRole("button", { name: "Reintentar" }).click();
    await expect(token(page)).toHaveValue("tok-w1-1");
    await expect(page.locator('input[name="turnstile_respaldo"]')).toHaveCount(0);
  });

  test("script que nunca responde → a los 10 s avisa (en /registro sin respaldo)", async ({ page }) => {
    await page.route(SCRIPT, () => {}); // nunca contesta
    await page.goto("/registro");
    await expect(page.getByText("No pudimos cargar la verificación de seguridad")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Registrarme" })).toBeDisabled();
    await expect(page.locator('input[name="turnstile_respaldo"]')).toHaveCount(0);
  });

  test("widget que se queda girando (sin token) → a los 30 s avisa y permite reintentar", async ({ page }) => {
    test.setTimeout(60_000);
    await page.addInitScript(() => ((window as unknown as { __tsManual: boolean }).__tsManual = true));
    await usarFalso(page);
    await page.goto("/ingresar");
    await expect(page.getByText("La verificación de seguridad no terminó")).toBeVisible({ timeout: 40_000 });
    await expect(botonIngreso(page)).toBeEnabled(); // respaldo de /ingresar
    // Si el widget termina tarde, se recupera solo
    await ts(page, "emitir()");
    await expect(page.getByText("La verificación de seguridad no terminó")).toHaveCount(0);
    await expect(token(page)).toHaveValue("tok-w1-1");
  });

  test("navegar /registro → /ingresar → /registro: script una vez, un widget a la vez", async ({ page }) => {
    const cargas = await usarFalso(page);
    await page.goto("/registro");
    await expect(page.getByRole("button", { name: "Registrarme" })).toBeEnabled();
    await page.locator('main a[href="/ingresar"]').first().click();
    await expect(page).toHaveURL(/\/ingresar$/);
    await expect(botonIngreso(page)).toBeEnabled();
    await page.goBack();
    await expect(page).toHaveURL(/\/registro$/);
    await expect(page.getByRole("button", { name: "Registrarme" })).toBeEnabled();

    expect(cargas.n).toBe(1);
    expect(await page.locator("script[data-turnstile]").count()).toBe(1);
    expect(await ts<number>(page, "renders")).toBe(3);
    expect(await ts<number>(page, "removes")).toBe(2);
    expect(await page.locator("[data-falso]").count()).toBe(1);
  });
});
