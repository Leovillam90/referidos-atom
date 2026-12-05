"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

type OpcionesRender = Record<string, unknown>;
type TurnstileApi = {
  render: (el: HTMLElement, opciones: OpcionesRender) => string | undefined;
  reset: (id?: string) => void;
  remove: (id: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const URL_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
/** Si el script no carga en este tiempo, se avisa (bloqueador, red, antivirus). */
const ESPERA_SCRIPT_MS = 10_000;
/** Si el widget no entrega token en este tiempo (y no está pidiendo un clic), se avisa. */
const ESPERA_DESAFIO_MS = 30_000;

/**
 * Carga ÚNICA del script de Turnstile para toda la app (también al ir de
 * /registro a /ingresar sin recargar). Si falla o tarda más de 10 s, se
 * olvida la promesa para que "Reintentar" lo vuelva a pedir.
 */
let cargaScript: Promise<TurnstileApi> | null = null;

function cargarTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (cargaScript) return cargaScript;

  cargaScript = new Promise<TurnstileApi>((resolve, reject) => {
    document.querySelectorAll("script[data-turnstile]").forEach((s) => s.remove());
    const script = document.createElement("script");
    script.src = URL_SCRIPT;
    script.async = true;
    script.dataset.turnstile = "";

    const fallar = (motivo: string) => {
      clearTimeout(reloj);
      cargaScript = null;
      reject(new Error(motivo));
    };
    const reloj = setTimeout(() => fallar("tiempo de espera"), ESPERA_SCRIPT_MS);
    script.onload = () => {
      clearTimeout(reloj);
      if (window.turnstile) resolve(window.turnstile);
      else fallar("el script cargó sin la API");
    };
    script.onerror = () => fallar("no se pudo descargar");
    document.head.appendChild(script);
  });
  return cargaScript;
}

type Fase = "cargando" | "verificando" | "listo" | "falla";
type Falla = "carga" | "desafio" | "navegador";

const MENSAJES_FALLA: Record<Falla, string> = {
  carga:
    "No pudimos cargar la verificación de seguridad. Desactiva bloqueadores de anuncios, prueba otro navegador o tus datos móviles.",
  desafio:
    "La verificación de seguridad no terminó. Pulsa Reintentar; si sigue igual, desactiva bloqueadores de anuncios, " +
    "prueba otro navegador o tus datos móviles.",
  navegador: "Tu navegador no es compatible con la verificación de seguridad. Actualízalo o prueba otro navegador.",
};

export type VerificacionTurnstile = {
  /** Casilla, campos ocultos y avisos: va dentro del <form>. */
  elemento: ReactNode;
  /** true cuando ya se puede enviar (hay token, Turnstile está apagado o aplica el respaldo). */
  puedeEnviar: boolean;
  /** true mientras se espera el token: el botón dice "Verificando…". */
  verificando: boolean;
};

/**
 * Casilla anti-robots de Cloudflare Turnstile (render explícito).
 *  - El token va en el campo oculto "cf-turnstile-response", que el servidor verifica.
 *  - `reinicio` cambia en cada envío: el token sirve UNA sola vez, así que
 *    después de cada envío se pide uno nuevo y el botón espera.
 *  - Vencido (300 s), error o tiempo agotado: se renueva solo y el botón espera.
 *  - Si no carga o se queda girando: aviso claro y botón "Reintentar".
 *  - `respaldo` (solo /ingresar): si Turnstile falla, se puede enviar igual
 *    con el campo "turnstile_respaldo"; el servidor aplica límites estrictos.
 */
export function useTurnstile(
  claveSitio: string | null,
  reinicio: unknown,
  { respaldo = false }: { respaldo?: boolean } = {},
): VerificacionTurnstile {
  const [fase, setFase] = useState<Fase>("cargando");
  const [falla, setFalla] = useState<Falla>("carga");
  const [token, setToken] = useState("");
  const [intento, setIntento] = useState(0);
  const contenedor = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const vigilar = useRef<() => void>(() => {});

  // Cargar el script y dibujar el widget; al desmontar, quitarlo.
  useEffect(() => {
    if (!claveSitio) return;
    let vivo = true;
    let id: string | null = null;
    let vigilante: ReturnType<typeof setTimeout> | undefined;

    const fallar = (f: Falla) => {
      if (!vivo) return;
      setToken("");
      setFalla(f);
      setFase("falla");
    };
    const esperarToken = () => {
      clearTimeout(vigilante);
      vigilante = setTimeout(() => fallar("desafio"), ESPERA_DESAFIO_MS);
    };
    vigilar.current = esperarToken;

    cargarTurnstile()
      .then((api) => {
        if (!vivo || !contenedor.current) return;
        setFase("verificando");
        esperarToken();
        id =
          api.render(contenedor.current, {
            sitekey: claveSitio,
            language: "es",
            theme: "dark",
            size: "flexible",
            // El token lo maneja React (el campo de Turnstile se borraría al reiniciar el formulario)
            "response-field": false,
            retry: "auto",
            "refresh-expired": "auto",
            "refresh-timeout": "auto",
            callback: (t: string) => {
              if (!vivo) return;
              clearTimeout(vigilante);
              setToken(t);
              setFase("listo");
            },
            // Venció (300 s) o se agotó el tiempo del desafío: Turnstile lo renueva solo
            "expired-callback": () => {
              if (!vivo) return;
              setToken("");
              setFase("verificando");
              esperarToken();
            },
            "timeout-callback": () => {
              if (!vivo) return;
              setToken("");
              setFase("verificando");
              esperarToken();
            },
            "error-callback": (codigo: string) => {
              console.warn("[turnstile] error del widget:", codigo);
              fallar("desafio");
              return true; // manejado; con retry "auto" Turnstile reintenta solo
            },
            "unsupported-callback": () => fallar("navegador"),
            // Pidió un clic a la persona: no cuenta como "se quedó girando"
            "before-interactive-callback": () => clearTimeout(vigilante),
            "after-interactive-callback": () => esperarToken(),
          }) ?? null;
        widget.current = id;
      })
      .catch(() => fallar("carga"));

    return () => {
      vivo = false;
      clearTimeout(vigilante);
      vigilar.current = () => {};
      // Next.js deja la página anterior oculta (Activity) con su estado: al
      // volver se dibuja un widget nuevo, así que el token viejo no sirve.
      setToken("");
      setFase("cargando");
      if (id) {
        try {
          window.turnstile?.remove(id);
        } catch {
          // ya no estaba
        }
      }
      widget.current = null;
    };
  }, [claveSitio, intento]);

  // Después de cada envío el token ya se usó: se pide uno nuevo.
  const [reinicioVisto, setReinicioVisto] = useState(reinicio);
  if (reinicio !== reinicioVisto) {
    setReinicioVisto(reinicio);
    if (fase === "listo") {
      setToken("");
      setFase("verificando");
    }
  }
  useEffect(() => {
    // Sin contenedor en la página (el formulario ya no se muestra) no hay nada que reiniciar
    if (!widget.current || !window.turnstile || !contenedor.current?.isConnected) return;
    try {
      window.turnstile.reset(widget.current);
    } catch (e) {
      console.warn("[turnstile] no se pudo reiniciar el widget:", e);
      return;
    }
    vigilar.current();
  }, [reinicioVisto]);

  if (!claveSitio) return { elemento: null, puedeEnviar: true, verificando: false };

  const reintentar = () => {
    setToken("");
    setFase("cargando");
    setIntento((n) => n + 1);
  };
  const usaRespaldo = respaldo && fase === "falla";

  const elemento = (
    <div className="grid gap-2">
      <input type="hidden" name="cf-turnstile-response" value={token} />
      {usaRespaldo && <input type="hidden" name="turnstile_respaldo" value="1" />}
      <div
        ref={contenedor}
        data-turnstile-fase={fase}
        className={fase === "falla" && falla === "carga" ? "hidden" : "min-h-[65px]"}
      />
      {fase === "cargando" && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          Cargando verificación de seguridad…
        </p>
      )}
      {fase === "falla" && (
        <div role="alert" className="grid gap-2 rounded-lg border border-destructive/40 p-3 text-sm">
          <p className="text-destructive">{MENSAJES_FALLA[falla]}</p>
          {respaldo && <p className="text-muted-foreground">Igual puedes pedir tu link de acceso con el botón de abajo.</p>}
          <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={reintentar}>
            Reintentar
          </Button>
        </div>
      )}
    </div>
  );

  return {
    elemento,
    puedeEnviar: fase === "listo" || usaRespaldo,
    verificando: fase === "cargando" || fase === "verificando",
  };
}
