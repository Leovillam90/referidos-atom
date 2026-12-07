-- =====================================================================
--  BORRAR REFERIDOS DE PRUEBA (con sus activaciones vinculadas)
-- ---------------------------------------------------------------------
--  Para qué: quitar de la base referidos que se crearon como PRUEBA.
--  Un DELETE directo falla si alguno quedó asociado a una activación
--  (activaciones_vinculos y activaciones.referido_id no dejan borrar).
--
--  Qué hace public.borrar_referidos_prueba(ids, justificación, responsable, confirmación):
--    • Revisa cada activación asociada a esos referidos (por vínculo o
--      porque es su "referido asociado"):
--        - Si SOLO toca referidos de la lista (era una activación de
--          prueba) → se ANULA como lo hace la app (se revierte lo que
--          cambió y se suelta el vínculo), queda sin referido asociado y
--          se anota "anulacion" en la bitácora. Las activaciones nunca se
--          borran: queda anulada.
--        - Si también toca referidos que NO están en la lista (una
--          activación real) → NO se anula: solo se le quita el referido
--          de prueba y se anota "referido_borrado" en la bitácora.
--    • Borra los referidos (su historial y su ficha comercial se borran
--      con ellos).
--    • Deja un registro "borrado_referidos_prueba" en la bitácora con la
--      justificación y la lista de referidos borrados (nombre y correo).
--    • Se NIEGA si algún id no existe, si algún referido ya tiene un pago
--      o si tiene notas de ajuste de pago.
--    • Todo o nada: si algo falla, no se borra ni se anula nada.
--
--  Solo se puede ejecutar desde el SQL Editor (dueño de la base): nadie
--  la puede llamar desde la app ni con las claves.
-- =====================================================================

create or replace function public.borrar_referidos_prueba(
  p_ids uuid[], p_justificacion text, p_responsable text, p_confirmacion text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_existentes int;
  v_pagados int;
  v_notas int;
  v_correo text;
  v_borrados jsonb;
  v_anuladas jsonb := '[]'::jsonb;
  v_desvinculadas jsonb := '[]'::jsonb;
  v_otros int;
  v_n int;
  a public.activaciones;
begin
  if coalesce(p_confirmacion, '') <> 'BORRAR REFERIDOS DE PRUEBA' then
    raise exception 'Para confirmar, el cuarto dato debe ser exactamente: BORRAR REFERIDOS DE PRUEBA' using errcode = '22023';
  end if;
  if length(trim(coalesce(p_justificacion, ''))) < 15 then
    raise exception 'La justificación es obligatoria (mínimo 15 caracteres)' using errcode = '22023';
  end if;
  if length(trim(coalesce(p_responsable, ''))) < 3 then
    raise exception 'Escribe quién hace el borrado (tu correo)' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct i), '{}'::uuid[]) into v_ids from unnest(p_ids) i where i is not null;
  if cardinality(v_ids) = 0 then
    raise exception 'No hay referidos para borrar' using errcode = '22023';
  end if;
  v_correo := coalesce(auth.jwt() ->> 'email', trim(p_responsable));

  -- Nadie crea, edita ni procesa activaciones mientras tanto
  lock table public.activaciones, public.activaciones_vinculos, public.notas_ajuste_pago in exclusive mode;

  select count(*) into v_existentes from (select 1 from public.referidos where id = any(v_ids) for update) t;
  if v_existentes <> cardinality(v_ids) then
    raise exception 'No se borra nada: % de los % id(s) no existen', cardinality(v_ids) - v_existentes, cardinality(v_ids)
      using errcode = '22023';
  end if;
  select count(*) into v_pagados from public.referidos
   where id = any(v_ids) and (pago_id is not null or estado_bono = 'pagado');
  if v_pagados > 0 then
    raise exception 'No se borra nada: % referido(s) ya tienen un pago registrado', v_pagados using errcode = '22023';
  end if;
  select count(*) into v_notas from public.notas_ajuste_pago where referido_id = any(v_ids);
  if v_notas > 0 then
    raise exception 'No se borra nada: hay % nota(s) de ajuste de pago de estos referidos', v_notas using errcode = '22023';
  end if;

  -- Los cambios de los referidos quedan con este motivo, sin registros
  -- sueltos en la bitácora de activaciones
  perform set_config('app.activaciones', 'si', true);
  perform set_config('app.motivo', trim(p_justificacion), true);

  -- 1. Activaciones asociadas a estos referidos
  for a in
    select * from public.activaciones c
     where c.referido_id = any(v_ids)
        or exists (select 1 from public.activaciones_vinculos l where l.activacion_id = c.id and l.referido_id = any(v_ids))
     order by c.creado_en
       for update
  loop
    -- ¿Toca referidos que NO se van a borrar?
    select count(*) into v_otros from (
      select l.referido_id from public.activaciones_vinculos l
       where l.activacion_id = a.id and l.referido_id <> all(v_ids)
      union
      select a.referido_id where a.referido_id is not null and a.referido_id <> all(v_ids)
    ) t;

    if v_otros = 0 then
      -- Activación de prueba: se anula como en la app (aplicar_activacion
      -- revierte lo que cambió y suelta los vínculos) y queda sin referido
      if a.estado <> 'anulado' then
        perform set_config('app.accion', 'Borrado de referidos de prueba: anulación', true);
        update public.activaciones set estado = 'anulado', actualizado_por = auth.uid() where id = a.id;
        perform public.aplicar_activacion(a.id);
      end if;
      delete from public.activaciones_vinculos where activacion_id = a.id;
      update public.activaciones set referido_id = null, actualizado_por = auth.uid()
       where id = a.id and referido_id is not null;
      insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, activacion_id, lote_id, referido_id, antes, despues, justificacion)
      values (auth.uid(), v_correo,
              case when a.estado <> 'anulado' then 'anulacion' else 'referido_borrado' end,
              a.id, a.lote_id, a.referido_id, public.foto_activacion(a),
              jsonb_build_object('estado', 'anulado', 'referido_id', null,
                                 'motivo', 'Borrado de referidos de prueba', 'responsable', trim(p_responsable)),
              left(trim(p_justificacion), 2000));
      v_anuladas := v_anuladas || jsonb_build_object('activacion_id', a.id, 'buyer_email', a.buyer_email,
                                                     'ya_estaba_anulada', a.estado = 'anulado');
    else
      -- Activación real que también tocó un referido de prueba: no se
      -- anula, solo se le quita ese referido
      delete from public.activaciones_vinculos where activacion_id = a.id and referido_id = any(v_ids);
      get diagnostics v_n = row_count;
      if a.referido_id = any(v_ids) then
        update public.activaciones set referido_id = null, referido_elegido = false, actualizado_por = auth.uid()
         where id = a.id;
      end if;
      insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, activacion_id, lote_id, referido_id, antes, despues, justificacion)
      values (auth.uid(), v_correo, 'referido_borrado', a.id, a.lote_id, a.referido_id, public.foto_activacion(a),
              jsonb_build_object('vinculos_quitados', v_n,
                                 'referido_id', case when a.referido_id = any(v_ids) then null else a.referido_id end,
                                 'motivo', 'Borrado de referidos de prueba: la activación se conserva',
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
    from public.referidos x where x.id = any(v_ids);
  delete from public.referidos where id = any(v_ids);

  -- 3. Un registro con el resumen
  insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, antes, despues, justificacion)
  values (auth.uid(), v_correo, 'borrado_referidos_prueba',
          jsonb_build_object('referidos', v_borrados),
          jsonb_build_object('referidos_borrados', cardinality(v_ids),
                             'activaciones_anuladas', v_anuladas,
                             'activaciones_conservadas_sin_el_referido', v_desvinculadas,
                             'responsable', trim(p_responsable)),
          left(trim(p_justificacion), 2000));

  return jsonb_build_object(
    'referidos_borrados', cardinality(v_ids),
    'activaciones_anuladas', v_anuladas,
    'activaciones_conservadas_sin_el_referido', v_desvinculadas
  );
end;
$$;

-- Solo el dueño de la base (SQL Editor) la puede ejecutar
revoke all on function public.borrar_referidos_prueba(uuid[], text, text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
--  Uso (SQL Editor). Primero MIRA qué se va a borrar:
--
--    select x.id, x.nombre, x.correo, x.estado_bono,
--           (select count(*) from public.activaciones_vinculos l where l.referido_id = x.id) as vinculos
--      from public.referidos x
--     where x.id in ('13a9f41e-4993-49cc-ab06-230e1925b511' /*, ... */);
--
--  Luego bórralos:
--
--    select public.borrar_referidos_prueba(
--      array['13a9f41e-4993-49cc-ab06-230e1925b511' /*, ... */]::uuid[],
--      'Referidos creados como prueba antes de salir a producción',
--      'tu-correo@empresa.co',
--      'BORRAR REFERIDOS DE PRUEBA');
-- ---------------------------------------------------------------------
