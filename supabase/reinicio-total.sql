-- =====================================================================
--  REINICIO TOTAL DEL PROGRAMA (UN SOLO USO, antes de operar en real)
-- ---------------------------------------------------------------------
--  Todo lo que hay en la base son PRUEBAS. Esta función deja la base en
--  blanco en UNA sola transacción (todo o nada: si algo falla, no se
--  borra nada).
--
--  BORRA (TRUNCATE ... RESTART IDENTITY: los contadores vuelven a 1):
--    referentes, referentes_historial, referidos, referidos_historial,
--    pagos, registros_intentos, lotes_activaciones,
--    lotes_activaciones_filas, activaciones, activaciones_vinculos,
--    notas_ajuste_pago, bitacora_activaciones, ejecuciones_cruce,
--    errores_sistema, resumenes_admin, reglas_historial, super_admins,
--    comercial_referidos, comercial_notas, comercial_citas, comercial_historial,
--    usuarios_comerciales, usuarios_comerciales_historial, comercial_pagos_informados
--    + TODOS los usuarios de auth.users (y en cascada sus identidades,
--      sesiones y tokens de auth.*).
--    (En el esquema no existen tablas de campañas ni de PQR/soporte. Si
--     en la base hay alguna tabla de "public" que no esté en la lista de
--     borrar ni en la de conservar, la función se NIEGA a ejecutarse y
--     dice cuál es, para que la clasifiques aquí antes.)
--
--  CONSERVA (configuración):
--    planes (con sus alias), reglas_programa, telefonos_bloqueados,
--    dominios_correo_temporales, comercial_plantillas, y todas las tablas, funciones,
--    disparadores, políticas RLS y buckets.
--    Nota: en telefonos_bloqueados y dominios_correo_temporales la
--    columna creado_por queda en null (apuntaba a usuarios de prueba que
--    se borran: "on delete set null"). El resto de cada fila no cambia.
--
--  BITÁCORA: se desactiva su protección (disparadores bitacora_no_editar
--  y bitacora_no_vaciar), se vacía y se VUELVE A ACTIVAR dentro de la
--  misma transacción. Antes de terminar, la función comprueba que los dos
--  disparadores quedaron activos; si no, deshace todo.
--
--  ARCHIVOS: Supabase no deja borrar archivos de Storage con SQL. La
--  función devuelve la lista de archivos de los buckets "soportes-pagos"
--  y "activaciones-cargas"; bórralos en Supabase → Storage.
--
--  Solo se ejecuta desde el SQL Editor (dueño de la base). No es
--  "security definer" y se le quitan los permisos a todos los roles de
--  la app: nadie la puede llamar desde la app ni con las claves.
-- =====================================================================

create or replace function public.reinicio_total(confirmacion text)
returns jsonb
language plpgsql
set search_path = public, pg_catalog
as $$
declare
  -- Tablas de datos (se vacían)
  v_borrar text[] := array[
    'referentes', 'referentes_historial', 'referidos', 'referidos_historial', 'pagos',
    'registros_intentos', 'lotes_activaciones', 'lotes_activaciones_filas', 'activaciones',
    'activaciones_vinculos', 'notas_ajuste_pago', 'bitacora_activaciones', 'ejecuciones_cruce',
    'errores_sistema', 'resumenes_admin', 'reglas_historial', 'super_admins',
    'comercial_referidos', 'comercial_notas', 'comercial_citas', 'comercial_historial',
    'usuarios_comerciales', 'usuarios_comerciales_historial', 'comercial_pagos_informados'];
  -- Tablas de configuración (no se tocan)
  v_conservar text[] := array['planes', 'reglas_programa', 'telefonos_bloqueados', 'dominios_correo_temporales',
                               'comercial_plantillas'];

  v_sin_clasificar text;
  v_config_antes jsonb;
  v_config_despues jsonb;
  v_archivos jsonb;
  v_usuarios int;
  v_conteo jsonb := '{}'::jsonb;
  v_con_datos text;
  v_triggers_inactivos text;
  t text;
  n bigint;
begin
  -- 0. Confirmación exacta
  if confirmacion is distinct from 'BORRAR TODO EL PROGRAMA' then
    raise exception 'Para confirmar, escribe exactamente: BORRAR TODO EL PROGRAMA' using errcode = '22023';
  end if;

  -- 0b. Toda tabla de "public" debe estar clasificada (ninguna se queda con datos sin querer)
  select string_agg(c.relname, ', ' order by c.relname) into v_sin_clasificar
    from pg_class c
   where c.relnamespace = 'public'::regnamespace
     and c.relkind in ('r', 'p')
     and not (c.relname = any(v_borrar) or c.relname = any(v_conservar));
  if v_sin_clasificar is not null then
    raise exception 'No se hizo nada: hay tablas en public sin clasificar (agrégalas a v_borrar o v_conservar): %', v_sin_clasificar
      using errcode = '22023';
  end if;

  -- 1. Foto de la configuración (para comprobar al final que quedó igual).
  --    creado_por se excluye: pasa a null al borrar los usuarios de prueba.
  select jsonb_build_object(
    'planes',      (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.planes p),
    'reglas',      (select coalesce(jsonb_agg(to_jsonb(r)), '[]') from public.reglas_programa r),
    'telefonos',   (select coalesce(jsonb_agg(to_jsonb(b) - 'creado_por' order by b.telefono), '[]') from public.telefonos_bloqueados b),
    'dominios',    (select coalesce(jsonb_agg(to_jsonb(d) - 'creado_por' order by d.dominio), '[]') from public.dominios_correo_temporales d),
    'buckets',     (select coalesce(jsonb_agg(to_jsonb(s) - 'updated_at' order by s.id), '[]') from storage.buckets s),
    'funciones',   (select count(*) from pg_proc f where f.pronamespace = 'public'::regnamespace and f.proname <> 'reinicio_total'),
    'disparadores',(select count(*) from pg_trigger g join pg_class c on c.oid = g.tgrelid
                     where c.relnamespace = 'public'::regnamespace and not g.tgisinternal),
    'politicas',   (select count(*) from pg_policies p where p.schemaname in ('public', 'storage'))
  ) into v_config_antes;

  -- 2. Archivos de Storage que hay que borrar a mano
  select coalesce(jsonb_agg(o.bucket_id || '/' || o.name order by o.bucket_id, o.name), '[]')
    into v_archivos
    from storage.objects o
   where o.bucket_id in ('soportes-pagos', 'activaciones-cargas');

  -- 3. Vaciar los datos. La protección de la bitácora se apaga SOLO
  --    mientras dura este TRUNCATE y se vuelve a encender enseguida.
  alter table public.bitacora_activaciones disable trigger bitacora_no_editar;
  alter table public.bitacora_activaciones disable trigger bitacora_no_vaciar;

  -- Sin CASCADE a propósito: si alguna otra tabla dependiera de estas, falla y no se borra nada
  execute 'truncate table '
       || (select string_agg(format('public.%I', x), ', ') from unnest(v_borrar) x)
       || ' restart identity';

  alter table public.bitacora_activaciones enable trigger bitacora_no_editar;
  alter table public.bitacora_activaciones enable trigger bitacora_no_vaciar;

  -- 4. Borrar todos los usuarios (auth.* en cascada: identidades, sesiones, tokens)
  delete from auth.users;
  get diagnostics v_usuarios = row_count;

  -- 5. Comprobaciones finales (si alguna falla, se deshace TODO)
  select string_agg(g.tgname, ', ') into v_triggers_inactivos
    from pg_trigger g
   where g.tgrelid = 'public.bitacora_activaciones'::regclass
     and g.tgname in ('bitacora_no_editar', 'bitacora_no_vaciar')
     and g.tgenabled <> 'O';
  if v_triggers_inactivos is not null
     or (select count(*) from pg_trigger g
          where g.tgrelid = 'public.bitacora_activaciones'::regclass
            and g.tgname in ('bitacora_no_editar', 'bitacora_no_vaciar')) <> 2 then
    raise exception 'La protección de la bitácora no quedó activa (%). No se borró nada.', coalesce(v_triggers_inactivos, 'falta un disparador');
  end if;

  select jsonb_build_object(
    'planes',      (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.planes p),
    'reglas',      (select coalesce(jsonb_agg(to_jsonb(r)), '[]') from public.reglas_programa r),
    'telefonos',   (select coalesce(jsonb_agg(to_jsonb(b) - 'creado_por' order by b.telefono), '[]') from public.telefonos_bloqueados b),
    'dominios',    (select coalesce(jsonb_agg(to_jsonb(d) - 'creado_por' order by d.dominio), '[]') from public.dominios_correo_temporales d),
    'buckets',     (select coalesce(jsonb_agg(to_jsonb(s) - 'updated_at' order by s.id), '[]') from storage.buckets s),
    'funciones',   (select count(*) from pg_proc f where f.pronamespace = 'public'::regnamespace and f.proname <> 'reinicio_total'),
    'disparadores',(select count(*) from pg_trigger g join pg_class c on c.oid = g.tgrelid
                     where c.relnamespace = 'public'::regnamespace and not g.tgisinternal),
    'politicas',   (select count(*) from pg_policies p where p.schemaname in ('public', 'storage'))
  ) into v_config_despues;
  if v_config_despues is distinct from v_config_antes then
    raise exception 'La configuración cambió durante el reinicio. No se borró nada.';
  end if;

  -- Conteo final de TODAS las tablas de public + auth.users
  for t in select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
            order by c.relname loop
    execute format('select count(*) from public.%I', t) into n;
    v_conteo := v_conteo || jsonb_build_object(t, n);
  end loop;
  select count(*) into n from auth.users;
  v_conteo := v_conteo || jsonb_build_object('auth.users', n);

  select string_agg(x, ', ') into v_con_datos
    from unnest(v_borrar || array['auth.users']) x
   where (v_conteo ->> x)::bigint <> 0;
  if v_con_datos is not null then
    raise exception 'Quedaron datos en: %. No se borró nada.', v_con_datos;
  end if;

  return jsonb_build_object(
    'usuarios_borrados', v_usuarios,
    'conteo_final', v_conteo,
    'configuracion_intacta', true,
    'proteccion_bitacora_activa', true,
    'archivos_por_borrar_en_storage', v_archivos
  );
end;
$$;

-- Solo el dueño de la base (SQL Editor) la puede ejecutar
revoke all on function public.reinicio_total(text) from public, anon, authenticated, service_role;


-- =====================================================================
--  PASO A PASO (SQL Editor). Ejecuta CADA bloque por separado.
-- =====================================================================

-- ---------------------------------------------------------------------
-- PASO 0 (opcional, ANTES): guarda el resultado de la consulta del
-- PASO 2b para compararlo después.
-- ---------------------------------------------------------------------

-- ---------------------------------------------------------------------
-- PASO 1: ejecutar el reinicio
-- ---------------------------------------------------------------------
-- select public.reinicio_total('BORRAR TODO EL PROGRAMA');

-- ---------------------------------------------------------------------
-- PASO 2a: verificar que todos los datos quedaron en 0
--   (todas las filas deben decir 0)
-- ---------------------------------------------------------------------
-- select tabla, filas from (
--             select 'referentes' as tabla, count(*) as filas from public.referentes
--   union all select 'referentes_historial',     count(*) from public.referentes_historial
--   union all select 'referidos',                count(*) from public.referidos
--   union all select 'referidos_historial',      count(*) from public.referidos_historial
--   union all select 'pagos',                    count(*) from public.pagos
--   union all select 'registros_intentos',       count(*) from public.registros_intentos
--   union all select 'lotes_activaciones',       count(*) from public.lotes_activaciones
--   union all select 'lotes_activaciones_filas', count(*) from public.lotes_activaciones_filas
--   union all select 'activaciones',             count(*) from public.activaciones
--   union all select 'activaciones_vinculos',    count(*) from public.activaciones_vinculos
--   union all select 'notas_ajuste_pago',        count(*) from public.notas_ajuste_pago
--   union all select 'bitacora_activaciones',    count(*) from public.bitacora_activaciones
--   union all select 'ejecuciones_cruce',        count(*) from public.ejecuciones_cruce
--   union all select 'errores_sistema',          count(*) from public.errores_sistema
--   union all select 'resumenes_admin',          count(*) from public.resumenes_admin
--   union all select 'reglas_historial',         count(*) from public.reglas_historial
--   union all select 'super_admins',             count(*) from public.super_admins
--   union all select 'auth.users',               count(*) from auth.users
--   union all select 'auth.identities',          count(*) from auth.identities
--   union all select 'auth.sessions',            count(*) from auth.sessions
-- ) x order by tabla;

-- ---------------------------------------------------------------------
-- PASO 2b: verificar que la configuración sigue intacta
--   (compárala con la que guardaste en el PASO 0)
-- ---------------------------------------------------------------------
-- select 'planes' as que, count(*)::text as valor from public.planes
-- union all select 'planes con alias', count(*)::text from public.planes where cardinality(alias) > 0
-- union all select 'reglas_programa (debe ser 1)', count(*)::text from public.reglas_programa
-- union all select 'telefonos_bloqueados', count(*)::text from public.telefonos_bloqueados
-- union all select 'dominios_correo_temporales', count(*)::text from public.dominios_correo_temporales
-- union all select 'tablas en public (debe ser 21)', count(*)::text from pg_class
--             where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
-- union all select 'funciones en public', count(*)::text from pg_proc where pronamespace = 'public'::regnamespace
-- union all select 'disparadores en public', count(*)::text from pg_trigger g join pg_class c on c.oid = g.tgrelid
--             where c.relnamespace = 'public'::regnamespace and not g.tgisinternal
-- union all select 'políticas RLS (public + storage)', count(*)::text from pg_policies where schemaname in ('public', 'storage')
-- union all select 'buckets', string_agg(id, ', ' order by id) from storage.buckets
-- union all select 'disparador al_crear_usuario en auth.users', count(*)::text from pg_trigger
--             where tgrelid = 'auth.users'::regclass and tgname = 'al_crear_usuario';
--
-- Detalle de planes y reglas:
-- select id, nombre, bono, alias, activo, orden from public.planes order by orden, id;
-- select * from public.reglas_programa;
-- select * from public.diagnostico();

-- ---------------------------------------------------------------------
-- PASO 3: comprobar que la protección de la bitácora quedó ACTIVA
-- ---------------------------------------------------------------------
-- a) Los dos disparadores existen y están activos (tgenabled = 'O'):
-- select tgname, tgenabled, tgenabled = 'O' as activo
--   from pg_trigger
--  where tgrelid = 'public.bitacora_activaciones'::regclass and not tgisinternal
--  order by tgname;
--
-- b) Prueba real: intenta vaciarla. Debe responder "OK: ...". Si la
--    protección no estuviera activa, el bloque termina en error y el
--    TRUNCATE se deshace (no se pierde nada).
-- do $$
-- begin
--   truncate public.bitacora_activaciones;
--   raise exception 'PROTECCION_INACTIVA: la bitácora se dejó vaciar';
-- exception when sqlstate '42501' then
--   raise notice 'OK: la bitácora rechaza el borrado (%)', sqlerrm;
-- end $$;

-- ---------------------------------------------------------------------
-- PASO 4: borrar los archivos de Storage a mano
--   Supabase → Storage → soportes-pagos y activaciones-cargas: borra las
--   carpetas que aparecen en "archivos_por_borrar_en_storage".
--   Para confirmar que no queda nada (debe dar 0):
-- select bucket_id, count(*) from storage.objects
--  where bucket_id in ('soportes-pagos', 'activaciones-cargas') group by bucket_id;

-- ---------------------------------------------------------------------
-- PASO 5: volver a ser super_admin
--   Crea tu usuario en Supabase → Authentication → Users → "Add user"
--   (o "Send invitation") con director@atomsolutionsdata.com. NO te
--   registres por el formulario /registro: te crearía como referente.
--   Luego (debe devolver 1 fila; si devuelve 0, el usuario aún no existe):
-- insert into public.super_admins (user_id)
-- select u.id from auth.users u
--  where lower(u.email) = 'director@atomsolutionsdata.com'
-- on conflict (user_id) do nothing
-- returning user_id;

-- ---------------------------------------------------------------------
-- PASO 6: borrar esta función (un solo uso)
-- ---------------------------------------------------------------------
-- drop function if exists public.reinicio_total(text);
