"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { crearClienteNavegador } from "@/lib/supabase/client";
import { prepararCarga, simularCarga, validarCarga } from "../acciones";

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * 1. Pide un permiso de subida (el servidor verifica al super_admin).
 * 2. Sube el archivo DIRECTO al bucket privado (sin pasar por Vercel).
 * 3. Pide validarlo y luego la vista previa por partes (con progreso).
 */
export function FormularioCarga() {
  const router = useRouter();
  const [tipo, setTipo] = useState<"cliente_previo" | "activacion_nueva" | "">("");
  const [paso, setPaso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, iniciar] = useTransition();

  function enviar(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const archivo = new FormData(evento.currentTarget).get("archivo");
    setError(null);
    if (!tipo) return setError("Elige el tipo de lote.");
    if (!(archivo instanceof File) || archivo.size === 0) return setError("Elige un archivo.");
    if (!/\.(xlsx|csv|zip)$/i.test(archivo.name)) return setError("Solo se aceptan archivos .xlsx, .csv o .zip (no .xlsm ni .xls).");
    if (archivo.size > MAX_BYTES) return setError("El archivo no puede pesar más de 10 MB.");

    iniciar(async () => {
      setPaso("Preparando la subida…");
      const permiso = await prepararCarga({ tipo, nombre: archivo.name, tamano: archivo.size });
      if (!permiso.ok) {
        setPaso(null);
        return setError(permiso.mensaje);
      }

      setPaso("Subiendo el archivo…");
      const { error: errorSubida } = await crearClienteNavegador()
        .storage.from("activaciones-cargas")
        .uploadToSignedUrl(permiso.path, permiso.token, archivo, { contentType: permiso.tipoContenido });
      if (errorSubida) {
        setPaso(null);
        return setError("No se pudo subir el archivo. Revisa tu conexión e intenta de nuevo.");
      }

      setPaso("Leyendo y validando las filas…");
      const validado = await validarCarga(permiso.loteId);
      if (!validado.ok) {
        setPaso(null);
        setError(validado.mensaje);
        router.push(`/admin/activaciones/lotes/${permiso.loteId}`);
        return;
      }

      // Vista previa por partes (cada parte, una llamada corta)
      const total = validado.filas;
      for (let intentos = 0; intentos < 100; intentos++) {
        const r = await simularCarga(permiso.loteId);
        if (!r.ok) {
          setPaso(null);
          return setError(r.mensaje);
        }
        setPaso(`Aplicando las reglas (vista previa)… ${Math.max(0, total - r.pendientes)} de ${total} filas`);
        if (r.pendientes === 0) break;
      }
      router.push(`/admin/activaciones/lotes/${permiso.loteId}${validado.aviso ? "?repetido=1" : ""}`);
    });
  }

  return (
    <form onSubmit={enviar} className="grid gap-5" noValidate>
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-sm font-medium">Tipo de lote</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {[
            { id: "cliente_previo" as const, titulo: "Clientes previos", detalle: "Ya eran clientes de ATOM. Fecha opcional." },
            { id: "activacion_nueva" as const, titulo: "Activaciones nuevas", detalle: "Se activaron y pagaron desde ahora. Fecha obligatoria." },
          ].map((t) => (
            <label key={t.id} className="flex cursor-pointer gap-3 rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm has-checked:border-sea-green has-checked:bg-sea-green/10">
              <input type="radio" name="tipo" checked={tipo === t.id} onChange={() => setTipo(t.id)} className="mt-1 size-4 accent-primary" disabled={trabajando} />
              <span className="grid">
                <span className="font-medium">{t.titulo}</span>
                <span className="text-xs text-muted-foreground">{t.detalle}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-1.5">
        <Label htmlFor="archivo">Archivo (.xlsx, .csv o .zip)</Label>
        <input
          id="archivo"
          name="archivo"
          type="file"
          accept=".xlsx,.csv,.zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,application/zip"
          disabled={trabajando}
          className="rounded-xl border border-input bg-dark-gunmetal/60 p-2.5 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-primary file:px-3 file:py-1.5 file:font-bold file:text-primary-foreground"
        />
      </div>

      {paso && (
        <p role="status" className="text-sm text-muted-foreground" aria-live="polite">
          {paso}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <Button type="submit" disabled={trabajando} className="justify-self-start">
        {trabajando ? "Procesando…" : "Subir y validar"}
      </Button>
    </form>
  );
}
