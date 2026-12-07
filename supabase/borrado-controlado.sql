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
