import type { SupabaseClient } from "@supabase/supabase-js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatoFecha, formatoFechaHoraIso } from "@/lib/formato";
import { AccionComercial, FormularioAsignarComercial, FormularioNombreComercial } from "./formulario-comercial";

type Comercial = {
  user_id: string;
  correo: string;
  activo: boolean;
  ve_todos: boolean;
  creado_en: string;
  actualizado_en: string;
  asignados: number;
  recibe_resumen: boolean;
  recordatorio_citas: boolean;
  ultimo_resumen: UltimoResumen | null;
  /** Cómo se muestra (ej. «Consultor ATOM»); null = su correo */
  nombre_visible: string | null;
};

type UltimoResumen = {
  fecha: string;
  estado: "enviando" | "enviado" | "sin_pendientes" | "error";
  cifras: { pendientes?: number; citasHoy?: number } | null;
  error: string | null;
  creado_en: string;
};

const plural = (n: number, uno: string, varios: string) => (n === 1 ? `1 ${uno}` : `${n} ${varios}`);

/** "Último envío: 7 dic 2026, 9:03 a. m. — enviado (3 pendientes · 1 cita)" */
function UltimoEnvio({ ultimo }: { ultimo: UltimoResumen | null }) {
  if (!ultimo) return <span className="text-muted-foreground">Último envío: todavía ninguno.</span>;
  const detalle =
    ultimo.estado === "enviado"
      ? `enviado (${plural(ultimo.cifras?.pendientes ?? 0, "pendiente", "pendientes")} · ${plural(ultimo.cifras?.citasHoy ?? 0, "cita", "citas")})`
      : ultimo.estado === "sin_pendientes"
        ? "sin pendientes (no se envió)"
        : ultimo.estado === "enviando"
          ? "enviándose"
          : "FALLÓ";
  return (
    <span className={ultimo.estado === "error" ? "text-destructive" : "text-muted-foreground"}>
      Último envío: {formatoFechaHoraIso(ultimo.creado_en)} — {detalle}
      {ultimo.error && <span className="block">{ultimo.error}</span>}
    </span>
  );
}

/**
 * Equipo comercial: personas con el rol "comercial". Solo entran a
 * /admin/comercial y, por defecto, solo ven los referidos que tienen
 * asignados; no ven bonos, montos, pagos, activaciones, bitácora ni
 * configuración (lo impide la base de datos).
 */
export async function EquipoComercial({ supabase }: { supabase: SupabaseClient }) {
  const { data, error } = await supabase.rpc("listar_comerciales");
  const equipo = (data ?? []) as Comercial[];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Equipo comercial</CardTitle>
        <CardDescription>
          Solo entran a la gestión comercial y ven lo necesario para contactar (nombre, correo, celular, plan, etapa, notas,
          historial y nombre del referente; nunca los que ya eran clientes). No ven bonos, montos, pagos, activaciones, bitácora ni configuración. Por defecto
          solo ven los referidos que tienen asignados. Los nuevos se asignan solos al comercial por defecto (/admin/reglas → Gestión comercial); para cambiar uno, usa «Responsable» en su ficha (con motivo).
          Cada comercial recibe a las 9:00 a. m. «Tu gestión de hoy» con sus vencidos, los que vencen hoy, los nuevos sin
          contactar y sus citas del día (solo si tiene algo pendiente; sin celulares, correos ni montos).
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {error ? (
          <p className="text-sm text-destructive">No se pudo cargar el equipo comercial.</p>
        ) : equipo.length === 0 ? (
          <p className="text-sm text-muted-foreground">Todavía no hay nadie con el rol comercial.</p>
        ) : (
          <ul className="grid gap-3">
            {equipo.map((c) => (
              <li
                key={c.user_id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm"
              >
                <div className="grid gap-0.5">
                  <span className="font-medium">
                    {c.nombre_visible ? (
                      <>
                        {c.nombre_visible} <span className="font-normal text-muted-foreground">· {c.correo}</span>
                      </>
                    ) : (
                      c.correo
                    )}
                    {!c.activo && <span className="ml-2 text-xs font-bold text-muted-foreground">(sin acceso)</span>}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {c.activo ? (c.ve_todos ? "Ve todos los referidos" : "Solo sus asignados") : "Rol quitado"} ·{" "}
                    {c.asignados} asignados · desde {formatoFecha(c.creado_en)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {c.activo ? (
                    <>
                      <AccionComercial
                        usuario={c.user_id}
                        accion={c.ve_todos ? "solo_asignados" : "ver_todos"}
                        texto={c.ve_todos ? "Solo sus asignados" : "Que vea todos"}
                      />
                      <AccionComercial
                        usuario={c.user_id}
                        accion="quitar"
                        texto="Quitar acceso"
                        confirmar={`¿Quitarle el acceso a ${c.correo}? Sus ${c.asignados} referidos pasarán al comercial por defecto (o quedarán sin asignar).`}
                      />
                    </>
                  ) : (
                    <AccionComercial usuario={c.user_id} accion="reactivar" texto="Devolver acceso" />
                  )}
                </div>
                {c.activo && (
                  <div className="grid basis-full gap-2 border-t pt-3 text-xs">
                    <FormularioNombreComercial usuario={c.user_id} actual={c.nombre_visible} />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <span className="font-bold">Correo diario (9:00 a. m.): </span>
                        {c.recibe_resumen ? "activado" : "desactivado"}
                      </span>
                      <AccionComercial
                        usuario={c.user_id}
                        accion={c.recibe_resumen ? "resumen_no" : "resumen_si"}
                        texto={c.recibe_resumen ? "Desactivar" : "Activar"}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <span className="font-bold">Recordatorio 1 hora antes de cada cita: </span>
                        {c.recordatorio_citas ? "activado" : "desactivado"}
                      </span>
                      <AccionComercial
                        usuario={c.user_id}
                        accion={c.recordatorio_citas ? "recordatorio_no" : "recordatorio_si"}
                        texto={c.recordatorio_citas ? "Desactivar" : "Activar"}
                      />
                    </div>
                    <UltimoEnvio ultimo={c.ultimo_resumen} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <FormularioAsignarComercial />
      </CardContent>
    </Card>
  );
}
