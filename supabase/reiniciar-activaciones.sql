-- =====================================================================
--  REINICIO DE ACTIVACIONES (borra TODO lo cargado en el módulo)
-- ---------------------------------------------------------------------
--  Para qué: las activaciones y lotes cargados eran PRUEBAS y se van a
--  volver a cargar.
--
--  Qué hace public.reiniciar_activaciones():
--    • Borra todas las activaciones, sus vínculos con referidos, los
--      lotes y sus filas.
--    • Devuelve cada referido afectado a como estaba ANTES de la
--      activación (la "foto" guardada en activaciones_vinculos) y la
--      base recalcula su estado y su bono con las reglas ACTUALES.
--      Los referidos con una excepción manual hecha a mano no se tocan
--      (solo se sueltan de la activación) y se cuentan en el resultado.
--    • NO borra referentes, referidos, pagos ni planes.
--    • Deja UN registro "reinicio_activaciones" en la bitácora con la
--      justificación. Los registros anteriores de la bitácora se conservan.
--    • Se NIEGA a ejecutarse si algún referido asociado a una activación
--      ya tiene un pago (o hay notas de ajuste de pago de una activación).
--    • Todo o nada: si algo falla, no se borra nada.
--
--  Los ARCHIVOS del bucket "activaciones-cargas" NO se pueden borrar con
--  SQL (Supabase lo impide: se borran con la API o el panel). La función
--  devuelve la lista de rutas; bórralos en Supabase → Storage →
--  activaciones-cargas (ver el paso 4 abajo).
--
--  Solo se puede ejecutar desde el SQL Editor (dueño de la base): nadie
--  la puede llamar desde la app ni con las claves.
-- =====================================================================

create or replace function public.reiniciar_activaciones(p_justificacion text, p_responsable text, p_confirmacion text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pagados int;
  v_notas int;
  v_activaciones int;
  v_lotes int;
  v_filas int;
  v_vinculos int;
  v_manuales int;
  v_referidos uuid[];
  v_archivos text[];
  a record;
begin
  if coalesce(p_confirmacion, '') <> 'BORRAR TODAS LAS ACTIVACIONES' then
    raise exception 'Para confirmar, el tercer dato debe ser exactamente: BORRAR TODAS LAS ACTIVACIONES' using errcode = '22023';
  end if;
  if length(trim(coalesce(p_justificacion, ''))) < 15 then
    raise exception 'La justificación es obligatoria (mínimo 15 caracteres)' using errcode = '22023';
  end if;
  if length(trim(coalesce(p_responsable, ''))) < 3 then
    raise exception 'Escribe quién hace el reinicio (tu correo)' using errcode = '22023';
  end if;

  -- Nadie carga, edita ni procesa activaciones mientras tanto
  lock table public.lotes_activaciones, public.lotes_activaciones_filas, public.activaciones,
             public.activaciones_vinculos, public.notas_ajuste_pago in exclusive mode;

  -- 1. ¿Algún referido de estas activaciones ya se pagó? → no se hace nada
  select count(distinct x.id) into v_pagados
    from public.referidos x
   where (x.pago_id is not null or x.estado_bono = 'pagado')
     and (x.id in (select l.referido_id from public.activaciones_vinculos l)
          or x.id in (select c.referido_id from public.activaciones c where c.referido_id is not null));
  if v_pagados > 0 then
    raise exception 'No se puede reiniciar: % referido(s) asociados a activaciones ya tienen un pago registrado', v_pagados
      using errcode = '22023';
  end if;
  select count(*) into v_notas from public.notas_ajuste_pago where activacion_id is not null;
  if v_notas > 0 then
    raise exception 'No se puede reiniciar: hay % nota(s) de ajuste de pago de activaciones (implican bonos pagados)', v_notas
      using errcode = '22023';
  end if;

  -- Contexto: los cambios de los referidos quedan en su historial con este
  -- motivo, pero NO generan registros sueltos en la bitácora de activaciones
  perform set_config('app.activaciones', 'si', true);
  perform set_config('app.accion', 'Reinicio de activaciones', true);
  perform set_config('app.motivo', trim(p_justificacion), true);

  select count(*) into v_activaciones from public.activaciones;
  select count(*) into v_lotes from public.lotes_activaciones;
  select count(*) into v_filas from public.lotes_activaciones_filas;
  select count(*) into v_vinculos from public.activaciones_vinculos;
  select coalesce(array_agg(distinct l.referido_id), '{}'::uuid[]) into v_referidos from public.activaciones_vinculos l;
  -- Con excepción manual hecha a mano: se sueltan, pero no se tocan
  select count(*) into v_manuales
    from public.activaciones_vinculos l join public.referidos x on x.id = l.referido_id
   where x.editado_manual and not l.por_reembolso;
  select coalesce(array_agg(l.archivo_path order by l.creado_en), '{}'::text[]) into v_archivos
    from public.lotes_activaciones l
   where l.archivo_path is not null and l.archivo_borrado_en is null;

  -- 2. Cada referido vuelve a como estaba antes de su activación
  --    (soltar_vinculos restaura la foto y borra el vínculo)
  for a in select id from public.activaciones order by creado_en loop
    perform public.soltar_vinculos(a.id, true);
  end loop;

  -- 3. Se recalculan con las reglas actuales (los que no tienen excepción manual)
  update public.referidos
     set plan_hoja = plan_hoja
   where id = any(v_referidos) and not editado_manual and estado_bono <> 'pagado';

  -- 4. Se borra lo cargado (en este orden por las llaves foráneas)
  delete from public.activaciones_vinculos;
  delete from public.activaciones;
  delete from public.lotes_activaciones_filas;
  delete from public.lotes_activaciones;

  -- 5. Un único registro en la bitácora (los anteriores se conservan)
  insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, antes, despues, justificacion)
  values (
    auth.uid(),
    coalesce(auth.jwt() ->> 'email', trim(p_responsable)),
    'reinicio_activaciones',
    jsonb_build_object('activaciones', v_activaciones, 'lotes', v_lotes, 'filas_de_lotes', v_filas,
                       'vinculos', v_vinculos, 'archivos_en_bucket', cardinality(v_archivos)),
    jsonb_build_object('referidos_restaurados', cardinality(v_referidos) - v_manuales,
                       'referidos_con_excepcion_manual_sin_tocar', v_manuales,
                       'responsable', trim(p_responsable)),
    left(trim(p_justificacion), 2000)
  );

  return jsonb_build_object(
    'activaciones_borradas', v_activaciones,
    'lotes_borrados', v_lotes,
    'filas_de_lotes_borradas', v_filas,
    'referidos_restaurados', cardinality(v_referidos) - v_manuales,
    'referidos_con_excepcion_manual_sin_tocar', v_manuales,
    'archivos_por_borrar_en_storage', to_jsonb(v_archivos)
  );
end;
$$;

-- Solo el dueño de la base (SQL Editor) la puede ejecutar
revoke all on function public.reiniciar_activaciones(text, text, text) from public, anon, authenticated, service_role;
