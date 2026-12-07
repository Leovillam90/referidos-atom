/**
 * Gestión comercial como EMBUDO: etapas, estados no efectivos, semáforo de
 * plazos, siguiente paso por etapa y qué movimientos permite el arrastre.
 * Sin imports de servidor: lo usan las páginas, los formularios y las
 * pruebas. Las reglas las hace cumplir supabase/schema.sql (sección
 * GESTIÓN COMERCIAL: comercial_cambiar_etapa, comercial_pasar_no_efectivo,
 * comercial_reactivar…); esto solo decide qué se muestra y qué se ofrece.
 */
import { cuando } from "./fechas";

/** Etapas del embudo, en orden. */
export type EtapaEmbudo =
  | "nuevo"
  | "contactado"
  | "agendado"
  | "presentacion_hecha"
  | "en_activacion"
  | "activado"
  | "capacitacion_agendada"
  | "capacitado";

/** Estados no efectivos (se llega desde una etapa ANTES de «Activado»). */
export type EstadoNoEfectivo =
  | "no_contesta"
  | "no_interesado"
  | "no_asistio"
  | "no_se_activo"
  | "datos_invalidos"
  | "no_contactar";

export type Etapa = EtapaEmbudo | EstadoNoEfectivo | "no_requiere_capacitacion" | "ya_cliente";

/** Etapas que pone el módulo de activaciones (comercial_etapa_automatica en la base). */
export type EtapaAutomatica = "activado" | "ya_cliente";

/**
 *   proceso     → Nuevo … En activación (se gestiona y puede pasar a no efectivo)
 *   activado    → Activado y Capacitación agendada (solo la capacitación)
 *   final       → Capacitado y No requiere capacitación (solo consulta)
 *   no_efectivo → los estados no efectivos (se pueden reactivar)
 *   ya_cliente  → fuera del embudo
 */
export type GrupoEtapa = "proceso" | "activado" | "final" | "no_efectivo" | "ya_cliente";

type InfoEtapa = { id: Etapa; titulo: string; corto: string; detalle: string; grupo: GrupoEtapa };

export const ETAPAS: InfoEtapa[] = [
  { id: "nuevo", titulo: "Nuevo", corto: "Nuevo", detalle: "Hay que escribirle por WhatsApp", grupo: "proceso" },
  { id: "contactado", titulo: "Contactado", corto: "Contactado", detalle: "Ya respondió: hay que agendar la presentación", grupo: "proceso" },
  { id: "agendado", titulo: "Agendado", corto: "Agendado", detalle: "Tiene cita de presentación", grupo: "proceso" },
  { id: "presentacion_hecha", titulo: "Presentación hecha", corto: "Presentación", detalle: "Ya conoce ATOM y sus planes", grupo: "proceso" },
  { id: "en_activacion", titulo: "En activación", corto: "En activación", detalle: "Se está registrando y pagando", grupo: "proceso" },
  { id: "activado", titulo: "Activado", corto: "Activado", detalle: "La activación la confirma el super admin en Activaciones", grupo: "activado" },
  { id: "capacitacion_agendada", titulo: "Capacitación agendada", corto: "Capacitación", detalle: "Tiene cita de capacitación", grupo: "activado" },
  { id: "capacitado", titulo: "Capacitado", corto: "Capacitado", detalle: "Activado y capacitado: terminó la gestión", grupo: "final" },
  { id: "no_requiere_capacitacion", titulo: "No requiere capacitación", corto: "Sin capacitación", detalle: "Activado, no quiso capacitación: cierre exitoso", grupo: "final" },
  { id: "no_contesta", titulo: "No contesta", corto: "No contesta", detalle: "No respondió los WhatsApp en varios días", grupo: "no_efectivo" },
  { id: "no_interesado", titulo: "No interesado", corto: "No interesado", detalle: "Respondió que no le interesa", grupo: "no_efectivo" },
  { id: "no_asistio", titulo: "No asistió a la cita", corto: "No asistió", detalle: "Agendó, no se presentó y no reagendó", grupo: "no_efectivo" },
  { id: "no_se_activo", titulo: "No se activó", corto: "No se activó", detalle: "Estuvo en activación y no pagó", grupo: "no_efectivo" },
  { id: "datos_invalidos", titulo: "Datos inválidos", corto: "Datos inválidos", detalle: "El celular o el correo están errados", grupo: "no_efectivo" },
  { id: "no_contactar", titulo: "No contactar", corto: "No contactar", detalle: "Pidió no ser contactado: WhatsApp y citas bloqueados", grupo: "no_efectivo" },
  { id: "ya_cliente", titulo: "Ya cliente", corto: "Ya cliente", detalle: "Ya era cliente de ATOM (automático): no se le escribe", grupo: "ya_cliente" },
];

/** Columnas del embudo (en orden). */
export const COLUMNAS_EMBUDO: EtapaEmbudo[] = [
  "nuevo", "contactado", "agendado", "presentacion_hecha", "en_activacion", "activado", "capacitacion_agendada", "capacitado",
];

/** Columnas de arriba del tablero: el embudo y, junto a «Capacitado», el otro cierre exitoso. */
export const COLUMNAS_TABLERO: Etapa[] = [...COLUMNAS_EMBUDO, "no_requiere_capacitacion"];

/** Fila 1 del tablero: hasta «En activación». */
export const FILA_PROCESO: Etapa[] = ["nuevo", "contactado", "agendado", "presentacion_hecha", "en_activacion"];

/** Fila 2: desde «Activado»; «No requiere capacitación» es el otro cierre exitoso (sin número). */
export const FILA_ACTIVADO: Etapa[] = ["activado", "capacitacion_agendada", "capacitado", "no_requiere_capacitacion"];

/** Número de cada etapa del embudo (1 Nuevo … 8 Capacitado); null = sin número. */
export function numeroEtapa(e: Etapa): number | null {
  const i = COLUMNAS_EMBUDO.indexOf(e as EtapaEmbudo);
  return i < 0 ? null : i + 1;
}

/** Columnas de abajo: solo los no efectivos. */
export const COLUMNAS_FUERA: Etapa[] = [
  "no_contesta", "no_interesado", "no_asistio", "no_se_activo", "datos_invalidos", "no_contactar",
];

export const NO_EFECTIVOS: EstadoNoEfectivo[] = [
  "no_contesta", "no_interesado", "no_asistio", "no_se_activo", "datos_invalidos", "no_contactar",
];

const INFO = new Map(ETAPAS.map((e) => [e.id as string, e]));

export function esEtapa(v: unknown): v is Etapa {
  return typeof v === "string" && INFO.has(v);
}

export function grupoEtapa(e: string | null | undefined): GrupoEtapa | null {
  return INFO.get(e ?? "")?.grupo ?? null;
}

export function esNoEfectivo(e: string | null | undefined): e is EstadoNoEfectivo {
  return grupoEtapa(e) === "no_efectivo";
}

/** Título de una etapa (también las de la versión anterior que quedan en el historial). */
export function tituloEtapa(e: string | null | undefined) {
  if (e === "perdido") return "Perdido (versión anterior)";
  return INFO.get(e ?? "")?.titulo ?? "—";
}

export function tituloCorto(e: string | null | undefined) {
  return INFO.get(e ?? "")?.corto ?? tituloEtapa(e);
}

export function detalleEtapa(e: string | null | undefined) {
  return INFO.get(e ?? "")?.detalle ?? "";
}

/** ¿Se le puede escribir por WhatsApp? (en el embudo, antes del cierre) */
export function sePuedeEscribir(e: Etapa) {
  const g = grupoEtapa(e);
  return g === "proceso" || g === "activado";
}

/** ¿La ficha es solo de consulta? (cierres y «ya cliente») */
export function soloConsulta(e: Etapa) {
  const g = grupoEtapa(e);
  return g === "final" || g === "ya_cliente";
}

// ---------------------------------------------------------------------
// Datos de cada estado no efectivo
// ---------------------------------------------------------------------
/** motivo = lista de «No interesado»; nota = obligatoria; opcional = nota opcional. */
export type DatoNoEfectivo = "motivo" | "nota" | "opcional";

export const DATO_NO_EFECTIVO: Record<EstadoNoEfectivo, { dato: DatoNoEfectivo; etiqueta: string; ayuda: string }> = {
  no_contesta: { dato: "opcional", etiqueta: "Nota (opcional)", ayuda: "Ej. Le escribí 3 días y no respondió." },
  no_interesado: { dato: "motivo", etiqueta: "¿Por qué no le interesa?", ayuda: "" },
  no_asistio: { dato: "nota", etiqueta: "¿Qué pasó? (obligatorio)", ayuda: "Ej. No se conectó y no respondió para reagendar." },
  no_se_activo: { dato: "nota", etiqueta: "¿Por qué no se activó? (obligatorio)", ayuda: "Ej. No consiguió el dinero este mes." },
  datos_invalidos: { dato: "nota", etiqueta: "¿Qué dato está errado? (obligatorio)", ayuda: "Ej. El número no tiene WhatsApp." },
  no_contactar: { dato: "opcional", etiqueta: "Nota (opcional)", ayuda: "Ej. Pidió por WhatsApp que no le escribamos más." },
};

export type MotivoNoInteresado = "precio" | "otra_herramienta" | "no_vende_dropi" | "otro";

export const MOTIVOS_NO_INTERESADO: { id: MotivoNoInteresado; titulo: string }[] = [
  { id: "precio", titulo: "Precio" },
  { id: "otra_herramienta", titulo: "Ya tiene otra herramienta" },
  { id: "no_vende_dropi", titulo: "No vende en Dropi" },
  { id: "otro", titulo: "Otro" },
];

export function tituloMotivo(m: string | null | undefined) {
  return MOTIVOS_NO_INTERESADO.find((x) => x.id === m)?.titulo ?? "—";
}

/** ¿Desde esta etapa se puede pasar a este no efectivo? (lo vuelve a validar la base) */
export function noEfectivoPermitido(desde: Etapa, estado: EstadoNoEfectivo): string | null {
  if (grupoEtapa(desde) === "no_efectivo") return "Ya está en un estado no efectivo";
  if (grupoEtapa(desde) !== "proceso") return "Solo se pasa a no efectivo antes de «Activado»";
  if (estado === "no_se_activo" && desde !== "en_activacion") return "«No se activó» aplica cuando está «En activación»";
  if (estado === "no_asistio" && desde !== "agendado" && desde !== "contactado")
    return "«No asistió a la cita» aplica cuando tuvo una cita de presentación";
  return null;
}

/** A qué etapa vuelve al reactivarlo («Agendado» vuelve a «Contactado»: su cita se cerró). */
export function destinoReactivar(etapaPrevia: Etapa | null | undefined): Etapa {
  const e = etapaPrevia ?? "nuevo";
  return e === "agendado" ? "contactado" : e;
}

/** ¿Quién puede reactivarlo? null = nadie. */
export function puedeReactivar(e: Etapa, esAdmin: boolean): boolean {
  if (!esNoEfectivo(e)) return false;
  return e !== "no_contactar" || esAdmin;
}

// ---------------------------------------------------------------------
// Semáforo del plazo (lo calcula la base: plazo_vence_en)
// ---------------------------------------------------------------------
export type Semaforo = "verde" | "amarillo" | "rojo";

/** verde = a tiempo · amarillo = vence en menos de 24 h · rojo = vencido · null = sin plazo */
export function semaforo(venceEn: string | null | undefined, ahora = Date.now()): Semaforo | null {
  if (!venceEn) return null;
  const falta = new Date(venceEn).getTime() - ahora;
  if (falta < 0) return "rojo";
  if (falta < 24 * 3_600_000) return "amarillo";
  return "verde";
}

/** "3 días", "5 h", "40 min" (corta: "3 d") */
export function duracion(ms: number, corta = false) {
  const min = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)}${corta ? " d" : " días"}`;
}

/** "tienes 2 días", "tienes 5 h" o "venció hace 3 h" (null = sin plazo). */
export function textoPlazo(venceEn: string | null | undefined, ahora = Date.now()) {
  if (!venceEn) return null;
  const falta = new Date(venceEn).getTime() - ahora;
  return falta >= 0 ? `tienes ${duracion(falta)}` : `venció hace ${duracion(falta)}`;
}

// ---------------------------------------------------------------------
// SIGUIENTE PASO: una frase + UN botón principal por etapa
// ---------------------------------------------------------------------
export type DatosPaso = {
  etapa: Etapa;
  plazo_vence_en: string | null;
  /** Próxima cita agendada (presentación o capacitación) */
  cita_inicio: string | null;
  pago_informado_en?: string | null;
  etapa_previa?: Etapa | null;
};

export type SiguientePaso =
  | { tipo: "whatsapp"; frase: string; boton: string }
  | { tipo: "agendar"; cita: "presentacion" | "capacitacion"; frase: string; boton: string }
  | { tipo: "marcar"; etapa: "presentacion_hecha" | "capacitado"; frase: string; boton: string; habilitada: boolean; ayuda: string | null }
  | { tipo: "avanzar"; etapa: "en_activacion"; frase: string; boton: string }
  | { tipo: "esperando"; frase: string; pagoInformado: boolean }
  | { tipo: "capacitacion"; frase: string; boton: string }
  | { tipo: "reactivar"; frase: string; puede: boolean; destino: Etapa }
  | { tipo: "resumen"; frase: string };

const conPlazo = (frase: string, venceEn: string | null, ahora: number) => {
  const p = textoPlazo(venceEn, ahora);
  return p ? `${frase} (${p})` : frase;
};

export function siguientePaso(f: DatosPaso, esAdmin: boolean, ahora = Date.now()): SiguientePaso {
  const citaPasada = Boolean(f.cita_inicio) && new Date(f.cita_inicio!).getTime() <= ahora;
  switch (f.etapa) {
    case "nuevo":
      return { tipo: "whatsapp", frase: conPlazo("Escríbele por WhatsApp", f.plazo_vence_en, ahora), boton: "WhatsApp" };
    case "contactado":
      return { tipo: "agendar", cita: "presentacion", frase: conPlazo("Agenda la presentación", f.plazo_vence_en, ahora), boton: "Agendar cita" };
    case "agendado":
      return {
        tipo: "marcar",
        etapa: "presentacion_hecha",
        frase: f.cita_inicio ? `Presentación ${cuando(f.cita_inicio, ahora)}` : "Presentación agendada",
        boton: "Marcar presentación hecha",
        habilitada: citaPasada,
        ayuda: citaPasada ? null : "Se habilita después de la hora de la cita",
      };
    case "presentacion_hecha":
      return { tipo: "avanzar", etapa: "en_activacion", frase: "Acompáñalo a registrarse y pagar", boton: "Pasar a En activación" };
    case "en_activacion":
      return {
        tipo: "esperando",
        frase: esAdmin ? "Registra su activación cuando confirmes el pago" : "Esperando confirmación del super admin",
        pagoInformado: Boolean(f.pago_informado_en),
      };
    case "activado":
      return { tipo: "capacitacion", frase: "¿Quiere capacitación?", boton: "Agendar capacitación" };
    case "capacitacion_agendada":
      return {
        tipo: "marcar",
        etapa: "capacitado",
        frase: f.cita_inicio ? `Capacitación ${cuando(f.cita_inicio, ahora)}` : "Capacitación agendada",
        boton: "Marcar capacitación realizada",
        habilitada: citaPasada,
        ayuda: citaPasada ? null : "Se habilita después de la hora de la cita",
      };
    case "capacitado":
      return { tipo: "resumen", frase: "Activado y capacitado: terminó la gestión" };
    case "no_requiere_capacitacion":
      return { tipo: "resumen", frase: "Activado sin capacitación: terminó la gestión" };
    case "ya_cliente":
      return { tipo: "resumen", frase: "Ya era cliente de ATOM: no se le escribe" };
    default: {
      const destino = destinoReactivar(f.etapa_previa);
      const puede = puedeReactivar(f.etapa, esAdmin);
      return {
        tipo: "reactivar",
        frase: puede
          ? `${tituloEtapa(f.etapa)}. Si lo reactivas, vuelve a «${tituloEtapa(destino)}»`
          : `${tituloEtapa(f.etapa)}. Solo el super admin lo reactiva`,
        puede,
        destino,
      };
    }
  }
}

// ---------------------------------------------------------------------
// Arrastrar y soltar: qué pasa al soltar una tarjeta en otra columna
// (la base vuelve a validar todo; esto evita viajes inútiles y explica)
// ---------------------------------------------------------------------
export type Movimiento =
  | { tipo: "directo"; etapa: "contactado" | "presentacion_hecha" | "en_activacion" | "capacitado" }
  | { tipo: "cita"; cita: "presentacion" | "capacitacion" }
  | { tipo: "no_efectivo"; estado: EstadoNoEfectivo }
  | { tipo: "sin_capacitacion" }
  | { tipo: "reactivar"; destino: Etapa }
  | { tipo: "bloqueado"; mensaje: string };

const SIGUIENTE: Partial<Record<Etapa, Etapa>> = {
  nuevo: "contactado",
  contactado: "agendado",
  agendado: "presentacion_hecha",
  presentacion_hecha: "en_activacion",
  activado: "capacitacion_agendada",
  capacitacion_agendada: "capacitado",
};

export const MENSAJE_ACTIVADO = "La activación la confirma el super admin en Activaciones";

export function movimiento(
  f: { etapa: Etapa; etapa_previa?: Etapa | null },
  hacia: Etapa,
  esAdmin: boolean,
): Movimiento | null {
  const desde = f.etapa;
  if (desde === hacia) return null;
  if (hacia === "activado") return { tipo: "bloqueado", mensaje: MENSAJE_ACTIVADO };
  if (hacia === "ya_cliente") return { tipo: "bloqueado", mensaje: "«Ya cliente» lo marca el módulo de Activaciones" };
  const g = grupoEtapa(desde);
  if (g === "final" || g === "ya_cliente") return { tipo: "bloqueado", mensaje: "Esta ficha ya está cerrada (solo consulta)" };

  if (g === "no_efectivo") {
    if (esNoEfectivo(hacia) || hacia === "no_requiere_capacitacion")
      return { tipo: "bloqueado", mensaje: "Primero reactívalo (vuelve a su etapa anterior)" };
    const destino = destinoReactivar(f.etapa_previa);
    if (hacia !== destino)
      return { tipo: "bloqueado", mensaje: `Al reactivarlo vuelve a «${tituloEtapa(destino)}»: suéltalo en esa columna` };
    if (!puedeReactivar(desde, esAdmin)) return { tipo: "bloqueado", mensaje: "Solo el super admin reactiva a un «No contactar»" };
    return { tipo: "reactivar", destino };
  }

  if (g === "proceso") {
    if (esNoEfectivo(hacia)) {
      const problema = noEfectivoPermitido(desde, hacia);
      return problema ? { tipo: "bloqueado", mensaje: problema } : { tipo: "no_efectivo", estado: hacia };
    }
    if (hacia === "no_requiere_capacitacion") return { tipo: "bloqueado", mensaje: "Solo después de «Activado»" };
    if (SIGUIENTE[desde] !== hacia)
      return { tipo: "bloqueado", mensaje: "No se pueden saltar etapas ni retroceder: muévelo a la columna siguiente" };
    if (hacia === "agendado") return { tipo: "cita", cita: "presentacion" };
    return { tipo: "directo", etapa: hacia as "contactado" | "presentacion_hecha" | "en_activacion" };
  }

  // Activado o Capacitación agendada: solo la capacitación
  if (esNoEfectivo(hacia)) return { tipo: "bloqueado", mensaje: "Después de «Activado» ya no pasa a no efectivo" };
  if (desde === "activado" && hacia === "no_requiere_capacitacion") return { tipo: "sin_capacitacion" };
  if (desde === "activado" && hacia === "capacitacion_agendada") return { tipo: "cita", cita: "capacitacion" };
  if (desde === "capacitacion_agendada" && hacia === "capacitado") return { tipo: "directo", etapa: "capacitado" };
  return { tipo: "bloqueado", mensaje: "Después de «Activado» solo se gestiona la capacitación (no se retrocede)" };
}

// ---------------------------------------------------------------------
// Notas, resultados de WhatsApp y citas
// ---------------------------------------------------------------------
/** Tipos de nota. Solo se registran «whatsapp» y «nota»; los demás son de la versión anterior. */
export type TipoNota = "whatsapp" | "nota" | "llamada" | "reunion" | "correo";
export const TIPOS_NOTA: { id: TipoNota; titulo: string }[] = [
  { id: "whatsapp", titulo: "WhatsApp" },
  { id: "nota", titulo: "Nota" },
  { id: "llamada", titulo: "Llamada (versión anterior)" },
  { id: "reunion", titulo: "Reunión" },
  { id: "correo", titulo: "Correo" },
];

/** «¿Qué pasó?» después de escribir por WhatsApp (un toque). */
export type ResultadoWhatsApp = "respondio" | "no_respondio" | "interesado" | "no_interesado";
export const RESULTADOS_WHATSAPP: { id: ResultadoWhatsApp; titulo: string }[] = [
  { id: "respondio", titulo: "Respondió" },
  { id: "no_respondio", titulo: "No respondió" },
  { id: "interesado", titulo: "Interesado" },
  { id: "no_interesado", titulo: "No interesado" },
];

export type ResultadoNota = ResultadoWhatsApp | "otro" | "contesto" | "no_contesto" | "mensaje_enviado" | "objecion";
export const RESULTADOS_NOTA: { id: ResultadoNota; titulo: string }[] = [
  ...RESULTADOS_WHATSAPP,
  { id: "otro", titulo: "Nota" },
  { id: "contesto", titulo: "Contestó" },
  { id: "no_contesto", titulo: "No contestó" },
  { id: "mensaje_enviado", titulo: "Mensaje enviado" },
  { id: "objecion", titulo: "Tiene una objeción" },
];

export type TipoCita = "presentacion" | "capacitacion";
export const TIPOS_CITA: { id: TipoCita; titulo: string }[] = [
  { id: "presentacion", titulo: "Presentación" },
  { id: "capacitacion", titulo: "Capacitación" },
];

export type EstadoCita = "agendada" | "realizada" | "cancelada" | "no_asistio";
export const ESTADOS_CITA: { id: EstadoCita; titulo: string }[] = [
  { id: "agendada", titulo: "Agendada" },
  { id: "realizada", titulo: "Realizada" },
  { id: "cancelada", titulo: "Cancelada" },
  { id: "no_asistio", titulo: "No asistió" },
];

export const titulo = <T extends string>(lista: { id: T; titulo: string }[], id: string | null | undefined) =>
  lista.find((x) => x.id === id)?.titulo ?? "—";
