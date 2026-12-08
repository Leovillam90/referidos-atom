-- =====================================================================
--  MIGRACIÓN: «Resultado» actual de las activaciones
-- ---------------------------------------------------------------------
--  Ejecútala en Supabase → SQL Editor (pega todo y presiona Run) ANTES de
--  publicar esta versión de la app. Se puede ejecutar varias veces sin
--  problema: solo crea (o reemplaza) una función de lectura.
--
--  Qué hace:
--    • Crea public.resultado_actual(activación): el resultado se calcula
--      en el momento con el estado de HOY del bono del referido vinculado
--      (en verificación → por pagar → pagado…), en vez de la copia que se
--      guardó al cargar la activación.
--    • Activación anulada, reembolsada o cancelada: muestra ese estado.
--    • NO borra ni cambia activaciones.resultado (la app lo muestra como
--      «Estado al cargar»). NO toca ninguna regla del bono ni ningún dato.
--
--  El bloque de abajo es el mismo que está en supabase/schema.sql (entre
--  las marcas [migracion-resultado-actual]); una prueba lo verifica.
-- =====================================================================

-- [migracion-resultado-actual] inicio
-- Resultado ACTUAL de una activación, calculado en el momento a partir del
-- estado de hoy de su referido (no de una copia). Solo cambia cómo se
-- muestra: no toca ninguna regla del bono.
--   anulado / reembolsado / cancelado → el estado de la activación manda
--   con referido vinculado             → su estado_bono de hoy (estimado,
--                                        en_verificacion, por_pagar, pagado,
--                                        vencido, no_aplica, ya_cliente…)
--   sin referido                       → cliente_previo (si es de ese tipo),
--                                        la revisión pendiente o sin_referido
-- activaciones.resultado NO se borra: es el estado al cargar (o al aplicar
-- las reglas por última vez) y la app lo muestra aparte.
-- PostgREST lo expone como columna calculada: select=...,resultado_actual
-- y también sirve para filtrar (resultado_actual=eq.por_pagar).
create or replace function public.resultado_actual(a public.activaciones)
returns text
language sql
stable
set search_path = public, pg_catalog
as $$
  select case
    when a.estado in ('anulado', 'reembolsado', 'cancelado') then a.estado
    when a.referido_id is not null then
      coalesce((select x.estado_bono from public.referidos x where x.id = a.referido_id), 'sin_referido')
    when a.tipo = 'cliente_previo' then 'cliente_previo'
    when a.resultado in ('revision_manual', 'posible_auto_referido', 'afiliado_duplicado') then a.resultado
    else 'sin_referido'
  end;
$$;

revoke all on function public.resultado_actual(public.activaciones) from public, anon;
grant execute on function public.resultado_actual(public.activaciones) to authenticated, service_role;
-- [migracion-resultado-actual] fin

-- Que PostgREST vea la función nueva de inmediato
notify pgrst, 'reload schema';
