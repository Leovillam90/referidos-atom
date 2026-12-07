/**
 * Arma supabase/migracion-comercial-embudo.sql con los bloques de
 * supabase/schema.sql marcados con
 *   -- [migracion-comercial-embudo] inicio: <nombre>
 *   -- [migracion-comercial-embudo] fin: <nombre>
 * Así la migración y schema.sql nunca quedan distintas (npm test lo revisa).
 * Sin dependencias: lo usan el script y las pruebas.
 */
const MARCA = "-- [migracion-comercial-embudo]";

export const ARCHIVO_MIGRACION_COMERCIAL = "migracion-comercial-embudo.sql";

const ENCABEZADO = `-- =====================================================================
--  MIGRACIÓN: gestión comercial como embudo (estados no efectivos,
--  capacitación opcional, intentos de WhatsApp y métricas)
-- ---------------------------------------------------------------------
--  Ejecútala en Supabase → SQL Editor (pega todo y presiona Run) ANTES de
--  publicar esta versión de la app. Se puede ejecutar varias veces sin
--  problema: no borra datos ni repite la conversión inicial. Sirve también
--  sobre una base que no tenga la migración anterior
--  (migracion-comercial-whatsapp.sql): la incluye.
--
--  Qué hace:
--    • reglas_programa: 15 días para activarse («En activación») y 3
--      intentos de WhatsApp sin respuesta para sugerir «No contesta».
--    • Etapas nuevas: «Capacitación agendada» y «No requiere capacitación»
--      (la capacitación es opcional después de «Activado»).
--    • Estados no efectivos: No contesta, No interesado (con motivo), No
--      asistió, No se activó, Datos inválidos y No contactar, con
--      «Reactivar» (nota obligatoria) a la etapa en que estaba.
--    • Referidos que ya existen: «Perdido» pasa a «No contesta» (si el
--      motivo era «No responde») o a «No interesado»; «No contactar» pasa a
--      su propio estado; el plazo de «En activación» corre desde HOY. Todo
--      queda en el historial comercial.
--    • Resumen diario: vencidos por comercial y citas del día. Métricas.
--    • Correos para cada comercial: resumen diario de SUS pendientes (9:00
--      a. m.) y recordatorio 1 hora antes de cada cita (opcional), con su
--      registro (correos_comerciales). Se activan por comercial en /admin.
--    • NO toca bonos ni estados del bono.
--
--  Este archivo se genera desde supabase/schema.sql (npm run
--  migracion-comercial). No lo edites a mano.
-- =====================================================================
`;

export function armarMigracionComercial(esquema: string): string {
  const lineas = esquema.split("\n");
  const bloques: string[] = [];
  let actual: string[] | null = null;
  let nombre = "";
  for (const linea of lineas) {
    if (linea.startsWith(`${MARCA} inicio:`)) {
      if (actual) throw new Error(`Bloque «${nombre}» sin cerrar`);
      nombre = linea.slice(`${MARCA} inicio:`.length).trim();
      actual = [];
      continue;
    }
    if (linea.startsWith(`${MARCA} fin:`)) {
      if (!actual) throw new Error("Marca de fin sin inicio");
      bloques.push(`-- ----- ${nombre}\n${actual.join("\n")}\n`);
      actual = null;
      continue;
    }
    if (actual) actual.push(linea);
  }
  if (actual) throw new Error(`Bloque «${nombre}» sin cerrar`);
  if (bloques.length === 0) throw new Error("schema.sql no tiene bloques de la migración");
  return `${ENCABEZADO}\n${bloques.join("\n")}`;
}
