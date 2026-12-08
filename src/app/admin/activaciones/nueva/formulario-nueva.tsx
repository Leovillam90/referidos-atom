"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatoFecha, formatoPesos } from "@/lib/formato";
import { formatoTelefono, validarCelularLibre } from "@/lib/telefono";
import { validarCorreo } from "@/lib/correo-valido";
import { fechaEnPalabras } from "@/lib/activaciones/fechas";
import { explicarResultado, RESULTADOS, type Previsto } from "@/lib/activaciones/textos";
import type { Campo } from "@/lib/activaciones/filas";
import { guardarManual, previsualizarManual, type EntradaManual } from "../acciones";

const selectClase =
  "h-11 w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 text-base md:text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

type Pendiente = {
  id: string;
  nombre: string | null;
  correo: string;
  telefono: string;
  cuenta_dropi: string;
  estado: string;
  registrado: string;
  referente: string | null;
};

/** Datos ya llenos (desde «Registrar activación» de la ficha comercial). */
export type InicialNueva = { referido: Pendiente; valores: Partial<Record<"nombre" | "correo" | "celular" | "plan", string>> };

type Props = {
  planes: { id: string; nombre: string; bono: number }[];
  hoy: string;
  pendientes: Pendiente[];
  temporales: readonly string[];
  inicial?: InicialNueva;
};

const sinTildes = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Correo y celular en el navegador, con las MISMAS reglas que el servidor
 * y la base de datos (que lo vuelven a revisar: esto solo avisa antes).
 */
function revisarContacto(campo: "correo" | "celular", valor: string, tipo: string, temporales: readonly string[]): string | null {
  if (campo === "correo") {
    const r = validarCorreo(valor, temporales);
    return r.ok ? null : r.mensaje;
  }
  if (!valor.trim()) return tipo === "activacion_nueva" ? "es obligatorio en una activación nueva" : null;
  const r = validarCelularLibre(valor);
  return r.ok ? null : r.mensaje;
}

export function FormularioNueva({ planes, hoy, pendientes, temporales, inicial }: Props) {
  const router = useRouter();
  const [valores, setValores] = useState<Record<string, string>>(() => ({
    tipo: "activacion_nueva",
    estado: "activo",
    plan: planes[0]?.id ?? "",
    ...inicial?.valores,
  }));
  const [referido, setReferido] = useState<Pendiente | null>(inicial?.referido ?? null);
  const [busqueda, setBusqueda] = useState("");
  const [previsto, setPrevisto] = useState<{ clave: string; p: Previsto } | null>(null);
  const [errores, setErrores] = useState<Partial<Record<Campo, string>>>({});
  const [tocados, setTocados] = useState<Partial<Record<"correo" | "celular", boolean>>>({});
  const [mensaje, setMensaje] = useState<{ ok: boolean; texto: string } | null>(null);
  const [trabajando, iniciar] = useTransition();

  const entrada: EntradaManual = {
    tipo: valores.tipo,
    nombre: valores.nombre,
    correo: valores.correo,
    celular: valores.celular,
    plan: valores.plan,
    fecha: valores.fecha,
    hora: valores.hora,
    estado: valores.estado,
    notas: valores.notas,
    referido_id: referido?.id ?? null,
  };
  const clave = JSON.stringify(entrada);
  const vistaVigente = previsto?.clave === clave ? previsto.p : null;

  const encontrados = useMemo(() => {
    const q = sinTildes(busqueda.trim());
    if (q.length < 2) return [];
    const digitos = q.replace(/\D/g, "");
    return pendientes
      .filter(
        (r) =>
          sinTildes(r.nombre ?? "").includes(q) ||
          r.correo.includes(q) ||
          sinTildes(r.cuenta_dropi).includes(q) ||
          (digitos.length >= 4 && r.telefono.includes(digitos)),
      )
      .slice(0, 8);
  }, [busqueda, pendientes]);

  function cambiar(campo: string, valor: string) {
    setValores((v) => ({ ...v, [campo]: valor }));
    setMensaje(null);
    // El error del servidor de ese campo se reemplaza por la revisión en vivo
    if (campo in errores) setErrores((e) => ({ ...e, [campo]: undefined }));
  }

  // Error del correo y del celular mientras se escribe (después de salir del campo)
  const enVivo = (campo: "correo" | "celular") =>
    tocados[campo] ? revisarContacto(campo, valores[campo] ?? "", valores.tipo, temporales) : null;
  const errorCampo = (id: Campo) => errores[id] ?? (id === "correo" || id === "celular" ? enVivo(id) : null);
  const contactoMalo =
    revisarContacto("correo", valores.correo ?? "", valores.tipo, temporales) !== null ||
    revisarContacto("celular", valores.celular ?? "", valores.tipo, temporales) !== null;

  function elegir(r: Pendiente) {
    setReferido(r);
    setBusqueda("");
    setValores((v) => ({
      ...v,
      nombre: v.nombre || r.nombre || "",
      correo: v.correo || r.correo,
      celular: v.celular || r.telefono,
    }));
  }

  function verVistaPrevia() {
    setMensaje(null);
    // Se muestran los errores junto a los campos; el servidor igual lo
    // revisa (y deja el intento rechazado en la bitácora).
    setTocados({ correo: true, celular: true });
    iniciar(async () => {
      const r = await previsualizarManual(entrada);
      if (!r.ok) {
        setErrores(r.errores ?? {});
        setMensaje({ ok: false, texto: r.mensaje });
        setPrevisto(null);
        return;
      }
      setErrores({});
      setPrevisto({ clave, p: r.previsto });
    });
  }

  function guardar() {
    iniciar(async () => {
      const r = await guardarManual(entrada);
      if (!r.ok) {
        setErrores(r.errores ?? {});
        setMensaje({ ok: false, texto: r.mensaje });
        return;
      }
      router.push(`/admin/activaciones/${r.id}`);
    });
  }

  const campo = (id: Campo, etiqueta: string, props: React.ComponentProps<typeof Input> = {}) => {
    const error = errorCampo(id);
    return (
      <div className="grid gap-1.5">
        <Label htmlFor={id}>{etiqueta}</Label>
        <Input
          id={id}
          value={valores[id] ?? ""}
          onChange={(e) => cambiar(id, e.target.value)}
          onBlur={id === "correo" || id === "celular" ? () => setTocados((t) => ({ ...t, [id]: true })) : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          {...props}
        />
        {error && (
          <p id={`${id}-error`} className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  };

  const tono = vistaVigente?.resultado ? RESULTADOS[vistaVigente.resultado]?.tono : undefined;

  return (
    <div className="grid gap-6">
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-sm font-medium">Tipo de registro</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {[
            { id: "activacion_nueva", titulo: "Activación nueva", detalle: "Se activó y pagó desde ahora. Fecha obligatoria; aplica las reglas del bono." },
            { id: "cliente_previo", titulo: "Cliente previo", detalle: "Ya era cliente de ATOM. Fecha opcional; todo referido que coincida queda «ya era cliente»." },
          ].map((t) => (
            <label key={t.id} className="flex cursor-pointer gap-3 rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm has-checked:border-sea-green has-checked:bg-sea-green/10">
              <input type="radio" name="tipo" checked={valores.tipo === t.id} onChange={() => cambiar("tipo", t.id)} className="mt-1 size-4 accent-primary" />
              <span className="grid">
                <span className="font-medium">{t.titulo}</span>
                <span className="text-xs text-muted-foreground">{t.detalle}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-2">
        <Label htmlFor="buscar">Buscar un referido pendiente (opcional)</Label>
        {referido ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sea-green/60 bg-sea-green/10 p-3 text-sm">
            <span>
              Asociar a <strong>{referido.nombre ?? referido.correo}</strong> (referente {referido.referente ?? "—"}, registrado el{" "}
              {formatoFecha(referido.registrado)}). Se usará este referido aunque el correo del cliente sea otro.
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={() => setReferido(null)}>
              Quitar
            </Button>
          </div>
        ) : (
          <>
            <Input
              id="buscar"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder="Nombre, correo, celular o cuenta Dropi"
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">
              Si no eliges ninguno, el sistema lo busca solo por el correo de la cuenta Dropi y el celular (también contra
              la cuenta Dropi de los referidos anteriores). Elegirlo sirve cuando el
              cliente se activó con datos distintos a los de su registro.
            </p>
            {encontrados.length > 0 && (
              <ul className="grid gap-1.5">
                {encontrados.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => elegir(r)}
                      className="grid w-full rounded-2xl border bg-dark-gunmetal/40 p-3 text-left text-sm hover:border-primary"
                    >
                      <span className="font-medium">{r.nombre ?? r.correo}</span>
                      <span className="text-xs text-muted-foreground">
                        {r.correo} · {formatoTelefono(r.telefono)} · Dropi: {r.cuenta_dropi} · referente {r.referente ?? "—"} · registrado el{" "}
                        {formatoFecha(r.registrado)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {campo("nombre", "Nombre del cliente", { autoComplete: "off", maxLength: 120 })}
        {campo("correo", "Correo de la cuenta Dropi", { type: "email", autoComplete: "off", spellCheck: false })}
        {campo(
          "celular",
          valores.tipo === "cliente_previo" ? "Celular (opcional, con indicativo)" : "Celular (con indicativo)",
          { inputMode: "tel", placeholder: "573104827756", autoComplete: "off" },
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="plan">Plan</Label>
          <select id="plan" value={valores.plan} onChange={(e) => cambiar("plan", e.target.value)} className={selectClase}>
            {planes.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nombre} · bono {formatoPesos(p.bono)}
              </option>
            ))}
          </select>
          {errores.plan && <p className="text-xs text-destructive">{errores.plan}</p>}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="estado">Estado</Label>
          <select id="estado" value={valores.estado} onChange={(e) => cambiar("estado", e.target.value)} className={selectClase}>
            <option value="activo">Activo</option>
            <option value="inactivo">Inactivo</option>
            <option value="cancelado">Cancelado</option>
            <option value="reembolsado">Reembolsado</option>
          </select>
        </div>
        {campo("fecha", valores.tipo === "cliente_previo" ? "Fecha de activación (opcional)" : "Fecha de activación / pago", { type: "date", max: hoy })}
        {campo("hora", "Hora (opcional, hora Colombia)", { type: "time" })}
        {valores.fecha && !errores.fecha && (
          <p className="text-xs text-muted-foreground sm:col-span-2">Se entiende como: {fechaEnPalabras(valores.fecha, valores.hora || null)}.</p>
        )}
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor="notas">Notas (opcional)</Label>
          <textarea
            id="notas"
            rows={2}
            maxLength={1000}
            value={valores.notas ?? ""}
            onChange={(e) => cambiar("notas", e.target.value)}
            className="w-full rounded-xl border border-input bg-dark-gunmetal/60 px-3.5 py-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
          />
        </div>
      </div>

      {vistaVigente && (
        <div
          role="status"
          className={
            tono === "alerta"
              ? "grid gap-2 rounded-3xl border border-destructive/60 bg-destructive/10 p-4 text-sm"
              : tono === "verificacion" || tono === "por_pagar"
                ? "grid gap-2 rounded-3xl border border-steel-pink/60 bg-steel-pink/10 p-4 text-sm"
                : "grid gap-2 rounded-3xl border bg-dark-gunmetal/40 p-4 text-sm"
          }
        >
          <p className="font-bold">Vista previa (todavía no se ha guardado)</p>
          <p>{explicarResultado(vistaVigente)}</p>
          {!vistaVigente.error && vistaVigente.resultado !== "cliente_previo" && (
            <p className="text-xs text-muted-foreground">
              Referente:{" "}
              {vistaVigente.referente_nombre ? (
                <strong className="text-foreground">{vistaVigente.referente_nombre}</strong>
              ) : (
                "sin referente (no llegó por el link de nadie)"
              )}
            </p>
          )}
          {vistaVigente.candidatos && vistaVigente.candidatos.length > 1 && (
            <ul className="list-disc pl-5 text-xs text-muted-foreground">
              {vistaVigente.candidatos.map((c) => (
                <li key={c.id}>
                  {c.nombre ?? "Sin nombre"} · referente {c.referente ?? "—"} · registrado el {formatoFecha(c.registrado)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {mensaje && (
        <p role={mensaje.ok ? "status" : "alert"} className={mensaje.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {mensaje.texto}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={verVistaPrevia} disabled={trabajando}>
          {trabajando && !vistaVigente ? "Calculando…" : "Ver vista previa"}
        </Button>
        <Button type="button" onClick={guardar} disabled={trabajando || !vistaVigente || contactoMalo}>
          {trabajando && vistaVigente ? "Guardando…" : "Guardar"}
        </Button>
        {!vistaVigente && <p className="self-center text-xs text-muted-foreground">Para guardar, primero mira la vista previa.</p>}
      </div>
    </div>
  );
}
