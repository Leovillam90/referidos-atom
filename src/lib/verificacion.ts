/**
 * Revisión de la configuración de la app. La usan la página
 * /admin/estado y el comando "npm run verificar".
 *
 * REGLA: nunca se devuelve el valor de una variable. Solo si está, si
 * tiene buen formato y si funciona. Todo mensaje de error pasa por
 * limpiar(), que tapa cualquier secreto que pudiera venir dentro.
 *
 * Este archivo no usa los atajos "@/..." para que también funcione
 * desde la terminal.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { auth, sheets } from "@googleapis/sheets";
import nodemailer from "nodemailer";
import configVercel from "../../vercel.json";
import { pesosCOP } from "./formato";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { formatoEstandarPosible, validarCelular } from "./telefono";
import { CASOS_RECHAZADOS, CASOS_VALIDOS } from "./telefono-casos";
import type { CodigoPais as CasoPais } from "./telefono";
import { bloqueActual, bloqueSqlCelular } from "./telefono-sql";
import { CASOS_CORREO } from "./correo-casos";
import { limpiarCorreo, problemaCorreo, TEMPORALES_INICIALES } from "./correo-valido";
import { bloqueActualCorreo, bloqueSqlCorreo } from "./correo-sql";
import { SITIO_PRODUCCION } from "./sitio";
import { AGENDA_CAPACITACION_POR_DEFECTO, WHATSAPP_CAPACITACION_POR_DEFECTO } from "./config-programa";
import { HOJA_ACTIVA } from "./fuente-activaciones";

export type Estado = "ok" | "error" | "aviso";
export type Resultado = { estado: Estado; titulo: string; detalle?: string; solucion?: string };
export type Grupo = { titulo: string; resultados: Resultado[] };

const REMITENTE_ESPERADO = "notificaciones@atomapp.com.co";
const VIDEOS_POR_DEFECTO = "https://www.youtube.com/playlist?list=PLJxe4Q_nt4qE";
const PLANES_ESPERADOS = ["escala", "experto", "control"];
const DONDE_VERCEL = "En Vercel: Settings → Environment Variables (y luego Redeploy).";

type Variable = {
  nombre: string;
  para: string;
  donde: string;
  formato?: (v: string) => string | null;
  /** Solo se exige mientras la Google Sheet esté activa (ver fuente-activaciones.ts) */
  hoja?: true;
};

const VARIABLES: Variable[] = [
  {
    nombre: "NEXT_PUBLIC_SITE_URL",
    para: "dirección pública de la app",
    donde: `http://localhost:3000 en tu computador; ${SITIO_PRODUCCION} en Vercel (Production).`,
    formato: (v) => (esUrl(v) ? null : `debe ser una dirección completa, ej. ${SITIO_PRODUCCION}`),
  },
  {
    nombre: "NEXT_PUBLIC_SUPABASE_URL",
    para: "conexión a Supabase",
    donde: "Supabase → Project Settings → Data API → Project URL.",
    formato: (v) => (/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(v) ? null : "debe verse como https://xxxx.supabase.co"),
  },
  {
    nombre: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    para: "conexión pública a Supabase",
    donde: "Supabase → Project Settings → API Keys → Publishable key.",
    formato: (v) => (/^(sb_publishable_|eyJ)/.test(v) ? null : "debe empezar por sb_publishable_"),
  },
  {
    nombre: "SUPABASE_SECRET_KEY",
    para: "guardar referidos y cruces desde el servidor",
    donde: "Supabase → Project Settings → API Keys → Secret key.",
    formato: (v) =>
      v === leer("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
        ? "es igual a la clave publicable; debe ser la Secret key"
        : /^(sb_secret_|eyJ)/.test(v)
          ? null
          : "debe empezar por sb_secret_",
  },
  {
    nombre: "GOOGLE_SERVICE_ACCOUNT_EMAIL",
    hoja: true,
    para: "leer la Google Sheet",
    donde: "Campo client_email del archivo JSON de la cuenta de servicio.",
    formato: (v) => (v.endsWith(".iam.gserviceaccount.com") ? null : "debe terminar en .iam.gserviceaccount.com"),
  },
  {
    nombre: "GOOGLE_PRIVATE_KEY",
    hoja: true,
    para: "leer la Google Sheet",
    donde: "Campo private_key del JSON, entre comillas y con los \\n.",
    formato: (v) =>
      v.includes("BEGIN PRIVATE KEY") && v.includes("END PRIVATE KEY") ? null : "no parece una llave privada completa",
  },
  {
    nombre: "GOOGLE_SHEET_ID",
    hoja: true,
    para: "saber qué hoja leer",
    donde: "En la URL de la hoja, lo que va entre /d/ y /edit.",
    formato: (v) => (/^[A-Za-z0-9_-]{20,}$/.test(v) ? null : "no parece un ID de Google Sheet"),
  },
  { nombre: "GOOGLE_SHEET_RANGE", hoja: true, para: "pestaña de afiliados", donde: "Nombre de la pestaña, ej. Afiliados." },
  { nombre: "SHEET_COL_CORREO", hoja: true, para: "columna de correo", donde: "Título exacto de la columna en la hoja." },
  { nombre: "SHEET_COL_TELEFONO", hoja: true, para: "columna de teléfono", donde: "Título exacto de la columna en la hoja." },
  { nombre: "SHEET_COL_PLAN", hoja: true, para: "columna de plan", donde: "Título exacto de la columna en la hoja." },
  {
    nombre: "SHEET_COL_ESTADO",
    hoja: true,
    para: "saber si el afiliado está activo",
    donde: "Título exacto de la columna de estado en la hoja, ej. ESTADO MANUAL.",
  },
  {
    nombre: "POLITICA_DATOS_VERSION",
    para: "guardar la autorización de datos",
    donde: "Una etiqueta como 2026-11-v1.",
  },
  {
    nombre: "TERMINOS_VERSION",
    para: "guardar qué versión de los términos aceptó cada referente",
    donde: "Una etiqueta como 2026-11-v1 (cámbiala cuando cambies /terminos).",
  },
  {
    nombre: "CRON_SECRET",
    para: "proteger el cruce diario",
    donde: "Una clave larga al azar (ver .env.example).",
    formato: (v) => (v.length >= 32 ? null : "es muy corta; usa al menos 32 caracteres"),
  },
  { nombre: "SMTP_HOST", para: "enviar correos", donde: "Ej. smtp.gmail.com." },
  {
    nombre: "SMTP_PORT",
    para: "enviar correos",
    donde: "465 (SSL) o 587 (STARTTLS).",
    formato: (v) => (/^\d{2,5}$/.test(v) ? null : "debe ser un número, ej. 465"),
  },
  { nombre: "SMTP_USER", para: "enviar correos", donde: "La cuenta de correo, ej. notificaciones@atomapp.com.co." },
  { nombre: "SMTP_PASSWORD", para: "enviar correos", donde: "La contraseña de aplicación del correo." },
];

/** Variables cuyo valor nunca puede aparecer en un mensaje. */
const SECRETAS = [
  "SUPABASE_SECRET_KEY",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "GOOGLE_PRIVATE_KEY",
  "CRON_SECRET",
  "SMTP_PASSWORD",
  "SUPABASE_ACCESS_TOKEN",
  "TURNSTILE_SECRET_KEY",
];

// ---------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------
function leer(nombre: string) {
  return process.env[nombre]?.trim() ?? "";
}

function esUrl(v: string, soloHttps = false) {
  try {
    const u = new URL(v);
    return soloHttps ? u.protocol === "https:" : u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function pareceEjemplo(v: string) {
  return /^"?\(|xxxx|TU-PROYECTO|ESTE_ES_EL_ID|tu-proyecto\.iam/i.test(v);
}

/** Tapa cualquier secreto que pudiera venir dentro de un mensaje de error. */
export function limpiar(texto: string) {
  let t = texto;
  for (const nombre of SECRETAS) {
    const valor = leer(nombre);
    const trozos = [valor, valor.replace(/\\n/g, "\n"), ...valor.replace(/\\n/g, "\n").split("\n")];
    for (const trozo of trozos) {
      if (trozo.trim().length >= 8) t = t.split(trozo.trim()).join("•••");
    }
  }
  return t.length > 300 ? `${t.slice(0, 300)}…` : t;
}

function mensaje(e: unknown) {
  return limpiar(e instanceof Error ? e.message : String(e));
}

async function conLimite<T>(promesa: PromiseLike<T>, ms = 15000): Promise<T> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    reloj = setTimeout(() => rechazar(new Error(`no respondió en ${ms / 1000} segundos`)), ms);
  });
  try {
    return await Promise.race([promesa, limite]);
  } finally {
    clearTimeout(reloj);
  }
}

const ok = (titulo: string, detalle?: string): Resultado => ({ estado: "ok", titulo, detalle });
const error = (titulo: string, solucion: string, detalle?: string): Resultado => ({ estado: "error", titulo, detalle, solucion });
const aviso = (titulo: string, solucion: string, detalle?: string): Resultado => ({ estado: "aviso", titulo, detalle, solucion });

/** ¿Se entiende como fecha? (mismos formatos que fechaDeHoja en hoja-afiliados.ts) */
function esFechaDeHoja(v: unknown) {
  if (typeof v === "number") return Number.isFinite(v) && v > 0;
  return /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})/.test(String(v ?? "").trim());
}

/** Igual que public.normalizar_nombre_plan() en schema.sql. */
function normalizarPlan(t: string | null | undefined) {
  const s = String(t ?? "")
    .trim()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^plan\s+/, "")
    .replace(/\s+/g, " ");
  return s || null;
}

function normalizarTitulo(t: unknown) {
  return String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}


// ---------------------------------------------------------------------
// 1. Variables de entorno
// ---------------------------------------------------------------------
function revisarVariables(): Grupo {
  // Con la hoja desactivada (el módulo de activaciones es la única fuente)
  // ya no se piden las variables GOOGLE_* ni SHEET_*
  const resultados: Resultado[] = VARIABLES.filter((v) => HOJA_ACTIVA || !v.hoja).map((v) => {
    const valor = leer(v.nombre);
    if (!valor) {
      return error(`${v.nombre} falta`, `Agrégala en .env.local. ${v.donde} ${DONDE_VERCEL}`, `Sirve para: ${v.para}.`);
    }
    if (pareceEjemplo(valor)) {
      return error(`${v.nombre} tiene el texto de ejemplo`, `Reemplázalo por el valor real. ${v.donde}`);
    }
    const problema = v.formato?.(valor);
    if (problema) return error(`${v.nombre} presente, pero ${problema}`, v.donde);
    return ok(`${v.nombre} presente`);
  });

  if (leer("SHEET_COL_COMISION")) {
    resultados.push(
      aviso("SHEET_COL_COMISION ya no se usa", "Puedes borrarla: el bono sale de la tabla planes."),
    );
  }
  return { titulo: "Variables de entorno", resultados };
}

// ---------------------------------------------------------------------
// 2. Conexión a Supabase
// ---------------------------------------------------------------------
async function revisarSupabase(): Promise<{ grupo: Grupo; admin: SupabaseClient | null }> {
  const resultados: Resultado[] = [];
  const url = leer("NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, "");
  const publica = leer("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  const secreta = leer("SUPABASE_SECRET_KEY");
  let admin: SupabaseClient | null = null;

  if (!url) {
    resultados.push(error("No se puede probar Supabase", "Configura NEXT_PUBLIC_SUPABASE_URL."));
    return { grupo: { titulo: "Conexión a Supabase", resultados }, admin };
  }

  // Clave publicable
  if (!publica) {
    resultados.push(error("Clave publicable: no configurada", "Configura NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY."));
  } else {
    try {
      const r = await conLimite(fetch(`${url}/auth/v1/settings`, { headers: { apikey: publica } }));
      if (r.ok) resultados.push(ok("Conexión con la clave publicable"));
      else
        resultados.push(
          error(
            `Clave publicable rechazada (código ${r.status})`,
            "Copia de nuevo la Publishable key desde Supabase → Project Settings → API Keys.",
          ),
        );

      // Un visitante sin sesión NO debe poder leer referidos
      const anon = createClient(url, publica, { auth: { persistSession: false } });
      const { data, error: e } = await conLimite(anon.from("referidos").select("id").limit(1));
      if (e || !data?.length) resultados.push(ok("Los visitantes sin sesión no pueden leer los referidos"));
      else
        resultados.push(
          error(
            "¡Un visitante sin sesión puede leer referidos!",
            "Ejecuta de nuevo todo supabase/schema.sql para restaurar las reglas de seguridad.",
          ),
        );
    } catch (e) {
      resultados.push(error("No hubo respuesta de Supabase", "Revisa NEXT_PUBLIC_SUPABASE_URL y tu conexión a internet.", mensaje(e)));
    }
  }

  // Clave secreta
  if (!secreta) {
    resultados.push(error("Clave secreta: no configurada", "Configura SUPABASE_SECRET_KEY."));
  } else {
    admin = createClient(url, secreta, { auth: { persistSession: false, autoRefreshToken: false } });
    try {
      const { error: e } = await conLimite(admin.from("referentes").select("id", { count: "exact", head: true }));
      if (!e) resultados.push(ok("Conexión con la clave secreta"));
      else if (/permission denied/i.test(e.message))
        resultados.push(
          error(
            "La clave secreta funciona, pero no tiene permisos sobre las tablas",
            "Ejecuta de nuevo todo supabase/schema.sql en Supabase → SQL Editor.",
          ),
        );
      else if (/invalid api key|jwt/i.test(e.message)) {
        admin = null;
        resultados.push(error("Clave secreta rechazada", "Copia de nuevo la Secret key desde Supabase → Project Settings → API Keys."));
      } else resultados.push(error("Error al usar la clave secreta", "Ejecuta de nuevo supabase/schema.sql.", limpiar(e.message)));
    } catch (e) {
      admin = null;
      resultados.push(error("No hubo respuesta de Supabase con la clave secreta", "Revisa tu conexión a internet.", mensaje(e)));
    }
  }

  return { grupo: { titulo: "Conexión a Supabase", resultados }, admin };
}

// ---------------------------------------------------------------------
// 3 y 4. Base de datos, seguridad y datos mínimos
// ---------------------------------------------------------------------
type ReglasBD = {
  dias_vigencia_registro: number;
  dias_permanencia_para_pagar: number;
  confirmacion_referido_por_correo: boolean;
  dominios_excluidos: string;
  max_registros_por_link_por_hora: number;
  valor_smmlv?: number | string;
};

type Diagnostico = {
  tablas: { nombre: string; existe: boolean; rls: boolean; politicas: number; anon_lee: boolean | null }[];
  columnas_faltantes?: string[];
  reglas?: ReglasBD | null;
  funciones: { nombre: string; existe: boolean }[];
  disparadores: { nombre: string; existe: boolean }[];
  bucket: { publico: boolean; limite: number | null; tipos: string[] | null } | null;
  politica_storage: boolean;
  bucket_activaciones?: { publico: boolean; limite: number | null; tipos: string[] | null } | null;
  politica_storage_activaciones?: boolean;
  bitacora_protegida?: boolean;
  super_admins: number;
};

type PlanBD = { id: string; nombre: string; bono: number | string | null; alias: string[] | null; activo: boolean };

async function revisarBaseDeDatos(admin: SupabaseClient | null): Promise<{ grupos: Grupo[]; planes: PlanBD[] | null }> {
  const SCHEMA = "Ejecuta de nuevo todo supabase/schema.sql en Supabase → SQL Editor.";
  const bd: Resultado[] = [];
  const datos: Resultado[] = [];
  const grupos = [
    { titulo: "Base de datos y seguridad", resultados: bd },
    { titulo: "Datos mínimos", resultados: datos },
  ];

  if (!admin) {
    bd.push(error("No se pudo revisar la base de datos", "Primero arregla la conexión con la clave secreta."));
    return { grupos, planes: null };
  }

  let d: Diagnostico | null = null;
  try {
    const { data, error: e } = await conLimite(admin.rpc("diagnostico"));
    if (e) bd.push(error("Falta la función de diagnóstico", SCHEMA, limpiar(e.message)));
    else d = data as Diagnostico;
  } catch (e) {
    bd.push(error("No se pudo revisar la base de datos", SCHEMA, mensaje(e)));
  }

  if (d) {
    for (const t of d.tablas) {
      if (!t.existe) bd.push(error(`Tabla ${t.nombre}: no existe`, SCHEMA));
      else if (!t.rls) bd.push(error(`Tabla ${t.nombre}: Row Level Security APAGADO`, SCHEMA));
      else if (t.anon_lee) bd.push(error(`Tabla ${t.nombre}: los visitantes sin sesión tienen permiso de lectura`, SCHEMA));
      else bd.push(ok(`Tabla ${t.nombre}: existe y tiene RLS activo`, `${t.politicas} regla(s) de acceso`));
    }

    const faltanC = d.columnas_faltantes;
    if (faltanC === undefined) bd.push(error("La función de diagnóstico es de una versión anterior", SCHEMA));
    else
      bd.push(
        faltanC.length
          ? error(`Faltan columnas: ${faltanC.join(", ")}`, SCHEMA)
          : ok("Las columnas de las reglas del programa existen"),
      );

    const faltanF = d.funciones.filter((f) => !f.existe).map((f) => f.nombre);
    bd.push(
      faltanF.length
        ? error(`Faltan funciones: ${faltanF.join(", ")}`, SCHEMA)
        : ok(`Las ${d.funciones.length} funciones de la base de datos existen`),
    );

    const faltanD = d.disparadores.filter((f) => !f.existe).map((f) => f.nombre);
    bd.push(
      faltanD.length
        ? error(`Faltan disparadores: ${faltanD.join(", ")}`, SCHEMA)
        : ok(`Los ${d.disparadores.length} disparadores automáticos existen`),
    );

    if (!d.bucket) bd.push(error("Bucket de soportes (soportes-pagos): no existe", SCHEMA));
    else if (d.bucket.publico)
      bd.push(error("Bucket de soportes: es PÚBLICO (cualquiera podría ver los soportes)", SCHEMA));
    else {
      const mb = d.bucket.limite ? Math.round(d.bucket.limite / 1024 / 1024) : null;
      bd.push(
        mb === 5
          ? ok("Bucket de soportes: privado, máximo 5 MB", `Tipos permitidos: ${(d.bucket.tipos ?? []).join(", ")}`)
          : aviso(`Bucket de soportes: privado, pero el límite es ${mb ?? "ilimitado"} MB`, SCHEMA),
      );
    }

    bd.push(
      d.politica_storage
        ? ok("Regla de seguridad de los soportes: cada referente solo ve los suyos")
        : error("Falta la regla de seguridad de los soportes en Storage", SCHEMA),
    );

    // Módulo de activaciones: archivos de carga masiva y bitácora
    const b = d.bucket_activaciones;
    if (!b) bd.push(error("Bucket de cargas de activaciones (activaciones-cargas): no existe", SCHEMA));
    else if (b.publico) bd.push(error("Bucket de cargas de activaciones: es PÚBLICO (cualquiera podría ver los archivos)", SCHEMA));
    else {
      const mb = b.limite ? Math.round(b.limite / 1024 / 1024) : null;
      bd.push(
        mb === 10
          ? ok("Bucket de cargas de activaciones: privado, máximo 10 MB", `Tipos permitidos: ${(b.tipos ?? []).join(", ")}`)
          : aviso(`Bucket de cargas de activaciones: privado, pero el límite es ${mb ?? "ilimitado"} MB`, SCHEMA),
      );
    }
    bd.push(
      d.politica_storage_activaciones
        ? ok("Regla de seguridad de las cargas de activaciones: solo el super_admin las ve")
        : error("Falta la regla de seguridad de las cargas de activaciones en Storage", SCHEMA),
    );
    bd.push(
      d.bitacora_protegida
        ? ok("Bitácora de activaciones: solo inserción (nadie la puede editar ni borrar)")
        : error("La bitácora de activaciones NO está protegida contra cambios", SCHEMA),
    );

  }

  // Super admins (si falta el diagnóstico, se cuentan directamente)
  let superAdmins: number | null = d?.super_admins ?? null;
  if (superAdmins === null) {
    const { count, error: e } = await admin.from("super_admins").select("user_id", { count: "exact", head: true });
    if (!e) superAdmins = count ?? 0;
  }
  if (superAdmins === null) datos.push(error("No se pudo revisar si hay super_admin", SCHEMA));
  else
    datos.push(
      superAdmins > 0
        ? ok(`Hay ${superAdmins} super_admin${superAdmins === 1 ? "" : "s"}`)
        : error(
            "No hay ningún super_admin",
            "Inicia sesión una vez con esa cuenta y ejecuta en el SQL Editor: insert into public.super_admins (user_id) select id from auth.users where email = 'TU-CORREO';",
          ),
    );

  // Reglas del programa
  const r = d?.reglas;
  if (d && r === null) {
    datos.push(error("Falta la fila de reglas_programa", SCHEMA));
  } else if (r) {
    const resumen =
      `Vigencia ${r.dias_vigencia_registro} días · permanencia ${r.dias_permanencia_para_pagar} días · ` +
      `confirmación por correo: ${r.confirmacion_referido_por_correo ? "sí" : "no"} · ` +
      `máximo ${r.max_registros_por_link_por_hora} registros por hora` +
      (r.valor_smmlv !== undefined ? ` · SMMLV ${pesosCOP(Number(r.valor_smmlv))}` : "");
    datos.push(ok("Reglas del programa configuradas", `${resumen}. Se editan en /admin/reglas.`));
    datos.push(
      r.dominios_excluidos.trim()
        ? ok("Dominios excluidos para referentes", r.dominios_excluidos.split(",").join(", "))
        : aviso(
            "No hay dominios excluidos: los empleados podrían registrarse como referentes",
            "Agrégalos en /admin/reglas, ej. atomsolutionsdata.com,atomapp.com.co",
          ),
    );
    if (r.confirmacion_referido_por_correo && !leer("SMTP_HOST")) {
      datos.push(
        error(
          "La confirmación por correo está activa, pero no hay SMTP configurado",
          "Sin correo nadie puede confirmar y los registros quedan pendientes. Configura SMTP_* o apaga la confirmación en /admin/reglas.",
        ),
      );
    }
  }

  // Planes
  let planes: PlanBD[] | null = null;
  try {
    const { data, error: e } = await conLimite(
      admin.from("planes").select("id, nombre, bono, alias, activo").order("orden").returns<PlanBD[]>(),
    );
    if (e) datos.push(error("No se pudo leer la tabla planes", SCHEMA, limpiar(e.message)));
    else planes = data ?? [];
  } catch (e) {
    datos.push(error("No se pudo leer la tabla planes", SCHEMA, mensaje(e)));
  }

  if (planes) {
    const faltan = PLANES_ESPERADOS.filter((id) => !planes!.some((p) => p.id === id));
    const sinBono = planes.filter((p) => !(Number(p.bono) > 0));
    const lista = planes.map((p) => `${p.nombre} ${pesosCOP(Number(p.bono) || 0)}${p.activo ? "" : " (inactivo)"}`).join(" · ");
    if (faltan.length) datos.push(error(`Faltan planes: ${faltan.join(", ")}`, SCHEMA, lista || "La tabla está vacía."));
    else if (sinBono.length)
      datos.push(
        error(
          `Planes sin bono: ${sinBono.map((p) => p.nombre).join(", ")}`,
          "Ponles el valor en Supabase → Table Editor → planes → columna bono.",
          lista,
        ),
      );
    else datos.push(ok(`La tabla planes tiene los ${PLANES_ESPERADOS.length} planes con su bono`, lista));
  }

  return { grupos, planes };
}

// ---------------------------------------------------------------------
// Reglas del CELULAR: las de la app (libphonenumber-js) y las de la base
// de datos (public.problema_telefono) deben dar el mismo resultado.
// ---------------------------------------------------------------------
async function revisarCelular(admin: SupabaseClient | null): Promise<Grupo> {
  const SCHEMA = "Ejecuta de nuevo todo supabase/schema.sql en Supabase → SQL Editor.";
  const resultados: Resultado[] = [];
  const grupo = { titulo: "Reglas del celular", resultados };

  // 1. Reglas en la app
  const fallas = [
    ...CASOS_VALIDOS.filter((c) => {
      const r = validarCelular(c.texto, c.pais);
      return !r.ok || r.telefono !== c.telefono || r.pais !== c.paisFinal;
    }).map((c) => `debería aceptar ${c.pais} "${c.texto}"`),
    ...CASOS_RECHAZADOS.filter((c) => validarCelular(c.texto, c.pais).ok).map((c) => `debería rechazar ${c.pais} "${c.texto}"`),
  ];
  resultados.push(
    fallas.length
      ? error("Las reglas del celular en la app fallan", "Corre npm test para ver el detalle.", fallas.join(" · "))
      : ok(
          `Reglas del celular en la app: ${CASOS_VALIDOS.length + CASOS_RECHAZADOS.length} casos de prueba correctos`,
          "Formato estándar E.164 sin \"+\", solo celulares, sin números falsos (repetidos, secuencias, patrones).",
        ),
  );

  // 2. Patrones por país en schema.sql (solo si el archivo está a la mano, ej. en tu computador)
  const ruta = join(process.cwd(), "supabase", "schema.sql");
  if (existsSync(ruta)) {
    const alDia = bloqueActual(readFileSync(ruta, "utf8")) === bloqueSqlCelular();
    resultados.push(
      alDia
        ? ok("supabase/schema.sql tiene los patrones de celular de la versión instalada de libphonenumber-js")
        : error(
            "supabase/schema.sql tiene patrones de celular desactualizados",
            "Corre npm run generar-sql-telefono y vuelve a ejecutar supabase/schema.sql en Supabase.",
          ),
    );
  }

  if (!admin) {
    resultados.push(error("No se pudieron revisar las reglas del celular en la base de datos", "Primero arregla la conexión con la clave secreta."));
    return grupo;
  }

  // 3. Las mismas reglas en la base de datos
  try {
    const casos = [
      ...CASOS_VALIDOS.map((c) => ({ c: `${c.pais} "${c.texto}"`, telefono: c.telefono, pais: c.paisFinal, valido: true })),
      ...CASOS_RECHAZADOS.map((c) => ({ c: `${c.pais} "${c.texto}"`, telefono: formatoEstandarPosible(c.texto, c.pais), pais: c.pais, valido: false })),
    ].filter((x): x is { c: string; telefono: string; pais: CasoPais; valido: boolean } => Boolean(x.telefono));
    const respuestas = await conLimite(
      Promise.all(casos.map((x) => admin.rpc("problema_telefono", { p_telefono: x.telefono, p_pais: x.pais }))),
    );
    const conError = respuestas.find((r) => r.error);
    if (conError?.error) {
      resultados.push(error("Falta la función problema_telefono en la base de datos", SCHEMA, limpiar(conError.error.message)));
    } else {
      const distintos = casos.filter((x, i) => (respuestas[i].data === null) !== x.valido).map((x) => x.c);
      resultados.push(
        distintos.length
          ? error("La base de datos no valida el celular igual que la app", SCHEMA, distintos.join(" · "))
          : ok(`La base de datos valida el celular igual que la app (${casos.length} casos)`),
      );
    }
  } catch (e) {
    resultados.push(error("No se pudieron probar las reglas del celular en la base de datos", SCHEMA, mensaje(e)));
  }

  // 4. Lista de bloqueados, datos sin convertir y celulares sospechosos (solo cantidades)
  const { count: bloqueados, error: eB } = await admin.from("telefonos_bloqueados").select("telefono", { count: "exact" }).limit(1);
  if (eB) resultados.push(error("Falta la tabla telefonos_bloqueados", SCHEMA, limpiar(eB.message)));
  else resultados.push(ok(`Lista de números bloqueados: ${bloqueados ?? 0} número(s)`, "Se edita en /admin/reglas."));

  const [{ count: fSin, error: eF }, { count: rSin, error: eR }] = await Promise.all([
    admin.from("referentes").select("id", { count: "exact", head: true }).is("telefono_pais", null),
    admin.from("referidos").select("id", { count: "exact", head: true }).is("telefono_pais", null),
  ]);
  if (eF || eR) resultados.push(error("Faltan las columnas telefono_pais", SCHEMA, limpiar((eF ?? eR)!.message)));
  else if ((fSin ?? 0) + (rSin ?? 0) > 0)
    resultados.push(
      aviso(
        `${(fSin ?? 0) + (rSin ?? 0)} registros con un celular sin país (no se pudieron convertir al formato estándar)`,
        "Corre npm run reporte-telefonos para ver cuáles son y corrígelos a mano si hace falta.",
      ),
    );
  else resultados.push(ok("Todos los celulares guardados tienen país y formato estándar"));

  const { data: sospechosos, error: eS } = await admin.rpc("telefonos_sospechosos");
  if (eS) resultados.push(error("Falta la función telefonos_sospechosos", SCHEMA, limpiar(eS.message)));
  else {
    const n = Array.isArray(sospechosos) ? sospechosos.length : 0;
    resultados.push(
      n
        ? aviso(`${n} celular(es) aparecen en 3 o más registros (posible fraude)`, "Revísalos en /admin o con npm run reporte-telefonos.")
        : ok("Ningún celular aparece en 3 o más registros"),
    );
  }
  return grupo;
}

// ---------------------------------------------------------------------
// Reglas del CORREO de los clientes (activaciones): las de la app
// (src/lib/correo-valido.ts) y las de la base (public.problema_correo).
// ---------------------------------------------------------------------
async function revisarReglasCorreo(admin: SupabaseClient | null): Promise<Grupo> {
  const SCHEMA = "Ejecuta de nuevo todo supabase/schema.sql en Supabase → SQL Editor.";
  const resultados: Resultado[] = [];
  const grupo = { titulo: "Reglas del correo (activaciones)", resultados };

  const fallas = CASOS_CORREO.filter((c) => (problemaCorreo(limpiarCorreo(c.texto), TEMPORALES_INICIALES)?.motivo ?? null) !== c.motivo);
  resultados.push(
    fallas.length
      ? error("Las reglas del correo en la app no dan lo esperado", "Revisa src/lib/correo-valido.ts.", fallas.map((c) => `"${c.texto}"`).join(" · "))
      : ok(`Reglas del correo en la app: ${CASOS_CORREO.length} casos de prueba correctos`),
  );

  const ruta = join(process.cwd(), "supabase", "schema.sql");
  if (existsSync(ruta)) {
    const alDia = bloqueActualCorreo(readFileSync(ruta, "utf8")) === bloqueSqlCorreo();
    resultados.push(
      alDia
        ? ok("supabase/schema.sql tiene las listas de correo de la app")
        : error("supabase/schema.sql tiene las listas de correo desactualizadas", "Corre npm run generar-sql-correo y vuelve a ejecutar supabase/schema.sql."),
    );
  }

  if (!admin) {
    resultados.push(error("No se pudieron revisar las reglas del correo en la base de datos", "Primero arregla la conexión con la clave secreta."));
    return grupo;
  }

  // Los temporales dependen de la lista editable: no se comparan aquí
  try {
    const casos = CASOS_CORREO.filter((c) => c.motivo !== "temporal");
    const respuestas = await Promise.all(casos.map((c) => admin.rpc("problema_correo", { p_correo: limpiarCorreo(c.texto) })));
    const conError = respuestas.find((r) => r.error);
    if (conError?.error) {
      resultados.push(error("Falta la función problema_correo en la base de datos", SCHEMA, limpiar(conError.error.message)));
    } else {
      const distintos = casos
        .filter((c, i) => (((respuestas[i].data as { motivo?: string } | null)?.motivo ?? null) !== c.motivo))
        .map((c) => `"${c.texto}"`);
      resultados.push(
        distintos.length
          ? error("La base de datos no valida el correo igual que la app", SCHEMA, distintos.join(" · "))
          : ok(`La base de datos valida el correo igual que la app (${casos.length} casos)`),
      );
    }
  } catch (e) {
    resultados.push(error("No se pudieron probar las reglas del correo en la base de datos", SCHEMA, mensaje(e)));
  }

  const { count, error: eT } = await admin.from("dominios_correo_temporales").select("dominio", { count: "exact" }).limit(1);
  if (eT) resultados.push(error("Falta la tabla dominios_correo_temporales", SCHEMA, limpiar(eT.message)));
  else resultados.push(ok(`Lista de dominios de correos temporales: ${count ?? 0} dominio(s)`, "Se edita en /admin/reglas."));
  return grupo;
}

// ---------------------------------------------------------------------
// 5. Google Sheet
// ---------------------------------------------------------------------
async function revisarHoja(planes: PlanBD[] | null): Promise<Grupo> {
  const resultados: Resultado[] = [];
  const grupo = { titulo: "Google Sheet de afiliados", resultados };

  const correoCuenta = leer("GOOGLE_SERVICE_ACCOUNT_EMAIL");
  const llave = leer("GOOGLE_PRIVATE_KEY").replace(/\\n/g, "\n");
  const idHoja = leer("GOOGLE_SHEET_ID");
  const rango = leer("GOOGLE_SHEET_RANGE");
  if (!correoCuenta || !llave || !idHoja || !rango) {
    resultados.push(
      error("No se puede probar la hoja", "Configura GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY, GOOGLE_SHEET_ID y GOOGLE_SHEET_RANGE."),
    );
    return grupo;
  }

  const cliente = new auth.JWT({
    email: correoCuenta,
    key: llave,
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const api = sheets({ version: "v4", auth: cliente });

  // Acceso a la hoja
  let pestanas: string[] = [];
  try {
    const r = await conLimite(
      api.spreadsheets.get({ spreadsheetId: idHoja, fields: "properties.title,sheets.properties.title" }),
    );
    pestanas = (r.data.sheets ?? []).map((s) => s.properties?.title ?? "").filter(Boolean);
    resultados.push(ok(`Acceso a la hoja «${r.data.properties?.title ?? "sin título"}»`));
  } catch (e) {
    const m = mensaje(e);
    if (/permission|403/i.test(m))
      resultados.push(
        error(
          "La cuenta de servicio no tiene permiso para leer la hoja",
          `En la hoja: Compartir → agrega ${correoCuenta} como Lector.`,
          m,
        ),
      );
    else if (/not found|404/i.test(m))
      resultados.push(error("No se encontró la hoja", "Revisa GOOGLE_SHEET_ID (lo que va entre /d/ y /edit en la URL).", m));
    else if (/invalid_grant|private key|PEM|DECODER|invalid_client/i.test(m))
      resultados.push(
        error(
          "Google rechazó la cuenta de servicio",
          "Revisa GOOGLE_SERVICE_ACCOUNT_EMAIL y GOOGLE_PRIVATE_KEY (deben venir del mismo archivo JSON y la llave no debe estar borrada en Google Cloud).",
          m,
        ),
      );
    else if (/has not been used|disabled|SERVICE_DISABLED/i.test(m))
      resultados.push(error("La Google Sheets API no está habilitada", "Google Cloud → APIs y servicios → habilita Google Sheets API.", m));
    else resultados.push(error("No se pudo abrir la hoja", "Revisa las variables GOOGLE_*.", m));
    return grupo;
  }

  // Pestaña
  const pestana = rango.split("!")[0].replace(/^'|'$/g, "").trim();
  if (!pestanas.includes(pestana)) {
    resultados.push(
      error(
        `La pestaña «${pestana}» no existe`,
        "Corrige GOOGLE_SHEET_RANGE con el nombre exacto de la pestaña.",
        `Pestañas de la hoja: ${pestanas.join(", ") || "(ninguna)"}`,
      ),
    );
    return grupo;
  }
  resultados.push(ok(`La pestaña «${pestana}» existe`));

  // Columnas y filas
  let filas: unknown[][] = [];
  let titulos: unknown[] = [];
  try {
    const r = await conLimite(
      api.spreadsheets.values.get({ spreadsheetId: idHoja, range: rango, valueRenderOption: "UNFORMATTED_VALUE" }),
    );
    [titulos = [], ...filas] = (r.data.values ?? []) as unknown[][];
  } catch (e) {
    resultados.push(error("No se pudieron leer los datos de la pestaña", "Revisa GOOGLE_SHEET_RANGE.", mensaje(e)));
    return grupo;
  }

  const normalizados = titulos.map(normalizarTitulo);
  const encontrados = titulos.map((t) => `"${String(t)}"`).join(", ") || "(ninguno)";
  const indices: Record<string, number> = {};
  for (const [clave, variable] of [
    ["correo", "SHEET_COL_CORREO"],
    ["telefono", "SHEET_COL_TELEFONO"],
    ["plan", "SHEET_COL_PLAN"],
    ["estado", "SHEET_COL_ESTADO"],
  ] as const) {
    const nombre = leer(variable);
    const i = nombre ? normalizados.indexOf(normalizarTitulo(nombre)) : -1;
    indices[clave] = i;
    if (!nombre) resultados.push(error(`Columna de ${clave}: falta ${variable}`, `Configura ${variable}.`));
    else if (i < 0)
      resultados.push(
        error(
          `Columna de ${clave} («${nombre}») no encontrada`,
          `Corrige ${variable} con el título exacto de la primera fila.`,
          `Títulos en la primera fila: ${encontrados}`,
        ),
      );
    else resultados.push(ok(`Columna de ${clave} encontrada («${String(titulos[i])}»)`));
  }

  const conDatos = filas.filter((f) => f.some((c) => String(c ?? "").trim() !== ""));
  resultados.push(
    conDatos.length > 0
      ? ok(`Se leyeron ${conDatos.length} filas de afiliados`)
      : aviso("La pestaña no tiene filas de afiliados", "Revisa que los datos estén en esa pestaña, debajo de los títulos."),
  );

  // Valores de la columna de estado (no son datos personales)
  if (indices.estado >= 0) {
    const activo = (leer("SHEET_VALOR_ACTIVO") || "ACTIVE").toLowerCase();
    const conteo = new Map<string, number>();
    for (const f of conDatos) {
      const v = String(f[indices.estado] ?? "").trim() || "(vacío)";
      conteo.set(v, (conteo.get(v) ?? 0) + 1);
    }
    const lista = [...conteo.entries()].map(([v, c]) => `${v} (${c})`).join(", ");
    const activos = [...conteo.entries()].filter(([v]) => v.toLowerCase() === activo).reduce((a, [, c]) => a + c, 0);
    resultados.push(
      activos > 0
        ? ok(`${activos} afiliados con el estado activo «${activo.toUpperCase()}»`, `Valores de la columna: ${lista}`)
        : error(
            `Ningún afiliado tiene el estado activo «${activo.toUpperCase()}»`,
            "Revisa SHEET_VALOR_ACTIVO (por defecto ACTIVE): debe ser el valor exacto que significa «activo».",
            `Valores de la columna: ${lista || "(ninguno)"}`,
          ),
    );
  }

  // Columna opcional con la fecha de activación
  const colFecha = leer("SHEET_COL_FECHA_ACTIVACION");
  if (!colFecha) {
    resultados.push(
      aviso(
        "SHEET_COL_FECHA_ACTIVACION no configurada: se usa la fecha en que el cruce detecta el estado activo",
        "Es opcional. Si la hoja tiene una columna con la fecha de activación, escribe su título en esa variable.",
      ),
    );
  } else {
    const i = normalizados.indexOf(normalizarTitulo(colFecha));
    if (i < 0) {
      resultados.push(
        error(
          `Columna de fecha de activación («${colFecha}») no encontrada`,
          "Corrige SHEET_COL_FECHA_ACTIVACION con el título exacto o bórrala.",
          `Títulos en la primera fila: ${encontrados}`,
        ),
      );
    } else {
      const valores = conDatos.map((f) => f[i]).filter((v) => String(v ?? "").trim() !== "");
      const validas = valores.filter(esFechaDeHoja).length;
      resultados.push(
        validas === valores.length
          ? ok(`Columna de fecha de activación encontrada («${String(titulos[i])}»)`, `${validas} filas con fecha.`)
          : aviso(
              `${valores.length - validas} fecha(s) de activación no se entienden`,
              "Usa formato de fecha de Google Sheets, AAAA-MM-DD o DD/MM/AAAA. Esas filas usan la fecha detectada por el cruce.",
            ),
      );
    }
  }

  // Planes de la hoja que no coinciden con la tabla planes
  if (indices.plan >= 0 && planes) {
    const conocidos = new Set<string>();
    for (const p of planes) {
      for (const n of [p.nombre, p.id, ...(p.alias ?? [])]) {
        const k = normalizarPlan(n);
        if (k) conocidos.add(k);
      }
    }
    const sinCoincidencia = new Map<string, number>();
    let sinPlan = 0;
    for (const f of conDatos) {
      const texto = String(f[indices.plan] ?? "").trim();
      const k = normalizarPlan(texto);
      if (!k) sinPlan++;
      else if (!conocidos.has(k)) sinCoincidencia.set(texto, (sinCoincidencia.get(texto) ?? 0) + 1);
    }
    const extra = sinPlan ? ` ${sinPlan} fila(s) no tienen plan.` : "";
    if (sinCoincidencia.size === 0) {
      resultados.push(ok("Todos los planes de la hoja coinciden con un plan o alias", extra.trim() || undefined));
    } else {
      const lista = [...sinCoincidencia.entries()]
        .slice(0, 10)
        .map(([n, c]) => `«${n}» (${c})`)
        .join(", ");
      resultados.push(
        aviso(
          `${sinCoincidencia.size} nombre(s) de plan de la hoja no coinciden con ningún plan o alias`,
          "Agrega esos nombres en la columna alias del plan correcto (Supabase → Table Editor → planes). Mientras tanto, esos referidos quedan «por pagar» sin bono.",
          `${lista}.${extra}`,
        ),
      );
    }
  }

  return grupo;
}

// ---------------------------------------------------------------------
// 6. Correo SMTP
// ---------------------------------------------------------------------
async function revisarCorreo(): Promise<Grupo> {
  const resultados: Resultado[] = [];
  const host = leer("SMTP_HOST");
  const puerto = Number(leer("SMTP_PORT") || 587);
  const usuario = leer("SMTP_USER");
  const clave = leer("SMTP_PASSWORD");

  if (!host) {
    resultados.push(error("SMTP no configurado: no se envían correos", "Configura SMTP_HOST, SMTP_PORT, SMTP_USER y SMTP_PASSWORD."));
  } else if (!clave) {
    resultados.push(error("Falta SMTP_PASSWORD", "Escribe la contraseña de aplicación del correo en .env.local (y en Vercel)."));
  } else {
    try {
      const transporte = nodemailer.createTransport({
        host,
        port: puerto,
        secure: puerto === 465,
        auth: usuario ? { user: usuario, pass: clave } : undefined,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 10000,
      });
      await conLimite(transporte.verify(), 20000);
      transporte.close();
      resultados.push(ok(`Conexión SMTP con ${host}:${puerto} y usuario aceptados`, "No se envió ningún correo."));
    } catch (e) {
      const m = mensaje(e);
      const gmail = /gmail|google/i.test(host);
      resultados.push(
        error(
          /auth|535|534|login|credentials/i.test(m)
            ? "El servidor de correo rechazó el usuario o la contraseña"
            : `No se pudo conectar a ${host}:${puerto}`,
          gmail
            ? "Usa una contraseña de aplicación de 16 letras (requiere verificación en 2 pasos en esa cuenta) y revisa SMTP_USER. Puerto 465 o 587."
            : "Revisa SMTP_HOST, SMTP_PORT, SMTP_USER y SMTP_PASSWORD con tu proveedor de correo.",
          m,
        ),
      );
    }
  }

  const remitente = leer("SMTP_FROM") || `ATOM Referidos <${REMITENTE_ESPERADO}>`;
  const correoRemitente = (remitente.match(/<([^>]+)>/)?.[1] ?? remitente).trim().toLowerCase();
  resultados.push(
    correoRemitente === REMITENTE_ESPERADO
      ? ok(`Remitente: ${REMITENTE_ESPERADO}`)
      : aviso(`El remitente es ${correoRemitente}, no ${REMITENTE_ESPERADO}`, "Corrige SMTP_FROM o bórrala para usar el remitente por defecto."),
  );
  if (usuario && usuario.toLowerCase() !== correoRemitente) {
    resultados.push(
      aviso(
        `SMTP_USER (${usuario}) es distinto del remitente`,
        "Gmail cambia el remitente por la cuenta que inicia sesión, salvo que esté configurado como alias en «Enviar correo como». Lo más simple: usa la misma cuenta.",
      ),
    );
  }

  return { titulo: "Correo (SMTP)", resultados };
}

// ---------------------------------------------------------------------
// 7. Página de gracias
// ---------------------------------------------------------------------
/** ¿Responde el link? (sin descargar todo el contenido) */
async function responde(url: string) {
  const r = await conLimite(fetch(url, { method: "GET", redirect: "follow", headers: { Range: "bytes=0-0" } }), 10000);
  await r.body?.cancel();
  return { ok: r.ok || r.status === 206, codigo: r.status, tipo: r.headers.get("content-type") ?? "" };
}

async function revisarPaginaGracias(): Promise<Grupo> {
  const resultados: Resultado[] = [];

  const dropi = leer("LINK_DROPI_ATOM");
  if (!dropi)
    resultados.push(
      error(
        "LINK_DROPI_ATOM no configurado",
        "Agrega el link de registro en ATOM dentro de Dropi. Mientras falte, el paso 1 dice «Muy pronto te compartiremos el link».",
      ),
    );
  else if (!esUrl(dropi, true)) resultados.push(error("LINK_DROPI_ATOM no es un link https válido", "Debe empezar por https://"));
  else {
    try {
      const r = await responde(dropi);
      resultados.push(
        r.ok
          ? ok(`LINK_DROPI_ATOM configurado y abre (${new URL(dropi).hostname})`)
          : error(`LINK_DROPI_ATOM no abre (código ${r.codigo})`, "Revisa que el link sea correcto."),
      );
    } catch (e) {
      resultados.push(aviso("No se pudo abrir LINK_DROPI_ATOM para comprobarlo", "Ábrelo en el navegador para confirmar que funciona.", mensaje(e)));
    }
  }

  const videosEnv = leer("LINK_VIDEOS_ACTIVACION");
  const videos = videosEnv || VIDEOS_POR_DEFECTO;
  const origen = videosEnv ? "" : " (se está usando el valor por defecto)";
  let lista = "";
  let esYoutube = false;
  try {
    const u = new URL(videos);
    esYoutube = /(^|\.)youtube\.com$|^youtu\.be$/.test(u.hostname) && u.protocol === "https:";
    lista = u.searchParams.get("list") ?? "";
  } catch {
    /* formato inválido */
  }
  if (!esYoutube)
    resultados.push(error(`LINK_VIDEOS_ACTIVACION no es un link https de YouTube${origen}`, "Pega el link completo de la lista de YouTube."));
  else if (!lista)
    resultados.push(error(`LINK_VIDEOS_ACTIVACION no tiene el parámetro list=${origen}`, "En YouTube abre la lista → Compartir → Copiar, y pega ese link."));
  else {
    // YouTube confirma si la lista existe (oEmbed responde 200 solo si existe y es pública)
    try {
      const r = await conLimite(
        fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/playlist?list=${lista}`)}`),
        10000,
      );
      const datos = r.ok ? ((await r.json()) as { title?: string }) : null;
      resultados.push(
        datos
          ? ok(`LINK_VIDEOS_ACTIVACION: lista de YouTube encontrada${origen}`, datos.title ? `«${datos.title}»` : undefined)
          : error(
              `LINK_VIDEOS_ACTIVACION: YouTube no encuentra la lista (código ${r.status})${origen}`,
              "Revisa que la lista sea Pública o No listada y vuelve a copiar su link desde Compartir.",
            ),
      );
    } catch (e) {
      resultados.push(aviso("No se pudo comprobar la lista de YouTube", "Ábrela en el navegador para confirmar que funciona.", mensaje(e)));
    }
  }

  // Política de tratamiento de datos (el link del formulario)
  const politica = leer("POLITICA_DATOS_URL");
  if (!politica)
    resultados.push(
      aviso(
        "POLITICA_DATOS_URL no configurada: el formulario usa la página interna /politica-datos",
        "Completa el correo de contacto en src/app/(acceso)/politica-datos/page.tsx o configura el link del documento oficial.",
      ),
    );
  else if (!esUrl(politica, true))
    resultados.push(error("POLITICA_DATOS_URL no es un link https válido", "Debe empezar por https://"));
  else {
    try {
      const r = await responde(politica);
      resultados.push(
        r.ok
          ? ok(`Política de datos: el documento abre (${r.tipo.includes("pdf") ? "PDF" : r.tipo || "página"})`)
          : error(`POLITICA_DATOS_URL no abre (código ${r.codigo})`, "Revisa el link del documento."),
      );
    } catch (e) {
      resultados.push(aviso("No se pudo abrir POLITICA_DATOS_URL para comprobarla", "Ábrela en el navegador para confirmar.", mensaje(e)));
    }
  }

  // Paso 3: agenda de la capacitación (Google Calendar) y WhatsApp
  const agendaEnv = leer("LINK_AGENDA_CAPACITACION");
  const agenda = agendaEnv || AGENDA_CAPACITACION_POR_DEFECTO;
  const origenAgenda = agendaEnv ? "" : " (se está usando el valor por defecto)";
  if (!esUrl(agenda, true))
    resultados.push(
      error(
        "LINK_AGENDA_CAPACITACION no es un link https válido",
        `Pega el link de la página de citas de Google Calendar. Mientras tanto se usa ${AGENDA_CAPACITACION_POR_DEFECTO}`,
      ),
    );
  else {
    try {
      const r = await responde(agenda);
      resultados.push(
        r.ok
          ? ok(`LINK_AGENDA_CAPACITACION abre${origenAgenda}`, agenda)
          : error(`LINK_AGENDA_CAPACITACION no abre (código ${r.codigo})${origenAgenda}`, "Revisa el link de la página de citas."),
      );
    } catch (e) {
      resultados.push(aviso("No se pudo abrir LINK_AGENDA_CAPACITACION para comprobarlo", "Ábrelo en el navegador para confirmar que funciona.", mensaje(e)));
    }
  }

  const whatsappEnv = leer("WHATSAPP_CAPACITACION");
  const whatsapp = (whatsappEnv || WHATSAPP_CAPACITACION_POR_DEFECTO).replace(/[\s+]/g, "");
  if (whatsapp.includes(","))
    resultados.push(
      error(
        "WHATSAPP_CAPACITACION tiene varios números: ahora es UN solo número",
        `Déjala con un número (ej. ${WHATSAPP_CAPACITACION_POR_DEFECTO}). Mientras tanto la página usa ${WHATSAPP_CAPACITACION_POR_DEFECTO}.`,
      ),
    );
  else if (!/^57\d{10}$/.test(whatsapp))
    resultados.push(
      error(
        "WHATSAPP_CAPACITACION tiene formato incorrecto",
        `Escríbelo con indicativo, sin + ni espacios (ej. ${WHATSAPP_CAPACITACION_POR_DEFECTO}). Mientras tanto la página usa ${WHATSAPP_CAPACITACION_POR_DEFECTO}.`,
      ),
    );
  else
    resultados.push(
      ok(`WhatsApp de la capacitación: +${whatsapp}${whatsappEnv ? "" : " (se está usando el valor por defecto)"}`),
    );

  return { titulo: "Página de gracias y política de datos", resultados };
}

// ---------------------------------------------------------------------
// 8. Sitio y Supabase Auth
// ---------------------------------------------------------------------
async function revisarSitio(): Promise<Grupo> {
  const resultados: Resultado[] = [];
  const sitio = leer("NEXT_PUBLIC_SITE_URL").replace(/\/$/, "");
  const AUTH = "Supabase → Authentication → URL Configuration";

  if (!esUrl(sitio)) {
    resultados.push(error("NEXT_PUBLIC_SITE_URL no es válida", `Escribe la dirección completa: http://localhost:3000 en tu computador o ${SITIO_PRODUCCION} en producción.`));
    return { titulo: "Sitio y login", resultados };
  }
  const origen = new URL(sitio).origin;
  const local = /localhost|127\.0\.0\.1/.test(origen);
  // Producción: en Vercel (Production) o con "npm run verificar -- --produccion"
  const produccion =
    process.env.VERCEL_ENV === "production" || process.env.VERIFICAR_PRODUCCION === "1";
  const ARREGLO = `En Vercel → Settings → Environment Variables (Production): NEXT_PUBLIC_SITE_URL = ${SITIO_PRODUCCION} y haz Redeploy.`;
  if (sitio !== origen)
    resultados.push(error(`NEXT_PUBLIC_SITE_URL debe ser solo el dominio, sin ruta (${origen})`, ARREGLO));
  else if (produccion && origen !== SITIO_PRODUCCION)
    resultados.push(
      error(`En producción NEXT_PUBLIC_SITE_URL debe ser ${SITIO_PRODUCCION}`, `Hoy es ${origen}. ${ARREGLO}`),
    );
  else if (!produccion && !local && origen !== SITIO_PRODUCCION)
    resultados.push(
      aviso(
        `NEXT_PUBLIC_SITE_URL es ${origen}, distinta del dominio oficial`,
        `En tu computador usa http://localhost:3000; en producción, ${SITIO_PRODUCCION}.`,
      ),
    );
  else resultados.push(ok(`NEXT_PUBLIC_SITE_URL: ${origen}${produccion ? " (producción)" : ""}`));

  const token = leer("SUPABASE_ACCESS_TOKEN");
  const ref = leer("NEXT_PUBLIC_SUPABASE_URL").match(/^https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
  if (!token || !ref) {
    resultados.push(
      aviso(
        "No se puede comparar automáticamente con la configuración de Supabase Auth",
        `Revisa a mano en ${AUTH}: Site URL = ${origen} y en Redirect URLs debe estar ${origen}/**. (Para revisarlo automáticamente, agrega SUPABASE_ACCESS_TOKEN: ver .env.example.)`,
      ),
    );
    return { titulo: "Sitio y login", resultados };
  }

  try {
    const r = await conLimite(
      fetch(`https://api.supabase.com/v1/projects/${ref}/config/auth`, { headers: { Authorization: `Bearer ${token}` } }),
    );
    if (!r.ok) {
      resultados.push(
        error(`Supabase no aceptó SUPABASE_ACCESS_TOKEN (código ${r.status})`, "Crea un token nuevo en supabase.com → Account → Access Tokens."),
      );
    } else {
      const c = (await r.json()) as { site_url?: string; uri_allow_list?: string };
      const siteAuth = (c.site_url ?? "").replace(/\/$/, "");
      const permitidas = (c.uri_allow_list ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const cubre = permitidas.some((p) => p === `${origen}/**` || p === `${origen}/*` || p.startsWith(`${origen}/auth/confirm`));
      let originAuth = "";
      try {
        originAuth = new URL(siteAuth).origin;
      } catch {
        /* vacío */
      }

      if (originAuth === origen) resultados.push(ok("Site URL de Supabase Auth coincide con NEXT_PUBLIC_SITE_URL"));
      else if (cubre)
        resultados.push(
          aviso(
            `Site URL de Supabase Auth es ${originAuth || "(vacía)"}, distinta de ${origen}`,
            `El login funciona porque ${origen}/** está en Redirect URLs, pero los correos usan la Site URL. En producción cámbiala en ${AUTH}.`,
          ),
        );
      else
        resultados.push(
          error(
            `Site URL de Supabase Auth (${originAuth || "vacía"}) no coincide con ${origen}`,
            `En ${AUTH}: pon Site URL = ${origen} y agrega ${origen}/** en Redirect URLs.`,
          ),
        );

      resultados.push(
        cubre
          ? ok(`${origen}/** está en las Redirect URLs`)
          : error(`Falta ${origen}/** en las Redirect URLs`, `Agrégalo en ${AUTH} → Redirect URLs.`),
      );
    }
  } catch (e) {
    resultados.push(error("No se pudo consultar la configuración de Supabase Auth", "Revisa tu conexión a internet.", mensaje(e)));
  }
  return { titulo: "Sitio y login", resultados };
}

// ---------------------------------------------------------------------
// 9. Anti-robots (Cloudflare Turnstile)
// ---------------------------------------------------------------------
async function revisarTurnstile(): Promise<Grupo> {
  const resultados: Resultado[] = [];
  const sitio = leer("NEXT_PUBLIC_TURNSTILE_SITE_KEY");
  const secreta = leer("TURNSTILE_SECRET_KEY");
  const COMO = "Crea un widget gratis en Cloudflare → Turnstile y copia la Site key y la Secret key (ver .env.example).";

  if (!sitio && !secreta) {
    resultados.push(
      aviso(
        "Turnstile no configurado: los formularios funcionan sin verificación anti-robots",
        `${COMO} Mientras tanto protegen los límites por hora y el campo trampa.`,
      ),
    );
  } else if (!sitio || !secreta) {
    resultados.push(
      error(
        `Falta ${!sitio ? "NEXT_PUBLIC_TURNSTILE_SITE_KEY" : "TURNSTILE_SECRET_KEY"}`,
        `Turnstile necesita las dos claves; con una sola queda apagado. ${COMO}`,
      ),
    );
  } else {
    try {
      // Con un token inventado, Cloudflare dice si la clave secreta es válida
      const r = await conLimite(
        fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST",
          body: new URLSearchParams({ secret: secreta, response: "prueba-de-configuracion" }),
        }),
        10000,
      );
      const datos = (await r.json()) as { "error-codes"?: string[] };
      const codigos = datos["error-codes"] ?? [];
      resultados.push(
        codigos.includes("invalid-input-secret")
          ? error("Cloudflare rechazó TURNSTILE_SECRET_KEY", "Copia de nuevo la Secret key del widget en Cloudflare → Turnstile.")
          : ok("Turnstile configurado: Cloudflare aceptó la clave secreta", "Protege el formulario del referido y el registro de referentes."),
      );
    } catch (e) {
      resultados.push(aviso("No se pudo comprobar Turnstile con Cloudflare", "Revisa tu conexión a internet.", mensaje(e)));
    }
  }
  return { titulo: "Anti-robots (Cloudflare Turnstile)", resultados };
}

// ---------------------------------------------------------------------
// 10. Cruce diario
// ---------------------------------------------------------------------
function revisarCron(): Grupo {
  const resultados: Resultado[] = [];
  const secreto = leer("CRON_SECRET");
  resultados.push(
    !secreto
      ? error("CRON_SECRET falta", `Genérala (ver .env.example) y agrégala en .env.local y en Vercel. ${DONDE_VERCEL}`)
      : secreto.length < 32
        ? aviso("CRON_SECRET es corta", "Usa al menos 32 caracteres al azar.")
        : ok("CRON_SECRET presente"),
  );

  const crons = (configVercel as { crons?: { path: string; schedule: string }[] }).crons ?? [];
  const cruce = crons.find((c) => c.path === "/api/cruce");
  resultados.push(
    cruce
      ? ok(
          "Cruce diario configurado en vercel.json",
          cruce.schedule === "0 11 * * *" ? "Todos los días a las 6:00 a. m. hora Colombia." : `Horario (UTC): ${cruce.schedule}`,
        )
      : error("vercel.json no tiene el cruce diario", 'Agrega en vercel.json: "crons": [{ "path": "/api/cruce", "schedule": "0 11 * * *" }]'),
  );
  return { titulo: "Cruce diario (Vercel Cron)", resultados };
}

// ---------------------------------------------------------------------
// 11. Correo diario de pagos pendientes (super_admin)
// ---------------------------------------------------------------------
async function revisarResumenAdmin(admin: SupabaseClient | null): Promise<Grupo> {
  const resultados: Resultado[] = [];
  const crons = (configVercel as { crons?: { path: string; schedule: string }[] }).crons ?? [];
  const resumen = crons.find((c) => c.path === "/api/resumen-admin");
  resultados.push(
    resumen
      ? ok(
          "Correo diario de pagos configurado en vercel.json",
          resumen.schedule === "0 14 * * *" ? "Todos los días a las 9:00 a. m. hora Colombia." : `Horario (UTC): ${resumen.schedule}`,
        )
      : error(
          "vercel.json no tiene el correo diario de pagos",
          'Agrega en "crons": { "path": "/api/resumen-admin", "schedule": "0 14 * * *" }',
        ),
  );

  if (!leer("SMTP_HOST")) {
    resultados.push(aviso("Sin SMTP configurado: el correo diario de pagos no se puede enviar", "Configura SMTP_* (ver Correo)."));
  }

  if (admin) {
    try {
      const { data, error: e } = await conLimite(admin.rpc("destinatarios_resumen_admin"));
      if (e)
        resultados.push(
          error(
            "No se pudo revisar quién recibe el correo diario",
            "Ejecuta de nuevo todo supabase/schema.sql en Supabase → SQL Editor.",
            limpiar(e.message),
          ),
        );
      else {
        const n = ((data ?? []) as unknown[]).length;
        resultados.push(
          n > 0
            ? ok(`${n} super_admin${n === 1 ? "" : "s"} recibe${n === 1 ? "" : "n"} el correo diario de pagos`, "Cada uno lo activa o desactiva en /admin.")
            : aviso("Ningún super_admin tiene activado el correo diario de pagos", "Actívalo en /admin (tarjeta «Correo diario de pagos pendientes»)."),
        );
      }
    } catch (e) {
      resultados.push(aviso("No se pudo revisar quién recibe el correo diario", "Revisa tu conexión a internet.", mensaje(e)));
    }
  }

  if (leer("RESUMEN_ADMIN_MODO_PRUEBA").toLowerCase() === "true") {
    resultados.push(
      aviso(
        "Modo prueba del correo diario activo (RESUMEN_ADMIN_MODO_PRUEBA=true)",
        "Muestra en /admin el botón «Enviarme una prueba ahora». Quítalo cuando termines de probar.",
      ),
    );
  }
  return { titulo: "Correo diario de pagos (super_admin)", resultados };
}

// ---------------------------------------------------------------------
export async function verificarConfiguracion(): Promise<Grupo[]> {
  const variables = revisarVariables();
  const { grupo: supabase, admin } = await revisarSupabase();
  const [{ grupos: bd, planes }, celular, reglasCorreo, correo, sitio, gracias, turnstile] = await Promise.all([
    revisarBaseDeDatos(admin),
    revisarCelular(admin),
    revisarReglasCorreo(admin),
    revisarCorreo(),
    revisarSitio(),
    revisarPaginaGracias(),
    revisarTurnstile(),
  ]);
  const hoja: Grupo = HOJA_ACTIVA
    ? await revisarHoja(planes)
    : {
        titulo: "Google Sheet de afiliados",
        resultados: [ok("Desactivada: la fuente de activaciones es /admin/activaciones (no se piden sus variables)")],
      };
  const resumenAdmin = await revisarResumenAdmin(admin);
  return [variables, supabase, ...bd, celular, reglasCorreo, hoja, correo, gracias, turnstile, sitio, revisarCron(), resumenAdmin];
}

export function contar(grupos: Grupo[]) {
  const todos = grupos.flatMap((g) => g.resultados);
  return {
    ok: todos.filter((r) => r.estado === "ok").length,
    errores: todos.filter((r) => r.estado === "error").length,
    avisos: todos.filter((r) => r.estado === "aviso").length,
  };
}
