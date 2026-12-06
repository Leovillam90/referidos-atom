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
export type RolComercial = "super_admin" | "comercial";

export const verificarAccesoComercial = cache(async () => {
  const supabase = await crearClienteServidor();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return { supabase, usuario: null, rol: null as RolComercial | null };
  const [{ data: admin }, { data: comercial }] = await Promise.all([
    supabase.rpc("es_super_admin"),
    supabase.rpc("es_comercial"),
  ]);
  const rol: RolComercial | null = admin === true ? "super_admin" : comercial === true ? "comercial" : null;
  return { supabase, usuario: data.user, rol };
});

/** Para páginas: manda a /ingresar o /panel si no es del equipo. */
export async function exigirAccesoComercial() {
  const r = await verificarAccesoComercial();
  if (!r.usuario) redirect("/ingresar");
  if (!r.rol) redirect("/panel");
  return { ...r, usuario: r.usuario, rol: r.rol };
}
