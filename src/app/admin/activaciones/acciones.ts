"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { verificarSuperAdmin } from "@/lib/datos-admin";
import { logError, registrarError } from "@/lib/registro";
import { crearClienteAdmin } from "@/lib/supabase/admin";
import {
  ErrorArchivo,
  leerArchivoCarga,
  MAX_BYTES_ARCHIVO,
  TIPOS_CONTENIDO,
  tipoPorNombre,
} from "@/lib/activaciones/archivo";
import {
  dominiosPorRevisar,
  interpretarTablas,
  marcarDominiosInexistentes,
  validarRegistro,
  type Campo,
  type TipoLote,
} from "@/lib/activaciones/filas";
import { BUCKET_CARGAS, contextoBitacora, traerListasValidacion, traerPlanesCarga } from "@/lib/activaciones/servidor";
import type { Previsto } from "@/lib/activaciones/textos";
import { revisarDominios } from "@/lib/correo-dns";
import { dominioDe, mensajeCorreo, validarCorreo } from "@/lib/correo-valido";
import { ocultarValorRechazado } from "@/lib/ocultar";
import { validarCelularLibre } from "@/lib/telefono";
import type { SupabaseClient } from "@supabase/supabase-js";

// Cada acción se puede llamar desde fuera de la página: todas vuelven a
// verificar que quien llama es super_admin, y las funciones de la base lo
// verifican otra vez por su cuenta (además de Row Level Security).

const SIN_PERMISO = "No tienes permiso para hacer esto.";
const MIN_JUSTIFICACION = 15;

/** Mensaje entendible a partir de un error de la base (nunca con datos personales en el log). */
function mensajeBD(error: { message?: string; code?: string }, origen: string) {
  if (error.code === "42501") return SIN_PERMISO;
  if (error.code === "22023" || error.code === "P0002") return error.message ?? "Datos no válidos.";
  logError(`[activaciones] ${origen}:`, error.code, error.message);
  return "No se pudo completar. Intenta de nuevo; si sigue fallando, revisa /admin/estado.";
}

const esTipo = (v: unknown): v is TipoLote => v === "cliente_previo" || v === "activacion_nueva";
const esUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

// ---------------------------------------------------------------------
// Carga manual
// ---------------------------------------------------------------------
export type EntradaManual = Partial<Record<Campo, string>> & { tipo: string; referido_id?: string | null };
export type RespuestaManual =
  | { ok: true; previsto: Previsto; id?: string }
  | { ok: false; mensaje: string; errores?: Partial<Record<Campo, string>> };

/**
 * Anota en la bitácora un intento RECHAZADO de la carga manual: qué
 * campos fallaron y por qué, con el correo y el celular tapados
 * (a•••@gmial.com, 57•••••••756). Si falla, no interrumpe al usuario.
 */
async function anotarRechazoManual(
  supabase: SupabaseClient,
  entrada: EntradaManual,
  errores: Partial<Record<Campo, string>>,
  listas: { temporales: readonly string[]; bloqueados: ReadonlySet<string> },
  correoInexistente = false,
) {
  const campos: Record<string, { motivo: string; valor?: string }> = {};
  for (const campo of Object.keys(errores) as Campo[]) campos[campo] = { motivo: "invalido" };
  if (errores.correo) {
    const c = validarCorreo(entrada.correo, listas.temporales);
    campos.correo = { motivo: correoInexistente ? "inexistente" : c.ok ? "invalido" : c.motivo, valor: ocultarValorRechazado(c.correo) };
  }
  if (errores.celular) {
    const t = (entrada.celular ?? "").trim();
    const c = validarCelularLibre(t, listas.bloqueados);
    campos.celular = { motivo: t ? (c.ok ? "invalido" : c.motivo) : "vacio", valor: ocultarValorRechazado(t) };
  }
  const { error } = await supabase.rpc("registrar_intento_rechazado", {
    p_detalle: { origen: "manual", tipo: entrada.tipo, campos },
    p_ctx: await contextoBitacora(),
  });
  if (error) logError("[activaciones] anotar intento rechazado:", error.code, error.message);
}

async function prepararManual(entrada: EntradaManual) {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { error: { ok: false as const, mensaje: SIN_PERMISO } };
  if (!esTipo(entrada.tipo)) return { error: { ok: false as const, mensaje: "Elige el tipo: cliente previo o activación nueva." } };
  if (entrada.referido_id && !esUuid(entrada.referido_id)) return { error: { ok: false as const, mensaje: "Referido no válido." } };
  const [planes, listas] = await Promise.all([traerPlanesCarga(supabase), traerListasValidacion(supabase)]);
  const r = validarRegistro(entrada, entrada.tipo, planes, undefined, listas);
  if (!r.datos) {
    await anotarRechazoManual(supabase, entrada, r.errores, listas);
    return { error: { ok: false as const, mensaje: "Revisa los campos marcados.", errores: r.errores } };
  }
  // ¿El dominio del correo existe? (solo el servidor puede preguntarlo al DNS)
  const dominio = dominioDe(r.datos.buyer_email);
  if ((await revisarDominios([dominio], { presupuestoMs: 6000 })).get(dominio) === "no_existe") {
    const errores = { correo: mensajeCorreo(r.datos.buyer_email, { motivo: "inexistente" }) };
    await anotarRechazoManual(supabase, entrada, errores, listas, true);
    return { error: { ok: false as const, mensaje: "Revisa los campos marcados.", errores } };
  }
  return {
    supabase,
    entrada,
    listas,
    datos: { ...r.datos, tipo: entrada.tipo, referido_id: entrada.referido_id || null },
  };
}

/**
 * La base rechazó el correo o el celular (por ejemplo, alguien agregó el
 * número a la lista de bloqueados mientras tanto): se muestra junto al
 * campo y queda en la bitácora.
 */
async function rechazoDeLaBase(p: Exclude<Awaited<ReturnType<typeof prepararManual>>, { error: unknown }>, mensaje: string) {
  const m = mensaje.match(/^(Correo|Celular): (.*)$/);
  if (!m) return null;
  const campo: Campo = m[1] === "Correo" ? "correo" : "celular";
  const errores = { [campo]: m[2] } as Partial<Record<Campo, string>>;
  await anotarRechazoManual(p.supabase, p.entrada, errores, p.listas);
  return { ok: false as const, mensaje: "Revisa los campos marcados.", errores };
}

/** Vista previa: qué pasará al guardar (no guarda nada). */
export async function previsualizarManual(entrada: EntradaManual): Promise<RespuestaManual> {
  const p = await prepararManual(entrada);
  if ("error" in p) return p.error!;
  const { data, error } = await p.supabase.rpc("previsualizar_activacion", { p: p.datos });
  if (error) return { ok: false, mensaje: mensajeBD(error, "vista previa") };
  const previsto = data as Previsto;
  if (previsto.error) return (await rechazoDeLaBase(p, previsto.mensaje ?? "")) ?? { ok: false, mensaje: previsto.mensaje ?? "No se puede guardar." };
  return { ok: true, previsto };
}

export async function guardarManual(entrada: EntradaManual): Promise<RespuestaManual> {
  const p = await prepararManual(entrada);
  if ("error" in p) return p.error!;
  const { data, error } = await p.supabase.rpc("crear_activacion", { p: p.datos, p_ctx: await contextoBitacora() });
  if (error) return (error.code === "22023" && (await rechazoDeLaBase(p, error.message ?? ""))) || { ok: false, mensaje: mensajeBD(error, "crear") };
  const previsto = data as Previsto & { id: string };
  refresh();
  return { ok: true, previsto, id: previsto.id };
}

// ---------------------------------------------------------------------
// Edición (con justificación obligatoria)
// ---------------------------------------------------------------------
export type CambiosEdicion = {
  plan_id?: string;
  fecha?: string;
  hora?: string;
  estado?: string;
  referido?: string; // 'auto' | 'ninguno' | id
  notas?: string;
};

function limpiarCambios(c: CambiosEdicion) {
  const r: Record<string, string> = {};
  if (typeof c.plan_id === "string" && c.plan_id) r.plan_id = c.plan_id;
  if (typeof c.fecha === "string") r.fecha = c.fecha;
  if (typeof c.hora === "string") r.hora = c.hora;
  if (typeof c.estado === "string" && c.estado) r.estado = c.estado;
  if (typeof c.referido === "string" && (c.referido === "auto" || c.referido === "ninguno" || esUuid(c.referido))) {
    r.referido = c.referido;
  }
  if (typeof c.notas === "string") r.notas = c.notas.slice(0, 1000);
  if (r.fecha && !/^\d{4}-\d{2}-\d{2}$/.test(r.fecha)) return null;
  if (r.hora && !/^\d{2}:\d{2}$/.test(r.hora)) return null;
  return r;
}

/** Estado y bono de un referido asociado (antes / después de la edición). */
export type ReferidoResumen = { id: string; nombre: string | null; estado_bono: string; bono: number | string | null };

export type RespuestaEdicion =
  | { ok: true; antes?: ReferidoResumen[]; despues?: ReferidoResumen[]; resultado?: string | null; mensaje?: string }
  | { ok: false; mensaje: string };

export async function previsualizarEdicion(id: string, cambios: CambiosEdicion): Promise<RespuestaEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  const c = limpiarCambios(cambios);
  if (!esUuid(id) || !c) return { ok: false, mensaje: "Revisa la fecha (AAAA-MM-DD) y la hora (HH:MM)." };
  const { data, error } = await supabase.rpc("previsualizar_edicion_activacion", { p_id: id, p_cambios: c });
  if (error) return { ok: false, mensaje: mensajeBD(error, "vista previa edición") };
  const r = data as { error?: string; mensaje?: string; antes: ReferidoResumen[]; despues: ReferidoResumen[]; resultado?: string };
  if (r.error) return { ok: false, mensaje: r.mensaje ?? "No se puede guardar." };
  return { ok: true, antes: r.antes, despues: r.despues, resultado: r.resultado };
}

export async function guardarEdicion(id: string, cambios: CambiosEdicion, justificacion: string): Promise<RespuestaEdicion> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  if ((justificacion ?? "").trim().length < MIN_JUSTIFICACION) {
    return { ok: false, mensaje: `La justificación es obligatoria (mínimo ${MIN_JUSTIFICACION} caracteres).` };
  }
  const c = limpiarCambios(cambios);
  if (!esUuid(id) || !c) return { ok: false, mensaje: "Revisa la fecha (AAAA-MM-DD) y la hora (HH:MM)." };
  const { data, error } = await supabase.rpc("editar_activacion", {
    p_id: id,
    p_cambios: c,
    p_justificacion: justificacion.trim().slice(0, 2000),
    p_ctx: await contextoBitacora(),
  });
  if (error) return { ok: false, mensaje: mensajeBD(error, "editar") };
  const r = data as { accion: string; notas_ajuste: number; resultado?: string; regla_7_1d?: boolean };
  refresh();
  return {
    ok: true,
    resultado: r.resultado ?? null,
    mensaje:
      (r.accion === "anulacion" ? "Registro anulado." : r.accion === "reactivacion" ? "Cliente reactivado." : "Cambios guardados.") +
      (r.regla_7_1d ? " Se aplicó la regla 7.1 d de los Términos: el bono quedó «no aplica» (bono $0)." : "") +
      (r.notas_ajuste ? ` Se dejó ${r.notas_ajuste === 1 ? "una nota" : `${r.notas_ajuste} notas`} de ajuste para el siguiente pago (el bono ya estaba pagado).` : ""),
  };
}

export async function resolverNotaAjuste(id: string, resolucion: string): Promise<{ ok: boolean; mensaje: string }> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  if (!esUuid(id)) return { ok: false, mensaje: "Nota no válida." };
  const { error } = await supabase.rpc("resolver_nota_ajuste", {
    p_id: id,
    p_resolucion: (resolucion ?? "").slice(0, 1000),
    p_ctx: await contextoBitacora(),
  });
  if (error) return { ok: false, mensaje: mensajeBD(error, "nota de ajuste") };
  refresh();
  return { ok: true, mensaje: "Nota marcada como resuelta." };
}

// ---------------------------------------------------------------------
// Carga masiva
// ---------------------------------------------------------------------

/**
 * Paso 1: crea el lote y un permiso de un solo uso para que el NAVEGADOR
 * suba el archivo directo al bucket privado (no pasa por Vercel, que
 * limita a 4,5 MB). El bucket rechaza más de 10 MB u otros tipos.
 */
export async function prepararCarga(d: { tipo: string; nombre: string; tamano: number }): Promise<
  { ok: true; loteId: string; path: string; token: string; tipoContenido: string } | { ok: false; mensaje: string }
> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  if (!esTipo(d.tipo)) return { ok: false, mensaje: "Elige el tipo de lote: «Clientes previos» o «Activaciones nuevas»." };
  const tipoArchivo = tipoPorNombre(String(d.nombre ?? ""));
  if (!tipoArchivo) return { ok: false, mensaje: "Solo se aceptan archivos .xlsx, .csv o .zip (no .xlsm, .xls ni otros)." };
  if (!(d.tamano > 0 && d.tamano <= MAX_BYTES_ARCHIVO)) return { ok: false, mensaje: "El archivo no puede pesar más de 10 MB." };

  const nombre = String(d.nombre).replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 200);
  const { data: loteId, error } = await supabase.rpc("crear_lote_activaciones", {
    p_tipo: d.tipo,
    p_nombre: nombre,
    p_tamano: d.tamano,
    p_ctx: await contextoBitacora(),
  });
  if (error || !loteId) return { ok: false, mensaje: mensajeBD(error ?? {}, "crear lote") };

  const path = `${loteId}/archivo.${tipoArchivo}`;
  const { data, error: errorSubida } = await crearClienteAdmin().storage.from(BUCKET_CARGAS).createSignedUploadUrl(path);
  if (errorSubida || !data) {
    logError("[activaciones] permiso de subida:", errorSubida?.message);
    return { ok: false, mensaje: "No se pudo preparar la subida. ¿Ejecutaste de nuevo supabase/schema.sql (bucket activaciones-cargas)?" };
  }
  return { ok: true, loteId: loteId as string, path: data.path, token: data.token, tipoContenido: TIPOS_CONTENIDO[tipoArchivo] };
}

/**
 * Paso 2: lee el archivo del bucket (tipo real, tamaño, macros, zip),
 * valida cada fila y las guarda para la vista previa.
 */
export async function validarCarga(loteId: string): Promise<{ ok: true; filas: number; aviso?: string } | { ok: false; mensaje: string }> {
  const { supabase, datos, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin || !datos) return { ok: false, mensaje: SIN_PERMISO };
  if (!esUuid(loteId)) return { ok: false, mensaje: "Lote no válido." };
  const ctx = await contextoBitacora();

  const { data: lote } = await datos
    .from("lotes_activaciones")
    .select("id, tipo, estado, archivo_nombre")
    .eq("id", loteId)
    .maybeSingle<{ id: string; tipo: TipoLote; estado: string; archivo_nombre: string }>();
  if (!lote || lote.estado !== "subiendo") return { ok: false, mensaje: "Este lote ya no está esperando un archivo." };

  const rechazar = async (mensaje: string) => {
    const { error } = await supabase.rpc("rechazar_lote", { p_lote: loteId, p_error: mensaje, p_ctx: ctx });
    if (error) logError("[activaciones] rechazar lote:", error.message);
    refresh();
    return { ok: false as const, mensaje };
  };

  const tipoArchivo = tipoPorNombre(lote.archivo_nombre);
  const path = `${loteId}/archivo.${tipoArchivo}`;
  const almacen = crearClienteAdmin().storage.from(BUCKET_CARGAS);
  const { data: archivo, error: errorDescarga } = await almacen.download(path);
  if (errorDescarga || !archivo) return rechazar("No encontramos el archivo subido. Vuelve a cargarlo.");
  if (archivo.size > MAX_BYTES_ARCHIVO) return rechazar("El archivo pesa más de 10 MB.");
  const bytes = new Uint8Array(await archivo.arrayBuffer());
  const sha = createHash("sha256").update(bytes).digest("hex");

  const { data: registro, error: errorRegistro } = await supabase.rpc("registrar_archivo_lote", {
    p_lote: loteId,
    p_path: path,
    p_sha: sha,
    p_tamano: bytes.length,
  });
  if (errorRegistro) return { ok: false, mensaje: mensajeBD(errorRegistro, "registrar archivo") };

  let resultado;
  try {
    const [tablas, planes, listas] = await Promise.all([
      leerArchivoCarga(lote.archivo_nombre, bytes),
      traerPlanesCarga(supabase),
      traerListasValidacion(supabase),
    ]);
    resultado = interpretarTablas(tablas, lote.tipo, planes, undefined, listas);
    // ¿Existen los dominios de los correos? (DNS, máximo 20 s en total;
    // lo que no alcance a revisarse no se rechaza)
    if (resultado.ok) marcarDominiosInexistentes(resultado.filas, await revisarDominios(dominiosPorRevisar(resultado.filas)));
  } catch (e) {
    if (e instanceof ErrorArchivo) return rechazar(e.message);
    await registrarError("activaciones: leer archivo", e, { guardar: true });
    return rechazar("No se pudo leer el archivo. ¿Está dañado? Prueba guardándolo de nuevo desde Excel.");
  }
  if (!resultado.ok) return rechazar(resultado.error);

  // Las filas se guardan de a 500 (cada llamada pesa poco)
  for (let i = 0; i < resultado.filas.length; i += 500) {
    const parte = resultado.filas.slice(i, i + 500).map((f) => ({
      orden: f.orden,
      archivo: f.archivo,
      fila: f.fila,
      datos: f.datos,
      original: f.original,
      estado: f.estado,
      errores: f.errores,
    }));
    const { error } = await supabase.rpc("agregar_filas_lote", { p_lote: loteId, p_filas: parte });
    if (error) return { ok: false, mensaje: mensajeBD(error, "guardar filas") };
  }

  const repetido = (registro ?? {}) as { repetido_de?: string | null; repetido_en?: string | null };
  return {
    ok: true,
    filas: resultado.filas.length,
    aviso: repetido.repetido_de
      ? "Atención: este MISMO archivo ya se había cargado antes. Las personas que ya están cargadas saldrán como duplicadas y no se repiten."
      : undefined,
  };
}

/** Paso 2b: aplica las reglas a una parte de las filas SIN guardar (vista previa). */
export async function simularCarga(loteId: string): Promise<{ ok: true; pendientes: number; estado: string } | { ok: false; mensaje: string }> {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false, mensaje: SIN_PERMISO };
  if (!esUuid(loteId)) return { ok: false, mensaje: "Lote no válido." };
  const { data, error } = await supabase.rpc("simular_lote", { p_lote: loteId, p_limite: 250, p_ctx: await contextoBitacora() });
  if (error) return { ok: false, mensaje: mensajeBD(error, "simular lote") };
  const r = data as { pendientes: number; estado: string };
  if (r.pendientes === 0) refresh();
  return { ok: true, ...r };
}

async function accionLote(rpc: string, args: Record<string, unknown>, origen: string) {
  const { supabase, esSuperAdmin } = await verificarSuperAdmin();
  if (!esSuperAdmin) return { ok: false as const, mensaje: SIN_PERMISO };
  if (!esUuid(args.p_lote)) return { ok: false as const, mensaje: "Lote no válido." };
  const { data, error } = await supabase.rpc(rpc, { ...args, p_ctx: await contextoBitacora() });
  if (error) return { ok: false as const, mensaje: mensajeBD(error, origen) };
  return { ok: true as const, data };
}

export async function aprobarCarga(loteId: string) {
  const r = await accionLote("aprobar_lote", { p_lote: loteId }, "aprobar lote");
  if (r.ok) refresh();
  return r.ok ? { ok: true, mensaje: "Lote aprobado. Ya se puede confirmar." } : r;
}

export async function confirmarCarga(loteId: string) {
  const r = await accionLote("confirmar_lote", { p_lote: loteId }, "confirmar lote");
  return r.ok ? { ok: true, mensaje: "Confirmado: guardando…" } : r;
}

/** Paso 3: guarda una parte de las filas válidas (cada parte, una transacción). */
export async function procesarCarga(loteId: string) {
  const r = await accionLote("procesar_lote", { p_lote: loteId, p_limite: 150 }, "procesar lote");
  if (!r.ok) return r;
  const d = r.data as { pendientes: number; guardadas: number; fallidas: number; estado: string };
  if (d.pendientes === 0) refresh();
  return { ok: true as const, ...d };
}

export async function revertirCarga(loteId: string, justificacion: string) {
  if ((justificacion ?? "").trim().length < MIN_JUSTIFICACION) {
    return { ok: false, mensaje: `La justificación es obligatoria (mínimo ${MIN_JUSTIFICACION} caracteres).` };
  }
  const r = await accionLote("revertir_lote", { p_lote: loteId, p_justificacion: justificacion.trim().slice(0, 1000) }, "revertir lote");
  if (!r.ok) return r;
  refresh();
  const n = (r.data as { anuladas: number }).anuladas;
  return { ok: true, mensaje: `Lote revertido: ${n === 1 ? "1 registro anulado" : `${n} registros anulados`}.` };
}

export async function descartarCarga(loteId: string) {
  const r = await accionLote("descartar_lote", { p_lote: loteId }, "descartar lote");
  if (r.ok) refresh();
  return r.ok ? { ok: true, mensaje: "Lote descartado: no se guardó nada." } : r;
}
