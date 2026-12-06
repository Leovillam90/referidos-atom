"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { crearClienteNavegador } from "@/lib/supabase/client";

type TablaRealtime =
  | "referidos"
  | "activaciones"
  | "pagos"
  | "referentes"
  | "comercial_referidos"
  | "comercial_notas"
  | "comercial_citas"
  | "comercial_pagos_informados";

const TABLAS_CON_REFERENTE = new Set<TablaRealtime>(["referidos", "pagos"]);

/**
 * Mantiene la vista sincronizada sin recargar la página (F5):
 *  1. Se suscribe por Supabase Realtime (`postgres_changes`) a las tablas indicadas.
 *  2. Si hay múltiples cambios seguidos (por ejemplo un lote de activaciones),
 *     agrupa el refresco con debounce para no saturar el servidor.
 *  3. Incluye respaldo automático por visibilidad de pestaña e intervalo periódico
 *     cuando la pestaña está visible (útil si WebSocket se desconecta o aún no se
 *     habilitó la publicación `supabase_realtime` en la base).
 */
export function ActualizadorTiempoReal({
  tablas,
  referenteId,
  canal = "cambios-en-vivo",
  debounceMs = 500,
  intervaloConectadoMs = 60_000,
  intervaloRespaldoMs = 20_000,
}: {
  tablas: TablaRealtime[];
  /** En /panel o /admin/referentes/[id], filtra eventos por referente cuando aplica. */
  referenteId?: string;
  canal?: string;
  debounceMs?: number;
  intervaloConectadoMs?: number;
  intervaloRespaldoMs?: number;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const ultimaActualizacion = useRef(0);
  const temporizador = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conectado = useRef(false);
  const claveTablas = tablas.join(",");

  useEffect(() => {
    ultimaActualizacion.current = Date.now();
    const listaTablas = claveTablas.split(",").filter(Boolean) as TablaRealtime[];
    if (listaTablas.length === 0) return;

    const refrescarAhora = () => {
      if (document.visibilityState !== "visible") return;
      ultimaActualizacion.current = Date.now();
      startTransition(() => {
        router.refresh();
      });
    };

    const programarRefresco = () => {
      if (document.visibilityState !== "visible") return;
      if (temporizador.current) clearTimeout(temporizador.current);
      temporizador.current = setTimeout(() => {
        temporizador.current = null;
        refrescarAhora();
      }, debounceMs);
    };

    const supabase = crearClienteNavegador();
    const nombreCanal = `${canal}-${referenteId ?? "global"}-${claveTablas}`;
    let suscripcion = supabase.channel(nombreCanal);

    for (const tabla of listaTablas) {
      const filtro =
        referenteId && TABLAS_CON_REFERENTE.has(tabla) ? `referente_id=eq.${referenteId}` : undefined;
      suscripcion = suscripcion.on(
        "postgres_changes",
        { event: "*", schema: "public", table: tabla, ...(filtro ? { filter: filtro } : {}) },
        () => {
          programarRefresco();
        },
      );
    }

    suscripcion.subscribe((estado) => {
      conectado.current = estado === "SUBSCRIBED";
    });

    const alVolverVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - ultimaActualizacion.current >= 10_000) {
        refrescarAhora();
      }
    };

    const alReconectarRed = () => {
      if (document.visibilityState === "visible") refrescarAhora();
    };

    document.addEventListener("visibilitychange", alVolverVisible);
    window.addEventListener("online", alReconectarRed);

    const intervalo = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const espera = conectado.current ? intervaloConectadoMs : intervaloRespaldoMs;
      if (Date.now() - ultimaActualizacion.current >= espera) {
        refrescarAhora();
      }
    }, 5_000);

    return () => {
      conectado.current = false;
      if (temporizador.current) clearTimeout(temporizador.current);
      clearInterval(intervalo);
      document.removeEventListener("visibilitychange", alVolverVisible);
      window.removeEventListener("online", alReconectarRed);
      void supabase.removeChannel(suscripcion);
    };
  }, [canal, claveTablas, debounceMs, intervaloConectadoMs, intervaloRespaldoMs, referenteId, router]);

  return null;
}
