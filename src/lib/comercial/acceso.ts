import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { crearClienteServidor } from "@/lib/supabase/server";

/**
 * Quién entra a la gestión comercial (/admin/comercial):
 *   super_admin → todo.
 *   comercial   → solo sus referidos asignados (o todos, si el super_admin
 *                 se lo permite), sin bonos, pagos, activaciones ni
 *                 configuración.
 * Las lecturas y acciones van SIEMPRE con la sesión del usuario: la base de
 * datos vuelve a verificar el rol y la asignación (comercial_lista,
 * comercial_ficha, RLS y cada función comercial_*).
 */
type RolComercial = "super_admin" | "comercial";

export const verificarAccesoComercial = cache(async () => {
  const supabase = await crearClienteServidor();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return { supabase, usuario: null, rol: null as RolComercial | null, nombreVisible: null as string | null };
  const [{ data: admin }, { data: comercial }] = await Promise.all([
    supabase.rpc("es_super_admin"),
    supabase.rpc("es_comercial"),
  ]);
  const rol: RolComercial | null = admin === true ? "super_admin" : comercial === true ? "comercial" : null;
  // Nombre visible del comercial (ej. «Consultor ATOM»): lo lee de su propia fila (RLS)
  let nombreVisible: string | null = null;
  if (rol === "comercial") {
    const { data: fila } = await supabase
      .from("usuarios_comerciales")
      .select("nombre_visible")
      .eq("user_id", data.user.id)
      .maybeSingle<{ nombre_visible: string | null }>();
    nombreVisible = fila?.nombre_visible ?? null;
  }
  return { supabase, usuario: data.user, rol, nombreVisible };
});

/** Cómo se presenta quien gestiona: su nombre visible o la parte del correo antes de la @. */
export function nombreAsesor(r: { usuario: { email?: string | null }; nombreVisible: string | null }) {
  return r.nombreVisible ?? (r.usuario.email ? r.usuario.email.split("@")[0] : "");
}

/** Para páginas: manda a /ingresar o /panel si no es del equipo. */
export async function exigirAccesoComercial() {
  const r = await verificarAccesoComercial();
  if (!r.usuario) redirect("/ingresar");
  if (!r.rol) redirect("/panel");
  return { ...r, usuario: r.usuario, rol: r.rol };
}
