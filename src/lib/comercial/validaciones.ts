/**
 * Formularios de la gestión comercial (zod). La base de datos vuelve a
 * validar todo en sus funciones; esto da mensajes claros por campo.
 */
import { z } from "zod";
import { MOTIVOS_NO_INTERESADO, NO_EFECTIVOS, RESULTADOS_WHATSAPP } from "./etapas";
import { CLAVES_PLANTILLA } from "./plantillas";
import { localColombiaAIso } from "./fechas";

const ids = <T extends string>(l: { id: T }[]) => l.map((x) => x.id) as [T, ...T[]];

const textoOpcional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, { error: `Máximo ${max} caracteres` })
    .transform((v) => v || null);

/** Campo datetime-local en hora de Colombia → ISO (vacío = null). */
const fechaHora = z
  .string()
  .trim()
  .transform((v, ctx) => {
    if (!v) return null;
    const iso = localColombiaAIso(v);
    if (!iso) {
      ctx.addIssue({ code: "custom", message: "Fecha y hora no válidas" });
      return z.NEVER;
    }
    return iso;
  });

const usuarioOpcional = z
  .string()
  .trim()
  .transform((v) => v || null)
  .pipe(z.uuid({ error: "Responsable no válido" }).nullable());

/** Cambio de etapa del embudo (los botones del siguiente paso y el arrastre). */
export const esquemaEtapa = z.object({
  id: z.uuid(),
  etapa: z.enum(["contactado", "presentacion_hecha", "en_activacion", "capacitado", "no_requiere_capacitacion"], {
    error: "Etapa no válida",
  }),
  nota: textoOpcional(500),
});

/** Pasar a un estado no efectivo, con sus datos obligatorios. */
export const esquemaNoEfectivo = z
  .object({
    id: z.uuid(),
    estado: z.enum(NO_EFECTIVOS as [string, ...string[]], { error: "Elige el estado" }),
    motivo: z
      .string()
      .trim()
      .transform((v) => v || null)
      .pipe(z.enum(ids(MOTIVOS_NO_INTERESADO)).nullable()),
    nota: textoOpcional(500),
  })
  .superRefine((d, ctx) => {
    if (d.estado === "no_interesado") {
      if (!d.motivo) ctx.addIssue({ code: "custom", path: ["motivo"], message: "Elige el motivo" });
      if (d.motivo === "otro" && (d.nota ?? "").length < 3)
        ctx.addIssue({ code: "custom", path: ["nota"], message: "Escribe cuál es el otro motivo" });
    }
    if (["no_asistio", "no_se_activo", "datos_invalidos"].includes(d.estado) && (d.nota ?? "").length < 3)
      ctx.addIssue({ code: "custom", path: ["nota"], message: "Este dato es obligatorio" });
  });

/** «Reactivar» (nota obligatoria). */
export const esquemaReactivar = z.object({
  id: z.uuid(),
  nota: z
    .string({ error: "Escribe la nota" })
    .trim()
    .min(5, { error: "Escribe la nota (mínimo 5 caracteres)" })
    .max(500, { error: "Máximo 500 caracteres" }),
});

/** Nota interna (menú ⋯): solo texto. */
export const esquemaNota = z.object({
  id: z.uuid(),
  texto: z
    .string({ error: "Escribe la nota" })
    .trim()
    .min(1, { error: "Escribe la nota" })
    .max(2000, { error: "Máximo 2000 caracteres" }),
});

/** «¿Qué pasó?» después de escribir por WhatsApp. */
export const esquemaWhatsApp = z.object({
  id: z.uuid(),
  resultado: z.enum(ids(RESULTADOS_WHATSAPP), { error: "Elige qué pasó" }),
  texto: textoOpcional(2000),
});

/** Cambiar el responsable (solo super_admin): vacío = sin asignar; motivo obligatorio. */
export const esquemaResponsable = z.object({
  id: z.uuid(),
  responsable: usuarioOpcional,
  motivo: z
    .string({ error: "Escribe el motivo" })
    .trim()
    .min(5, { error: "Escribe el motivo (mínimo 5 caracteres)" })
    .max(500, { error: "Máximo 500 caracteres" }),
});

/** Agendar una cita (presentación o capacitación): fecha y hora (Colombia) y enlace. */
export const esquemaCita = z.object({
  id: z.uuid(),
  tipo: z.enum(["presentacion", "capacitacion"], { error: "Tipo de cita no válido" }),
  inicio: fechaHora.pipe(z.string({ error: "Indica la fecha y hora" })),
  enlace: z
    .string()
    .trim()
    .max(500, { error: "Máximo 500 caracteres" })
    .transform((v) => v || null)
    .pipe(z.string().regex(/^https:\/\/\S+$/, { error: "El enlace debe empezar por https://" }).nullable()),
});

/** La cita no se hizo (cancelada o no asistió): vuelve a la etapa anterior para agendar otra. */
export const esquemaCambioCita = z.object({
  cita: z.uuid(),
  estado: z.enum(["cancelada", "no_asistio"], { error: "Estado no válido" }),
  nota: textoOpcional(500),
});

/** «Informar pago para activación» (nota opcional). */
export const esquemaInformarPago = z.object({
  id: z.uuid(),
  nota: textoOpcional(500),
});

/** El super_admin descarta un pago informado (motivo obligatorio). */
export const esquemaDescartarPago = z.object({
  pago: z.uuid(),
  motivo: z
    .string({ error: "Escribe el motivo" })
    .trim()
    .min(5, { error: "Escribe el motivo (mínimo 5 caracteres)" })
    .max(500, { error: "Máximo 500 caracteres" }),
});

export const esquemaPlantilla = z.object({
  clave: z.enum(CLAVES_PLANTILLA as [string, ...string[]]),
  texto: z
    .string()
    .trim()
    .min(5, { error: "Mínimo 5 caracteres" })
    .max(1000, { error: "Máximo 1000 caracteres" }),
});

/** Ajustes de la gestión comercial (/admin/reglas). */
export const esquemaReglasComercial = z.object({
  por_defecto: z
    .string()
    .trim()
    .toLowerCase()
    .max(254, { error: "Máximo 254 caracteres" })
    .transform((v) => v || null)
    .pipe(z.email({ error: "Escribe un correo válido" }).nullable()),
  horas_contactar: z.coerce.number({ error: "Escribe un número" }).int().min(1, { error: "Mínimo 1" }).max(720, { error: "Máximo 720" }),
  dias_agendar: z.coerce.number({ error: "Escribe un número" }).int().min(1, { error: "Mínimo 1" }).max(60, { error: "Máximo 60" }),
  horas_presentacion: z.coerce
    .number({ error: "Escribe un número" })
    .int()
    .min(1, { error: "Mínimo 1" })
    .max(240, { error: "Máximo 240" }),
  dias_activacion: z.coerce.number({ error: "Escribe un número" }).int().min(1, { error: "Mínimo 1" }).max(90, { error: "Máximo 90" }),
  intentos_no_contesta: z.coerce
    .number({ error: "Escribe un número" })
    .int()
    .min(1, { error: "Mínimo 1" })
    .max(10, { error: "Máximo 10" }),
});
