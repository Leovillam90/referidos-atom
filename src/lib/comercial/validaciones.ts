/**
 * Formularios de la gestión comercial (zod). La base de datos vuelve a
 * validar todo en sus funciones; esto da mensajes claros por campo.
 */
import { z } from "zod";
import { ETAPAS, MOTIVOS_PERDIDA, RESULTADOS_NOTA, TIPOS_CITA, TIPOS_NOTA, ESTADOS_CITA } from "./etapas";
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

export const esquemaEtapa = z
  .object({
    id: z.uuid(),
    etapa: z.enum(ids(ETAPAS), { error: "Elige la etapa" }),
    motivo: z
      .string()
      .trim()
      .transform((v) => v || null)
      .pipe(z.enum(ids(MOTIVOS_PERDIDA)).nullable()),
    detalle: textoOpcional(300),
    nota: textoOpcional(500),
  })
  .superRefine((d, ctx) => {
    if (d.etapa !== "perdido") return;
    if (!d.motivo) ctx.addIssue({ code: "custom", path: ["motivo"], message: "Elige el motivo por el que se perdió" });
    if (d.motivo === "otro" && (d.detalle ?? "").length < 3)
      ctx.addIssue({ code: "custom", path: ["detalle"], message: "Escribe cuál es el otro motivo" });
  });

export const esquemaNota = z.object({
  id: z.uuid(),
  tipo: z.enum(ids(TIPOS_NOTA), { error: "Elige el tipo" }),
  resultado: z.enum(ids(RESULTADOS_NOTA), { error: "Elige el resultado" }),
  texto: textoOpcional(2000),
});

export const esquemaSeguimiento = z
  .object({
    id: z.uuid(),
    responsable: usuarioOpcional,
    accion: textoOpcional(300),
    accion_en: fechaHora,
  })
  .superRefine((d, ctx) => {
    if (d.accion && !d.accion_en) ctx.addIssue({ code: "custom", path: ["accion_en"], message: "Indica la fecha y hora" });
    if (!d.accion && d.accion_en) ctx.addIssue({ code: "custom", path: ["accion"], message: "Escribe qué hay que hacer" });
  });

export const esquemaCita = z.object({
  id: z.uuid(),
  tipo: z.enum(ids(TIPOS_CITA), { error: "Elige el tipo de cita" }),
  inicio: fechaHora.pipe(z.string({ error: "Indica la fecha y hora" })),
  duracion: z.coerce
    .number({ error: "Indica la duración" })
    .int()
    .min(5, { error: "Mínimo 5 minutos" })
    .max(480, { error: "Máximo 8 horas" }),
  responsable: z.uuid({ error: "Elige el responsable" }),
  enlace: z
    .string()
    .trim()
    .max(500, { error: "Máximo 500 caracteres" })
    .transform((v) => v || null)
    .pipe(z.string().regex(/^https:\/\/\S+$/, { error: "El enlace debe empezar por https://" }).nullable()),
  notas: textoOpcional(1000),
  avanzar: z.string().optional().transform((v) => v === "si"),
});

export const esquemaCambioCita = z.object({
  cita: z.uuid(),
  estado: z.enum(ids(ESTADOS_CITA), { error: "Estado no válido" }),
  nota: textoOpcional(500),
});

export const esquemaNoContactar = z.object({
  id: z.uuid(),
  activo: z.enum(["si", "no"]).transform((v) => v === "si"),
  motivo: z
    .string({ error: "Escribe el motivo" })
    .trim()
    .min(5, { error: "Escribe el motivo (mínimo 5 caracteres)" })
    .max(500, { error: "Máximo 500 caracteres" }),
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
