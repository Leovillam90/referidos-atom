/**
 * ¿De dónde salen las activaciones?
 *
 * MIGRACIÓN: mientras se cargan los clientes previos y las activaciones
 * actuales en /admin/activaciones, la Google Sheet y el módulo CONVIVEN:
 * el cruce diario sigue leyendo la hoja, pero NO toca a los referidos que
 * ya maneja el módulo (prima el módulo; ver aplicar_cruce en schema.sql).
 *
 * Cuando el equipo confirme que todo está cargado, se cambia a `false`:
 *   • el cron y el botón «Actualizar cruce» dejan de leer la hoja (el
 *     código se conserva por si hay que volver atrás);
 *   • el cron sigue revisando vencimientos y permanencias todos los días;
 *   • npm run verificar deja de pedir las variables GOOGLE_* y SHEET_*.
 *
 * Sin imports: lo usan el servidor y los scripts (npm run verificar).
 */
export const HOJA_ACTIVA: boolean = true;
