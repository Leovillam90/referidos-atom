-- =====================================================================
--  MIGRACIÓN: cierre de diciembre 2026
-- ---------------------------------------------------------------------
--  Ejecútala en Supabase → SQL Editor (pega todo y presiona Run) ANTES de
--  unir la rama a main (la app nueva usa nombre_visible). Se puede
--  ejecutar varias veces sin problema y no toca bonos ni estados.
--
--  Qué hace:
--    1. Elimina aplicar_cruce() (el cruce con la Google Sheet ya no existe).
--    2. Borrado controlado: borrar_referido() y borrar_referente() (uno a la
--       vez, sin pagos, con justificación) y quita los borrados masivos.
--       Solo el dueño de la base los ejecuta (SQL Editor): ni anon, ni
--       authenticated, ni service_role. Ahora también está en schema.sql.
--    3. Nombre visible del equipo comercial (usuarios_comerciales.nombre_visible):
--       consultor@atomsolutionsdata.com queda como «Consultor ATOM» (solo la
--       primera vez). El super_admin lo cambia en /admin.
--    4. diagnostico() revisa todo lo anterior.
--
--  Todo sale igual que en supabase/schema.sql (npm test lo comprueba).
-- =====================================================================

-- ----- 1. Sin cruce con la hoja
drop function if exists public.aplicar_cruce(jsonb);

-- ----- 2. Borrado controlado
-- =====================================================================
--  BORRADO CONTROLADO DE REFERENTES Y REFERIDOS SIN PAGO
-- ---------------------------------------------------------------------
--  Es la ÚNICA forma de borrar referentes o referidos. Se borra UNO a la
--  vez, por id, y hay que confirmar escribiendo su correo. No hay borrados
--  masivos: este script también ELIMINA de la base las funciones viejas
--  reinicio_total(), reiniciar_activaciones() y borrar_referidos_prueba().
--
--  public.borrar_referido(id, justificación, responsable, correo del referido)
--    • Revisa cada activación asociada al referido (por vínculo o porque
--      es su "referido asociado"):
--        - Si SOLO lo toca a él → se ANULA como lo hace la app (se revierte
--          lo que cambió y se suelta el vínculo), queda sin referido
--          asociado y se anota "anulacion" en la bitácora. Las activaciones
--          nunca se borran: queda anulada.
--        - Si también toca otros referidos → NO se anula: solo se le quita
--          este referido y se anota "referido_borrado" en la bitácora.
--    • Borra el referido (su historial y su ficha comercial van con él).
--
--  public.borrar_referente(id, justificación, responsable, correo del referente)
--    • Borra al referente, TODOS sus referidos (igual que arriba) y su
--      historial. También borra su usuario de acceso (auth.users), salvo
--      que ese usuario sea además super_admin o comercial: en ese caso se
--      conserva el usuario y solo se borra su ficha de referente.
--
--  Las dos funciones:
--    • Se NIEGAN si hay cualquier pago: un pago registrado al referente,
--      un referido con pago o bono "pagado", o notas de ajuste de pago.
--    • Piden justificación (mínimo 15 caracteres) y quién lo hace.
--    • Dejan un registro "borrado_referido" / "borrado_referente" en la
--      bitácora con la justificación y los datos de lo que se borró.
--    • Todo o nada: si algo falla, no se borra ni se anula nada.
--    • Solo se ejecutan desde el SQL Editor (dueño de la base): nadie las
--      puede llamar desde la app ni con las claves.
-- =====================================================================

-- Fuera los borrados masivos (si se habían instalado)
drop function if exists public.reinicio_total(text);
drop function if exists public.reiniciar_activaciones(text, text, text);
drop function if exists public.borrar_referidos_prueba(uuid[], text, text, text);

-- ---------------------------------------------------------------------
--  Interna: anula/desvincula las activaciones de unos referidos y los
--  borra. La llaman borrar_referido y borrar_referente (que ya validaron
--  y bloquearon todo). No se puede llamar sola.
-- ---------------------------------------------------------------------
create or replace function public.borrado_controlado_referidos(
  p_ids uuid[], p_justificacion text, p_responsable text, p_correo text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_borrados jsonb;
  v_anuladas jsonb := '[]'::jsonb;
  v_desvinculadas jsonb := '[]'::jsonb;
  v_otros int;
  v_n int;
  a public.activaciones;
begin
  -- Los cambios de los referidos quedan con este motivo, sin registros
  -- sueltos en la bitácora de activaciones
  perform set_config('app.activaciones', 'si', true);
  perform set_config('app.motivo', trim(p_justificacion), true);

  -- 1. Activaciones asociadas a estos referidos
  for a in
    select * from public.activaciones c
     where c.referido_id = any(p_ids)
        or exists (select 1 from public.activaciones_vinculos l where l.activacion_id = c.id and l.referido_id = any(p_ids))
     order by c.creado_en
       for update
  loop
    -- ¿Toca referidos que NO se van a borrar?
    select count(*) into v_otros from (
      select l.referido_id from public.activaciones_vinculos l
       where l.activacion_id = a.id and l.referido_id <> all(p_ids)
      union
      select a.referido_id where a.referido_id is not null and a.referido_id <> all(p_ids)
    ) t;

    if v_otros = 0 then
      -- Solo toca lo que se borra: se anula como en la app
      -- (aplicar_activacion revierte lo que cambió y suelta los vínculos)
      -- y queda sin referido
      if a.estado <> 'anulado' then
        perform set_config('app.accion', 'Borrado controlado: anulación', true);
        update public.activaciones set estado = 'anulado', actualizado_por = auth.uid() where id = a.id;
        perform public.aplicar_activacion(a.id);
      end if;
      delete from public.activaciones_vinculos where activacion_id = a.id;
      update public.activaciones set referido_id = null, actualizado_por = auth.uid()
       where id = a.id and referido_id is not null;
      insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, activacion_id, lote_id, referido_id, antes, despues, justificacion)
      values (auth.uid(), p_correo,
              case when a.estado <> 'anulado' then 'anulacion' else 'referido_borrado' end,
              a.id, a.lote_id, a.referido_id, public.foto_activacion(a),
              jsonb_build_object('estado', 'anulado', 'referido_id', null,
                                 'motivo', 'Borrado controlado', 'responsable', trim(p_responsable)),
              left(trim(p_justificacion), 2000));
      v_anuladas := v_anuladas || jsonb_build_object('activacion_id', a.id, 'buyer_email', a.buyer_email,
                                                     'ya_estaba_anulada', a.estado = 'anulado');
    else
      -- También toca otros referidos: no se anula, solo se le quita el
      -- que se borra
      delete from public.activaciones_vinculos where activacion_id = a.id and referido_id = any(p_ids);
      get diagnostics v_n = row_count;
      if a.referido_id = any(p_ids) then
        update public.activaciones set referido_id = null, referido_elegido = false, actualizado_por = auth.uid()
         where id = a.id;
      end if;
      insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, activacion_id, lote_id, referido_id, antes, despues, justificacion)
      values (auth.uid(), p_correo, 'referido_borrado', a.id, a.lote_id, a.referido_id, public.foto_activacion(a),
              jsonb_build_object('vinculos_quitados', v_n,
                                 'referido_id', case when a.referido_id = any(p_ids) then null else a.referido_id end,
                                 'motivo', 'Borrado controlado: la activación se conserva',
                                 'responsable', trim(p_responsable)),
              left(trim(p_justificacion), 2000));
      v_desvinculadas := v_desvinculadas || jsonb_build_object('activacion_id', a.id, 'buyer_email', a.buyer_email,
                                                               'vinculos_quitados', v_n);
    end if;
  end loop;

  -- 2. Se borran los referidos (historial y ficha comercial van en cascada)
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'nombre', x.nombre, 'correo', x.correo,
                                               'referente_id', x.referente_id, 'estado_bono', x.estado_bono)
                            order by x.created_at), '[]'::jsonb)
    into v_borrados
    from public.referidos x where x.id = any(p_ids);
  delete from public.referidos where id = any(p_ids);

  return jsonb_build_object(
    'referidos', v_borrados,
    'activaciones_anuladas', v_anuladas,
    'activaciones_conservadas_sin_el_referido', v_desvinculadas
  );
end;
$$;

-- Validaciones comunes de los datos que escribe quien borra
create or replace function public.borrado_controlado_validar(
  p_justificacion text, p_responsable text, p_confirmacion text, p_correo_registro text, p_que text
)
returns void
language plpgsql
set search_path = public
as $$
begin
  if lower(trim(coalesce(p_confirmacion, ''))) <> lower(trim(p_correo_registro)) then
    raise exception 'Para confirmar, el cuarto dato debe ser exactamente el correo del % (%)', p_que, p_correo_registro
      using errcode = '22023';
  end if;
  if length(trim(coalesce(p_justificacion, ''))) < 15 then
    raise exception 'La justificación es obligatoria (mínimo 15 caracteres)' using errcode = '22023';
  end if;
  if length(trim(coalesce(p_responsable, ''))) < 3 then
    raise exception 'Escribe quién hace el borrado (tu correo)' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
--  Borrar UN referido sin pago
-- ---------------------------------------------------------------------
create or replace function public.borrar_referido(
  p_id uuid, p_justificacion text, p_responsable text, p_confirmacion text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.referidos;
  v_correo text;
  v_resultado jsonb;
begin
  -- Nadie crea, edita ni procesa activaciones o pagos mientras tanto
  lock table public.activaciones, public.activaciones_vinculos, public.notas_ajuste_pago, public.pagos in exclusive mode;

  select * into r from public.referidos where id = p_id for update;
  if not found then
    raise exception 'No se borra nada: el referido % no existe', p_id using errcode = '22023';
  end if;
  perform public.borrado_controlado_validar(p_justificacion, p_responsable, p_confirmacion, r.correo, 'referido');

  if r.pago_id is not null or r.estado_bono = 'pagado' then
    raise exception 'No se borra nada: el referido ya tiene un pago registrado' using errcode = '22023';
  end if;
  if exists (select 1 from public.notas_ajuste_pago where referido_id = r.id) then
    raise exception 'No se borra nada: el referido tiene notas de ajuste de pago' using errcode = '22023';
  end if;

  v_correo := coalesce(auth.jwt() ->> 'email', trim(p_responsable));
  v_resultado := public.borrado_controlado_referidos(array[r.id], p_justificacion, p_responsable, v_correo);

  insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, referido_id, antes, despues, justificacion)
  values (auth.uid(), v_correo, 'borrado_referido', r.id,
          jsonb_build_object('referidos', v_resultado -> 'referidos'),
          (v_resultado - 'referidos') || jsonb_build_object('responsable', trim(p_responsable)),
          left(trim(p_justificacion), 2000));

  return jsonb_build_object('referidos_borrados', 1) || (v_resultado - 'referidos');
end;
$$;

-- ---------------------------------------------------------------------
--  Borrar UN referente sin pagos (con todos sus referidos)
-- ---------------------------------------------------------------------
create or replace function public.borrar_referente(
  p_id uuid, p_justificacion text, p_responsable text, p_confirmacion text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  f public.referentes;
  v_ids uuid[];
  v_correo text;
  v_resultado jsonb;
  v_otro_rol boolean;
begin
  lock table public.activaciones, public.activaciones_vinculos, public.notas_ajuste_pago, public.pagos in exclusive mode;

  select * into f from public.referentes where id = p_id for update;
  if not found then
    raise exception 'No se borra nada: el referente % no existe', p_id using errcode = '22023';
  end if;
  perform public.borrado_controlado_validar(p_justificacion, p_responsable, p_confirmacion, f.correo, 'referente');

  if exists (select 1 from public.pagos where referente_id = f.id) then
    raise exception 'No se borra nada: el referente tiene pagos registrados' using errcode = '22023';
  end if;
  if exists (select 1 from public.referidos where referente_id = f.id and (pago_id is not null or estado_bono = 'pagado')) then
    raise exception 'No se borra nada: algún referido del referente ya tiene un pago registrado' using errcode = '22023';
  end if;
  if exists (select 1 from public.notas_ajuste_pago where referente_id = f.id) then
    raise exception 'No se borra nada: el referente tiene notas de ajuste de pago' using errcode = '22023';
  end if;

  select coalesce(array_agg(x.id), '{}'::uuid[]) into v_ids
    from (select id from public.referidos where referente_id = f.id for update) x;

  v_correo := coalesce(auth.jwt() ->> 'email', trim(p_responsable));
  v_resultado := public.borrado_controlado_referidos(v_ids, p_justificacion, p_responsable, v_correo);

  -- Si su usuario también es super_admin o comercial, se conserva el usuario
  v_otro_rol := exists (select 1 from public.super_admins where user_id = f.id)
             or exists (select 1 from public.usuarios_comerciales where user_id = f.id);
  delete from public.referentes where id = f.id;  -- su historial va en cascada
  if not v_otro_rol then
    delete from auth.users where id = f.id;
  end if;

  insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, antes, despues, justificacion)
  values (auth.uid(), v_correo, 'borrado_referente',
          jsonb_build_object('referente', jsonb_build_object('id', f.id, 'nombre', f.nombre, 'correo', f.correo,
                                                             'codigo', f.codigo, 'cuenta_dropi', f.cuenta_dropi),
                             'referidos', v_resultado -> 'referidos'),
          (v_resultado - 'referidos') || jsonb_build_object('referidos_borrados', cardinality(v_ids),
                                                            'usuario_conservado', v_otro_rol,
                                                            'responsable', trim(p_responsable)),
          left(trim(p_justificacion), 2000));

  return jsonb_build_object('referentes_borrados', 1, 'referidos_borrados', cardinality(v_ids),
                            'usuario_conservado', v_otro_rol) || (v_resultado - 'referidos');
end;
$$;

-- Solo el dueño de la base (SQL Editor) las puede ejecutar
revoke all on function public.borrado_controlado_referidos(uuid[], text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.borrado_controlado_validar(text, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.borrar_referido(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.borrar_referente(uuid, text, text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
--  Uso (SQL Editor). Primero MIRA qué se va a borrar:
--
--    select x.id, x.nombre, x.correo, x.estado_bono, x.pago_id,
--           (select count(*) from public.activaciones_vinculos l where l.referido_id = x.id) as vinculos
--      from public.referidos x
--     where x.correo = 'cliente@correo.co';
--
--    select f.id, f.nombre, f.correo,
--           (select count(*) from public.referidos x where x.referente_id = f.id) as referidos,
--           (select count(*) from public.pagos p where p.referente_id = f.id) as pagos
--      from public.referentes f
--     where f.correo = 'referente@correo.co';
--
--  Luego bórralo (el último dato es su correo, para confirmar):
--
--    select public.borrar_referido(
--      '13a9f41e-4993-49cc-ab06-230e1925b511',
--      'Referido creado como prueba antes de salir a producción',
--      'tu-correo@empresa.co',
--      'cliente@correo.co');
--
--    select public.borrar_referente(
--      '7c1d0e52-0b8a-4a57-9a43-2f3c4d5e6f70',
--      'Referente creado como prueba antes de salir a producción',
--      'tu-correo@empresa.co',
--      'referente@correo.co');
-- ---------------------------------------------------------------------

-- ----- 3. Nombre visible del equipo comercial
-- Nombre con que se muestra el comercial en el embudo, la ficha, los
-- filtros, el historial y el encabezado («Consultor ATOM · Comercial»).
-- null = la parte del correo antes de la @. Lo cambia el super_admin en
-- /admin (cambiar_nombre_comercial). La PRIMERA vez que se agrega la
-- columna, consultor@atomsolutionsdata.com queda como «Consultor ATOM»; al
-- re-ejecutar no se vuelve a cambiar.
do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'usuarios_comerciales' and column_name = 'nombre_visible') then
    alter table public.usuarios_comerciales add column nombre_visible text
      check (nombre_visible is null or (nombre_visible = btrim(nombre_visible) and length(nombre_visible) between 2 and 60));
    update public.usuarios_comerciales c set nombre_visible = 'Consultor ATOM'
      from auth.users u
     where u.id = c.user_id and lower(u.email) = 'consultor@atomsolutionsdata.com';
  end if;
end $$;

-- Equipo (super_admin y comerciales activos), para elegir responsable y
-- mostrar quién hizo qué. nombre_visible = cómo se muestra el comercial
-- («Consultor ATOM»); null = se muestra la parte del correo antes de la @.
drop function if exists public.comercial_equipo();
create function public.comercial_equipo()
returns table (user_id uuid, correo text, rol text, nombre_visible text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.comercial_exigir_equipo();
  return query
    select a.user_id, u.email::text, 'super_admin'::text, null::text
      from public.super_admins a join auth.users u on u.id = a.user_id
    union all
    select c.user_id, u.email::text, 'comercial'::text, c.nombre_visible
      from public.usuarios_comerciales c join auth.users u on u.id = c.user_id
     where c.activo and not exists (select 1 from public.super_admins a where a.user_id = c.user_id)
     order by 2;
end;
$$;

-- Equipo comercial para /admin (solo super_admin), con sus correos
-- (resumen diario y recordatorio de citas) y el último resumen.
drop function if exists public.listar_comerciales();
create function public.listar_comerciales()
returns table (user_id uuid, correo text, activo boolean, ve_todos boolean, creado_en timestamptz,
               actualizado_en timestamptz, asignados int, recibe_resumen boolean, recordatorio_citas boolean,
               ultimo_resumen jsonb, nombre_visible text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede ver el equipo comercial' using errcode = '42501';
  end if;
  return query
    select c.user_id, u.email::text, c.activo, c.ve_todos, c.creado_en, c.actualizado_en,
           (select count(*)::int from public.comercial_referidos r where r.responsable_id = c.user_id),
           c.recibe_resumen, c.recordatorio_citas,
           (select jsonb_build_object('fecha', e.fecha, 'estado', e.estado, 'cifras', e.cifras, 'error', e.error,
                                      'creado_en', e.created_at)
              from public.correos_comerciales e
             where e.user_id = c.user_id and e.tipo = 'resumen'
             order by e.created_at desc limit 1),
           c.nombre_visible
      from public.usuarios_comerciales c join auth.users u on u.id = c.user_id
     order by c.activo desc, u.email;
end;
$$;

-- El super_admin cambia el nombre visible de un comercial (vacío = volver
-- a mostrar el correo). Queda en el historial del rol comercial.
create or replace function public.cambiar_nombre_comercial(p_usuario uuid, p_nombre text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.usuarios_comerciales;
  v_nombre text := nullif(regexp_replace(btrim(coalesce(p_nombre, '')), '\s+', ' ', 'g'), '');
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cambiar el nombre del equipo comercial' using errcode = '42501';
  end if;
  if v_nombre is not null and length(v_nombre) not between 2 and 60 then
    raise exception 'El nombre visible debe tener entre 2 y 60 caracteres' using errcode = '22023';
  end if;
  select * into v from public.usuarios_comerciales where user_id = p_usuario for update;
  if not found then
    raise exception 'Esa persona no es del equipo comercial' using errcode = 'P0002';
  end if;
  if v.nombre_visible is not distinct from v_nombre then
    raise exception 'No hay cambios para guardar' using errcode = '22023';
  end if;
  update public.usuarios_comerciales
     set nombre_visible = v_nombre, actualizado_por = auth.uid(), actualizado_en = now()
   where user_id = p_usuario;
  insert into public.usuarios_comerciales_historial (user_id, correo, usuario_id, usuario_correo, accion, detalle)
  values (p_usuario, (select u.email from auth.users u where u.id = p_usuario), auth.uid(), auth.jwt() ->> 'email',
          'Nombre visible cambiado',
          jsonb_build_object('nombre_visible', jsonb_build_object('antes', v.nombre_visible, 'despues', v_nombre)));
end;
$$;

revoke all on function public.comercial_equipo()                           from public, anon;
revoke all on function public.listar_comerciales()                         from public, anon;
revoke all on function public.cambiar_nombre_comercial(uuid, text)         from public, anon;
grant execute on function public.comercial_equipo()                           to authenticated;
grant execute on function public.listar_comerciales()                         to authenticated;
grant execute on function public.cambiar_nombre_comercial(uuid, text)         to authenticated;

-- ----- 4. Diagnóstico
create or replace function public.diagnostico()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select jsonb_build_object(
    'tablas', (
      select jsonb_agg(jsonb_build_object(
        'nombre', t.nombre,
        'existe', c.oid is not null,
        'rls', coalesce(c.relrowsecurity, false),
        'politicas', (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t.nombre),
        'anon_lee', case when c.oid is not null then has_table_privilege('anon', c.oid, 'SELECT') end
      ) order by t.orden)
      from unnest(array['super_admins','reglas_programa','reglas_historial','referentes','referentes_historial',
                        'planes','referidos','pagos','referidos_historial','registros_intentos',
                        'telefonos_bloqueados','ejecuciones_cruce','errores_sistema','resumenes_admin',
                        'lotes_activaciones','lotes_activaciones_filas','activaciones','activaciones_vinculos',
                        'notas_ajuste_pago','bitacora_activaciones','dominios_correo_temporales',
                        'comercial_referidos','comercial_notas','comercial_citas','comercial_historial','comercial_plantillas',
                        'usuarios_comerciales','usuarios_comerciales_historial','comercial_pagos_informados',
                        'correos_comerciales'])
           with ordinality as t(nombre, orden)
      left join pg_class c on c.relname = t.nombre and c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
    ),
    'columnas_faltantes', (
      select coalesce(jsonb_agg(x.col order by x.col), '[]'::jsonb)
      from unnest(array[
        'referentes.suspendido','referentes.correo_identidad','referentes.dropi_normalizada',
        'referentes.version_terminos','referentes.version_politica',
        'referidos.correo_identidad','referidos.dropi_normalizada','referidos.confirmado_en',
        'referidos.vence_en','referidos.vencido_en','referidos.cliente_previo','referidos.fecha_activacion',
        'referidos.activo_desde','referidos.bono_fijado_en','referidos.fecha_por_pagar',
        'referidos_historial.motivo','referentes.identificadores','referidos.identificadores',
        'referidos.hoja_identificadores','referidos.revision','referidos.es_referente',
        'referentes.telefono_pais','referidos.telefono_pais','referidos.correo_oculto','registros_intentos.tipo',
        'referidos.pagado_con_riesgo_en','referidos.riesgo_revisado_en','super_admins.recibe_resumen',
        'reglas_programa.valor_smmlv','referidos.aviso_por_pagar_en','activaciones.identificadores',
        'activaciones.referido_elegido','lotes_activaciones.requiere_aprobacion','bitacora_activaciones.navegador',
        'referidos.nombre_parcial','reglas_programa.comercial_por_defecto','reglas_programa.comercial_horas_contactar',
        'comercial_referidos.plazo_desde','reglas_programa.comercial_dias_activacion',
        'reglas_programa.comercial_intentos_no_contesta','comercial_referidos.etapa_previa',
        'comercial_referidos.intentos_sin_respuesta','usuarios_comerciales.recibe_resumen',
        'usuarios_comerciales.recordatorio_citas','usuarios_comerciales.nombre_visible'
      ]) as x(col)
      where not exists (
        select 1 from information_schema.columns ic
        where ic.table_schema = 'public'
          and ic.table_name = split_part(x.col, '.', 1)
          and ic.column_name = split_part(x.col, '.', 2)
      )
    ),
    'funciones', (
      select jsonb_agg(jsonb_build_object(
        'nombre', f.nombre,
        'existe', exists (select 1 from pg_proc p where p.proname = f.nombre and p.pronamespace = 'public'::regnamespace)
      ) order by f.orden)
      from unnest(array[
        'es_super_admin','referente_habilitado','reglas','dominio_excluido','normalizar_telefono',
        'normalizar_correo_identidad','normalizar_dropi','normalizar_nombre_plan','buscar_plan_id',
        'generar_codigo_referente','crear_referente_desde_auth','identidad_ocupada','bloquear_identidad',
        'validar_nuevo_referido','calcular_bono_referido','recalcular_por_planes','recalcular_por_reglas',
        'registrar_historial_referido','registrar_historial_reglas','revisar_vencimientos',
        'registrar_intento_referido','confirmar_referido','editar_referido','volver_a_usar_hoja',
        'suspender_referente','reactivar_referente','actualizar_reglas','registrar_pago',
        'normalizar_dropi_telefono','identificadores_persona','validar_identidad_referente','estado_identidad_referente',
        'celular_pais','telefono_es_falso','problema_telefono','validar_telefono','telefonos_sospechosos',
        'ocultar_correo','registrar_intento','iniciar_cruce','terminar_cruce',
        'revisar_riesgo_pago','cambiar_resumen_admin','destinatarios_resumen_admin',
        'bitacora_solo_insercion','anotar_bitacora','validar_activacion','aplicar_activacion','soltar_vinculos',
        'crear_activacion','previsualizar_activacion','editar_activacion','previsualizar_edicion_activacion',
        'crear_lote_activaciones','registrar_archivo_lote','agregar_filas_lote','simular_lote','aprobar_lote',
        'confirmar_lote','procesar_lote','revertir_lote','descartar_lote','resolver_nota_ajuste',
        'archivos_activaciones_por_borrar','marcar_archivos_borrados','marcar_revision_sin_hoja','vincular_referido_nuevo',
        'problema_correo','problema_celular_libre','problema_contacto_activacion','registrar_intento_rechazado',
        'comercial_tiene_activacion','comercial_sincronizar_activacion','comercial_cambiar_etapa','comercial_registrar_nota',
        'comercial_fijar_seguimiento','comercial_agendar_cita','comercial_cambiar_cita','comercial_pasar_no_efectivo',
        'comercial_reactivar','comercial_metricas','comercial_grupo_etapa',
        'comercial_guardar_plantilla','comercial_equipo','comercial_etapa_automatica','comercial_lista','comercial_ficha',
        'comercial_cita_ics','comercial_puede_ver','es_comercial','asignar_comercial','cambiar_comercial','listar_comerciales',
        'comercial_informar_pago','comercial_descartar_pago_informado',
        'comercial_vence_en','comercial_asignar_pendientes','comercial_cambiar_responsable',
        'actualizar_reglas_comercial','comercial_alertas_resumen','comercial_destinatarios_resumen','comercial_resumen_de',
        'comercial_recordatorios_pendientes','cambiar_correos_comercial','cambiar_nombre_comercial',
        'borrar_referido','borrar_referente'
      ]) with ordinality as f(nombre, orden)
    ),
    'disparadores', (
      select jsonb_agg(jsonb_build_object(
        'nombre', d.nombre,
        'existe', exists (select 1 from pg_trigger g where g.tgname = d.nombre and not g.tgisinternal)
      ) order by d.orden)
      from unnest(array[
        'al_crear_usuario','referidos_alta_validar','referidos_calcular_bono','referidos_historial_cambios',
        'planes_recalcular','reglas_recalcular','reglas_historial_cambios','reglas_no_borrar',
        'referidos_updated_at','referentes_updated_at','planes_updated_at','reglas_updated_at','referentes_identidad',
        'referentes_a_telefono','referidos_a_telefono','activaciones_validar','bitacora_no_editar',
        'bitacora_no_vaciar','referidos_vinculo_activacion','referidos_alta_comercial','activaciones_vinculos_comercial',
        'activaciones_comercial','comercial_historial_no_editar','referidos_comercial_cliente_previo'
      ]) with ordinality as d(nombre, orden)
    ),
    'reglas', (select to_jsonb(r) - 'id' from public.reglas_programa r where r.id),
    'bucket', (
      select jsonb_build_object(
        'publico', b.public, 'limite', b.file_size_limit, 'tipos', to_jsonb(b.allowed_mime_types))
      from storage.buckets b where b.id = 'soportes-pagos'
    ),
    'politica_storage', exists (
      select 1 from pg_policies
      where schemaname = 'storage' and tablename = 'objects'
        and policyname = 'soportes: ver los propios o super_admin'
    ),
    'bucket_activaciones', (
      select jsonb_build_object(
        'publico', b.public, 'limite', b.file_size_limit, 'tipos', to_jsonb(b.allowed_mime_types))
      from storage.buckets b where b.id = 'activaciones-cargas'
    ),
    'politica_storage_activaciones', exists (
      select 1 from pg_policies
      where schemaname = 'storage' and tablename = 'objects'
        and policyname = 'activaciones: solo super_admin'
    ),
    -- ¿La bitácora es de solo inserción? (nadie tiene permiso de cambiarla)
    'bitacora_protegida', (
      not has_table_privilege('authenticated', 'public.bitacora_activaciones', 'UPDATE')
      and not has_table_privilege('authenticated', 'public.bitacora_activaciones', 'DELETE')
      and not has_table_privilege('service_role', 'public.bitacora_activaciones', 'UPDATE')
      and not has_table_privilege('service_role', 'public.bitacora_activaciones', 'DELETE')
      and not has_table_privilege('service_role', 'public.bitacora_activaciones', 'TRUNCATE')
      and exists (select 1 from pg_trigger g where g.tgname = 'bitacora_no_editar' and not g.tgisinternal)
    ),
    'super_admins', (select count(*) from public.super_admins)
  );
$$;

revoke all on function public.diagnostico() from public, anon, authenticated;
grant execute on function public.diagnostico() to service_role;

-- Que PostgREST vea las funciones nuevas de inmediato
notify pgrst, 'reload schema';

-- =====================================================================
--  VERIFICACIÓN (solo lectura). Se ve al final de la ejecución; también
--  se puede pegar y correr sola. Cada fila debe salir ok = true.
-- =====================================================================
select x.que, x.ok from (values
  ('1. aplicar_cruce eliminada',
     to_regprocedure('public.aplicar_cruce(jsonb)') is null),
  ('2. borrar_referido existe',
     to_regprocedure('public.borrar_referido(uuid,text,text,text)') is not null),
  ('2. borrar_referente existe',
     to_regprocedure('public.borrar_referente(uuid,text,text,text)') is not null),
  ('2. sin borrados masivos',
     not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace
                  and proname in ('reinicio_total', 'reiniciar_activaciones', 'borrar_referidos_prueba'))),
  ('2. borrado: nadie con clave lo ejecuta (anon, authenticated, service_role)',
     not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) r(rol),
                        unnest(array['public.borrar_referido(uuid,text,text,text)', 'public.borrar_referente(uuid,text,text,text)',
                                     'public.borrado_controlado_referidos(uuid[],text,text,text)',
                                     'public.borrado_controlado_validar(text,text,text,text,text)']) f(fn)
                  where has_function_privilege(r.rol, f.fn, 'EXECUTE'))),
  ('3. columna usuarios_comerciales.nombre_visible',
     exists (select 1 from information_schema.columns where table_schema = 'public'
              and table_name = 'usuarios_comerciales' and column_name = 'nombre_visible')),
  ('3. comercial_equipo devuelve nombre_visible',
     exists (select 1 from pg_proc where oid = to_regprocedure('public.comercial_equipo()')
              and 'nombre_visible' = any(proargnames))),
  ('3. listar_comerciales devuelve nombre_visible',
     exists (select 1 from pg_proc where oid = to_regprocedure('public.listar_comerciales()')
              and 'nombre_visible' = any(proargnames))),
  ('3. cambiar_nombre_comercial: authenticated sí, anon no',
     has_function_privilege('authenticated', 'public.cambiar_nombre_comercial(uuid,text)', 'EXECUTE')
     and not has_function_privilege('anon', 'public.cambiar_nombre_comercial(uuid,text)', 'EXECUTE')),
  ('3. consultor@atomsolutionsdata.com se ve como «Consultor ATOM» (false = no es del equipo comercial todavía)',
     exists (select 1 from public.usuarios_comerciales c join auth.users u on u.id = c.user_id
              where lower(u.email) = 'consultor@atomsolutionsdata.com' and c.nombre_visible = 'Consultor ATOM')),
  ('4. diagnóstico: sin columnas faltantes',
     (public.diagnostico() -> 'columnas_faltantes') = '[]'::jsonb),
  ('4. diagnóstico: sin funciones faltantes',
     not exists (select 1 from jsonb_array_elements(public.diagnostico() -> 'funciones') e where not (e ->> 'existe')::boolean))
) as x(que, ok);
