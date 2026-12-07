import type { SupabaseClient } from "@supabase/supabase-js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatoFecha } from "@/lib/formato";
import { AccionComercial, FormularioAsignarComercial } from "./formulario-comercial";

type Comercial = {
  user_id: string;
  correo: string;
  activo: boolean;
  ve_todos: boolean;
  creado_en: string;
  actualizado_en: string;
  asignados: number;
};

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
                    {c.correo}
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
              </li>
            ))}
          </ul>
        )}
        <FormularioAsignarComercial />
      </CardContent>
    </Card>
  );
}
