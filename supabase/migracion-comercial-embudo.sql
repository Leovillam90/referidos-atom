-- =====================================================================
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

-- ----- reglas
-- Gestión comercial (se cambian en /admin/reglas → Gestión comercial):
--   comercial_por_defecto           → correo del comercial al que se asigna
--                                     todo referido nuevo (vacío = nadie:
--                                     quedan «Sin asignar»)
--   comercial_horas_contactar       → Nuevo → Contactado (horas desde la asignación)
--   comercial_dias_agendar          → Contactado → Agendado (días)
--   comercial_horas_presentacion    → Agendado: horas después de la cita para
--                                     marcar la presentación
--   comercial_dias_activacion       → En activación: días para activarse
--   comercial_intentos_no_contesta  → WhatsApp sin respuesta (en días
--                                     distintos) para SUGERIR «No contesta»
-- La PRIMERA vez que se agregan, el comercial por defecto queda en
-- consultor@atomsolutionsdata.com. Al re-ejecutar no se vuelve a cambiar.
do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'reglas_programa' and column_name = 'comercial_por_defecto') then
    alter table public.reglas_programa add column comercial_por_defecto text
      check (comercial_por_defecto is null or (length(comercial_por_defecto) <= 254
             and comercial_por_defecto ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'));
    update public.reglas_programa set comercial_por_defecto = 'consultor@atomsolutionsdata.com' where id;
  end if;
end $$;
alter table public.reglas_programa add column if not exists comercial_horas_contactar int not null default 72
  check (comercial_horas_contactar between 1 and 720);
alter table public.reglas_programa add column if not exists comercial_dias_agendar int not null default 5
  check (comercial_dias_agendar between 1 and 60);
alter table public.reglas_programa add column if not exists comercial_horas_presentacion int not null default 24
  check (comercial_horas_presentacion between 1 and 240);
alter table public.reglas_programa add column if not exists comercial_dias_activacion int not null default 15
  check (comercial_dias_activacion between 1 and 90);
alter table public.reglas_programa add column if not exists comercial_intentos_no_contesta int not null default 3
  check (comercial_intentos_no_contesta between 1 and 10);

-- ----- recalcular
drop trigger if exists reglas_recalcular on public.reglas_programa;
create trigger reglas_recalcular
  after update of dias_vigencia_registro, dias_permanencia_para_pagar, confirmacion_referido_por_correo,
                  dominios_excluidos, max_registros_por_link_por_hora, valor_smmlv
  on public.reglas_programa
  for each statement execute function public.recalcular_por_reglas();

-- ----- comercial
-- =====================================================================
--  GESTIÓN COMERCIAL (/admin/comercial) — super_admin y equipo comercial
-- ---------------------------------------------------------------------
--  El equipo de ATOM escribe por WhatsApp (único canal), agenda la
--  presentación y acompaña a cada referido hasta que queda ACTIVADO por el
--  módulo de Activaciones; ahí termina la gestión. Todo queda registrado.
--  Los referentes NO ven nada de esto.
--
--  Quién ve qué:
--    super_admin → todo (también el estado del bono en la lista).
--    comercial   → SOLO sus referidos asignados (responsable = él), o
--                  todos si el super_admin le activó "ve_todos". Ve nombre,
--                  correo, celular, plan, etapa, notas, citas, historial
--                  comercial y el nombre del referente. NO ve bonos, montos,
--                  pagos, activaciones, bitácora ni configuración.
--  La app lee con comercial_lista() y comercial_ficha(), que filtran por
--  rol y asignación DENTRO de la base; RLS hace lo mismo en las tablas.
--  Nadie escribe directo: todo pasa por las funciones de abajo.
--
--  Tablas:
--    comercial_referidos  → la ficha comercial (una por referido): etapa,
--                           responsable, plazos, intentos de WhatsApp
--    comercial_notas      → WhatsApp («¿Qué pasó?») y notas internas
--                           (las llamadas son de la versión anterior)
--    comercial_citas      → citas de presentación y de capacitación
--    comercial_historial  → TODO lo que pasa (solo inserción)
--    comercial_plantillas → mensajes de WhatsApp editables (solo super_admin)
--    comercial_pagos_informados → «el referido ya pagó»: aviso del equipo
--                           para que un super_admin registre la activación
--
--  Asignación: todo referido nuevo se asigna SOLO al comercial por defecto
--  (reglas_programa.comercial_por_defecto). Si no hay uno activo queda
--  «Sin asignar» y el resumen diario lo avisa. Solo el super_admin cambia
--  el responsable, con motivo (comercial_cambiar_responsable). Los que ya
--  eran clientes no se asignan y el comercial no los ve.
--
--  Embudo (en este orden; el servidor rechaza cualquier otro salto y no
--  se retrocede):
--    nuevo → contactado          al marcar «respondió» o «interesado» después
--                                de escribir por WhatsApp (plazo: horas_contactar
--                                desde la asignación)
--    contactado → agendado       solo al agendar la cita de presentación
--                                (plazo: dias_agendar)
--    agendado → presentacion_hecha  después de la hora de la cita (plazo:
--                                horas_presentacion después de la cita)
--    presentacion_hecha → en_activacion  (plazo: dias_activacion)
--    en_activacion → activado    SOLO automático: el super_admin registra la
--                                activación en el módulo de Activaciones
--    activado → capacitacion_agendada  al agendar la capacitación (opcional)
--    capacitacion_agendada → capacitado  después de la hora de la cita
--    activado → no_requiere_capacitacion  cierre exitoso sin capacitación
--  Finales (solo lectura): capacitado y no_requiere_capacitacion.
--  Después de «activado» el comercial solo gestiona la capacitación.
--
--  No efectivos (desde cualquier etapa ANTES de «activado»; se guarda la
--  etapa en que estaba en etapa_previa, para «Reactivar» y las métricas):
--    no_contesta      3 WhatsApp sin respuesta en días distintos (el sistema
--                     lo SUGIERE, el comercial confirma)
--    no_interesado    motivo: precio | otra_herramienta | no_vende_dropi | otro
--    no_asistio       nota obligatoria
--    no_se_activo     motivo (texto) obligatorio
--    datos_invalidos  nota obligatoria
--    no_contactar     bloquea WhatsApp y citas; solo el super_admin lo reactiva
--  «Reactivar» (nota obligatoria) lo devuelve a su etapa anterior.
--  Vencer un plazo solo ALERTA (semáforo y resumen diario): no cambia nada.
--  Fuera del embudo: ya_cliente (ya era cliente de ATOM; no se le escribe
--  ni se reactiva).
--    • Las etapas AUTOMÁTICAS salen del módulo de activaciones
--      (comercial_etapa_automatica):
--        ya_cliente = asociado a un "cliente previo", o ya era cliente al
--                     registrarse (referidos.cliente_previo);
--        activado   = asociado a una activación nueva.
--      Si esa asociación se revierte, vuelve a la etapa en que estaba.
--    • La etapa comercial NO cambia nada del bono (ninguna función de
--      esta sección escribe en public.referidos).
-- =====================================================================

create table if not exists public.comercial_referidos (
  referido_id            uuid primary key references public.referidos (id) on delete cascade,
  etapa                  text not null default 'nuevo',
  etapa_desde            timestamptz not null default now(),
  -- Etapa en que estaba al registrarse su activación (para volver si se revierte)
  etapa_antes_activacion text,
  -- Etapa del embudo en que estaba al pasar a un no efectivo (para «Reactivar» y las métricas)
  etapa_previa           text,
  -- No efectivo: motivo (solo «No interesado») y nota
  no_efectivo_motivo     text,
  no_efectivo_nota       text check (no_efectivo_nota is null or length(no_efectivo_nota) <= 500),
  responsable_id         uuid references auth.users (id) on delete set null,
  proxima_accion         text check (proxima_accion is null or length(proxima_accion) between 1 and 300),
  proxima_accion_en      timestamptz,
  ultimo_contacto_en     timestamptz,  -- última interacción registrada (nota)
  ultima_gestion_en      timestamptz,  -- última acción de una persona del equipo
  -- Desde cuándo corre el plazo de la etapa actual (asignación o cambio de etapa)
  plazo_desde            timestamptz not null default now(),
  -- WhatsApp sin respuesta, en días distintos (Colombia), desde la última respuesta
  intentos_sin_respuesta int not null default 0 check (intentos_sin_respuesta >= 0),
  intento_ultimo_dia     date,
  creado_en              timestamptz not null default now(),
  actualizado_en         timestamptz not null default now()
);

-- Bases anteriores: la columna llega vacía; al final de esta sección se
-- llena con la fecha de la migración (para que nada aparezca vencido).
alter table public.comercial_referidos add column if not exists plazo_desde timestamptz;
-- Embudo con no efectivos (bases anteriores: «perdido» y «No contactar» se
-- convierten al final de esta sección, una sola vez)
alter table public.comercial_referidos add column if not exists etapa_previa text;
alter table public.comercial_referidos add column if not exists no_efectivo_motivo text;
alter table public.comercial_referidos add column if not exists no_efectivo_nota text
  check (no_efectivo_nota is null or length(no_efectivo_nota) <= 500);
alter table public.comercial_referidos add column if not exists intentos_sin_respuesta int not null default 0
  check (intentos_sin_respuesta >= 0);
alter table public.comercial_referidos add column if not exists intento_ultimo_dia date;

-- Las etapas válidas se fijan al final de la sección (después de convertir
-- los datos de la versión anterior)
alter table public.comercial_referidos drop constraint if exists comercial_referidos_etapa_check;
alter table public.comercial_referidos drop constraint if exists comercial_referidos_etapa_antes_check;
alter table public.comercial_referidos drop constraint if exists comercial_referidos_etapa_previa_check;
alter table public.comercial_referidos drop constraint if exists comercial_referidos_no_efectivo_check;
alter table public.comercial_referidos drop constraint if exists comercial_referidos_accion_check;
alter table public.comercial_referidos add constraint comercial_referidos_accion_check check (
  (proxima_accion is null) = (proxima_accion_en is null));

create index if not exists comercial_referidos_etapa_idx on public.comercial_referidos (etapa);
create index if not exists comercial_referidos_responsable_idx on public.comercial_referidos (responsable_id);
create index if not exists comercial_referidos_accion_idx on public.comercial_referidos (proxima_accion_en)
  where proxima_accion_en is not null;

drop trigger if exists comercial_referidos_actualizado on public.comercial_referidos;

create or replace function public.comercial_marcar_actualizado()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  new.actualizado_en := now();
  return new;
end;
$$;

create trigger comercial_referidos_actualizado
  before update on public.comercial_referidos
  for each row execute function public.comercial_marcar_actualizado();

create table if not exists public.comercial_notas (
  id            uuid primary key default gen_random_uuid(),
  referido_id   uuid not null references public.referidos (id) on delete cascade,
  tipo          text not null check (tipo in ('llamada', 'whatsapp', 'reunion', 'correo')),
  resultado     text not null check (resultado in (
                  'contesto', 'no_contesto', 'mensaje_enviado', 'interesado', 'objecion', 'no_interesado', 'otro')),
  texto         text check (texto is null or length(texto) <= 2000),
  creado_por    uuid references auth.users (id) on delete set null,
  creado_por_correo text,
  creado_en     timestamptz not null default now()
);

create index if not exists comercial_notas_referido_idx on public.comercial_notas (referido_id, creado_en desc);

-- Tipos y resultados nuevos: 'nota' (nota interna) y «¿Qué pasó?» del
-- WhatsApp ('respondio', 'no_respondio', 'interesado', 'no_interesado').
-- Los de la versión anterior (llamadas…) se conservan en el historial,
-- pero las funciones ya no los aceptan.
alter table public.comercial_notas drop constraint if exists comercial_notas_tipo_check;
alter table public.comercial_notas add constraint comercial_notas_tipo_check check (
  tipo in ('llamada', 'whatsapp', 'reunion', 'correo', 'nota'));
alter table public.comercial_notas drop constraint if exists comercial_notas_resultado_check;
alter table public.comercial_notas add constraint comercial_notas_resultado_check check (resultado in (
  'respondio', 'no_respondio', 'interesado', 'no_interesado',
  'contesto', 'no_contesto', 'mensaje_enviado', 'objecion', 'otro'));

create table if not exists public.comercial_citas (
  id              uuid primary key default gen_random_uuid(),
  referido_id     uuid not null references public.referidos (id) on delete cascade,
  tipo            text not null check (tipo in ('presentacion', 'capacitacion')),
  inicio          timestamptz not null,
  duracion_min    int not null default 30 check (duracion_min between 5 and 480),
  responsable_id  uuid references auth.users (id) on delete set null,
  enlace          text check (enlace is null or (length(enlace) <= 500 and enlace ~ '^https://\S+$')),
  notas           text check (notas is null or length(notas) <= 1000),
  estado          text not null default 'agendada' check (estado in ('agendada', 'realizada', 'cancelada', 'no_asistio')),
  realizada_en    timestamptz,
  realizada_por   uuid references auth.users (id) on delete set null,
  creado_por      uuid references auth.users (id) on delete set null,
  creado_en       timestamptz not null default now(),
  actualizado_en  timestamptz not null default now()
);

create index if not exists comercial_citas_referido_idx on public.comercial_citas (referido_id, inicio desc);
create index if not exists comercial_citas_inicio_idx on public.comercial_citas (inicio) where estado = 'agendada';

drop trigger if exists comercial_citas_actualizado on public.comercial_citas;
create trigger comercial_citas_actualizado
  before update on public.comercial_citas
  for each row execute function public.comercial_marcar_actualizado();

-- Historial de la gestión comercial: solo inserción (nadie lo edita ni lo
-- borra; solo se va si se borra el referido completo).
create table if not exists public.comercial_historial (
  id             uuid primary key default gen_random_uuid(),
  referido_id    uuid not null references public.referidos (id) on delete cascade,
  usuario_id     uuid references auth.users (id) on delete set null, -- null = sistema
  usuario_correo text,
  accion         text not null,
  detalle        jsonb not null default '{}'::jsonb,
  creado_en      timestamptz not null default now(),
  -- Orden exacto (varias acciones de una misma operación tienen la misma hora)
  orden          bigint generated always as identity
);

create index if not exists comercial_historial_referido_idx on public.comercial_historial (referido_id, orden desc);
create index if not exists comercial_historial_fecha_idx on public.comercial_historial (creado_en desc);

create or replace function public.comercial_historial_solo_insercion()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  -- Borrado en cascada (se borró el referido): se permite
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception 'El historial comercial no se puede modificar ni borrar' using errcode = '42501';
end;
$$;

drop trigger if exists comercial_historial_no_editar on public.comercial_historial;
create trigger comercial_historial_no_editar
  before update or delete on public.comercial_historial
  for each row execute function public.comercial_historial_solo_insercion();

-- Plantillas de WhatsApp (editables en /admin/comercial/plantillas, solo super_admin).
-- Variables: {nombre} {referente} {plan} {asesor} {fecha_cita} {hora_cita} {enlace} {videos}
create table if not exists public.comercial_plantillas (
  clave          text primary key check (clave in ('primer_contacto', 'recordatorio_cita', 'enviar_videos', 'despues_capacitacion')),
  titulo         text not null check (length(titulo) between 2 and 80),
  texto          text not null check (length(trim(texto)) between 5 and 1000),
  actualizado_por uuid references auth.users (id) on delete set null,
  actualizado_en timestamptz not null default now()
);

insert into public.comercial_plantillas (clave, titulo, texto) values
  ('primer_contacto', 'Primer contacto',
   'Hola {nombre}, te saluda {asesor} del equipo de ATOM. {referente} te recomendó y vimos que te interesa el {plan}. ¿Tienes unos minutos para contarte cómo funciona y resolver tus dudas?'),
  ('recordatorio_cita', 'Recordatorio de cita',
   'Hola {nombre}, te recuerdo nuestra cita del {fecha_cita} a las {hora_cita}. Este es el enlace para conectarte: {enlace}. ¡Nos vemos!'),
  ('enviar_videos', 'Enviar videos',
   'Hola {nombre}, como te comenté, aquí tienes los videos para activar tu cuenta de ATOM paso a paso: {videos}. Si te queda alguna duda, escríbeme por aquí.'),
  ('despues_capacitacion', 'Después de la capacitación',
   'Hola {nombre}, gracias por tu tiempo en la capacitación. Si necesitas ayuda con tu cuenta de ATOM, escríbeme por aquí. ¡Éxitos con tus ventas!')
on conflict (clave) do nothing;

-- Mensajes sugeridos que llegaron después (todas las claves válidas)
alter table public.comercial_plantillas drop constraint if exists comercial_plantillas_clave_check;
alter table public.comercial_plantillas add constraint comercial_plantillas_clave_check check (clave in (
  'primer_contacto', 'agendar_cita', 'recordatorio_cita', 'enviar_videos', 'seguimiento_activacion',
  'ofrecer_capacitacion', 'recordatorio_capacitacion', 'despues_capacitacion'));
insert into public.comercial_plantillas (clave, titulo, texto) values
  ('agendar_cita', 'Agendar la presentación',
   'Hola {nombre}, ¿qué día y a qué hora te queda bien una videollamada de 20 minutos? Te muestro cómo funciona el {plan} de ATOM y resolvemos tus dudas.')
on conflict (clave) do nothing;

-- Embudo: seguimiento de la activación, ofrecer la capacitación y recordarla
insert into public.comercial_plantillas (clave, titulo, texto) values
  ('seguimiento_activacion', 'Seguimiento de la activación',
   'Hola {nombre}, ¿cómo vas con la activación de tu cuenta de ATOM? Si te quedó alguna duda con el registro o el pago, escríbeme y lo resolvemos juntos. Aquí están los videos: {videos}'),
  ('ofrecer_capacitacion', 'Ofrecer la capacitación',
   'Hola {nombre}, ¡bienvenido a ATOM! ¿Quieres que agendemos una capacitación de 30 minutos para sacarle el máximo provecho a tu cuenta? Dime qué día y hora te quedan bien.'),
  ('recordatorio_capacitacion', 'Recordatorio de la capacitación',
   'Hola {nombre}, te recuerdo tu capacitación de ATOM del {fecha_cita} a las {hora_cita}. Este es el enlace para conectarte: {enlace}. ¡Nos vemos!')
on conflict (clave) do nothing;

-- Pagos informados: el equipo comercial avisa que un referido «En
-- activación» ya pagó, para que un super_admin registre su activación en
-- el módulo. El comercial NO crea la activación ni toca el bono. Se cierra
-- sola («atendido») cuando el referido queda asociado a una activación, o
-- la descarta un super_admin. Una sola pendiente por referido.
create table if not exists public.comercial_pagos_informados (
  id                   uuid primary key default gen_random_uuid(),
  referido_id          uuid not null references public.referidos (id) on delete cascade,
  nota                 text check (nota is null or length(nota) <= 500),
  informado_por        uuid references auth.users (id) on delete set null,
  informado_por_correo text,
  informado_en         timestamptz not null default now(),
  estado               text not null default 'pendiente' check (estado in ('pendiente', 'atendido', 'descartado')),
  resuelto_por         uuid references auth.users (id) on delete set null,
  resuelto_por_correo  text,
  resuelto_en          timestamptz,
  activacion_id        uuid,  -- la activación que lo atendió (sin llave: las activaciones nunca se borran)
  motivo_descarte      text check (motivo_descarte is null or length(motivo_descarte) <= 500),
  constraint comercial_pagos_informados_resuelto_check check ((estado = 'pendiente') = (resuelto_en is null))
);

create unique index if not exists comercial_pagos_informados_pendiente_idx
  on public.comercial_pagos_informados (referido_id) where estado = 'pendiente';
create index if not exists comercial_pagos_informados_referido_idx
  on public.comercial_pagos_informados (referido_id, informado_en desc);

-- ---------------------------------------------------------------------
-- Acceso (los usan las políticas RLS: authenticated debe poder ejecutarlas)
-- ---------------------------------------------------------------------

-- ¿El comercial de la consulta ve TODOS los referidos (no solo los asignados)?
create or replace function public.comercial_ve_todos()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select c.ve_todos from public.usuarios_comerciales c
                    where c.user_id = auth.uid() and c.activo), false);
$$;

-- ¿Quien consulta puede ver (y gestionar) este referido en la gestión comercial?
create or replace function public.comercial_puede_ver(p_referido uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- El comercial nunca ve a los que ya eran clientes de ATOM
  select public.es_super_admin()
      or (public.es_comercial() and exists (
            select 1 from public.comercial_referidos c
             where c.referido_id = p_referido and c.etapa <> 'ya_cliente'
               and (public.comercial_ve_todos() or c.responsable_id = auth.uid())));
$$;

-- ¿Este usuario es del equipo (super_admin o comercial activo)? Para elegir responsable.
create or replace function public.comercial_es_del_equipo(p_usuario uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_usuario is not null and (
    exists (select 1 from public.super_admins a where a.user_id = p_usuario)
    or exists (select 1 from public.usuarios_comerciales c where c.user_id = p_usuario and c.activo));
$$;

-- ---------------------------------------------------------------------
-- Funciones internas (no se pueden llamar desde la app)
-- ---------------------------------------------------------------------

-- ¿El referido tiene una activación registrada (no anulada) en el módulo?
create or replace function public.comercial_tiene_activacion(p_referido uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.activaciones_vinculos l
      join public.activaciones a on a.id = l.activacion_id
     where l.referido_id = p_referido and a.estado <> 'anulado');
$$;

-- Etapa que pone el módulo de activaciones (null = ninguna):
--   ya_cliente = asociado a un "cliente previo", o ya era cliente al registrarse
--   activado   = asociado a una activación nueva
create or replace function public.comercial_etapa_automatica(p_referido uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not public.comercial_tiene_activacion(p_referido) then null
    when exists (select 1 from public.activaciones_vinculos l
                   join public.activaciones a on a.id = l.activacion_id
                  where l.referido_id = p_referido and a.estado <> 'anulado' and a.tipo = 'cliente_previo')
      or exists (select 1 from public.referidos x where x.id = p_referido and x.cliente_previo)
      then 'ya_cliente'
    else 'activado'
  end;
$$;

create or replace function public.comercial_anotar(p_referido uuid, p_accion text, p_detalle jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.comercial_historial (referido_id, usuario_id, usuario_correo, accion, detalle)
  values (p_referido, auth.uid(), auth.jwt() ->> 'email', p_accion, coalesce(p_detalle, '{}'::jsonb));
end;
$$;

-- Verifica que quien llama sea super_admin o comercial (y no un referente).
create or replace function public.comercial_exigir_equipo()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not (public.es_super_admin() or public.es_comercial()) then
    raise exception 'Solo el super_admin o el equipo comercial pueden hacer esto' using errcode = '42501';
  end if;
end;
$$;

-- Historial hecho por el SISTEMA (sin usuario): asignación automática, etc.
create or replace function public.comercial_anotar_sistema(p_referido uuid, p_accion text, p_detalle jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.comercial_historial (referido_id, usuario_id, usuario_correo, accion, detalle)
  values (p_referido, null, null, p_accion, coalesce(p_detalle, '{}'::jsonb) || jsonb_build_object('automatico', true));
end;
$$;

-- El comercial por defecto (reglas_programa.comercial_por_defecto), si es
-- del equipo y está activo. null = no hay: los referidos quedan sin asignar.
create or replace function public.comercial_por_defecto_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_correo text := lower(trim(coalesce((public.reglas()).comercial_por_defecto, '')));
  v_uid uuid;
begin
  if v_correo = '' then
    return null;
  end if;
  select u.id into v_uid from auth.users u where lower(u.email) = v_correo limit 1;
  if public.comercial_es_del_equipo(v_uid) then
    return v_uid;
  end if;
  return null;
end;
$$;

-- Grupo de cada etapa (null = no es una etapa):
--   proceso     → nuevo … en_activacion (antes de «activado»)
--   activado    → activado y capacitacion_agendada (solo la capacitación)
--   final       → capacitado y no_requiere_capacitacion (solo lectura)
--   no_efectivo → no_contesta, no_interesado, no_asistio, no_se_activo,
--                 datos_invalidos, no_contactar
--   ya_cliente  → fuera del embudo
create or replace function public.comercial_grupo_etapa(p_etapa text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_etapa in ('nuevo', 'contactado', 'agendado', 'presentacion_hecha', 'en_activacion') then 'proceso'
    when p_etapa in ('activado', 'capacitacion_agendada') then 'activado'
    when p_etapa in ('capacitado', 'no_requiere_capacitacion') then 'final'
    when p_etapa in ('no_contesta', 'no_interesado', 'no_asistio', 'no_se_activo', 'datos_invalidos', 'no_contactar')
      then 'no_efectivo'
    when p_etapa = 'ya_cliente' then 'ya_cliente'
  end;
$$;

-- Hasta cuándo hay plazo para la etapa actual (null = sin plazo):
--   nuevo         → plazo_desde + horas_contactar (desde la asignación)
--   contactado    → plazo_desde + dias_agendar
--   agendado      → hora de la cita de presentación + horas_presentacion
--   en_activacion → plazo_desde + dias_activacion
-- Las demás etapas no tienen plazo. Vencer el plazo solo alerta: no cambia nada.
create or replace function public.comercial_vence_en(p_ficha public.comercial_referidos)
returns timestamptz
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r public.reglas_programa := public.reglas();
  v_cita timestamptz;
begin
  if p_ficha.plazo_desde is null then
    return null;
  end if;
  if p_ficha.etapa = 'nuevo' then
    return p_ficha.plazo_desde + make_interval(hours => r.comercial_horas_contactar);
  elsif p_ficha.etapa = 'contactado' then
    return p_ficha.plazo_desde + make_interval(days => r.comercial_dias_agendar);
  elsif p_ficha.etapa = 'agendado' then
    select min(ci.inicio) into v_cita from public.comercial_citas ci
     where ci.referido_id = p_ficha.referido_id and ci.tipo = 'presentacion' and ci.estado = 'agendada';
    return coalesce(v_cita, p_ficha.plazo_desde) + make_interval(hours => r.comercial_horas_presentacion);
  elsif p_ficha.etapa = 'en_activacion' then
    return p_ficha.plazo_desde + make_interval(days => r.comercial_dias_activacion);
  end if;
  return null;
end;
$$;

-- Asigna al comercial por defecto los referidos SIN responsable (menos los
-- que ya eran clientes); con p_referido, solo ese. En «nuevo» el plazo de 72 h corre desde ahora.
-- Devuelve cuántos asignó (0 si no hay comercial por defecto activo).
create or replace function public.comercial_asignar_pendientes(p_motivo text, p_referido uuid default null)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := public.comercial_por_defecto_id();
  v_correo text;
  v_n int := 0;
  v_rid uuid;
begin
  if v_uid is null then
    return 0;
  end if;
  select u.email into v_correo from auth.users u where u.id = v_uid;
  for v_rid in
    update public.comercial_referidos c
       set responsable_id = v_uid,
           plazo_desde = case when c.etapa = 'nuevo' then now() else c.plazo_desde end
     where c.responsable_id is null and c.etapa <> 'ya_cliente'
       and (p_referido is null or c.referido_id = p_referido)
       and not exists (select 1 from public.referidos x where x.id = c.referido_id and x.cliente_previo)
    returning c.referido_id
  loop
    perform public.comercial_anotar_sistema(v_rid, 'Asignación automática', jsonb_build_object(
      'responsable', jsonb_build_object('antes', null, 'despues', v_correo), 'motivo', p_motivo));
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

-- Las fichas finales (capacitado, no requiere capacitación) quedan en solo
-- lectura. Al super_admin solo se le permite lo que diga p_admin_puede.
create or replace function public.comercial_exigir_gestion_activa(p_ficha public.comercial_referidos, p_admin_puede boolean)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.comercial_grupo_etapa(p_ficha.etapa) = 'final' and not (p_admin_puede and public.es_super_admin()) then
    raise exception 'La gestión comercial terminó: la ficha es solo de consulta' using errcode = '22023';
  end if;
end;
$$;

-- Toda acción de la app: verifica el rol y que el referido le corresponda,
-- bloquea la ficha y la devuelve (la crea si faltara).
create or replace function public.comercial_ficha_para_editar(p_referido uuid)
returns public.comercial_referidos
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
begin
  perform public.comercial_exigir_equipo();
  if p_referido is null or not exists (select 1 from public.referidos where id = p_referido) then
    raise exception 'El referido no existe' using errcode = 'P0002';
  end if;
  insert into public.comercial_referidos (referido_id) values (p_referido) on conflict do nothing;
  if not public.comercial_puede_ver(p_referido) then
    raise exception 'Este referido no está asignado a ti' using errcode = '42501';
  end if;
  select * into c from public.comercial_referidos where referido_id = p_referido for update;
  return c;
end;
$$;

-- Lleva la etapa a la que pone el módulo de activaciones ("ya_cliente" o
-- "activado"), o la devuelve a donde estaba si ya no tiene activación.
-- Un no efectivo que aparece activado pasa a «activado» (queda en el
-- historial). Después de la capacitación no se mueve: solo se avisa.
-- La llaman los disparadores.
create or replace function public.comercial_sincronizar_activacion(p_referido uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_grupo text;
  v_auto text;
  v_antes text;
  v_volver text;
  v_act uuid;
  v_pago public.comercial_pagos_informados;
begin
  if not exists (select 1 from public.referidos where id = p_referido) then
    return;
  end if;
  insert into public.comercial_referidos (referido_id) values (p_referido) on conflict do nothing;
  select * into c from public.comercial_referidos where referido_id = p_referido for update;
  v_grupo := public.comercial_grupo_etapa(c.etapa);
  v_auto := public.comercial_etapa_automatica(p_referido);

  -- Ya tiene activación: el pago que informó el equipo comercial queda atendido
  if v_auto is not null then
    select l.activacion_id into v_act
      from public.activaciones_vinculos l join public.activaciones a on a.id = l.activacion_id
     where l.referido_id = p_referido and a.estado <> 'anulado'
     order by l.creado_en desc limit 1;
    for v_pago in
      update public.comercial_pagos_informados
         set estado = 'atendido', resuelto_en = now(), resuelto_por = auth.uid(),
             resuelto_por_correo = auth.jwt() ->> 'email', activacion_id = v_act
       where referido_id = p_referido and estado = 'pendiente'
      returning *
    loop
      perform public.comercial_anotar(p_referido, 'Pago informado: activación registrada', jsonb_build_object(
        'automatico', true, 'informado_por', v_pago.informado_por_correo, 'informado_en', v_pago.informado_en,
        'motivo', 'Un super_admin registró su activación en el módulo de activaciones'));
      perform public.anotar_bitacora('pago_informado_atendido', v_act, null, p_referido, null,
        jsonb_build_object('pago_informado_id', v_pago.id, 'informado_por', v_pago.informado_por_correo,
                           'informado_en', v_pago.informado_en),
        null);
    end loop;
  end if;

  -- Etapa a la que volvería si se revierte (nunca una automática)
  v_antes := case when v_grupo in ('activado', 'final', 'ya_cliente') then c.etapa_antes_activacion else c.etapa end;

  if v_auto = 'ya_cliente' and (v_grupo in ('proceso', 'no_efectivo') or c.etapa = 'activado') then
    -- Ya era cliente: sale de la lista del comercial (queda sin responsable)
    update public.comercial_referidos
       set etapa = 'ya_cliente', etapa_desde = now(), etapa_antes_activacion = v_antes, responsable_id = null
     where referido_id = p_referido;
    perform public.comercial_anotar(p_referido, 'Etapa automática: ya era cliente', jsonb_build_object(
      'antes', c.etapa, 'despues', 'ya_cliente', 'automatico', true,
      'motivo', 'Ya era cliente de ATOM (módulo de activaciones): queda fuera del embudo y no se le escribe'));
    if c.responsable_id is not null then
      perform public.comercial_anotar_sistema(p_referido, 'Responsable quitado', jsonb_build_object(
        'responsable', jsonb_build_object('antes', (select u.email from auth.users u where u.id = c.responsable_id),
                                          'despues', null),
        'motivo', 'Ya era cliente de ATOM: no se asigna al equipo comercial'));
    end if;
  elsif v_auto = 'activado' and v_grupo in ('proceso', 'no_efectivo', 'ya_cliente') then
    update public.comercial_referidos
       set etapa = 'activado', etapa_desde = now(), plazo_desde = now(), etapa_antes_activacion = v_antes
     where referido_id = p_referido;
    perform public.comercial_anotar(p_referido, 'Etapa automática: activado', jsonb_build_object(
      'antes', c.etapa, 'despues', 'activado', 'automatico', true,
      'motivo', case when v_grupo = 'no_efectivo'
                     then 'Estaba en un estado no efectivo y se registró su activación en el módulo de activaciones'
                     else 'Se registró su activación en el módulo de activaciones' end));
  elsif v_auto is null and c.etapa in ('activado', 'ya_cliente') then
    v_volver := coalesce(c.etapa_antes_activacion, 'nuevo');
    -- «No interesado» exige su motivo: si ya no está, vuelve a «nuevo»
    if v_volver = 'no_interesado' and c.no_efectivo_motivo is null then
      v_volver := 'nuevo';
    end if;
    update public.comercial_referidos
       set etapa = v_volver, etapa_desde = now(), plazo_desde = now(), etapa_antes_activacion = null
     where referido_id = p_referido;
    perform public.comercial_anotar(p_referido, 'Etapa automática: activación revertida', jsonb_build_object(
      'antes', c.etapa, 'despues', v_volver, 'automatico', true,
      'motivo', 'Su activación se anuló o se revirtió en el módulo de activaciones'));
    -- Ya no es «ya era cliente»: vuelve a la lista del comercial por defecto
    if c.etapa = 'ya_cliente' then
      perform public.comercial_asignar_pendientes('Ya no figura como cliente previo de ATOM', p_referido);
    end if;
  elsif v_auto is null and c.etapa in ('capacitacion_agendada', 'capacitado', 'no_requiere_capacitacion') then
    perform public.comercial_anotar(p_referido, 'Aviso: activación revertida', jsonb_build_object(
      'automatico', true,
      'motivo', 'Su activación se anuló o se revirtió, pero ya estaba en la etapa de capacitación: revisa la etapa'));
  end if;
end;
$$;

-- Todo referido nuevo entra en "nuevo", asignado al comercial por defecto
-- (si no hay uno activo, queda sin asignar). Los que ya eran clientes no
-- se asignan.
create or replace function public.comercial_alta_referido()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.comercial_referidos (referido_id, etapa_desde, creado_en, plazo_desde)
  values (new.id, new.created_at, new.created_at, now())
  on conflict do nothing;
  perform public.comercial_asignar_pendientes('Referido nuevo: comercial por defecto', new.id);
  return null;
end;
$$;

drop trigger if exists referidos_alta_comercial on public.referidos;
create trigger referidos_alta_comercial
  after insert on public.referidos
  for each row execute function public.comercial_alta_referido();

-- Activación asociada o soltada. Se evalúa AL FINAL de la transacción
-- (deferred): editar una activación suelta y vuelve a asociar al referido
-- en la misma operación, y así no quedan dos cambios de etapa de ida y vuelta.
create or replace function public.comercial_vinculo_cambio()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.comercial_sincronizar_activacion(old.referido_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.referido_id is distinct from old.referido_id) then
    perform public.comercial_sincronizar_activacion(new.referido_id);
  end if;
  return null;
end;
$$;

drop trigger if exists activaciones_vinculos_comercial on public.activaciones_vinculos;
create constraint trigger activaciones_vinculos_comercial
  after insert or update or delete on public.activaciones_vinculos
  deferrable initially deferred
  for each row execute function public.comercial_vinculo_cambio();

-- Una activación que se anula sin soltar su vínculo (referido pagado o
-- con excepción manual) también saca al referido de la etapa automática.
create or replace function public.comercial_activacion_cambio()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rid uuid;
begin
  if (old.estado = 'anulado') is distinct from (new.estado = 'anulado') then
    for v_rid in select l.referido_id from public.activaciones_vinculos l where l.activacion_id = new.id loop
      perform public.comercial_sincronizar_activacion(v_rid);
    end loop;
  end if;
  return null;
end;
$$;

drop trigger if exists activaciones_comercial on public.activaciones;
create constraint trigger activaciones_comercial
  after update on public.activaciones
  deferrable initially deferred
  for each row execute function public.comercial_activacion_cambio();

-- Si cambia "ya era cliente" del referido (reglas del bono o excepción
-- manual) y tiene activación, se revisa si es "ya_cliente" o "activado".
create or replace function public.comercial_referido_cambio()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.cliente_previo is distinct from old.cliente_previo then
    perform public.comercial_sincronizar_activacion(new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists referidos_comercial_cliente_previo on public.referidos;
create constraint trigger referidos_comercial_cliente_previo
  after update of cliente_previo on public.referidos
  deferrable initially deferred
  for each row execute function public.comercial_referido_cambio();

-- ---------------------------------------------------------------------
-- Lecturas para la app (super_admin y comercial). Filtran DENTRO de la
-- base: el comercial solo recibe sus referidos asignados (o todos con
-- "ve_todos") y nunca el estado del bono.
-- ---------------------------------------------------------------------
drop function if exists public.comercial_lista();
create function public.comercial_lista()
returns table (
  referido_id uuid, nombre text, correo text, telefono text, tipo text, plan_solicitado text, plan_nombre text,
  registrado_en timestamptz, referente_id uuid, referente_nombre text,
  etapa text, etapa_desde timestamptz, etapa_previa text, no_efectivo_motivo text, responsable_id uuid,
  ultimo_contacto_en timestamptz, ultima_gestion_en timestamptz, creado_en timestamptz,
  estado_bono text, bono_estimado numeric, pago_informado_en timestamptz, plazo_desde timestamptz,
  plazo_vence_en timestamptz, cita_inicio timestamptz, cita_tipo text, intentos_sin_respuesta int,
  sugerir_no_contesta boolean, activado_en timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_admin boolean := public.es_super_admin();
  v_todos boolean;
  v_intentos int := (public.reglas()).comercial_intentos_no_contesta;
begin
  perform public.comercial_exigir_equipo();
  v_todos := v_admin or public.comercial_ve_todos();
  return query
    select x.id, x.nombre, x.correo, x.telefono, x.tipo::text, x.plan_solicitado, p.nombre::text,
           x.created_at, x.referente_id, f.nombre,
           c.etapa, c.etapa_desde, c.etapa_previa, c.no_efectivo_motivo, c.responsable_id,
           c.ultimo_contacto_en, c.ultima_gestion_en, c.creado_en,
           -- Solo el super_admin ve el bono (el comercial no ve montos)
           case when v_admin then x.estado_bono end,
           case when v_admin then coalesce(x.bono, p.bono) end,
           (select pi.informado_en from public.comercial_pagos_informados pi
             where pi.referido_id = c.referido_id and pi.estado = 'pendiente'),
           c.plazo_desde,
           public.comercial_vence_en(c),
           ci.inicio, ci.tipo,
           c.intentos_sin_respuesta,
           c.intentos_sin_respuesta >= v_intentos and public.comercial_grupo_etapa(c.etapa) = 'proceso',
           -- Cuándo quedó activado (asociado a una activación nueva no anulada): «activados este mes»
           case when public.comercial_grupo_etapa(c.etapa) in ('activado', 'final') then
             (select max(l.creado_en) from public.activaciones_vinculos l
                join public.activaciones a on a.id = l.activacion_id
               where l.referido_id = c.referido_id and a.estado <> 'anulado' and a.tipo = 'activacion_nueva') end
      from public.comercial_referidos c
      join public.referidos x on x.id = c.referido_id
      left join public.referentes f on f.id = x.referente_id
      left join public.planes p on p.id = x.plan_solicitado
      -- Próxima cita agendada (presentación o capacitación)
      left join lateral (select z.inicio, z.tipo from public.comercial_citas z
                          where z.referido_id = c.referido_id and z.estado = 'agendada'
                          order by z.inicio limit 1) ci on true
     -- El comercial: lo suyo (o todo con «ve_todos»), nunca los que ya eran clientes
     where v_admin or (c.etapa <> 'ya_cliente' and (v_todos or c.responsable_id = auth.uid()))
     order by c.creado_en desc, c.referido_id;
end;
$$;

-- Todo lo de un referido para su ficha (null si no existe o no le corresponde).
create or replace function public.comercial_ficha(p_referido uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_admin boolean := public.es_super_admin();
  v_intentos int := (public.reglas()).comercial_intentos_no_contesta;
begin
  perform public.comercial_exigir_equipo();
  if p_referido is null
     or not exists (select 1 from public.comercial_referidos c where c.referido_id = p_referido)
     or not public.comercial_puede_ver(p_referido) then
    return null;
  end if;
  return jsonb_build_object(
    'referido', (
      select jsonb_build_object(
        'id', x.id, 'nombre', x.nombre, 'correo', x.correo, 'telefono', x.telefono, 'tipo', x.tipo,
        'plan_solicitado', x.plan_solicitado, 'plan_nombre', p.nombre, 'registrado_en', x.created_at,
        'referente_nombre', f.nombre, 'autorizado_en', x.autorizado_en, 'version_politica', x.version_politica)
        -- Solo el super_admin ve el bono (al comercial ni siquiera le llega la llave)
        || case when v_admin then jsonb_build_object('bono_estimado', coalesce(x.bono, p.bono)) else '{}'::jsonb end
        from public.referidos x
        left join public.referentes f on f.id = x.referente_id
        left join public.planes p on p.id = x.plan_solicitado
       where x.id = p_referido),
    'ficha', (select to_jsonb(c) || jsonb_build_object(
                       'plazo_vence_en', public.comercial_vence_en(c),
                       'intentos_limite', v_intentos,
                       'sugerir_no_contesta', c.intentos_sin_respuesta >= v_intentos
                                              and public.comercial_grupo_etapa(c.etapa) = 'proceso')
                from public.comercial_referidos c where c.referido_id = p_referido),
    'notas', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', n.id, 'tipo', n.tipo, 'resultado', n.resultado, 'texto', n.texto,
               'creado_por_correo', n.creado_por_correo, 'creado_en', n.creado_en) order by n.creado_en desc), '[]'::jsonb)
        from (select * from public.comercial_notas where referido_id = p_referido
               order by creado_en desc limit 200) n),
    'citas', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', ci.id, 'tipo', ci.tipo, 'inicio', ci.inicio, 'duracion_min', ci.duracion_min,
               'responsable_id', ci.responsable_id, 'enlace', ci.enlace, 'notas', ci.notas, 'estado', ci.estado,
               'realizada_en', ci.realizada_en, 'realizada_por', ci.realizada_por, 'creado_en', ci.creado_en)
               order by ci.inicio desc), '[]'::jsonb)
        from (select * from public.comercial_citas where referido_id = p_referido
               order by inicio desc limit 100) ci),
    'historial', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', h.id, 'usuario_correo', h.usuario_correo, 'accion', h.accion, 'detalle', h.detalle,
               'creado_en', h.creado_en) order by h.orden desc), '[]'::jsonb)
        from (select * from public.comercial_historial where referido_id = p_referido
               order by orden desc limit 300) h),
    'etapa_automatica', public.comercial_etapa_automatica(p_referido),
    'pago_informado', (
      select jsonb_build_object('id', pi.id, 'nota', pi.nota, 'informado_por_correo', pi.informado_por_correo,
                                'informado_en', pi.informado_en)
        from public.comercial_pagos_informados pi
       where pi.referido_id = p_referido and pi.estado = 'pendiente'));
end;
$$;

-- Una cita para el calendario (.ics); null si no existe o no le corresponde.
create or replace function public.comercial_cita_ics(p_cita uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  ci public.comercial_citas;
begin
  perform public.comercial_exigir_equipo();
  select * into ci from public.comercial_citas where id = p_cita;
  if not found or not public.comercial_puede_ver(ci.referido_id) then
    return null;
  end if;
  return jsonb_build_object(
    'id', ci.id, 'tipo', ci.tipo, 'inicio', ci.inicio, 'duracion_min', ci.duracion_min,
    'enlace', ci.enlace, 'notas', ci.notas, 'estado', ci.estado,
    'referido_nombre', (select x.nombre from public.referidos x where x.id = ci.referido_id));
end;
$$;

-- ---------------------------------------------------------------------
-- Acciones del equipo (/admin/comercial). Cada una verifica el rol y que
-- el referido le corresponda, y deja historial con el usuario y la fecha.
-- ---------------------------------------------------------------------

-- Cambio de etapa del embudo. Solo se permite (lo demás se rechaza):
--   nuevo → contactado             (normalmente lo hace «¿Qué pasó?» del WhatsApp)
--   agendado → presentacion_hecha  solo si ya pasó la hora de la cita (la
--                                  cita queda «realizada»)
--   presentacion_hecha → en_activacion
--   activado → no_requiere_capacitacion  (nota opcional en p_nota)
--   capacitacion_agendada → capacitado   solo si ya pasó la hora de la
--                                  capacitación (la cita queda «realizada»)
-- «Agendado» y «Capacitación agendada» se ponen al agendar la cita;
-- «Activado» lo pone el módulo de Activaciones; los no efectivos, con
-- comercial_pasar_no_efectivo. No se saltan etapas ni se retrocede.
-- (p_motivo y p_detalle son de la versión anterior: se ignoran.)
create or replace function public.comercial_cambiar_etapa(
  p_referido uuid, p_etapa text, p_motivo text default null, p_detalle text default null, p_nota text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_auto text;
  v_cita public.comercial_citas;
  v_tipo_cita text;
  v_nota text := nullif(trim(coalesce(p_nota, '')), '');
begin
  c := public.comercial_ficha_para_editar(p_referido);
  if p_etapa is null or public.comercial_grupo_etapa(p_etapa) is null then
    raise exception 'Etapa no válida' using errcode = '22023';
  end if;
  if v_nota is not null and length(v_nota) > 500 then
    raise exception 'La nota puede tener máximo 500 caracteres' using errcode = '22023';
  end if;

  v_auto := public.comercial_etapa_automatica(p_referido);
  if c.etapa = 'ya_cliente' or v_auto = 'ya_cliente' then
    raise exception 'Ya era cliente de ATOM: está fuera del embudo y su etapa no se cambia' using errcode = '22023';
  end if;
  if p_etapa = 'ya_cliente' then
    raise exception 'Pasa a «Ya era cliente» solo cuando el módulo de Activaciones lo registra como cliente previo' using errcode = '22023';
  end if;
  if p_etapa = 'activado' then
    raise exception 'La activación la confirma el super_admin en Activaciones' using errcode = '22023';
  end if;
  perform public.comercial_exigir_gestion_activa(c, false);
  if p_etapa = c.etapa then
    raise exception 'El referido ya está en esa etapa' using errcode = '22023';
  end if;
  if public.comercial_grupo_etapa(p_etapa) = 'no_efectivo' then
    raise exception 'Para pasar a un estado no efectivo usa «Pasar a no efectivo» (con sus datos)' using errcode = '22023';
  end if;
  if public.comercial_grupo_etapa(c.etapa) = 'no_efectivo' then
    raise exception 'Está en un estado no efectivo: usa «Reactivar» (con nota) para devolverlo al embudo' using errcode = '22023';
  end if;

  if p_etapa = 'contactado' and c.etapa = 'nuevo' then
    null;
  elsif p_etapa = 'agendado' then
    raise exception 'Pasa a «Agendado» al agendar la cita de presentación' using errcode = '22023';
  elsif p_etapa = 'capacitacion_agendada' then
    raise exception 'Pasa a «Capacitación agendada» al agendar la capacitación' using errcode = '22023';
  elsif (p_etapa = 'presentacion_hecha' and c.etapa = 'agendado')
     or (p_etapa = 'capacitado' and c.etapa = 'capacitacion_agendada') then
    v_tipo_cita := case when p_etapa = 'capacitado' then 'capacitacion' else 'presentacion' end;
    select * into v_cita from public.comercial_citas
     where referido_id = p_referido and tipo = v_tipo_cita and estado = 'agendada'
     order by inicio limit 1 for update;
    if not found then
      raise exception '%', case when v_tipo_cita = 'capacitacion' then 'No tiene una capacitación agendada'
                                else 'No tiene una cita de presentación agendada' end using errcode = '22023';
    end if;
    if v_cita.inicio > now() then
      raise exception '%', case when v_tipo_cita = 'capacitacion' then 'La capacitación se marca después de la hora de la cita'
                                else 'La presentación se marca después de la hora de la cita' end using errcode = '22023';
    end if;
  elsif p_etapa = 'en_activacion' and c.etapa = 'presentacion_hecha' then
    null;
  elsif p_etapa = 'no_requiere_capacitacion' and c.etapa = 'activado' then
    null;
  elsif public.comercial_grupo_etapa(c.etapa) = 'activado' then
    raise exception 'Después de «Activado» solo se gestiona la capacitación' using errcode = '22023';
  else
    raise exception 'Ese cambio de etapa no está permitido. El orden es: Nuevo → Contactado → Agendado → Presentación hecha → En activación (no se saltan etapas ni se retrocede)'
      using errcode = '22023';
  end if;

  update public.comercial_referidos
     set etapa = p_etapa,
         etapa_desde = now(),
         plazo_desde = now(),
         no_efectivo_nota = case when p_etapa = 'no_requiere_capacitacion' then v_nota else no_efectivo_nota end,
         ultima_gestion_en = now()
   where referido_id = p_referido;

  perform public.comercial_anotar(p_referido, 'Cambio de etapa', jsonb_strip_nulls(jsonb_build_object(
    'antes', c.etapa, 'despues', p_etapa, 'nota', v_nota)));

  -- La cita (presentación o capacitación) queda realizada
  if v_cita.id is not null then
    update public.comercial_citas set estado = 'realizada', realizada_en = now(), realizada_por = auth.uid()
     where id = v_cita.id;
    perform public.comercial_anotar(p_referido, 'Cita actualizada', jsonb_build_object(
      'cita_id', v_cita.id, 'tipo', v_cita.tipo, 'inicio', v_cita.inicio, 'antes', 'agendada', 'despues', 'realizada'));
  end if;
  return jsonb_build_object('antes', c.etapa, 'despues', p_etapa);
end;
$$;

-- Nota de la gestión. Único canal: WhatsApp.
--   whatsapp → «¿Qué pasó?»: respondio | no_respondio | interesado | no_interesado.
--              La primera respuesta (respondió, interesado o no interesado)
--              pasa «nuevo» a «contactado». Cada «no respondió» en un día
--              distinto (Colombia) cuenta como intento; una respuesta los
--              reinicia. Con comercial_intentos_no_contesta intentos el
--              sistema SUGIERE «No contesta» (no lo cambia solo).
--   nota     → nota interna (resultado 'otro').
-- Bloqueado: WhatsApp en «No contactar», «Ya cliente» y los no efectivos
-- (primero «Reactivar»). En las fichas finales solo el super_admin anota.
create or replace function public.comercial_registrar_nota(p_referido uuid, p_tipo text, p_resultado text, p_texto text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_id uuid;
  v_texto text := nullif(trim(coalesce(p_texto, '')), '');
  v_hoy date := (now() at time zone 'America/Bogota')::date;
  v_respondio boolean := p_tipo = 'whatsapp' and p_resultado in ('respondio', 'interesado', 'no_interesado');
  v_intento boolean;
begin
  c := public.comercial_ficha_para_editar(p_referido);
  if p_tipo = 'llamada' then
    raise exception 'Ya no se registran llamadas: el único canal es WhatsApp' using errcode = '22023';
  end if;
  if p_tipo is null or p_tipo not in ('whatsapp', 'nota') then
    raise exception 'Tipo de interacción no válido' using errcode = '22023';
  end if;
  if p_resultado is null
     or (p_tipo = 'whatsapp' and p_resultado not in ('respondio', 'no_respondio', 'interesado', 'no_interesado'))
     or (p_tipo = 'nota' and p_resultado <> 'otro') then
    raise exception 'Resultado no válido' using errcode = '22023';
  end if;
  if p_tipo = 'nota' and v_texto is null then
    raise exception 'Escribe la nota' using errcode = '22023';
  end if;
  if v_texto is not null and length(v_texto) > 2000 then
    raise exception 'La nota puede tener máximo 2000 caracteres' using errcode = '22023';
  end if;
  perform public.comercial_exigir_gestion_activa(c, true);
  if p_tipo = 'whatsapp' then
    if c.etapa = 'no_contactar' then
      raise exception 'Este referido pidió no ser contactado: el WhatsApp está bloqueado' using errcode = '22023';
    end if;
    if c.etapa = 'ya_cliente' then
      raise exception 'Ya era cliente de ATOM: el equipo no le escribe por WhatsApp' using errcode = '22023';
    end if;
    if public.comercial_grupo_etapa(c.etapa) = 'no_efectivo' then
      raise exception 'Está en un estado no efectivo: para volver a escribirle, primero «Reactivar»' using errcode = '22023';
    end if;
    if public.comercial_grupo_etapa(c.etapa) = 'final' then
      raise exception 'La gestión comercial terminó: la ficha es solo de consulta' using errcode = '22023';
    end if;
  end if;
  v_intento := p_tipo = 'whatsapp' and p_resultado = 'no_respondio' and c.intento_ultimo_dia is distinct from v_hoy;

  insert into public.comercial_notas (referido_id, tipo, resultado, texto, creado_por, creado_por_correo)
  values (p_referido, p_tipo, p_resultado, v_texto, auth.uid(), auth.jwt() ->> 'email')
  returning id into v_id;

  update public.comercial_referidos
     set ultimo_contacto_en = case when p_tipo = 'whatsapp' then now() else ultimo_contacto_en end,
         ultima_gestion_en = now(),
         intentos_sin_respuesta = case when v_intento then intentos_sin_respuesta + 1
                                       when v_respondio then 0 else intentos_sin_respuesta end,
         intento_ultimo_dia = case when v_intento then v_hoy when v_respondio then null else intento_ultimo_dia end
   where referido_id = p_referido;

  perform public.comercial_anotar(p_referido, 'Nota', jsonb_strip_nulls(jsonb_build_object(
    'nota_id', v_id, 'tipo', p_tipo, 'resultado', p_resultado, 'texto', v_texto,
    'intento', case when v_intento then c.intentos_sin_respuesta + 1 end)));

  -- Respondió por primera vez: pasa a «contactado»
  if v_respondio and c.etapa = 'nuevo' then
    update public.comercial_referidos
       set etapa = 'contactado', etapa_desde = now(), plazo_desde = now()
     where referido_id = p_referido;
    perform public.comercial_anotar(p_referido, 'Cambio de etapa', jsonb_build_object(
      'antes', 'nuevo', 'despues', 'contactado', 'nota', 'Respondió por WhatsApp'));
  end if;
  return v_id;
end;
$$;

-- Próxima acción (p_accion vacía = sin próxima acción). Es de la versión
-- anterior: la app ya no la muestra (los plazos por etapa la reemplazan).
-- El responsable NO se cambia aquí: comercial_cambiar_responsable (con motivo).
create or replace function public.comercial_fijar_seguimiento(
  p_referido uuid, p_responsable uuid, p_accion text, p_accion_en timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_accion text := nullif(trim(coalesce(p_accion, '')), '');
  v_cambios jsonb := '{}'::jsonb;
begin
  c := public.comercial_ficha_para_editar(p_referido);
  if c.responsable_id is distinct from p_responsable then
    raise exception 'El responsable se cambia con «Cambiar responsable» (solo el super_admin, con motivo)' using errcode = '42501';
  end if;
  perform public.comercial_exigir_gestion_activa(c, true);
  if (v_accion is null) <> (p_accion_en is null) then
    raise exception 'La próxima acción necesita la descripción y la fecha y hora' using errcode = '22023';
  end if;
  if v_accion is not null and length(v_accion) > 300 then
    raise exception 'La próxima acción puede tener máximo 300 caracteres' using errcode = '22023';
  end if;

  if c.responsable_id is distinct from p_responsable then
    v_cambios := v_cambios || jsonb_build_object('responsable', jsonb_build_object(
      'antes', (select u.email from auth.users u where u.id = c.responsable_id),
      'despues', (select u.email from auth.users u where u.id = p_responsable)));
  end if;
  if c.proxima_accion is distinct from v_accion or c.proxima_accion_en is distinct from p_accion_en then
    v_cambios := v_cambios || jsonb_build_object('proxima_accion', jsonb_build_object(
      'antes', c.proxima_accion, 'despues', v_accion,
      'antes_en', c.proxima_accion_en, 'despues_en', p_accion_en));
  end if;
  if v_cambios = '{}'::jsonb then
    return;
  end if;

  update public.comercial_referidos
     set responsable_id = p_responsable, proxima_accion = v_accion, proxima_accion_en = p_accion_en,
         ultima_gestion_en = now()
   where referido_id = p_referido;
  perform public.comercial_anotar(p_referido, 'Seguimiento', v_cambios);
end;
$$;

-- Cambiar el responsable: SOLO el super_admin y con motivo. Queda en el
-- historial. En «nuevo», el plazo para contactarlo corre desde ahora.
-- p_responsable null = «Sin asignar».
create or replace function public.comercial_cambiar_responsable(p_referido uuid, p_responsable uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
begin
  if not public.es_super_admin() then
    raise exception 'Solo el super_admin cambia el responsable' using errcode = '42501';
  end if;
  c := public.comercial_ficha_para_editar(p_referido);
  if v_motivo is null or length(v_motivo) < 5 then
    raise exception 'Escribe el motivo del cambio (mínimo 5 caracteres)' using errcode = '22023';
  end if;
  if length(v_motivo) > 500 then
    raise exception 'El motivo puede tener máximo 500 caracteres' using errcode = '22023';
  end if;
  if p_responsable is not null and not public.comercial_es_del_equipo(p_responsable) then
    raise exception 'El responsable debe ser un super_admin o alguien del equipo comercial' using errcode = '22023';
  end if;
  if p_responsable is not null and c.etapa = 'ya_cliente' then
    raise exception 'Ya era cliente de ATOM: no se asigna al equipo comercial' using errcode = '22023';
  end if;
  if c.responsable_id is not distinct from p_responsable then
    raise exception 'Ese ya es el responsable' using errcode = '22023';
  end if;

  update public.comercial_referidos
     set responsable_id = p_responsable,
         plazo_desde = case when etapa = 'nuevo' then now() else plazo_desde end,
         ultima_gestion_en = now()
   where referido_id = p_referido;
  perform public.comercial_anotar(p_referido, 'Cambio de responsable', jsonb_build_object(
    'responsable', jsonb_build_object(
      'antes', (select u.email from auth.users u where u.id = c.responsable_id),
      'despues', (select u.email from auth.users u where u.id = p_responsable)),
    'motivo', v_motivo));
end;
$$;

-- Agendar una cita (fecha y hora obligatorias):
--   presentacion → solo en «contactado»; pasa a «agendado».
--   capacitacion → solo en «activado»; pasa a «capacitacion_agendada».
-- (p_responsable null = quien agenda; p_avanzar_etapa se ignora: agendar
-- siempre cambia la etapa.)
create or replace function public.comercial_agendar_cita(
  p_referido uuid, p_tipo text, p_inicio timestamptz, p_duracion int, p_responsable uuid,
  p_enlace text, p_notas text, p_avanzar_etapa boolean default true)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_id uuid;
  v_destino text;
  v_responsable uuid := coalesce(p_responsable, auth.uid());
  v_enlace text := nullif(trim(coalesce(p_enlace, '')), '');
  v_notas text := nullif(trim(coalesce(p_notas, '')), '');
begin
  c := public.comercial_ficha_para_editar(p_referido);
  perform public.comercial_exigir_gestion_activa(c, false);
  if c.etapa = 'no_contactar' then
    raise exception 'Este referido pidió no ser contactado: no se le pueden agendar citas' using errcode = '22023';
  end if;
  if c.etapa = 'ya_cliente' then
    raise exception 'Ya era cliente de ATOM: el equipo no le agenda citas' using errcode = '22023';
  end if;
  if public.comercial_grupo_etapa(c.etapa) = 'no_efectivo' then
    raise exception 'Está en un estado no efectivo: para agendarle, primero «Reactivar»' using errcode = '22023';
  end if;
  if p_tipo = 'presentacion' then
    if c.etapa = 'nuevo' then
      raise exception 'Primero escríbele por WhatsApp: la cita se agenda cuando ya está «Contactado»' using errcode = '22023';
    end if;
    if c.etapa = 'agendado' then
      raise exception 'Ya tiene una cita agendada. Si no se hizo, márcala como «La cita no se hizo» y agenda otra' using errcode = '22023';
    end if;
    if c.etapa <> 'contactado' then
      raise exception 'La cita de presentación se agenda cuando está «Contactado»' using errcode = '22023';
    end if;
    v_destino := 'agendado';
  elsif p_tipo = 'capacitacion' then
    if c.etapa = 'capacitacion_agendada' then
      raise exception 'Ya tiene una capacitación agendada. Si no se hizo, márcala como «La cita no se hizo» y agenda otra' using errcode = '22023';
    end if;
    if c.etapa <> 'activado' then
      raise exception 'La capacitación se agenda cuando el referido está «Activado»' using errcode = '22023';
    end if;
    v_destino := 'capacitacion_agendada';
  else
    raise exception 'Tipo de cita no válido' using errcode = '22023';
  end if;
  if p_inicio is null then
    raise exception 'Indica la fecha y hora de la cita' using errcode = '22023';
  end if;
  if p_inicio < now() - interval '1 hour' then
    raise exception 'La fecha de la cita ya pasó' using errcode = '22023';
  end if;
  if p_duracion is null or p_duracion not between 5 and 480 then
    raise exception 'La duración debe estar entre 5 y 480 minutos' using errcode = '22023';
  end if;
  if not public.comercial_es_del_equipo(v_responsable) then
    raise exception 'El responsable debe ser un super_admin o alguien del equipo comercial' using errcode = '22023';
  end if;
  if v_enlace is not null and (length(v_enlace) > 500 or v_enlace !~ '^https://\S+$') then
    raise exception 'El enlace debe empezar por https://' using errcode = '22023';
  end if;
  if v_notas is not null and length(v_notas) > 1000 then
    raise exception 'Las notas pueden tener máximo 1000 caracteres' using errcode = '22023';
  end if;

  insert into public.comercial_citas (referido_id, tipo, inicio, duracion_min, responsable_id, enlace, notas, creado_por)
  values (p_referido, p_tipo, p_inicio, p_duracion, v_responsable, v_enlace, v_notas, auth.uid())
  returning id into v_id;

  update public.comercial_referidos
     set etapa = v_destino, etapa_desde = now(), plazo_desde = now(), ultima_gestion_en = now()
   where referido_id = p_referido;
  perform public.comercial_anotar(p_referido, 'Cita agendada', jsonb_strip_nulls(jsonb_build_object(
    'cita_id', v_id, 'tipo', p_tipo, 'inicio', p_inicio, 'duracion_min', p_duracion,
    'responsable', (select u.email from auth.users u where u.id = v_responsable), 'enlace', v_enlace, 'notas', v_notas)));
  perform public.comercial_anotar(p_referido, 'Cambio de etapa', jsonb_build_object(
    'antes', c.etapa, 'despues', v_destino,
    'nota', case when p_tipo = 'capacitacion' then 'Al agendar la capacitación' else 'Al agendar la cita de presentación' end));
  return v_id;
end;
$$;

-- Una cita agendada que NO se hizo (cancelada o no asistió):
--   presentación en «agendado»            → vuelve a «contactado» (para agendar otra)
--   capacitación en «capacitacion_agendada» → vuelve a «activado»
-- «Realizada» se marca con «Marcar presentación hecha» / «capacitación realizada».
create or replace function public.comercial_cambiar_cita(p_cita uuid, p_estado text, p_nota text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  ci public.comercial_citas;
  c public.comercial_referidos;
  v_nota text := nullif(trim(coalesce(p_nota, '')), '');
  v_volver text;
begin
  perform public.comercial_exigir_equipo();
  select * into ci from public.comercial_citas where id = p_cita for update;
  if not found then
    raise exception 'La cita no existe' using errcode = 'P0002';
  end if;
  c := public.comercial_ficha_para_editar(ci.referido_id);
  perform public.comercial_exigir_gestion_activa(c, false);
  if p_estado is null or p_estado not in ('cancelada', 'no_asistio') then
    raise exception 'Estado de cita no válido: la cita realizada se marca con el botón del siguiente paso' using errcode = '22023';
  end if;
  if ci.estado <> 'agendada' then
    raise exception 'La cita ya no está agendada' using errcode = '22023';
  end if;
  if v_nota is not null and length(v_nota) > 500 then
    raise exception 'La nota puede tener máximo 500 caracteres' using errcode = '22023';
  end if;

  update public.comercial_citas set estado = p_estado where id = p_cita;
  update public.comercial_referidos set ultima_gestion_en = now() where referido_id = ci.referido_id;
  perform public.comercial_anotar(ci.referido_id, 'Cita actualizada', jsonb_strip_nulls(jsonb_build_object(
    'cita_id', ci.id, 'tipo', ci.tipo, 'inicio', ci.inicio, 'antes', ci.estado, 'despues', p_estado, 'nota', v_nota)));

  v_volver := case when ci.tipo = 'presentacion' and c.etapa = 'agendado' then 'contactado'
                   when ci.tipo = 'capacitacion' and c.etapa = 'capacitacion_agendada' then 'activado' end;
  if v_volver is not null and not exists (
       select 1 from public.comercial_citas x
        where x.referido_id = ci.referido_id and x.tipo = ci.tipo and x.estado = 'agendada') then
    update public.comercial_referidos
       set etapa = v_volver, etapa_desde = now(), plazo_desde = now()
     where referido_id = ci.referido_id;
    perform public.comercial_anotar(ci.referido_id, 'Cambio de etapa', jsonb_build_object(
      'antes', c.etapa, 'despues', v_volver,
      'nota', case when ci.tipo = 'capacitacion' then 'La capacitación no se hizo: se puede agendar otra'
                   else 'La cita de presentación no se hizo: hay que agendar otra' end));
  end if;
end;
$$;

-- «No contactar» ya no es una marca aparte: es un estado no efectivo
-- (comercial_pasar_no_efectivo / comercial_reactivar).
drop function if exists public.comercial_no_contactar(uuid, boolean, text);

-- Pasar a un estado NO EFECTIVO (desde cualquier etapa antes de
-- «activado»). Guarda la etapa en que estaba (etapa_previa, para
-- «Reactivar» y las métricas) y cancela las citas agendadas. Datos:
--   no_interesado   → p_motivo: precio | otra_herramienta | no_vende_dropi |
--                     otro («otro» con la nota)
--   no_asistio      → nota (solo si tuvo una cita de presentación)
--   no_se_activo    → motivo, en la nota (solo desde «En activación»)
--   datos_invalidos → nota
--   no_contesta, no_contactar → nota opcional
-- No toca el bono.
create or replace function public.comercial_pasar_no_efectivo(p_referido uuid, p_estado text, p_motivo text, p_nota text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
  v_nota text := nullif(trim(coalesce(p_nota, '')), '');
  v_canceladas int;
begin
  c := public.comercial_ficha_para_editar(p_referido);
  if p_estado is null or public.comercial_grupo_etapa(p_estado) is distinct from 'no_efectivo' then
    raise exception 'Estado no efectivo no válido' using errcode = '22023';
  end if;
  if c.etapa = 'ya_cliente' or public.comercial_etapa_automatica(p_referido) = 'ya_cliente' then
    raise exception 'Ya era cliente de ATOM: está fuera del embudo' using errcode = '22023';
  end if;
  if public.comercial_grupo_etapa(c.etapa) = 'no_efectivo' then
    raise exception 'Ya está en un estado no efectivo' using errcode = '22023';
  end if;
  if public.comercial_grupo_etapa(c.etapa) <> 'proceso' then
    raise exception 'Solo se pasa a un estado no efectivo antes de «Activado»' using errcode = '22023';
  end if;
  if v_nota is not null and length(v_nota) > 500 then
    raise exception 'La nota puede tener máximo 500 caracteres' using errcode = '22023';
  end if;
  if p_estado = 'no_interesado' then
    if v_motivo is null or v_motivo not in ('precio', 'otra_herramienta', 'no_vende_dropi', 'otro') then
      raise exception 'Elige el motivo por el que no le interesa' using errcode = '22023';
    end if;
    if v_motivo = 'otro' and (v_nota is null or length(v_nota) < 3) then
      raise exception 'Escribe cuál es el otro motivo' using errcode = '22023';
    end if;
  else
    v_motivo := null;
  end if;
  if p_estado in ('no_asistio', 'datos_invalidos', 'no_se_activo') and (v_nota is null or length(v_nota) < 3) then
    raise exception '%', case when p_estado = 'no_se_activo' then 'Escribe el motivo por el que no se activó'
                              else 'Escribe una nota (qué pasó)' end using errcode = '22023';
  end if;
  if p_estado = 'no_se_activo' and c.etapa <> 'en_activacion' then
    raise exception '«No se activó» aplica cuando el referido está «En activación»' using errcode = '22023';
  end if;
  if p_estado = 'no_asistio' and not exists (
       select 1 from public.comercial_citas ci where ci.referido_id = p_referido and ci.tipo = 'presentacion') then
    raise exception '«No asistió a la cita» aplica cuando tuvo una cita de presentación' using errcode = '22023';
  end if;

  update public.comercial_referidos
     set etapa = p_estado, etapa_previa = c.etapa, etapa_desde = now(), plazo_desde = now(),
         no_efectivo_motivo = v_motivo, no_efectivo_nota = v_nota, ultima_gestion_en = now()
   where referido_id = p_referido;
  -- Las citas agendadas no se harán (la presentación a la que no llegó: «no asistió»)
  update public.comercial_citas
     set estado = case when p_estado = 'no_asistio' and tipo = 'presentacion' and inicio <= now()
                       then 'no_asistio' else 'cancelada' end
   where referido_id = p_referido and estado = 'agendada';
  get diagnostics v_canceladas = row_count;

  perform public.comercial_anotar(p_referido, 'No efectivo', jsonb_strip_nulls(jsonb_build_object(
    'antes', c.etapa, 'despues', p_estado, 'motivo_no_efectivo', v_motivo, 'nota', v_nota,
    'citas_cerradas', nullif(v_canceladas, 0))));
  return jsonb_build_object('antes', c.etapa, 'despues', p_estado);
end;
$$;

-- «Reactivar» un no efectivo (nota obligatoria): vuelve a la etapa en que
-- estaba (etapa_previa; «Agendado» vuelve a «Contactado» porque sus citas
-- se cerraron) y su plazo y sus intentos empiezan de nuevo. Solo el
-- super_admin reactiva a un «No contactar»; «Ya cliente» no se reactiva.
create or replace function public.comercial_reactivar(p_referido uuid, p_nota text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_nota text := nullif(trim(coalesce(p_nota, '')), '');
  v_volver text;
begin
  c := public.comercial_ficha_para_editar(p_referido);
  if c.etapa = 'ya_cliente' then
    raise exception 'Ya era cliente de ATOM: no se reactiva' using errcode = '22023';
  end if;
  if public.comercial_grupo_etapa(c.etapa) is distinct from 'no_efectivo' then
    raise exception 'Solo se reactiva un referido que está en un estado no efectivo' using errcode = '22023';
  end if;
  if c.etapa = 'no_contactar' and not public.es_super_admin() then
    raise exception 'Solo el super_admin reactiva a un «No contactar»' using errcode = '42501';
  end if;
  if v_nota is null or length(v_nota) < 5 then
    raise exception 'Escribe la nota (mínimo 5 caracteres)' using errcode = '22023';
  end if;
  if length(v_nota) > 500 then
    raise exception 'La nota puede tener máximo 500 caracteres' using errcode = '22023';
  end if;

  v_volver := coalesce(c.etapa_previa, 'nuevo');
  if v_volver = 'agendado' and not exists (
       select 1 from public.comercial_citas ci
        where ci.referido_id = p_referido and ci.tipo = 'presentacion' and ci.estado = 'agendada') then
    v_volver := 'contactado';
  end if;

  update public.comercial_referidos
     set etapa = v_volver, etapa_previa = null, etapa_desde = now(), plazo_desde = now(),
         no_efectivo_motivo = null, no_efectivo_nota = null,
         intentos_sin_respuesta = 0, intento_ultimo_dia = null, ultima_gestion_en = now()
   where referido_id = p_referido;
  perform public.comercial_anotar(p_referido, 'Reactivado', jsonb_strip_nulls(jsonb_build_object(
    'antes', c.etapa, 'despues', v_volver, 'nota', v_nota,
    'motivo_no_efectivo', c.no_efectivo_motivo, 'nota_anterior', c.no_efectivo_nota)));
  return jsonb_build_object('antes', c.etapa, 'despues', v_volver);
end;
$$;

-- Las plantillas son configuración: SOLO el super_admin las edita.
create or replace function public.comercial_guardar_plantilla(p_clave text, p_texto text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_texto text := trim(coalesce(p_texto, ''));
begin
  if not public.es_super_admin() then
    raise exception 'Solo el super_admin puede hacer esto' using errcode = '42501';
  end if;
  if length(v_texto) < 5 or length(v_texto) > 1000 then
    raise exception 'El mensaje debe tener entre 5 y 1000 caracteres' using errcode = '22023';
  end if;
  update public.comercial_plantillas
     set texto = v_texto, actualizado_por = auth.uid(), actualizado_en = now()
   where clave = p_clave;
  if not found then
    raise exception 'La plantilla no existe' using errcode = 'P0002';
  end if;
end;
$$;

-- «Informar pago para activación» (equipo comercial): el referido está
-- «En activación» y ya pagó. Queda en el historial y en la bitácora, y los
-- super_admin lo ven en «Mi día» y en el correo de las 9 a. m. NO crea la
-- activación ni cambia el bono: eso lo hace un super_admin en el módulo.
create or replace function public.comercial_informar_pago(p_referido uuid, p_nota text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comercial_referidos;
  v_id uuid;
  v_nota text := nullif(trim(coalesce(p_nota, '')), '');
begin
  c := public.comercial_ficha_para_editar(p_referido);
  if public.comercial_etapa_automatica(p_referido) is not null then
    raise exception 'Este referido ya tiene su activación registrada' using errcode = '22023';
  end if;
  if c.etapa <> 'en_activacion' then
    raise exception 'El pago se informa cuando el referido está «En activación»' using errcode = '22023';
  end if;
  if v_nota is not null and length(v_nota) > 500 then
    raise exception 'La nota puede tener máximo 500 caracteres' using errcode = '22023';
  end if;
  if exists (select 1 from public.comercial_pagos_informados where referido_id = p_referido and estado = 'pendiente') then
    raise exception 'Ya se informó el pago de este referido: falta que un super_admin registre la activación' using errcode = '22023';
  end if;

  insert into public.comercial_pagos_informados (referido_id, nota, informado_por, informado_por_correo)
  values (p_referido, v_nota, auth.uid(), auth.jwt() ->> 'email')
  returning id into v_id;
  update public.comercial_referidos set ultima_gestion_en = now() where referido_id = p_referido;
  perform public.comercial_anotar(p_referido, 'Pago informado para activación', jsonb_strip_nulls(jsonb_build_object(
    'pago_informado_id', v_id, 'nota', v_nota)));
  perform public.anotar_bitacora('pago_informado', null, null, p_referido, null,
    jsonb_strip_nulls(jsonb_build_object('pago_informado_id', v_id, 'nota', v_nota)), null);
  return v_id;
end;
$$;

-- El super_admin descarta un pago informado (no se pudo verificar, era un
-- error…). Motivo obligatorio; queda en el historial y en la bitácora.
create or replace function public.comercial_descartar_pago_informado(p_id uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.comercial_pagos_informados;
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede descartar un pago informado' using errcode = '42501';
  end if;
  if v_motivo is null or length(v_motivo) < 5 then
    raise exception 'Escribe el motivo (mínimo 5 caracteres)' using errcode = '22023';
  end if;
  if length(v_motivo) > 500 then
    raise exception 'El motivo puede tener máximo 500 caracteres' using errcode = '22023';
  end if;
  update public.comercial_pagos_informados
     set estado = 'descartado', resuelto_en = now(), resuelto_por = auth.uid(),
         resuelto_por_correo = auth.jwt() ->> 'email', motivo_descarte = v_motivo
   where id = p_id and estado = 'pendiente'
  returning * into v;
  if not found then
    raise exception 'El pago informado no existe o ya se resolvió' using errcode = 'P0002';
  end if;
  perform public.comercial_anotar(v.referido_id, 'Pago informado: descartado', jsonb_build_object(
    'informado_por', v.informado_por_correo, 'informado_en', v.informado_en, 'motivo', v_motivo));
  perform public.anotar_bitacora('pago_informado_descartado', null, null, v.referido_id, null,
    jsonb_build_object('pago_informado_id', v.id, 'informado_por', v.informado_por_correo,
                       'informado_en', v.informado_en),
    v_motivo);
end;
$$;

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

-- ---------------------------------------------------------------------
-- Rol comercial: lo da y lo quita el super_admin (/admin)
-- ---------------------------------------------------------------------

-- Dar el rol a un correo. {resultado: 'ok' | 'no_existe'}. Con 'no_existe'
-- el servidor crea el usuario (sin contraseña: entra con el código del
-- correo en /ingresar) y vuelve a llamar.
create or replace function public.asignar_comercial(p_correo text, p_ve_todos boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_correo text := lower(trim(coalesce(p_correo, '')));
  v_uid uuid;
  v_antes public.usuarios_comerciales;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede asignar el rol comercial' using errcode = '42501';
  end if;
  if v_correo !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_correo) > 254 then
    raise exception 'Escribe un correo válido' using errcode = '22023';
  end if;
  select u.id into v_uid from auth.users u where lower(u.email) = v_correo;
  if v_uid is null then
    return jsonb_build_object('resultado', 'no_existe');
  end if;
  if exists (select 1 from public.super_admins a where a.user_id = v_uid) then
    raise exception 'Ese correo ya es super_admin: ya entra a la gestión comercial con todos los permisos' using errcode = '22023';
  end if;
  -- Un referente no puede ver los datos de contacto de otros referidos
  if exists (select 1 from public.referentes f where f.id = v_uid or f.correo = v_correo) then
    raise exception 'Ese correo es de un referente: un referente no puede ser parte del equipo comercial' using errcode = '22023';
  end if;

  select * into v_antes from public.usuarios_comerciales where user_id = v_uid for update;
  insert into public.usuarios_comerciales (user_id, activo, ve_todos, creado_por, actualizado_por)
  values (v_uid, true, coalesce(p_ve_todos, false), auth.uid(), auth.uid())
  on conflict (user_id) do update
    set activo = true, ve_todos = coalesce(p_ve_todos, false), actualizado_por = auth.uid(), actualizado_en = now();
  insert into public.usuarios_comerciales_historial (user_id, correo, usuario_id, usuario_correo, accion, detalle)
  values (v_uid, v_correo, auth.uid(), auth.jwt() ->> 'email',
          case when v_antes.user_id is null then 'Rol comercial asignado' else 'Rol comercial reactivado' end,
          jsonb_build_object('ve_todos', coalesce(p_ve_todos, false)));
  -- Si es el comercial por defecto, recibe los referidos que estaban sin asignar
  perform public.comercial_asignar_pendientes('El comercial por defecto recibió el rol comercial');
  return jsonb_build_object('resultado', 'ok', 'user_id', v_uid);
end;
$$;

-- Cambiar "ve todos" o quitar el rol (activo = false). Al quitarlo, sus
-- referidos asignados pasan al comercial por defecto (o quedan sin
-- responsable si no hay uno activo), con historial.
create or replace function public.cambiar_comercial(p_usuario uuid, p_activo boolean, p_ve_todos boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.usuarios_comerciales;
  v_correo text;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cambiar el rol comercial' using errcode = '42501';
  end if;
  select * into v from public.usuarios_comerciales where user_id = p_usuario for update;
  if not found then
    raise exception 'Esa persona no es del equipo comercial' using errcode = 'P0002';
  end if;
  if v.activo is not distinct from coalesce(p_activo, v.activo) and v.ve_todos is not distinct from coalesce(p_ve_todos, v.ve_todos) then
    raise exception 'No hay cambios para guardar' using errcode = '22023';
  end if;
  select u.email into v_correo from auth.users u where u.id = p_usuario;

  update public.usuarios_comerciales
     set activo = coalesce(p_activo, activo), ve_todos = coalesce(p_ve_todos, ve_todos),
         actualizado_por = auth.uid(), actualizado_en = now()
   where user_id = p_usuario;
  insert into public.usuarios_comerciales_historial (user_id, correo, usuario_id, usuario_correo, accion, detalle)
  values (p_usuario, v_correo, auth.uid(), auth.jwt() ->> 'email',
          case when v.activo and p_activo is false then 'Rol comercial quitado'
               when not v.activo and p_activo then 'Rol comercial reactivado'
               else 'Rol comercial cambiado' end,
          jsonb_build_object('activo', jsonb_build_object('antes', v.activo, 'despues', coalesce(p_activo, v.activo)),
                             've_todos', jsonb_build_object('antes', v.ve_todos, 'despues', coalesce(p_ve_todos, v.ve_todos))));

  if v.activo and p_activo is false then
    insert into public.comercial_historial (referido_id, usuario_id, usuario_correo, accion, detalle)
    select c.referido_id, auth.uid(), auth.jwt() ->> 'email', 'Seguimiento', jsonb_build_object(
             'responsable', jsonb_build_object('antes', v_correo, 'despues', null),
             'motivo', 'Se le quitó el rol comercial al responsable')
      from public.comercial_referidos c where c.responsable_id = p_usuario;
    update public.comercial_referidos set responsable_id = null where responsable_id = p_usuario;
  end if;
  if (v.activo and p_activo is false) or (not v.activo and p_activo) then
    perform public.comercial_asignar_pendientes(case when p_activo then 'El comercial por defecto volvió a tener acceso'
                                                     else 'Se le quitó el rol comercial al responsable anterior' end);
  end if;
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

-- Ajustes de la gestión comercial (/admin/reglas): comercial por defecto y
-- plazos. Solo super_admin; queda en reglas_historial (disparador) y NO
-- recalcula ningún bono. Si cambia el comercial por defecto, recibe los
-- referidos que estaban sin asignar (no se le quitan a nadie).
drop function if exists public.actualizar_reglas_comercial(text, int, int, int);
create or replace function public.actualizar_reglas_comercial(
  p_por_defecto text, p_horas_contactar int, p_dias_agendar int, p_horas_presentacion int,
  p_dias_activacion int, p_intentos_no_contesta int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_correo text := nullif(lower(trim(coalesce(p_por_defecto, ''))), '');
  v_uid uuid;
  v_asignados int;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cambiar las reglas' using errcode = '42501';
  end if;
  if v_correo is not null then
    if v_correo !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_correo) > 254 then
      raise exception 'Escribe un correo válido para el comercial por defecto' using errcode = '22023';
    end if;
    select u.id into v_uid from auth.users u where lower(u.email) = v_correo limit 1;
    if not public.comercial_es_del_equipo(v_uid) then
      raise exception 'Ese correo no es del equipo comercial: dale el rol comercial en /admin primero' using errcode = '22023';
    end if;
  end if;
  if p_horas_contactar is null or p_horas_contactar not between 1 and 720 then
    raise exception 'Las horas para contactar deben estar entre 1 y 720' using errcode = '22023';
  end if;
  if p_dias_agendar is null or p_dias_agendar not between 1 and 60 then
    raise exception 'Los días para agendar deben estar entre 1 y 60' using errcode = '22023';
  end if;
  if p_horas_presentacion is null or p_horas_presentacion not between 1 and 240 then
    raise exception 'Las horas para marcar la presentación deben estar entre 1 y 240' using errcode = '22023';
  end if;
  if p_dias_activacion is null or p_dias_activacion not between 1 and 90 then
    raise exception 'Los días para activarse deben estar entre 1 y 90' using errcode = '22023';
  end if;
  if p_intentos_no_contesta is null or p_intentos_no_contesta not between 1 and 10 then
    raise exception 'Los intentos para sugerir «No contesta» deben estar entre 1 y 10' using errcode = '22023';
  end if;

  update public.reglas_programa
     set comercial_por_defecto = v_correo,
         comercial_horas_contactar = p_horas_contactar,
         comercial_dias_agendar = p_dias_agendar,
         comercial_horas_presentacion = p_horas_presentacion,
         comercial_dias_activacion = p_dias_activacion,
         comercial_intentos_no_contesta = p_intentos_no_contesta
   where id;
  v_asignados := public.comercial_asignar_pendientes('Nuevo comercial por defecto');
  return jsonb_build_object('asignados', v_asignados);
end;
$$;

-- Para el resumen diario de los super_admin (solo el servidor): plazos
-- vencidos (y cuántos por comercial), referidos sin asignar, citas de hoy
-- y si hay comercial por defecto activo.
create or replace function public.comercial_alertas_resumen()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return jsonb_build_object(
    'vencidos', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'nombre', v.nombre, 'etapa', v.etapa, 'vence_en', v.vence_en, 'responsable', v.responsable)
               order by v.vence_en), '[]'::jsonb)
        from (select x.nombre, c.etapa, public.comercial_vence_en(c) as vence_en,
                     (select u.email from auth.users u where u.id = c.responsable_id) as responsable
                from public.comercial_referidos c join public.referidos x on x.id = c.referido_id) v
       where v.vence_en < now()),
    'vencidos_por_comercial', (
      select coalesce(jsonb_agg(jsonb_build_object('responsable', v.responsable, 'n', v.n)
               order by v.n desc, v.responsable nulls last), '[]'::jsonb)
        from (select (select u.email from auth.users u where u.id = c.responsable_id) as responsable, count(*)::int as n
                from public.comercial_referidos c
               where public.comercial_vence_en(c) < now()
               group by c.responsable_id) v),
    'sin_asignar', (
      select count(*) from public.comercial_referidos c
       where c.responsable_id is null and public.comercial_grupo_etapa(c.etapa) in ('proceso', 'activado')),
    'citas_hoy', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'nombre', x.nombre, 'tipo', ci.tipo, 'inicio', ci.inicio,
               'responsable', (select u.email from auth.users u where u.id = ci.responsable_id))
               order by ci.inicio), '[]'::jsonb)
        from public.comercial_citas ci join public.referidos x on x.id = ci.referido_id
       where ci.estado = 'agendada'
         and (ci.inicio at time zone 'America/Bogota')::date = (now() at time zone 'America/Bogota')::date),
    'por_defecto', (public.reglas()).comercial_por_defecto,
    'por_defecto_activo', public.comercial_por_defecto_id() is not null);
end;
$$;

-- ---------------------------------------------------------------------
-- Correos para cada comercial (los envía el servidor; ver
-- src/lib/resumen-comercial.ts):
--   resumen      → 9:00 a. m., en el mismo cron del resumen del super_admin:
--                  vencidos, vencen hoy, nuevos sin contactar y citas de hoy
--                  de SUS referidos asignados (aunque tenga «ve_todos»).
--                  Solo si hay algo pendiente; uno por día.
--   recordatorio → 1 hora antes de cada cita de sus referidos (opcional,
--                  por comercial; lo llama /api/recordatorios-citas).
-- El super_admin activa o desactiva cada uno por comercial en /admin.
-- Sin celulares, correos, bonos ni montos: solo nombre, etapa y qué hacer.
-- ---------------------------------------------------------------------
alter table public.usuarios_comerciales add column if not exists recibe_resumen boolean not null default true;
alter table public.usuarios_comerciales add column if not exists recordatorio_citas boolean not null default false;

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

-- Cada envío (y cada falla). Sin nombres ni datos de referidos: solo cifras.
--   enviando       = reservado, enviándose
--   enviado        = enviado
--   sin_pendientes = no tenía nada pendiente: no se envió
--   error          = falló (se puede volver a intentar)
-- Los índices únicos impiden dos resúmenes el mismo día para la misma
-- persona y dos recordatorios para la misma cita (a la misma hora).
create table if not exists public.correos_comerciales (
  id           bigint generated always as identity primary key,
  tipo         text not null check (tipo in ('resumen', 'recordatorio')),
  user_id      uuid not null references auth.users (id) on delete cascade,
  fecha        date not null default ((now() at time zone 'America/Bogota')::date),
  cita_id      uuid references public.comercial_citas (id) on delete set null,
  cita_inicio  timestamptz,
  estado       text not null default 'enviando'
                 check (estado in ('enviando', 'enviado', 'sin_pendientes', 'error')),
  cifras       jsonb,
  error        text check (error is null or length(error) <= 1000),
  created_at   timestamptz not null default now(),
  terminado_en timestamptz,
  constraint correos_comerciales_cita_check check (tipo = 'resumen' or cita_inicio is not null)
);

create unique index if not exists correos_comerciales_un_resumen_por_dia
  on public.correos_comerciales (user_id, fecha) where tipo = 'resumen' and estado <> 'error';
create unique index if not exists correos_comerciales_un_recordatorio
  on public.correos_comerciales (cita_id, cita_inicio) where tipo = 'recordatorio' and estado <> 'error';
create index if not exists correos_comerciales_usuario_idx
  on public.correos_comerciales (user_id, tipo, created_at desc);

-- Comerciales activos que reciben el resumen diario (solo el servidor).
-- Un super_admin no está aquí: recibe el suyo.
create or replace function public.comercial_destinatarios_resumen()
returns table (user_id uuid, correo text)
language sql
stable
security definer
set search_path = public
as $$
  select c.user_id, lower(trim(u.email))
    from public.usuarios_comerciales c join auth.users u on u.id = c.user_id
   where c.activo and c.recibe_resumen and coalesce(trim(u.email), '') <> ''
     and not exists (select 1 from public.super_admins a where a.user_id = c.user_id)
   order by 2;
$$;

-- Lo pendiente de UN comercial (solo el servidor). Solo sus referidos
-- asignados y nunca los que ya eran clientes. Cada referido va en UNA
-- sola lista, en este orden: vencido → vence hoy → nuevo sin contactar
-- (en «nuevo» y sin ningún WhatsApp registrado). Sin datos de contacto.
create or replace function public.comercial_resumen_de(p_usuario uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_hoy date := (now() at time zone 'America/Bogota')::date;
begin
  return (
    with mias as (
      select c.referido_id, x.nombre, c.etapa, c.ultimo_contacto_en, public.comercial_vence_en(c) as vence_en,
             (select z.inicio from public.comercial_citas z
               where z.referido_id = c.referido_id and z.estado = 'agendada'
               order by z.inicio limit 1) as cita_inicio,
             exists (select 1 from public.comercial_pagos_informados pi
                      where pi.referido_id = c.referido_id and pi.estado = 'pendiente') as pago_informado
        from public.comercial_referidos c
        join public.referidos x on x.id = c.referido_id
       where c.responsable_id = p_usuario and c.etapa <> 'ya_cliente'
    ), lista as (
      select m.*,
             case when m.vence_en < now() then 'vencidos'
                  when (m.vence_en at time zone 'America/Bogota')::date = v_hoy then 'vencen_hoy'
                  when m.etapa = 'nuevo' and m.ultimo_contacto_en is null then 'nuevos'
             end as grupo
        from mias m
    )
    select jsonb_build_object(
      'vencidos', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'referido_id', l.referido_id, 'nombre', l.nombre, 'etapa', l.etapa, 'vence_en', l.vence_en,
                 'cita_inicio', l.cita_inicio, 'pago_informado', l.pago_informado)
                 order by l.vence_en, l.referido_id)
          from lista l where l.grupo = 'vencidos'), '[]'::jsonb),
      'vencen_hoy', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'referido_id', l.referido_id, 'nombre', l.nombre, 'etapa', l.etapa, 'vence_en', l.vence_en,
                 'cita_inicio', l.cita_inicio, 'pago_informado', l.pago_informado)
                 order by l.vence_en, l.referido_id)
          from lista l where l.grupo = 'vencen_hoy'), '[]'::jsonb),
      'nuevos', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'referido_id', l.referido_id, 'nombre', l.nombre, 'etapa', l.etapa, 'vence_en', l.vence_en,
                 'cita_inicio', l.cita_inicio, 'pago_informado', l.pago_informado)
                 order by l.vence_en nulls last, l.referido_id)
          from lista l where l.grupo = 'nuevos'), '[]'::jsonb),
      'citas_hoy', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'cita_id', ci.id, 'referido_id', ci.referido_id, 'nombre', x.nombre, 'etapa', c.etapa,
                 'tipo', ci.tipo, 'inicio', ci.inicio, 'duracion_min', ci.duracion_min)
                 order by ci.inicio, ci.id)
          from public.comercial_citas ci
          join public.comercial_referidos c on c.referido_id = ci.referido_id
          join public.referidos x on x.id = ci.referido_id
         where ci.estado = 'agendada' and c.responsable_id = p_usuario and c.etapa <> 'ya_cliente'
           and (ci.inicio at time zone 'America/Bogota')::date = v_hoy), '[]'::jsonb)));
end;
$$;

-- Citas que empiezan antes de p_hasta (y todavía no) de los comerciales con
-- el recordatorio activado, sin recordatorio enviado para esa hora (solo el
-- servidor). Si la cita se cambia de hora, se vuelve a recordar.
create or replace function public.comercial_recordatorios_pendientes(p_hasta timestamptz)
returns table (cita_id uuid, inicio timestamptz, tipo text, duracion_min int, referido_id uuid, nombre text,
               etapa text, user_id uuid, correo text)
language sql
stable
security definer
set search_path = public
as $$
  select ci.id, ci.inicio, ci.tipo, ci.duracion_min, ci.referido_id, x.nombre, c.etapa, uc.user_id, lower(trim(u.email))
    from public.comercial_citas ci
    join public.comercial_referidos c on c.referido_id = ci.referido_id
    join public.referidos x on x.id = ci.referido_id
    join public.usuarios_comerciales uc on uc.user_id = c.responsable_id
    join auth.users u on u.id = uc.user_id
   where ci.estado = 'agendada' and ci.inicio > now() and ci.inicio <= p_hasta
     and c.etapa <> 'ya_cliente'
     and uc.activo and uc.recordatorio_citas and coalesce(trim(u.email), '') <> ''
     and not exists (select 1 from public.super_admins a where a.user_id = uc.user_id)
     and not exists (select 1 from public.correos_comerciales e
                      where e.tipo = 'recordatorio' and e.cita_id = ci.id and e.cita_inicio = ci.inicio
                        and e.estado <> 'error')
   order by ci.inicio, ci.id;
$$;

-- El super_admin activa o desactiva los correos de un comercial (null = no
-- cambia). Queda en el historial del rol comercial.
create or replace function public.cambiar_correos_comercial(p_usuario uuid, p_resumen boolean, p_recordatorio boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.usuarios_comerciales;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cambiar los correos del equipo comercial' using errcode = '42501';
  end if;
  select * into v from public.usuarios_comerciales where user_id = p_usuario for update;
  if not found then
    raise exception 'Esa persona no es del equipo comercial' using errcode = 'P0002';
  end if;
  if v.recibe_resumen is not distinct from coalesce(p_resumen, v.recibe_resumen)
     and v.recordatorio_citas is not distinct from coalesce(p_recordatorio, v.recordatorio_citas) then
    raise exception 'No hay cambios para guardar' using errcode = '22023';
  end if;
  update public.usuarios_comerciales
     set recibe_resumen = coalesce(p_resumen, recibe_resumen),
         recordatorio_citas = coalesce(p_recordatorio, recordatorio_citas),
         actualizado_por = auth.uid(), actualizado_en = now()
   where user_id = p_usuario;
  insert into public.usuarios_comerciales_historial (user_id, correo, usuario_id, usuario_correo, accion, detalle)
  values (p_usuario, (select u.email from auth.users u where u.id = p_usuario), auth.uid(), auth.jwt() ->> 'email',
          'Correos cambiados',
          jsonb_build_object(
            'resumen_diario', jsonb_build_object('antes', v.recibe_resumen, 'despues', coalesce(p_resumen, v.recibe_resumen)),
            'recordatorio_citas', jsonb_build_object('antes', v.recordatorio_citas,
                                                     'despues', coalesce(p_recordatorio, v.recordatorio_citas))));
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

-- Métricas del embudo (/admin/comercial/metricas, solo super_admin).
-- Cohorte: referidos registrados entre p_desde y p_hasta (días de Colombia,
-- inclusive), sin los que ya eran clientes; p_responsable filtra por el
-- responsable actual (null = todos).
--   alcanzaron     → cuántos llegaron a cada etapa del embudo (conversión)
--   horas_promedio → tiempo promedio en cada etapa (solo tramos terminados)
--   no_efectivos   → por estado, motivo y etapa donde se cayeron
--   por_etapa      → dónde están hoy
create or replace function public.comercial_metricas(p_desde date, p_hasta date, p_responsable uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_orden constant text[] := array['nuevo', 'contactado', 'agendado', 'presentacion_hecha', 'en_activacion',
                                    'activado', 'capacitacion_agendada', 'capacitado'];
  v jsonb;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede ver las métricas' using errcode = '42501';
  end if;
  if p_desde is null or p_hasta is null or p_hasta < p_desde then
    raise exception 'Rango de fechas no válido' using errcode = '22023';
  end if;

  with cohorte as (
    select c.* from public.comercial_referidos c join public.referidos x on x.id = c.referido_id
     where (x.created_at at time zone 'America/Bogota')::date between p_desde and p_hasta
       and c.etapa <> 'ya_cliente'
       and (p_responsable is null or c.responsable_id = p_responsable)
  ),
  cambios as (
    select h.referido_id, h.creado_en, h.orden, h.detalle ->> 'despues' as etapa
      from public.comercial_historial h join cohorte k on k.referido_id = h.referido_id
     where (h.accion in ('Cambio de etapa', 'No efectivo', 'Reactivado', 'Reabierto', 'Migración al embudo')
            or h.accion like 'Etapa automática:%')
       and public.comercial_grupo_etapa(h.detalle ->> 'despues') is not null
  ),
  alcanzadas as (
    -- Posición más avanzada del embudo a la que llegó cada referido
    select k.referido_id, max(array_position(v_orden, s.e)) as hasta
      from cohorte k
      cross join lateral (
        select k.etapa union all select k.etapa_previa union all select k.etapa_antes_activacion
        union all select ch.etapa from cambios ch where ch.referido_id = k.referido_id
        union all select case when k.etapa = 'no_requiere_capacitacion' then 'activado' end
        union all select 'nuevo') s(e)
     group by k.referido_id
  ),
  eventos as (
    select k.referido_id, k.creado_en as t, 0::bigint as orden, 'nuevo'::text as etapa from cohorte k
    union all
    select ch.referido_id, ch.creado_en, ch.orden, ch.etapa from cambios ch
  ),
  tramos as (
    select e.etapa, extract(epoch from (lead(e.t) over w - e.t)) as seg
      from eventos e
    window w as (partition by e.referido_id order by e.t, e.orden)
  )
  select jsonb_build_object(
    'total', (select count(*) from cohorte),
    'por_etapa', (select coalesce(jsonb_object_agg(z.etapa, z.n), '{}'::jsonb)
                    from (select etapa, count(*)::int as n from cohorte group by etapa) z),
    'alcanzaron', (select coalesce(jsonb_object_agg(v_orden[i], (select count(*) from alcanzadas a where a.hasta >= i)),
                                   '{}'::jsonb)
                     from generate_subscripts(v_orden, 1) i),
    'horas_promedio', (select coalesce(jsonb_object_agg(z.etapa, z.horas), '{}'::jsonb)
                         from (select t.etapa, round((avg(t.seg) / 3600)::numeric, 1) as horas
                                 from tramos t
                                where t.seg is not null and public.comercial_grupo_etapa(t.etapa) in ('proceso', 'activado')
                                group by t.etapa) z),
    'no_efectivos', (select coalesce(jsonb_agg(jsonb_build_object(
                               'estado', z.etapa, 'etapa_previa', z.etapa_previa, 'motivo', z.no_efectivo_motivo, 'n', z.n)
                               order by z.n desc), '[]'::jsonb)
                       from (select etapa, etapa_previa, no_efectivo_motivo, count(*)::int as n from cohorte
                              where public.comercial_grupo_etapa(etapa) = 'no_efectivo'
                              group by etapa, etapa_previa, no_efectivo_motivo) z),
    'activados', (select count(*) from alcanzadas a where a.hasta >= array_position(v_orden, 'activado')),
    'capacitados', (select count(*) from cohorte where etapa = 'capacitado'),
    'sin_capacitacion', (select count(*) from cohorte where etapa = 'no_requiere_capacitacion'))
  into v;
  return v;
end;
$$;

-- Referidos que existían antes de este módulo: su ficha, y la etapa
-- automática ("ya_cliente" o "activado") si ya tienen activación (sin
-- historial: no es una acción de nadie). Al re-ejecutar, los que habían
-- quedado en "activado" siendo clientes previos pasan a "ya_cliente".
insert into public.comercial_referidos (referido_id, etapa_desde, creado_en)
select x.id, x.created_at, x.created_at from public.referidos x
on conflict do nothing;

update public.comercial_referidos c
   set etapa = v.auto,
       etapa_antes_activacion = case when c.etapa in ('activado', 'capacitacion_agendada', 'capacitado',
                                                      'no_requiere_capacitacion', 'ya_cliente')
                                     then c.etapa_antes_activacion else c.etapa end
  from (select r.referido_id, public.comercial_etapa_automatica(r.referido_id) as auto
          from public.comercial_referidos r) v
 where v.referido_id = c.referido_id
   and v.auto is not null
   and c.etapa <> v.auto
   and c.etapa not in ('capacitacion_agendada', 'capacitado', 'no_requiere_capacitacion');

-- Paso a la gestión por WhatsApp con plazos (UNA sola vez: cuando la
-- columna plazo_desde acaba de llegar vacía). Para que nada aparezca
-- vencido, los plazos corren desde HOY (no desde el registro); los
-- referidos sin responsable pasan al comercial por defecto (si está
-- activo) y los que ya eran clientes quedan sin responsable.
do $$
declare
  v_rid uuid;
  v_antes text;
begin
  if exists (select 1 from public.comercial_referidos where plazo_desde is null) then
    update public.comercial_referidos set plazo_desde = now() where plazo_desde is null;
    for v_rid, v_antes in
      select c.referido_id, u.email from public.comercial_referidos c
        left join auth.users u on u.id = c.responsable_id
       where c.etapa = 'ya_cliente' and c.responsable_id is not null
    loop
      update public.comercial_referidos set responsable_id = null where referido_id = v_rid;
      perform public.comercial_anotar_sistema(v_rid, 'Responsable quitado', jsonb_build_object(
        'responsable', jsonb_build_object('antes', v_antes, 'despues', null),
        'motivo', 'Ya era cliente de ATOM: no se asigna al equipo comercial'));
    end loop;
    perform public.comercial_asignar_pendientes('Paso a la gestión por WhatsApp: comercial por defecto');
  end if;
end $$;
alter table public.comercial_referidos alter column plazo_desde set default now();
alter table public.comercial_referidos alter column plazo_desde set not null;

-- Paso al embudo con no efectivos (UNA sola vez: mientras existan las
-- columnas de la versión anterior). «Perdido» pasa al no efectivo según su
-- motivo («No responde» → no_contesta; los demás → no_interesado) y «No
-- contactar» pasa a su propio estado. «En activación» empieza su plazo
-- desde hoy. Todo queda en el historial; no toca el bono.
do $$
declare
  f record;
  v_estado text;
  v_motivo text;
  v_nota text;
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'comercial_referidos'
                    and column_name = 'motivo_perdida') then
    return;
  end if;
  for f in execute $q$
    select referido_id, etapa, motivo_perdida, motivo_perdida_detalle, no_contactar, no_contactar_motivo,
           etapa_antes_activacion
      from public.comercial_referidos
     where etapa = 'perdido' or no_contactar or etapa_antes_activacion = 'perdido'
  $q$ loop
    -- Activado que venía de «perdido»: si su activación se revierte, vuelve a «nuevo»
    if f.etapa_antes_activacion = 'perdido' then
      update public.comercial_referidos set etapa_antes_activacion = 'nuevo' where referido_id = f.referido_id;
    end if;
    if f.etapa <> 'perdido' and not (f.no_contactar and public.comercial_grupo_etapa(f.etapa) = 'proceso') then
      continue;
    end if;
    if f.no_contactar then
      v_estado := 'no_contactar';
      v_motivo := null;
      v_nota := f.no_contactar_motivo;
    elsif f.motivo_perdida = 'no_contesta' then
      v_estado := 'no_contesta';
      v_motivo := null;
      v_nota := f.motivo_perdida_detalle;
    else
      v_estado := 'no_interesado';
      v_motivo := case f.motivo_perdida when 'precio' then 'precio' when 'otra_solucion' then 'otra_herramienta'
                                         else 'otro' end;
      v_nota := case when f.motivo_perdida = 'no_le_interesa' then coalesce(f.motivo_perdida_detalle, 'No le interesa')
                     else f.motivo_perdida_detalle end;
      if v_motivo = 'otro' and length(trim(coalesce(v_nota, ''))) < 3 then
        v_nota := 'Otro motivo';
      end if;
    end if;
    update public.comercial_referidos
       set etapa = v_estado, etapa_previa = case when f.etapa = 'perdido' then null else f.etapa end,
           no_efectivo_motivo = v_motivo, no_efectivo_nota = left(v_nota, 500)
     where referido_id = f.referido_id;
    perform public.comercial_anotar_sistema(f.referido_id, 'Migración al embudo', jsonb_strip_nulls(jsonb_build_object(
      'antes', f.etapa, 'despues', v_estado, 'motivo_no_efectivo', v_motivo, 'nota', v_nota)));
  end loop;
  -- El plazo de «En activación» (nuevo) corre desde la migración
  update public.comercial_referidos set plazo_desde = now() where etapa = 'en_activacion';
  alter table public.comercial_referidos
    drop column motivo_perdida, drop column motivo_perdida_detalle,
    drop column no_contactar, drop column no_contactar_desde, drop column no_contactar_motivo;
end $$;

-- Etapas válidas (después de convertir los datos de la versión anterior)
alter table public.comercial_referidos add constraint comercial_referidos_etapa_check check (etapa in (
  'nuevo', 'contactado', 'agendado', 'presentacion_hecha', 'en_activacion', 'activado', 'capacitacion_agendada',
  'capacitado', 'no_requiere_capacitacion', 'no_contesta', 'no_interesado', 'no_asistio', 'no_se_activo',
  'datos_invalidos', 'no_contactar', 'ya_cliente'));
alter table public.comercial_referidos add constraint comercial_referidos_etapa_antes_check check (
  etapa_antes_activacion is null or etapa_antes_activacion in (
  'nuevo', 'contactado', 'agendado', 'presentacion_hecha', 'en_activacion',
  'no_contesta', 'no_interesado', 'no_asistio', 'no_se_activo', 'datos_invalidos', 'no_contactar'));
alter table public.comercial_referidos add constraint comercial_referidos_etapa_previa_check check (
  etapa_previa is null or etapa_previa in ('nuevo', 'contactado', 'agendado', 'presentacion_hecha', 'en_activacion'));
-- «No interesado» siempre lleva motivo («otro» con la nota)
alter table public.comercial_referidos add constraint comercial_referidos_no_efectivo_check check (
  (no_efectivo_motivo is null or no_efectivo_motivo in ('precio', 'otra_herramienta', 'no_vende_dropi', 'otro'))
  and (etapa <> 'no_interesado' or (no_efectivo_motivo is not null
       and (no_efectivo_motivo <> 'otro' or length(trim(coalesce(no_efectivo_nota, ''))) >= 3))));

-- Seguridad: LEEN solo el super_admin (todo) y el comercial (lo suyo), por
-- RLS; nadie escribe desde el navegador (todo pasa por las funciones de arriba).
alter table public.comercial_referidos  enable row level security;
alter table public.comercial_notas      enable row level security;
alter table public.comercial_citas      enable row level security;
alter table public.comercial_historial  enable row level security;
alter table public.comercial_plantillas enable row level security;
alter table public.usuarios_comerciales enable row level security;
alter table public.usuarios_comerciales_historial enable row level security;
alter table public.comercial_pagos_informados enable row level security;
-- Registro de correos al equipo: solo el servidor (sin políticas para nadie más)
alter table public.correos_comerciales enable row level security;

drop policy if exists "super_admin ve fichas comerciales" on public.comercial_referidos;
drop policy if exists "super_admin ve notas comerciales"  on public.comercial_notas;
drop policy if exists "super_admin ve citas comerciales"  on public.comercial_citas;
drop policy if exists "super_admin ve historial comercial" on public.comercial_historial;
drop policy if exists "super_admin ve plantillas comerciales" on public.comercial_plantillas;
drop policy if exists "equipo ve fichas comerciales"      on public.comercial_referidos;
drop policy if exists "equipo ve notas comerciales"       on public.comercial_notas;
drop policy if exists "equipo ve citas comerciales"       on public.comercial_citas;
drop policy if exists "equipo ve historial comercial"     on public.comercial_historial;
drop policy if exists "equipo ve plantillas comerciales"  on public.comercial_plantillas;
drop policy if exists "super_admin ve comerciales"        on public.usuarios_comerciales;
drop policy if exists "super_admin ve historial comerciales" on public.usuarios_comerciales_historial;
drop policy if exists "equipo ve pagos informados"        on public.comercial_pagos_informados;

create policy "equipo ve fichas comerciales" on public.comercial_referidos for select to authenticated
  using (public.es_super_admin()
         or (public.es_comercial() and etapa <> 'ya_cliente'
             and (public.comercial_ve_todos() or responsable_id = auth.uid())));
create policy "equipo ve notas comerciales"  on public.comercial_notas     for select to authenticated using (public.comercial_puede_ver(referido_id));
create policy "equipo ve citas comerciales"  on public.comercial_citas     for select to authenticated using (public.comercial_puede_ver(referido_id));
create policy "equipo ve historial comercial" on public.comercial_historial for select to authenticated using (public.comercial_puede_ver(referido_id));
create policy "equipo ve plantillas comerciales" on public.comercial_plantillas for select to authenticated
  using (public.es_super_admin() or public.es_comercial());
create policy "super_admin ve comerciales" on public.usuarios_comerciales for select to authenticated
  using (public.es_super_admin() or user_id = auth.uid());
create policy "super_admin ve historial comerciales" on public.usuarios_comerciales_historial for select to authenticated
  using (public.es_super_admin());
create policy "equipo ve pagos informados" on public.comercial_pagos_informados for select to authenticated
  using (public.comercial_puede_ver(referido_id));

revoke all on public.comercial_referidos, public.comercial_notas, public.comercial_citas,
              public.comercial_historial, public.comercial_plantillas,
              public.usuarios_comerciales, public.usuarios_comerciales_historial,
              public.comercial_pagos_informados from anon, authenticated;
grant select on public.comercial_referidos, public.comercial_notas, public.comercial_citas,
                public.comercial_historial, public.comercial_plantillas,
                public.usuarios_comerciales, public.usuarios_comerciales_historial,
                public.comercial_pagos_informados to authenticated;
grant select, insert, update, delete on public.comercial_referidos, public.comercial_notas,
                public.comercial_citas, public.comercial_plantillas, public.usuarios_comerciales,
                public.comercial_pagos_informados to service_role;
grant select, insert on public.comercial_historial, public.usuarios_comerciales_historial to service_role;
revoke update, delete, truncate on public.comercial_historial from service_role;
revoke all on public.correos_comerciales from anon, authenticated;
grant select, insert, update, delete on public.correos_comerciales to service_role;
revoke all on all sequences in schema public from anon, authenticated;

-- Funciones internas: nadie las llama desde la app
revoke all on function public.comercial_tiene_activacion(uuid)             from public, anon, authenticated;
revoke all on function public.comercial_etapa_automatica(uuid)             from public, anon, authenticated;
revoke all on function public.comercial_anotar(uuid, text, jsonb)          from public, anon, authenticated;
revoke all on function public.comercial_exigir_equipo()                    from public, anon, authenticated;
revoke all on function public.comercial_ficha_para_editar(uuid)            from public, anon, authenticated;
revoke all on function public.comercial_sincronizar_activacion(uuid)       from public, anon, authenticated;
revoke all on function public.comercial_es_del_equipo(uuid)                from public, anon, authenticated;
revoke all on function public.comercial_anotar_sistema(uuid, text, jsonb)  from public, anon, authenticated;
revoke all on function public.comercial_por_defecto_id()                   from public, anon, authenticated;
revoke all on function public.comercial_vence_en(public.comercial_referidos) from public, anon, authenticated;
revoke all on function public.comercial_asignar_pendientes(text, uuid)     from public, anon, authenticated;
revoke all on function public.comercial_exigir_gestion_activa(public.comercial_referidos, boolean) from public, anon, authenticated;
revoke all on function public.comercial_grupo_etapa(text)                 from public, anon, authenticated;
-- Solo el servidor (resumen diario)
revoke all on function public.comercial_alertas_resumen()                  from public, anon, authenticated;
grant execute on function public.comercial_alertas_resumen()  to service_role;
-- Solo el servidor (correos del equipo comercial)
revoke all on function public.comercial_destinatarios_resumen()              from public, anon, authenticated;
revoke all on function public.comercial_resumen_de(uuid)                     from public, anon, authenticated;
revoke all on function public.comercial_recordatorios_pendientes(timestamptz) from public, anon, authenticated;
grant execute on function public.comercial_destinatarios_resumen()           to service_role;
grant execute on function public.comercial_resumen_de(uuid)                  to service_role;
grant execute on function public.comercial_recordatorios_pendientes(timestamptz) to service_role;
-- Las usan las políticas RLS (authenticated las ejecuta al leer)
revoke all on function public.es_comercial()                               from public, anon;
revoke all on function public.comercial_ve_todos()                         from public, anon;
revoke all on function public.comercial_puede_ver(uuid)                    from public, anon;
grant execute on function public.es_comercial()                to authenticated, service_role;
grant execute on function public.comercial_ve_todos()          to authenticated, service_role;
grant execute on function public.comercial_puede_ver(uuid)     to authenticated, service_role;
-- Del equipo (cada una verifica el rol y la asignación por dentro)
revoke all on function public.comercial_lista()                            from public, anon;
revoke all on function public.comercial_ficha(uuid)                        from public, anon;
revoke all on function public.comercial_cita_ics(uuid)                     from public, anon;
revoke all on function public.comercial_cambiar_etapa(uuid, text, text, text, text)  from public, anon;
revoke all on function public.comercial_registrar_nota(uuid, text, text, text)       from public, anon;
revoke all on function public.comercial_fijar_seguimiento(uuid, uuid, text, timestamptz) from public, anon;
revoke all on function public.comercial_agendar_cita(uuid, text, timestamptz, int, uuid, text, text, boolean) from public, anon;
revoke all on function public.comercial_cambiar_cita(uuid, text, text)     from public, anon;
revoke all on function public.comercial_pasar_no_efectivo(uuid, text, text, text) from public, anon;
revoke all on function public.comercial_reactivar(uuid, text)              from public, anon;
revoke all on function public.comercial_metricas(date, date, uuid)        from public, anon;
revoke all on function public.comercial_guardar_plantilla(text, text)      from public, anon;
revoke all on function public.comercial_informar_pago(uuid, text)          from public, anon;
revoke all on function public.comercial_descartar_pago_informado(uuid, text) from public, anon;
revoke all on function public.comercial_equipo()                           from public, anon;
revoke all on function public.asignar_comercial(text, boolean)             from public, anon;
revoke all on function public.cambiar_comercial(uuid, boolean, boolean)    from public, anon;
revoke all on function public.listar_comerciales()                         from public, anon;
revoke all on function public.cambiar_correos_comercial(uuid, boolean, boolean) from public, anon;
revoke all on function public.cambiar_nombre_comercial(uuid, text)         from public, anon;
revoke all on function public.comercial_cambiar_responsable(uuid, uuid, text) from public, anon;
revoke all on function public.actualizar_reglas_comercial(text, int, int, int, int, int) from public, anon;

grant execute on function public.comercial_lista()                            to authenticated;
grant execute on function public.comercial_ficha(uuid)                        to authenticated;
grant execute on function public.comercial_cita_ics(uuid)                     to authenticated;
grant execute on function public.comercial_cambiar_etapa(uuid, text, text, text, text)  to authenticated;
grant execute on function public.comercial_registrar_nota(uuid, text, text, text)       to authenticated;
grant execute on function public.comercial_fijar_seguimiento(uuid, uuid, text, timestamptz) to authenticated;
grant execute on function public.comercial_agendar_cita(uuid, text, timestamptz, int, uuid, text, text, boolean) to authenticated;
grant execute on function public.comercial_cambiar_cita(uuid, text, text)     to authenticated;
grant execute on function public.comercial_pasar_no_efectivo(uuid, text, text, text) to authenticated;
grant execute on function public.comercial_reactivar(uuid, text)              to authenticated;
grant execute on function public.comercial_metricas(date, date, uuid)        to authenticated;
grant execute on function public.comercial_guardar_plantilla(text, text)      to authenticated;
grant execute on function public.comercial_informar_pago(uuid, text)          to authenticated;
grant execute on function public.comercial_descartar_pago_informado(uuid, text) to authenticated;
grant execute on function public.comercial_equipo()                           to authenticated;
grant execute on function public.asignar_comercial(text, boolean)             to authenticated;
grant execute on function public.cambiar_comercial(uuid, boolean, boolean)    to authenticated;
grant execute on function public.listar_comerciales()                         to authenticated;
grant execute on function public.cambiar_correos_comercial(uuid, boolean, boolean) to authenticated;
grant execute on function public.cambiar_nombre_comercial(uuid, text)         to authenticated;
grant execute on function public.comercial_cambiar_responsable(uuid, uuid, text) to authenticated;
grant execute on function public.actualizar_reglas_comercial(text, int, int, int, int, int) to authenticated;

-- Publicación de Supabase Realtime (en PGlite de pruebas no existe
-- supabase_realtime, por eso se verifica antes de agregar las tablas).
do $$
declare
  v_tabla text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach v_tabla in array array['referidos', 'activaciones', 'pagos', 'referentes',
                                     'comercial_referidos', 'comercial_notas', 'comercial_citas',
                                     'comercial_pagos_informados'] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', v_tabla);
      exception when duplicate_object then
        null;
      end;
    end loop;
  end if;
end;
$$;

-- ----- diagnostico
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
