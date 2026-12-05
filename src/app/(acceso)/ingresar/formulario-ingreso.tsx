"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Campo } from "@/components/campo";
import { AvisoEnviado } from "@/components/aviso-enviado";
import { useTurnstile } from "@/components/turnstile";
import { enviarLinkIngreso, type EstadoFormulario } from "../acciones";

const inicial: EstadoFormulario = { ok: false };

export function FormularioIngreso({ claveTurnstile }: { claveTurnstile: string | null }) {
  const [estado, accion, enviando] = useActionState(enviarLinkIngreso, inicial);

  // Enviado: pantalla del código. El formulario (y su Turnstile) se
  // desmonta, así el widget se quita en vez de reiniciarse sin contenedor.
  if (estado.ok && estado.mensaje) return <AvisoEnviado mensaje={estado.mensaje} correo={estado.correo} />;

  return <CamposIngreso estado={estado} accion={accion} enviando={enviando} claveTurnstile={claveTurnstile} />;
}

function CamposIngreso({
  estado,
  accion,
  enviando,
  claveTurnstile,
}: {
  estado: EstadoFormulario;
  accion: (formData: FormData) => void;
  enviando: boolean;
  claveTurnstile: string | null;
}) {
  // Respaldo: si Turnstile no carga, se puede pedir el link igual (con límite estricto en el servidor)
  const robot = useTurnstile(claveTurnstile, estado, { respaldo: true });

  return (
    <form action={accion} className="grid gap-4" noValidate>
      <Campo
        name="correo"
        etiqueta="Correo"
        type="email"
        autoComplete="email"
        inputMode="email"
        defaultValue={estado.valores?.correo}
        error={estado.errores?.correo}
        required
      />
      {robot.elemento}
      {estado.mensaje && !estado.ok && (
        <p role="alert" className="text-sm text-destructive">
          {estado.mensaje}
        </p>
      )}
      <Button type="submit" size="lg" disabled={enviando || !robot.puedeEnviar}>
        {enviando ? "Enviando…" : robot.verificando ? "Verificando…" : "Enviarme el link de acceso"}
      </Button>
    </form>
  );
}
