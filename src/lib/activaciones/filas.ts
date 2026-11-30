/**
 * De las tablas leídas (archivo.ts) a filas listas para la base de datos.
 *   • Columnas flexibles: no importan mayúsculas, tildes, espacios, "_" ni
 *     lo que esté entre paréntesis ("Fecha (DD/MM/AAAA)" = "fecha").
 *   • Si falta una columna obligatoria, dice cuál y qué títulos encontró.
 *   • Normaliza y valida cada valor con las MISMAS funciones del sistema:
 *     correo estricto (correo-valido.ts), celular con las reglas de
 *     libphonenumber en E.164 sin "+" (telefono.ts), cuenta Dropi y plan.
 *   • Marca las personas repetidas dentro del mismo archivo.
 * Las reglas del bono las aplica después la base de datos.
 * Sin "server-only" ni atajos "@/...": lo usan el servidor y las pruebas.
 */
import { dominioDe, mensajeCorreo, validarCorreo, type EstadoCorreoDominio } from "../correo-valido";
import { identificadoresPersona, normalizarDropi } from "../identidad";
import { validarCelularLibre } from "../telefono";
import type { Tabla, ValorCelda } from "./archivo";
import { fechaEnPalabras, hoyColombia, leerFecha, leerHora } from "./fechas";

export const MAX_FILAS = 5000;

export type TipoLote = "cliente_previo" | "activacion_nueva";
export type EstadoActivacion = "activo" | "inactivo" | "cancelado" | "reembolsado" | "anulado";

export type Campo = "nombre" | "correo" | "celular" | "cuenta_dropi" | "plan" | "fecha" | "hora" | "estado" | "notas";

/**
 * Columnas que se leen, en orden. El cliente se identifica por el correo
 * de su cuenta Dropi (obligatorio) y el celular (muy recomendado).
 * Se aceptan también los títulos anteriores ("Correo (buyer_email)",
 * "Cuenta Dropi") para no romper archivos ya preparados: "Cuenta Dropi"
 * ya no está en la plantilla (enPlantilla: false) pero, si viene, se lee
 * como identificador adicional; si el archivo no trae columna de correo,
 * se usa como el correo.
 */
export const COLUMNAS: {
  campo: Campo;
  titulo: string;
  alias: string[];
  obligatoria: (tipo: TipoLote) => boolean;
  ayuda: string;
  ejemplo: string;
  enPlantilla: boolean;
}[] = [
  { campo: "nombre", titulo: "Nombre del cliente", alias: ["nombre", "nombre cliente", "cliente", "nombre completo"],
    obligatoria: () => true, ayuda: "Obligatorio", ejemplo: "Ana Pérez", enPlantilla: true },
  { campo: "correo", titulo: "Correo de la cuenta Dropi",
    alias: ["correo (buyer_email)", "correo", "buyer email", "email", "e mail", "correo electronico", "correo de la cuenta",
      "correo cuenta dropi", "correo de cuenta dropi", "correo atom", "correo dropi", "mail"],
    obligatoria: () => true,
    ayuda: "Obligatorio. El mismo con el que el cliente entra a Dropi y se activó en ATOM (real: no de prueba ni temporal)",
    ejemplo: "ana.perez@gmail.com", enPlantilla: true },
  { campo: "celular", titulo: "Celular", alias: ["celular", "telefono", "movil", "whatsapp", "numero", "celular e164"],
    obligatoria: (tipo) => tipo === "activacion_nueva",
    ayuda: "Celular con indicativo, ej. 573104827756. Obligatorio en activaciones nuevas; en clientes previos es opcional, pero si viene debe ser válido",
    ejemplo: "573104827756", enPlantilla: true },
  { campo: "plan", titulo: "Plan", alias: ["plan", "plan atom", "nombre plan"],
    obligatoria: () => true, ayuda: "Obligatorio. Un plan de la tabla planes", ejemplo: "Plan Experto", enPlantilla: true },
  { campo: "fecha", titulo: "Fecha de activación",
    alias: ["fecha", "fecha activacion", "fecha de activacion", "fecha de pago", "fecha pago", "fecha de activacion pago", "fecha activacion pago"],
    obligatoria: (tipo) => tipo === "activacion_nueva",
    ayuda: "DD/MM/AAAA. Obligatoria en activaciones nuevas; opcional en clientes previos", ejemplo: "05/11/2026", enPlantilla: true },
  { campo: "hora", titulo: "Hora", alias: ["hora", "hora activacion", "hora de activacion", "hora de pago", "hora pago"],
    obligatoria: () => false, ayuda: "Opcional, hora Colombia (HH:MM). Evita la revisión manual si fue el mismo día del registro", ejemplo: "14:30",
    enPlantilla: true },
  { campo: "estado", titulo: "Estado", alias: ["estado", "estado cliente", "estado manual"],
    obligatoria: () => false, ayuda: "Opcional: activo (por defecto), inactivo, cancelado o reembolsado", ejemplo: "activo", enPlantilla: true },
  { campo: "notas", titulo: "Notas", alias: ["notas", "nota", "observaciones", "observacion", "comentarios"],
    obligatoria: () => false, ayuda: "Opcional", ejemplo: "", enPlantilla: true },
  // Título anterior: ya no va en la plantilla (ver arriba)
  { campo: "cuenta_dropi", titulo: "Cuenta Dropi", alias: ["cuenta dropi", "dropi", "usuario dropi", "tienda dropi"],
    obligatoria: () => false, ayuda: "Título anterior: se lee si viene, ya no hace falta", ejemplo: "", enPlantilla: false },
];

/** Las columnas de la plantilla que se descarga, en orden. */
export const COLUMNAS_PLANTILLA = COLUMNAS.filter((c) => c.enPlantilla);

/** "Fecha de Activación (DD/MM/AAAA)*" → "fecha de activacion" */
export function normalizarTitulo(t: unknown) {
  return String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[_\-.*:/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const ALIAS = new Map<string, Campo>();
for (const c of COLUMNAS) for (const a of [c.titulo, ...c.alias]) ALIAS.set(normalizarTitulo(a), c.campo);

/** Igual que public.normalizar_nombre_plan: sin tildes, minúsculas, sin la palabra "plan". */
export function normalizarNombrePlan(t: unknown): string | null {
  const v = String(t ?? "")
    .trim()
    .toLowerCase()
    .replace(/[áàä]/g, "a").replace(/[éèë]/g, "e").replace(/[íìï]/g, "i").replace(/[óòö]/g, "o").replace(/[úùü]/g, "u")
    .replace(/ñ/g, "n")
    .replace(/^plan\s+/, "")
    .replace(/\s+/g, " ");
  return v || null;
}

export type PlanCarga = { id: string; nombre: string; alias: string[] };

/** Plan de la tabla planes por id, nombre o alias. null si no existe. */
export function buscarPlan(planes: PlanCarga[], texto: unknown): PlanCarga | null {
  const t = normalizarNombrePlan(texto);
  if (!t) return null;
  return (
    planes.find(
      (p) => p.id === t || normalizarNombrePlan(p.nombre) === t || p.alias.some((a) => normalizarNombrePlan(a) === t),
    ) ?? null
  );
}

const ESTADOS: Record<string, Exclude<EstadoActivacion, "anulado">> = {
  activo: "activo", activa: "activo", active: "activo",
  inactivo: "inactivo", inactiva: "inactivo", inactive: "inactivo",
  cancelado: "cancelado", cancelada: "cancelado", canceled: "cancelado", cancelled: "cancelado",
  reembolsado: "reembolsado", reembolsada: "reembolsado", refunded: "reembolsado",
};

/** Datos normalizados de una fila (lo que recibe la base de datos). */
export type DatosFila = {
  nombre: string;
  buyer_email: string;
  celular: string | null;
  cuenta_dropi: string | null;
  plan_id: string;
  fecha: string | null; // AAAA-MM-DD (Colombia)
  hora: string | null; // HH:MM (Colombia)
  estado: Exclude<EstadoActivacion, "anulado">;
  notas: string | null;
  /** "5 de noviembre de 2026 a las 2:30 p. m." (para revisar que se entendió bien) */
  fecha_texto: string;
};

export type FilaLeida = {
  orden: number;
  archivo: string | null;
  fila: number;
  original: Partial<Record<Campo, string>>;
  datos: DatosFila | null;
  estado: "valida" | "error" | "duplicada";
  errores: string[];
};

export type ResultadoFilas = { ok: true; filas: FilaLeida[] } | { ok: false; error: string };

/**
 * Listas que vienen de la base de datos: dominios de correos temporales
 * (/admin/reglas) y números de celular bloqueados.
 */
export type ListasValidacion = { temporales?: readonly string[]; bloqueados?: ReadonlySet<string> };

function comoTexto(v: ValorCelda | undefined): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().replace("T00:00:00.000Z", "");
  return String(v).trim();
}

/** Busca la fila de títulos (entre las 10 primeras) y qué columna es cada campo. */
function encontrarTitulos(tabla: Tabla, tipo: TipoLote): { fila: number; columnas: Map<Campo, number> } | { error: string } {
  const nombre = tabla.archivo ? `«${tabla.archivo}»` : "el archivo";
  let mejor: { indice: number; columnas: Map<Campo, number>; repetida: string | null } | null = null;
  for (let i = 0; i < Math.min(tabla.filas.length, 10); i++) {
    const columnas = new Map<Campo, number>();
    let repetida: string | null = null;
    tabla.filas[i].valores.forEach((v, col) => {
      const campo = ALIAS.get(normalizarTitulo(v));
      if (!campo) return;
      if (columnas.has(campo)) repetida ??= comoTexto(v);
      else columnas.set(campo, col);
    });
    if (columnas.size >= 2 && (!mejor || columnas.size > mejor.columnas.size)) mejor = { indice: i, columnas, repetida };
  }
  if (!mejor) {
    const primera = (tabla.filas[0]?.valores ?? []).map(comoTexto).filter(Boolean);
    return {
      error:
        `No encontramos los títulos de las columnas en ${nombre}. ` +
        `Usa la plantilla. Títulos encontrados: ${primera.length ? primera.slice(0, 15).map((t) => `«${t}»`).join(", ") : "(ninguno)"}.`,
    };
  }
  if (mejor.repetida) return { error: `En ${nombre} la columna «${mejor.repetida}» aparece dos veces.` };
  // Archivo con el título anterior "Cuenta Dropi" y sin columna de correo:
  // esa columna es el correo de la cuenta Dropi.
  const dropi = mejor.columnas.get("cuenta_dropi");
  if (!mejor.columnas.has("correo") && dropi !== undefined) {
    mejor.columnas.set("correo", dropi);
    mejor.columnas.delete("cuenta_dropi");
  }
  const encontrados = tabla.filas[mejor.indice].valores.map(comoTexto).filter(Boolean);
  const faltan = COLUMNAS.filter((c) => c.obligatoria(tipo) && !mejor.columnas.has(c.campo)).map((c) => `«${c.titulo}»`);
  if (faltan.length) {
    return {
      error:
        `En ${nombre} falta ${faltan.length === 1 ? "la columna obligatoria" : "las columnas obligatorias"} ${faltan.join(", ")}. ` +
        `Títulos encontrados: ${encontrados.map((t) => `«${t}»`).join(", ")}.`,
    };
  }
  return { fila: mejor.indice, columnas: mejor.columnas };
}

function validarFila(
  valores: ValorCelda[],
  columnas: Map<Campo, number>,
  tipo: TipoLote,
  planes: PlanCarga[],
  hoy: string,
  listas: ListasValidacion,
): { original: FilaLeida["original"]; datos: DatosFila | null; errores: string[] } {
  const valor = (c: Campo) => {
    const i = columnas.get(c);
    return i === undefined ? null : (valores[i] ?? null);
  };
  const original: FilaLeida["original"] = {};
  for (const c of COLUMNAS) {
    const t = comoTexto(valor(c.campo));
    if (t) original[c.campo] = t.slice(0, 300);
  }
  const errores: string[] = [];

  const nombre = comoTexto(valor("nombre")).replace(/\s+/g, " ");
  if (nombre.length < 2 || nombre.length > 120) errores.push("Nombre: escribe entre 2 y 120 caracteres");

  const rc = validarCorreo(comoTexto(valor("correo")), listas.temporales);
  const correo = rc.correo;
  if (!rc.ok) errores.push(`Correo: ${rc.mensaje}`);

  // Celular: obligatorio en activaciones nuevas; en clientes previos es
  // opcional, pero si viene debe cumplir las mismas reglas.
  const celularTexto = comoTexto(valor("celular"));
  let celular: string | null = null;
  if (celularTexto) {
    const r = validarCelularLibre(celularTexto, listas.bloqueados);
    if (r.ok) celular = r.telefono;
    else errores.push(`Celular: ${r.mensaje}`);
  } else if (tipo === "activacion_nueva") errores.push("Celular: es obligatorio en una activación nueva");

  const dropiTexto = comoTexto(valor("cuenta_dropi"));
  const dropi = dropiTexto ? normalizarDropi(dropiTexto) : null;
  if (dropi && dropi.length > 120) errores.push("Cuenta Dropi: máximo 120 caracteres");

  const planTexto = comoTexto(valor("plan"));
  const plan = buscarPlan(planes, planTexto);
  if (!planTexto) errores.push("Plan: es obligatorio");
  else if (!plan) errores.push(`Plan: «${planTexto.slice(0, 40)}» no existe (planes: ${planes.map((p) => p.nombre).join(", ")})`);

  let fecha: string | null = null;
  let hora: string | null = null;
  const f = leerFecha(valor("fecha"));
  if (f && "error" in f) errores.push(`Fecha: ${f.error}`);
  else if (f) {
    fecha = f.fecha;
    hora = f.hora;
    if (fecha > hoy) errores.push(`Fecha: ${fechaEnPalabras(fecha)} es una fecha futura`);
    else if (fecha < "2015-01-01") errores.push(`Fecha: ${fechaEnPalabras(fecha)} es muy antigua, revísala`);
  } else if (tipo === "activacion_nueva") errores.push("Fecha: es obligatoria en una activación nueva");

  const h = leerHora(valor("hora"));
  if (h && "error" in h) errores.push(`Hora: ${h.error}`);
  else if (h) hora = h.hora;
  if (hora && !fecha && !errores.some((e) => e.startsWith("Fecha"))) errores.push("Hora: escribe también la fecha");

  const estadoTexto = normalizarTitulo(valor("estado"));
  const estado = estadoTexto ? ESTADOS[estadoTexto] : "activo";
  if (!estado) errores.push(`Estado: «${comoTexto(valor("estado")).slice(0, 20)}» no es válido (activo, inactivo, cancelado o reembolsado)`);

  const notas = comoTexto(valor("notas"));
  if (notas.length > 1000) errores.push("Notas: máximo 1.000 caracteres");

  if (errores.length || !plan || !estado) return { original, datos: null, errores };
  return {
    original,
    errores,
    datos: {
      nombre,
      buyer_email: correo,
      celular,
      cuenta_dropi: dropi,
      plan_id: plan.id,
      fecha,
      hora,
      estado,
      notas: notas || null,
      fecha_texto: fechaEnPalabras(fecha, hora),
    },
  };
}

/**
 * Convierte las tablas del archivo en filas validadas. Si el archivo en
 * conjunto no sirve (faltan columnas, demasiadas filas…), devuelve el error.
 */
export function interpretarTablas(
  tablas: Tabla[],
  tipo: TipoLote,
  planes: PlanCarga[],
  hoy = hoyColombia(),
  listas: ListasValidacion = {},
): ResultadoFilas {
  const filas: FilaLeida[] = [];
  let orden = 0;
  for (const tabla of tablas) {
    const titulos = encontrarTitulos(tabla, tipo);
    if ("error" in titulos) return { ok: false, error: titulos.error };
    for (const f of tabla.filas.slice(titulos.fila + 1)) {
      if (f.valores.every((v) => comoTexto(v) === "")) continue;
      orden++;
      if (orden > MAX_FILAS) {
        return { ok: false, error: `La carga tiene más de ${MAX_FILAS.toLocaleString("es-CO")} filas: divídela en varios archivos.` };
      }
      const r = validarFila(f.valores, titulos.columnas, tipo, planes, hoy, listas);
      filas.push({
        orden,
        archivo: tabla.archivo,
        fila: f.numero,
        original: r.original,
        datos: r.datos,
        estado: r.datos ? "valida" : "error",
        errores: r.errores,
      });
    }
  }
  if (filas.length === 0) return { ok: false, error: "El archivo no tiene filas con datos (solo los títulos)." };
  marcarRepetidas(filas);
  return { ok: true, filas };
}

/** Dominios de correo de las filas válidas (para revisar en el DNS que existan). */
export function dominiosPorRevisar(filas: FilaLeida[]): string[] {
  return [...new Set(filas.flatMap((f) => (f.datos ? [dominioDe(f.datos.buyer_email)] : [])))];
}

/**
 * Las filas cuyo dominio de correo NO existe (según el DNS) pasan a
 * error. "desconocido" (el DNS no respondió) no se rechaza.
 */
export function marcarDominiosInexistentes(filas: FilaLeida[], estados: ReadonlyMap<string, EstadoCorreoDominio>) {
  for (const f of filas) {
    if (!f.datos) continue;
    if (estados.get(dominioDe(f.datos.buyer_email)) !== "no_existe") continue;
    const correo = f.datos.buyer_email;
    f.datos = null;
    f.estado = "error";
    f.errores = [`Correo: ${mensajeCorreo(correo, { motivo: "inexistente" })}`];
  }
}

const PREFIJOS: [string, Campo][] = [
  ["Nombre", "nombre"], ["Correo", "correo"], ["Celular", "celular"], ["Cuenta Dropi", "cuenta_dropi"],
  ["Plan", "plan"], ["Fecha", "fecha"], ["Hora", "hora"], ["Estado", "estado"], ["Notas", "notas"],
];

/**
 * Carga MANUAL: las mismas validaciones y normalizaciones que una fila
 * del archivo. Devuelve los datos listos o los errores por campo.
 */
export function validarRegistro(
  entrada: Partial<Record<Campo, string>>,
  tipo: TipoLote,
  planes: PlanCarga[],
  hoy = hoyColombia(),
  listas: ListasValidacion = {},
): { datos: DatosFila; errores: null } | { datos: null; errores: Partial<Record<Campo, string>> } {
  const columnas = new Map<Campo, number>(COLUMNAS.map((c, i) => [c.campo, i]));
  const r = validarFila(COLUMNAS.map((c) => entrada[c.campo] ?? null), columnas, tipo, planes, hoy, listas);
  if (r.datos) return { datos: r.datos, errores: null };
  const errores: Partial<Record<Campo, string>> = {};
  for (const e of r.errores) {
    const campo = PREFIJOS.find(([p]) => e.startsWith(`${p}:`));
    if (campo && !errores[campo[1]]) errores[campo[1]] = e.slice(campo[0].length + 1).trim();
  }
  return { datos: null, errores };
}

/** Dónde está una fila, para los mensajes: "fila 7" o "archivo b.csv, fila 7". */
export function ubicacion(f: Pick<FilaLeida, "archivo" | "fila">) {
  return f.archivo ? `${f.archivo}, fila ${f.fila}` : `fila ${f.fila}`;
}

/**
 * La misma persona (identidad cruzada: correo, celular o cuenta Dropi)
 * dos veces en el archivo: con la misma fecha y plan es una repetición
 * (no se guarda dos veces); con otros datos es un error.
 */
function marcarRepetidas(filas: FilaLeida[]) {
  const primera = new Map<string, FilaLeida>();
  for (const f of filas) {
    if (!f.datos) continue;
    const ids = identificadoresPersona({ correo: f.datos.buyer_email, telefono: f.datos.celular, cuenta_dropi: f.datos.cuenta_dropi });
    const anterior = ids.map((id) => primera.get(id)).find(Boolean);
    if (anterior?.datos) {
      const igual = anterior.datos.fecha === f.datos.fecha && anterior.datos.plan_id === f.datos.plan_id;
      f.estado = igual ? "duplicada" : "error";
      f.errores = [
        igual
          ? `Repetida en el archivo (igual a la ${ubicacion(anterior)}): no se guarda dos veces`
          : `La misma persona aparece en la ${ubicacion(anterior)} con otros datos: deja una sola fila`,
      ];
      continue;
    }
    for (const id of ids) primera.set(id, f);
  }
}
