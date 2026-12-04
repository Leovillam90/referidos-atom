import "server-only";
import { createHash } from "node:crypto";
import { crearClienteAdmin } from "@/lib/supabase/admin";
import { registrarError } from "@/lib/registro";
import { RESPALDO_INGRESO_POR_HORA } from "@/lib/turnstile-reglas";

/**
 * Intentos por IP y por hora en los formularios de acceso (además del
 * límite propio de Supabase Auth y de Turnstile). El formulario de
 * referidos usa la regla max_registros_por_link_por_hora de /admin/reglas.
 */
export const INTENTOS_POR_HORA = {
  ingreso: 10, // pedir link o código de acceso
  registro_referente: 10, // formulario /registro
  confirmacion: 20, // confirmar registro por token (/confirmar/[token])
} as const;

const CODIGO_CONFIRMACION = "CONFIRM";

/**
 * true si la IP todavía puede intentarlo (y anota el intento). Si la base
 * no responde, deja pasar: Supabase Auth tiene su propio límite.
 */
export async function permitirIntento(tipo: keyof typeof INTENTOS_POR_HORA, ip: string | null): Promise<boolean> {
  const admin = crearClienteAdmin();

  if (tipo === "confirmacion") {
    if (!ip) return true;
    const haceUnaHora = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count, error } = await admin
      .from("registros_intentos")
      .select("id", { count: "exact", head: true })
      .eq("ip", ip)
      .eq("tipo", "referido")
      .eq("codigo", CODIGO_CONFIRMACION)
      .gt("created_at", haceUnaHora);

    if (error) {
      await registrarError(`limite ${tipo}`, error);
      return true;
    }
    if ((count ?? 0) >= INTENTOS_POR_HORA.confirmacion) return false;

    const { error: errorInsert } = await admin
      .from("registros_intentos")
      .insert({ tipo: "referido", codigo: CODIGO_CONFIRMACION, ip });
    if (errorInsert) await registrarError(`limite ${tipo} insert`, errorInsert);
    return true;
  }

  const { data, error } = await admin.rpc("registrar_intento", {
    p_tipo: tipo,
    p_ip: ip,
    p_max: INTENTOS_POR_HORA[tipo],
  });
  if (error) {
    await registrarError(`limite ${tipo}`, error);
    return true;
  }
  return data !== false;
}

const PREFIJO_RESPALDO = "RESP:";

/** Huella del correo (no se guarda el correo): sha256 con sal secreta, recortada. */
function huellaCorreo(correo: string): string {
  const sal = process.env.TURNSTILE_SECRET_KEY?.trim() || process.env.SUPABASE_SECRET_KEY?.trim() || "";
  const hash = createHash("sha256").update(`${sal}:${correo.trim().toLowerCase()}`).digest("hex").slice(0, 24);
  return `${PREFIJO_RESPALDO}${hash}`;
}

/**
 * Modo de respaldo de /ingresar: cuando Turnstile no carga en el
 * navegador (bloqueador, red, antivirus), se permite pedir el link SIN
 * verificación, pero con límite estricto por IP y por correo
 * (RESPALDO_INGRESO_POR_HORA). Cada uso queda anotado en
 * registros_intentos (tipo 'ingreso', codigo 'RESP:<huella>'), así que
 * también cuenta para el límite normal de ingreso.
 * A diferencia de permitirIntento, si la base no responde NO deja pasar:
 * sin Turnstile, el límite es la única protección.
 */
export async function permitirRespaldoIngreso(ip: string | null, correo: string): Promise<boolean> {
  if (!ip) return false;
  const admin = crearClienteAdmin();
  const haceUnaHora = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const huella = huellaCorreo(correo);
  const contar = () =>
    admin
      .from("registros_intentos")
      .select("id", { count: "exact", head: true })
      .eq("tipo", "ingreso")
      .gt("created_at", haceUnaHora);

  const [porIp, porCorreo] = await Promise.all([
    contar().eq("ip", ip).like("codigo", `${PREFIJO_RESPALDO}%`),
    contar().eq("codigo", huella),
  ]);
  const error = porIp.error ?? porCorreo.error;
  if (error) {
    await registrarError("limite respaldo ingreso", error);
    return false;
  }
  if ((porIp.count ?? 0) >= RESPALDO_INGRESO_POR_HORA.ip || (porCorreo.count ?? 0) >= RESPALDO_INGRESO_POR_HORA.correo) {
    console.warn("[turnstile] respaldo de ingreso: límite alcanzado");
    return false;
  }
  const { error: errorInsert } = await admin.from("registros_intentos").insert({ tipo: "ingreso", codigo: huella, ip });
  if (errorInsert) {
    await registrarError("limite respaldo ingreso insert", errorInsert);
    return false;
  }
  console.warn("[turnstile] respaldo de ingreso usado (Turnstile no cargó en el navegador)");
  return true;
}
