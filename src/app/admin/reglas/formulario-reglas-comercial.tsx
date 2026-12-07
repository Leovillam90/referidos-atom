"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { guardarReglasComercial, type EstadoEdicion } from "../acciones";

const inicial: EstadoEdicion = { ok: false };

type Valores = {
  comercial_por_defecto: string | null;
  comercial_horas_contactar: number;
  comercial_dias_agendar: number;
  comercial_horas_presentacion: number;
  comercial_dias_activacion: number;
  comercial_intentos_no_contesta: number;
};

function Campo({
  name,
  etiqueta,
  ayuda,
  error,
  ...props
}: { name: keyof Valores; etiqueta: string; ayuda: string; error?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={name}>{etiqueta}</Label>
      <Input id={name} name={name} aria-invalid={error ? true : undefined} aria-describedby={`${name}-ayuda`} {...props} />
      <p id={`${name}-ayuda`} className="text-xs text-muted-foreground">
        {ayuda}
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

/** Gestión comercial: comercial por defecto y plazos por etapa (no recalcula ningún bono). */
export function FormularioReglasComercial({ valores }: { valores: Valores }) {
  const [estado, accion, enviando] = useActionState(guardarReglasComercial, inicial);
  const e = estado.errores ?? {};
  return (
    <form action={accion} className="grid gap-4">
      <Campo
        name="comercial_por_defecto"
        etiqueta="Comercial por defecto (correo)"
        ayuda="Todo referido nuevo se le asigna solo. Debe tener el rol comercial activo (/admin). Vacío = quedan «Sin asignar»."
        type="email"
        defaultValue={valores.comercial_por_defecto ?? ""}
        maxLength={254}
        error={e.comercial_por_defecto}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Campo
          name="comercial_horas_contactar"
          etiqueta="Horas para contactar"
          ayuda="Nuevo → Contactado, desde la asignación."
          type="number"
          min={1}
          max={720}
          required
          defaultValue={valores.comercial_horas_contactar}
          error={e.comercial_horas_contactar}
        />
        <Campo
          name="comercial_dias_agendar"
          etiqueta="Días para agendar"
          ayuda="Contactado → Agendado."
          type="number"
          min={1}
          max={60}
          required
          defaultValue={valores.comercial_dias_agendar}
          error={e.comercial_dias_agendar}
        />
        <Campo
          name="comercial_horas_presentacion"
          etiqueta="Horas para marcar la presentación"
          ayuda="Después de la hora de la cita."
          type="number"
          min={1}
          max={240}
          required
          defaultValue={valores.comercial_horas_presentacion}
          error={e.comercial_horas_presentacion}
        />
        <Campo
          name="comercial_dias_activacion"
          etiqueta="Días en activación"
          ayuda="En activación → Activado (lo confirma el super admin)."
          type="number"
          min={1}
          max={90}
          required
          defaultValue={valores.comercial_dias_activacion}
          error={e.comercial_dias_activacion}
        />
        <Campo
          name="comercial_intentos_no_contesta"
          etiqueta="Intentos para sugerir «No contesta»"
          ayuda="WhatsApp sin respuesta, en días distintos. Solo sugiere: el comercial confirma."
          type="number"
          min={1}
          max={10}
          required
          defaultValue={valores.comercial_intentos_no_contesta}
          error={e.comercial_intentos_no_contesta}
        />
      </div>
      <p className="text-xs text-muted-foreground">Un plazo vencido solo alerta (semáforo rojo y resumen diario): nunca mueve ni reasigna.</p>
      {estado.mensaje && (
        <p role={estado.ok ? "status" : "alert"} className={estado.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {estado.mensaje}
        </p>
      )}
      <Button type="submit" disabled={enviando} className="justify-self-start">
        {enviando ? "Guardando…" : "Guardar gestión comercial"}
      </Button>
    </form>
  );
}
