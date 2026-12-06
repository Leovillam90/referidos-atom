"use client";

import { useMemo, useState, useTransition } from "react";
import { BellOff, MessageCircle, Phone } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { linkWhatsAppTelefono } from "@/lib/telefono";
import { llenarPlantilla, type ClavePlantilla, type Plantilla, type VariablesPlantilla } from "@/lib/comercial/plantillas";
import type { ResultadoNota, TipoNota } from "@/lib/comercial/etapas";
import { registrarContactoRapido, type EstadoComercial } from "../acciones";
import { selectClase, textareaClase } from "../componentes";

/**
 * Botones LLAMAR y WHATSAPP. Al tocarlos se abre el teléfono o WhatsApp y
 * aquí aparece un botón para dejarlo registrado en las notas con un toque.
 * Si el referido pidió «No contactar», los botones quedan bloqueados.
 */
export function BarraContacto({
  referidoId,
  telefono,
  telefonoLegible,
  noContactar,
  yaCliente,
  plantillas,
  sugerida,
  variables,
}: {
  referidoId: string;
  telefono: string;
  telefonoLegible: string;
  noContactar: boolean;
  yaCliente: boolean;
  plantillas: Plantilla[];
  sugerida: ClavePlantilla;
  variables: VariablesPlantilla;
}) {
  const [clave, setClave] = useState<ClavePlantilla>(sugerida);
  const base = plantillas.find((p) => p.clave === clave)?.texto ?? "";
  const llena = useMemo(() => llenarPlantilla(base, variables), [base, variables]);
  // Texto editado a mano para esta plantilla (si se cambia de plantilla, vuelve al texto de la plantilla)
  const [editado, setEditado] = useState<{ clave: ClavePlantilla; texto: string } | null>(null);
  const mensaje = editado?.clave === clave ? editado.texto : llena;
  const [pendiente, setPendiente] = useState<TipoNota | null>(null);
  const [resultado, setResultado] = useState<EstadoComercial | null>(null);
  const [guardando, iniciar] = useTransition();
  const linkWa = linkWhatsAppTelefono(telefono, mensaje);

  if (yaCliente && !noContactar) {
    return (
      <div role="status" className="flex items-start gap-3 rounded-2xl border border-dashed p-4 text-sm text-muted-foreground">
        <BellOff className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          <span className="font-bold text-foreground">Ya era cliente de ATOM.</span> Está fuera del embudo comercial: el
          equipo no lo llama ni le escribe por WhatsApp. Si él escribe o pide una reunión, regístralo en las notas (correo o
          reunión).
        </p>
      </div>
    );
  }

  if (noContactar) {
    return (
      <div role="status" className="flex items-start gap-3 rounded-2xl border border-dashed p-4 text-sm text-muted-foreground">
        <BellOff className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          <span className="font-bold text-foreground">No contactar.</span> Este referido pidió que no lo llamen ni le escriban:
          los botones de llamar y WhatsApp están bloqueados. Si vuelve a autorizar el contacto, quítalo en «No contactar».
        </p>
      </div>
    );
  }

  const registrar = (tipo: TipoNota, r: ResultadoNota, texto: string | null) =>
    iniciar(async () => {
      const res = await registrarContactoRapido(referidoId, tipo, r, texto);
      setResultado(res);
      if (res.ok) setPendiente(null);
    });

  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3">
        <a
          href={`tel:+${telefono}`}
          onClick={() => {
            setPendiente("llamada");
            setResultado(null);
          }}
          className={cn(buttonVariants({ size: "lg" }), "h-14 text-base")}
        >
          <Phone aria-hidden /> Llamar
        </a>
        {linkWa ? (
          <a
            href={linkWa}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              setPendiente("whatsapp");
              setResultado(null);
            }}
            className={cn(buttonVariants({ size: "lg", variant: "outline" }), "h-14 text-base")}
          >
            <MessageCircle aria-hidden /> WhatsApp
          </a>
        ) : (
          <span className="grid place-items-center rounded-xl border text-sm text-muted-foreground">Celular no válido</span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{telefonoLegible}</p>

      {pendiente === "llamada" && (
        <div role="group" aria-label="Resultado de la llamada" className="grid gap-2 rounded-2xl border bg-dark-gunmetal/40 p-3">
          <p className="text-sm font-medium">¿Cómo te fue con la llamada?</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={guardando} onClick={() => registrar("llamada", "contesto", null)}>
              Contestó
            </Button>
            <Button size="sm" variant="outline" disabled={guardando} onClick={() => registrar("llamada", "no_contesto", null)}>
              No contestó
            </Button>
            <Button size="sm" variant="ghost" disabled={guardando} onClick={() => setPendiente(null)}>
              Lo registro abajo con detalle
            </Button>
          </div>
        </div>
      )}
      {pendiente === "whatsapp" && (
        <div role="group" aria-label="Registrar el WhatsApp" className="grid gap-2 rounded-2xl border bg-dark-gunmetal/40 p-3">
          <p className="text-sm font-medium">¿Enviaste el mensaje?</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={guardando} onClick={() => registrar("whatsapp", "mensaje_enviado", mensaje)}>
              Sí, registrar como enviado
            </Button>
            <Button size="sm" variant="ghost" disabled={guardando} onClick={() => setPendiente(null)}>
              No lo envié
            </Button>
          </div>
        </div>
      )}
      {resultado?.mensaje && (
        <p role={resultado.ok ? "status" : "alert"} className={resultado.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {resultado.mensaje}
        </p>
      )}

      <details className="group rounded-2xl border p-3">
        <summary className="cursor-pointer text-sm font-medium">Mensaje de WhatsApp (plantilla)</summary>
        <div className="mt-3 grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="plantilla">Plantilla</Label>
            <select
              id="plantilla"
              value={clave}
              onChange={(e) => setClave(e.target.value as ClavePlantilla)}
              className={selectClase}
            >
              {plantillas.map((p) => (
                <option key={p.clave} value={p.clave}>
                  {p.titulo}
                  {p.clave === sugerida ? " (sugerida para esta etapa)" : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="mensaje-wa">Mensaje (puedes editarlo antes de enviar)</Label>
            <textarea
              id="mensaje-wa"
              rows={5}
              maxLength={1500}
              value={mensaje}
              onChange={(e) => setEditado({ clave, texto: e.target.value })}
              className={textareaClase}
            />
          </div>
        </div>
      </details>
    </div>
  );
}
