/**
 * Arma supabase/migracion-comercial-whatsapp.sql con los bloques de
 * supabase/schema.sql marcados con
 *   -- [migracion-comercial-whatsapp] inicio: <nombre>
 *   -- [migracion-comercial-whatsapp] fin: <nombre>
 * Así la migración y schema.sql nunca quedan distintas (npm test lo revisa).
 * Sin dependencias: lo usan el script y las pruebas.
 */
const MARCA = "-- [migracion-comercial-whatsapp]";

const ENCABEZADO = `-- =====================================================================
--  MIGRACIÓN: gestión comercial simple (solo WhatsApp, plazos por etapa
--  y asignación automática al comercial por defecto)
-- ---------------------------------------------------------------------
--  Ejecútala UNA vez en Supabase → SQL Editor (pega todo y presiona Run)
--  ANTES de publicar esta versión de la app. Se puede ejecutar varias
--  veces sin problema: no borra datos ni repite la asignación inicial.
--
--  Qué hace:
--    • reglas_programa: comercial por defecto (consultor@atomsolutionsdata.com
--      la primera vez) y plazos: 72 h para contactar, 5 días para agendar,
--      24 h después de la cita para marcar la presentación.
--    • Etapas validadas en el servidor (solo el orden permitido; «Activado»
--      solo desde el módulo de Activaciones; perdido con motivo).
--    • Solo WhatsApp: ya no se registran llamadas.
--    • Referidos que ya existen: los plazos corren desde HOY; los que no
--      tienen responsable pasan al comercial por defecto (si ya tiene el rol
--      comercial y está activo); los que ya eran clientes quedan sin
--      responsable.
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
