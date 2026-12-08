-- =====================================================================
--  Referidos ATOM — Esquema de base de datos (Supabase / PostgreSQL)
-- ---------------------------------------------------------------------
--  Cómo usarlo: Supabase → SQL Editor → New query → pega TODO este
--  archivo → Run. Se puede volver a ejecutar sin romper nada y sin
--  perder datos: actualiza las tablas de versiones anteriores.
--
--  Resumen:
--    super_admins         → usuarios que ven todo, editan y registran pagos
--    reglas_programa      → reglas del programa (una sola fila, editable)
--    referentes           → personas que refieren (una fila por usuario con login)
--    referentes_historial → suspensiones y reactivaciones de referentes
--    planes               → planes de ATOM y el bono que paga cada uno
--    referidos            → personas que llegan por el link /r/CODIGO
--    pagos                → pagos de bonos hechos a un referente
--    referidos_historial  → quién cambió qué, cuándo y por qué en cada referido
--    reglas_historial     → cambios en las reglas del programa
--    registros_intentos   → intentos de los formularios públicos (límite por IP)
--    ejecuciones_cruce    → cada cruce completo con la hoja (inicio, fin, resultado)
--    errores_sistema      → fallas de correo, hoja o anti-robots (se ven en /admin)
--    resumenes_admin      → cada correo diario de pagos pendientes a los super_admin
--    telefonos_bloqueados → celulares que no se aceptan (/admin/reglas)
--    dominios_correo_temporales → correos temporales que no se aceptan en activaciones (/admin/reglas)
--    usuarios_comerciales → equipo comercial (rol "comercial": solo /admin/comercial)
--    comercial_*          → gestión comercial de los referidos (/admin/comercial)
--    Storage "soportes-pagos" → comprobantes de pago (bucket PRIVADO)
--
--  Seguridad (Row Level Security):
--    • Un referente solo puede ver SU fila, SUS referidos, SUS pagos y
--      los soportes de SUS pagos (y nada de eso si está suspendido). De
--      sus referidos NO ve correo, celular ni cuenta Dropi.
--    • El super_admin puede ver todo. Editar, suspender, cambiar reglas y
--      pagar solo se hace con funciones que verifican que quien llama es
--      super_admin.
--    • Los visitantes sin login no pueden leer ni escribir nada
--      directamente: el formulario de referidos lo guarda el servidor.
--    • Las reglas del programa (duplicados, auto-referidos, vigencia,
--      límites, exclusiones) se validan AQUÍ, en la base de datos, además
--      de en el servidor de la app.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------
do $$ begin
  create type public.tipo_referido as enum ('proveedor', 'marca');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.metodo_cruce as enum ('correo', 'telefono');
exception when duplicate_object then null; end $$;

-- Estados del bono (columna referidos.estado_bono, texto con lista fija):
--   pendiente_confirmacion = se registró, falta que confirme por correo
--   estimado        = registro vigente, aún no activo en ATOM
--   en_verificacion = activo en ATOM, esperando los días de permanencia
--   por_pagar       = cumplió la permanencia: hay que pagarle al referente
--   pagado          = el super_admin registró el pago
--   vencido         = pasó el plazo sin activarse (la persona queda libre)
--   ya_cliente      = ya estaba en la hoja de afiliados (o en el módulo de
--                     activaciones) al registrarse
--   no_aplica       = referente suspendido o anulado por el super_admin
--   posible_auto_referido / afiliado_duplicado / revision_manual = en
--                     revisión del super_admin (bono 0 mientras tanto)

-- ---------------------------------------------------------------------
-- Actualización desde versiones anteriores (si no aplica, no hace nada)
-- ---------------------------------------------------------------------
drop view if exists public.referidos_sin_cruce;

do $$ begin
  -- El rol "administrador" ahora se llama "super_admin"
  if to_regclass('public.administradores') is not null
     and to_regclass('public.super_admins') is null then
    alter table public.administradores rename to super_admins;
  end if;
  if to_regclass('public.super_admins') is not null then
    drop policy if exists "admin ve administradores" on public.super_admins;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Funciones de apoyo: IDENTIDAD de una persona
--   Cada persona tiene un CONJUNTO de identificadores normalizados (su
--   correo, su teléfono y su cuenta Dropi). "La misma persona" = CUALQUIER
--   identificador de una coincide con CUALQUIER identificador de la otra,
--   sin importar el campo (el correo escrito como cuenta Dropi también
--   cuenta). La app usa las mismas reglas (src/lib/identidad.ts y
--   src/lib/telefono.ts).
-- ---------------------------------------------------------------------

-- Teléfono en el FORMATO ESTÁNDAR: E.164 sin el "+" (indicativo + número
-- nacional, solo dígitos). La app ya guarda los celulares así, validados
-- con libphonenumber-js (src/lib/telefono.ts); aquí solo se limpian los
-- datos viejos y los teléfonos escritos en la cuenta Dropi:
--   '+57 310-482 7756' → '573104827756'
--   '0057 3104827756'  → '573104827756'
--   '3104827756'       → '573104827756'   (sin indicativo = Colombia)
--   '525548273956'     → '525548273956'   (ya trae indicativo: no cambia)
create or replace function public.normalizar_telefono(t text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case
    when e = '' then null
    when length(e) = 10 and e ~ '^(3|60)' then '57' || e
    else e
  end
  from (
    select case when left(d, 2) = '00' then substr(d, 3) else d end as e
    from (select regexp_replace(coalesce(t, ''), '\D', '', 'g') as d) s
  ) s2;
$$;

-- Correo comparable: minúsculas y sin espacios. En Gmail se ignoran los
-- puntos y lo que va después de "+" (Gmail los trata como el mismo buzón).
--   ' Ana.Perez+atom@Gmail.com ' → 'anaperez@gmail.com'
create or replace function public.normalizar_correo_identidad(c text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case
    when v = '' then null
    when split_part(v, '@', 2) in ('gmail.com', 'googlemail.com')
      then replace(split_part(split_part(v, '@', 1), '+', 1), '.', '') || '@gmail.com'
    else v
  end
  from (select lower(regexp_replace(coalesce(c, ''), '\s', '', 'g')) as v) s;
$$;

-- Correo OCULTO para el panel del referente (Ley 1581: el referente no ve
-- los datos de contacto de sus referidos, solo una pista para reconocerlos).
--   'ana.perez@gmail.com' → 'an•••@gmail.com'
create or replace function public.ocultar_correo(c text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case
    when position('@' in v) < 2 then null
    else left(split_part(v, '@', 1), least(2, greatest(1, length(split_part(v, '@', 1)) - 1)))
         || '•••@' || split_part(v, '@', 2)
  end
  from (select lower(trim(coalesce(c, ''))) as v) s;
$$;

-- Nombre PARCIAL para el panel y los correos del referente (política de
-- datos: el referente solo ve el nombre de su referido de forma parcial).
--   'ANA maría pérez' → 'Ana M.'      'Ana' → 'Ana'
create or replace function public.nombre_parcial(n text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case
    when coalesce(p[1], '') = '' then null
    when cardinality(p) = 1 then initcap(p[1])
    else initcap(p[1]) || ' ' || upper(left(p[2], 1)) || '.'
  end
  from (select regexp_split_to_array(trim(coalesce(n, '')), '\s+') as p) s;
$$;

-- Cuenta Dropi comparable: minúsculas y sin espacios. Si es un correo,
-- se compara como correo. Respuestas que no identifican a nadie
-- ("no tengo", "ninguna", "n/a"...) no cuentan para la comparación.
create or replace function public.normalizar_dropi(t text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case
    when v = '' or length(v) < 3 then null
    when v ~ '^(no|na|n/a|nn|ninguno|ninguna|notengo.*|aunnotengo.*|todaviano.*|pendiente.*|sincuenta.*|x+|-+|\.+|0+|null|none)$' then null
    when position('@' in v) > 1 then public.normalizar_correo_identidad(v)
    else ltrim(v, '@')
  end
  from (select lower(regexp_replace(coalesce(t, ''), '\s', '', 'g')) as v) s;
$$;

-- Cuenta Dropi que parece un teléfono ('+57 310 482 7756'): también se
-- compara como teléfono ('573104827756'). Si no lo parece, null.
create or replace function public.normalizar_dropi_telefono(t text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case
    when v ~ '^\+?[0-9().-]+$' and length(coalesce(public.normalizar_telefono(v), '')) >= 7
      then public.normalizar_telefono(v)
  end
  from (select regexp_replace(coalesce(t, ''), '\s', '', 'g') as v) s;
$$;

-- Conjunto de identificadores de una persona (sin repetidos y ordenado).
--   ('Juan.Perez+1@gmail.com', '573104827756', 'JuanPerez@Gmail.com')
--   → {573104827756, juanperez@gmail.com}
-- Se compara con el operador && ("¿tienen algún elemento en común?").
create or replace function public.identificadores_persona(p_correo text, p_telefono text, p_dropi text)
returns text[]
language sql
immutable
set search_path = public, pg_catalog
as $$
  select coalesce(array_agg(distinct x order by x), '{}'::text[])
  from unnest(array[
    public.normalizar_correo_identidad(p_correo),
    public.normalizar_telefono(p_telefono),
    public.normalizar_dropi(p_dropi),
    public.normalizar_dropi_telefono(p_dropi)
  ]) as x
  where x is not null;
$$;

-- Bloqueo por persona: evita que dos registros simultáneos de la misma
-- persona pasen los dos la revisión de duplicados. Se bloquea cada
-- identificador (en orden, para no trabarse entre sí).
drop function if exists public.bloquear_identidad(text, text, text);
create or replace function public.bloquear_identidad(p_ids text[])
returns void
language plpgsql
set search_path = public, pg_catalog
as $$
declare
  k text;
begin
  for k in select distinct x from unnest(coalesce(p_ids, '{}'::text[])) as x where x is not null order by x loop
    perform pg_advisory_xact_lock(hashtextextended('identidad:' || k, 0));
  end loop;
end;
$$;

-- Nombre de plan comparable: sin tildes, minúsculas, sin la palabra "plan".
--   'Plan  Experto ' → 'experto'
create or replace function public.normalizar_nombre_plan(t text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select nullif(
    regexp_replace(
      regexp_replace(
        lower(translate(trim(coalesce(t, '')), 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')),
        '^plan\s+', ''),
      '\s+', ' ', 'g'),
    '');
$$;

-- Código corto para el link /r/CODIGO (8 caracteres, sin letras confusas
-- como 0/O o 1/I/L).
create or replace function public.generar_codigo_referente()
returns text
language plpgsql
volatile
set search_path = public, pg_catalog
as $$
declare
  alfabeto constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_codigo text;
  i int;
begin
  loop
    v_codigo := '';
    for i in 1..8 loop
      v_codigo := v_codigo || substr(alfabeto, 1 + floor(random() * length(alfabeto))::int, 1);
    end loop;
    exit when not exists (select 1 from public.referentes r where r.codigo = v_codigo);
  end loop;
  return v_codigo;
end;
$$;

create or replace function public.actualizar_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- CELULAR (referentes y referidos). Mismas reglas que src/lib/telefono.ts:
--   • Se guarda en el formato estándar (E.164 sin "+", ej. 573104827756)
--     y el país aparte (telefono_pais = CO, MX, AR…).
--   • Debe ser un CELULAR válido del país (patrones de libphonenumber-js).
--   • No puede ser un número falso (repetido, secuencia o patrón).
--   • No puede estar en telefonos_bloqueados (la edita el super_admin).
-- ---------------------------------------------------------------------

-- >>> CELULARES POR PAÍS (generado con: npm run generar-sql-telefono; no editar a mano)
create or replace function public.celulares_paises()
returns table (pais text, indicativo text, patron_celular text)
language sql
immutable
set search_path = public, pg_catalog
as $$
  select v.pais, v.indicativo, v.patron_celular
  from (values
    ('CO', '57', '333301[0-5]\d{3}|3333(?:00|2[5-9]|[3-9]\d)\d{4}|(?:3(?:24[1-9]|3(?:00|3[0-24-9]))|9408)\d{6}|3(?:0[0-5]|1\d|2[0-3]|5[01]|70)\d{7}'),
    ('AR', '54', '93(?:7(?:1[15]|81)|8(?:21|4[16]|69|9[12]))[46]\d{5}|9(?:2(?:2(?:2[59]|44|52)|3(?:26|44)|47[35]|9(?:[07]2|2[26]|34|46))|3327)[45]\d{5}|9(?:2(?:657|9(?:54|66))|3(?:48[27]|7(?:55|77)|8(?:65|78)))[2-8]\d{5}|9(?:2(?:284|3(?:02|23)|477|622|920)|3(?:4(?:46|89|92)|541))[2-7]\d{5}|(?:675\d|9(?:11[0-8]\d|2(?:2(?:0[45]|1[2-6]|3[3-6])|3(?:[06]4|7[45])|494|6(?:04|1[2-8]|[36][45]|4[3-6])|80[45]|9(?:[17][4-6]|[48][45]|9[3-6]))|3(?:364|4(?:1[2-8]|[25][4-6]|3[3-6]|84)|5(?:1[2-9]|[38][4-6])|6(?:2[45]|44)|7[069][45]|8(?:0[45]|1[2-7]|3[4-6]|5[3-6]|7[2-6]|8[3-68]))))\d{6}|9(?:2(?:2(?:62|81)|320|9(?:42|83))|3(?:329|4(?:62|7[16])|5(?:43|64)|7(?:18|5[17])))[2-6]\d{5}|92(?:2(?:21|4[23]|6[145]|7[1-4]|8[356]|9[267])|3(?:16|3[13-8]|43|5[346-8]|9[3-5])|6(?:2[46]|4[78]|5[1568])|9(?:03|2[1457-9]|3[1356]|4[08]|[56][23]|82))4\d{5}|9(?:2(?:257|3(?:24|46|92)|9(?:01|23|64))|3(?:4(?:42|64)|5(?:25|37|4[47]|71)|7(?:35|72)|825))[3-6]\d{5}|9(?:2(?:2(?:02|2[3467]|4[156]|5[45]|6[6-8]|91)|3(?:1[47]|25|[45][25]|96)|47[48]|625|932)|3(?:38[2578]|4(?:0[0-24-9]|3[78]|4[457]|58|6[035-9]|72|83|9[136-8])|5(?:2[124]|[368][23]|4[2689]|7[2-6])|7(?:16|2[15]|3[14]|4[13]|5[468]|7[3-5]|8[26])|8(?:2[67]|3[278]|4[3-5]|5[78]|6[1-378]|[78]7|94)))[4-6]\d{5}'),
    ('BO', '591', '(?:57|[67]\d)\d{6}'),
    ('BR', '55', '(?:[14689][1-9]|2[12478]|3[1-578]|5[13-5]|7[13-579])(?:7|9\d)\d{7}'),
    ('CL', '56', '2(?:1982[0-6]|3314[05-9])\d{3}|(?:2(?:1(?:160|962)|3(?:(?:[24]\d|50)\d|3(?:[0346-9]\d|1[0-35-9]|2[1-9]|5[0-24-9])|600)|646[59])|80[1-8]\d\d|9(?:(?:10[0-2]|7[1-9]\d)\d|3(?:[0-57-9]\d\d|6(?:0[02-9]|[1-9]\d))|6(?:[0-8]\d\d|9(?:[02-79]\d|1[05-9]))|9(?:[03-9]\d\d|1(?:[0235-9]\d|4[0-24-9])|2(?:[0-79]\d|8[0-46-9]))))\d{4}|(?:22|3[2-5]|[47][1-35]|5[1-3578]|6[13-57]|8[1-9]|9[2458])\d{7}'),
    ('CR', '506', '(?:3005\d|6500[01])\d{3}|(?:5[07]|6[0-4]|7[0-3]|8[3-9])\d{6}'),
    ('CU', '53', '(?:5\d|6[2-4])\d{6}'),
    ('EC', '593', '964[0-2]\d{5}|9(?:3[0-29]|[57][89]|6[0-36-9]|[89]\d)\d{6}'),
    ('SV', '503', '[5-7]\d{7}'),
    ('ES', '34', '9(?:6906(?:09|10)|7390\d\d)\d\d|(?:6\d|7[1-48])\d{7}'),
    ('US', '1', '983[2-57-9]\d{6}|(?:2(?:0[1-35-9]|1[02-9]|2[03-57-9]|3[1459]|4[08]|5[1-46]|6[0279]|7[02469]|8[13])|3(?:0[1-57-9]|1[02-9]|2[013-79]|3[0-24679]|4[167]|5[0-3]|6[01349]|8[056])|4(?:0[124-9]|1[02-579]|2[3-5]|3[0245]|4[023578]|58|6[349]|7[02589]|8[04])|5(?:0[1-57-9]|1[0235-8]|20|3[0149]|4[01]|5[179]|6[1-47]|7[0-5]|8[0256])|6(?:0[1-35-9]|1[024-9]|2[03689]|3[016]|4[0156]|5[01679]|6[0-279]|78|8[0-269])|7(?:0[1-46-8]|1[2-9]|2[04-8]|3[0-2478]|4[0378]|5[47]|6[02359]|7[0-59]|8[156])|8(?:0[1-68]|1[02-8]|2[0168]|3[0-2589]|4[03578]|5[046-9]|6[02-5]|7[028])|9(?:0[1346-9]|1[02-9]|2[0589]|3[0146-8]|4[01357-9]|5[12469]|7[0-3589]|8[04-69]))[2-9]\d{6}'),
    ('GT', '502', '(?:[3-5]\d\d|80[0-4])\d{5}'),
    ('HN', '504', '[37-9]\d{7}'),
    ('MX', '52', '(?:2(?:2\d|3[1-35-8]|4[13-9]|7[1-689]|8[1-578]|9[467])|3(?:1[1-79]|[2458][1-9]|3\d|7[1-8]|9[1-5])|4(?:1[1-57-9]|[267][1-9]|3[1-8]|[45]\d|8[1-35-9]|9[2-689])|5(?:[56]\d|88|9[1-79])|6(?:1[2-68]|[2-4][1-9]|5[1-36-9]|6[0-57-9]|7[1-7]|8[67]|9[4-8])|7(?:[1346][1-9]|[27]\d|5[13-9]|8[1-69]|9[17])|8(?:1\d|2[13-689]|3[1-6]|4[124-6]|6[1246-9]|7[0-378]|9[12479])|9(?:1[346-9]|2[1-4]|3[2-46-8]|5[1348]|[69]\d|7[12]|8[1-8]))\d{7}'),
    ('NI', '505', '(?:5(?:5[0-7]|[78]\d)|6(?:20|3[035]|4[045]|5[05]|77|8[1-9]|9[059])|(?:7[5-8]|8\d)\d)\d{5}'),
    ('PA', '507', '(?:1[16]1|21[89]|6\d{3}|8(?:1[01]|7[23]))\d{4}'),
    ('PY', '595', '9881\d{5}|9(?:51|6[129]|7[1-6]|8[1-7]|9[1-5])\d{6}'),
    ('PE', '51', '9\d{8}'),
    ('PR', '1', '(?:787|939)[2-9]\d{6}'),
    ('DO', '1', '8[024]9[2-9]\d{6}'),
    ('UY', '598', '9[1-9]\d{6}'),
    ('VE', '58', '4(?:1[24-8]|2[246])\d{7}')
  ) as v(pais, indicativo, patron_celular);
$$;

create or replace function public.celular_pais(p_pais text)
returns table (indicativo text, patron_celular text)
language sql
immutable
set search_path = public, pg_catalog
as $$
  select c.indicativo, c.patron_celular from public.celulares_paises() c where c.pais = p_pais;
$$;
-- <<< CELULARES POR PAÍS

-- ¿Es un número inventado? Se revisa el número NACIONAL (sin indicativo):
--   • el mismo dígito 7 o más veces seguidas (3000000000);
--   • el mismo dígito en el 80 % o más de las posiciones;
--   • una secuencia ascendente o descendente de 6 o más (123456, 987654);
--   • un patrón repetido (3003003003, 3121212121, 3123123123).
create or replace function public.telefono_es_falso(p_nacional text)
returns boolean
language plpgsql
immutable
set search_path = public, pg_catalog
as $$
declare
  d text := regexp_replace(coalesce(p_nacional, ''), '\D', '', 'g');
  n int := length(regexp_replace(coalesce(p_nacional, ''), '\D', '', 'g'));
  i int;
  dif int;
  igual int := 1;
  sube int := 1;
  baja int := 1;
  maximo int;
  ini int;
  s text;
  p int;
  periodico boolean;
begin
  if n = 0 then
    return true;
  end if;

  for i in 2..n loop
    dif := substr(d, i, 1)::int - substr(d, i - 1, 1)::int;
    igual := case when dif = 0 then igual + 1 else 1 end;
    sube := case when dif = 1 then sube + 1 else 1 end;
    baja := case when dif = -1 then baja + 1 else 1 end;
    if igual >= 7 or sube >= 6 or baja >= 6 then
      return true;
    end if;
  end loop;

  select max(t.c) into maximo
  from (select count(*) as c from regexp_split_to_table(d, '') as x group by x) t;
  if maximo * 5 >= n * 4 then
    return true;
  end if;

  -- El número (o el número sin su primer dígito) es un bloque de 2 a 4
  -- dígitos repetido al menos 3 veces
  for ini in 0..1 loop
    s := substr(d, ini + 1);
    p := 2;
    while p <= 4 and p * 3 <= length(s) loop
      periodico := true;
      for i in (p + 1)..length(s) loop
        if substr(s, i, 1) <> substr(s, i - p, 1) then
          periodico := false;
          exit;
        end if;
      end loop;
      if periodico then
        return true;
      end if;
      p := p + 1;
    end loop;
  end loop;
  return false;
end;
$$;

-- Números bloqueados (en el formato estándar). Los edita el super_admin
-- en /admin/reglas. Los valores iniciales se cargan solo la primera vez
-- (si el super_admin quita uno, no vuelve a aparecer al re-ejecutar).
do $$ begin
  if to_regclass('public.telefonos_bloqueados') is null then
    create table public.telefonos_bloqueados (
      telefono   text primary key check (telefono ~ '^[1-9][0-9]{6,14}$'),
      nota       text check (nota is null or length(nota) <= 200),
      creado_por uuid references auth.users (id) on delete set null,
      created_at timestamptz not null default now()
    );
    insert into public.telefonos_bloqueados (telefono, nota) values
      ('573000000000', 'Valor inicial'),
      ('573001234567', 'Valor inicial'),
      ('573111111111', 'Valor inicial'),
      ('573123456789', 'Valor inicial'),
      ('573333333333', 'Valor inicial'),
      ('573999999999', 'Valor inicial');
  end if;
end $$;

-- ¿Qué tiene de malo este celular? null = está bien.
--   'formato'    = no es E.164 sin "+" (solo dígitos, 7 a 15)
--   'pais'       = el país no está en la lista
--   'indicativo' = no empieza por el indicativo de su país
--   'no_celular' = no es un celular válido de ese país (fijo, longitud…)
--   'falso'      = número inventado (ver telefono_es_falso)
--   'bloqueado'  = está en telefonos_bloqueados
create or replace function public.problema_telefono(p_telefono text, p_pais text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c record;
  v_nacional text;
begin
  if coalesce(p_telefono, '') !~ '^[1-9][0-9]{6,14}$' then
    return 'formato';
  end if;
  select * into c from public.celular_pais(p_pais);
  if not found then
    return 'pais';
  end if;
  if left(p_telefono, length(c.indicativo)) <> c.indicativo then
    return 'indicativo';
  end if;
  v_nacional := substr(p_telefono, length(c.indicativo) + 1);
  if v_nacional !~ ('^(?:' || c.patron_celular || ')$') then
    return 'no_celular';
  end if;
  if public.telefono_es_falso(v_nacional) then
    return 'falso';
  end if;
  if exists (select 1 from public.telefonos_bloqueados b where b.telefono = p_telefono) then
    return 'bloqueado';
  end if;
  return null;
end;
$$;

-- Disparador de referentes y referidos: deja el teléfono en el formato
-- estándar y rechaza el registro si el celular no cumple las reglas.
-- Solo revisa cuando el teléfono cambia (los datos viejos no se tocan).
create or replace function public.validar_telefono()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_problema text;
begin
  new.telefono := coalesce(public.normalizar_telefono(new.telefono), new.telefono);
  -- Compatibilidad: si no llega el país y es un número de Colombia
  if new.telefono_pais is null and new.telefono ~ '^57[0-9]{10}$' then
    new.telefono_pais := 'CO';
  end if;
  if tg_op = 'UPDATE'
     and new.telefono is not distinct from old.telefono
     and new.telefono_pais is not distinct from old.telefono_pais then
    return new;
  end if;
  v_problema := public.problema_telefono(new.telefono, new.telefono_pais);
  if v_problema is not null then
    raise exception 'TELEFONO_INVALIDO' using errcode = 'P0001', detail = v_problema;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- CELULAR SIN PAÍS (módulo de activaciones: el número llega con su
-- indicativo, ej. 573104827756). Mismas reglas que validarCelularLibre()
-- en src/lib/telefono.ts: celular válido de un país de la lista, no
-- falso y no bloqueado. null = está bien; si no:
--   'invalido' | 'falso' | 'bloqueado'
-- ---------------------------------------------------------------------
create or replace function public.problema_celular_libre(p_telefono text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  c record;
  v_nacional text;
begin
  if coalesce(p_telefono, '') !~ '^[1-9][0-9]{6,14}$' then
    return 'invalido';
  end if;
  for c in select * from public.celulares_paises() loop
    v_nacional := substr(p_telefono, length(c.indicativo) + 1);
    if left(p_telefono, length(c.indicativo)) = c.indicativo and v_nacional ~ ('^(?:' || c.patron_celular || ')$') then
      if public.telefono_es_falso(v_nacional) then
        return 'falso';
      end if;
      if exists (select 1 from public.telefonos_bloqueados b where b.telefono = p_telefono) then
        return 'bloqueado';
      end if;
      return null;
    end if;
  end loop;
  return 'invalido';
end;
$$;

-- ---------------------------------------------------------------------
-- CORREO de los clientes (módulo de activaciones). Mismas reglas que
-- src/lib/correo-valido.ts, con las MISMAS listas (bloque generado):
--   • obligatorio, sin espacios y con formato usuario@dominio.ext;
--   • no de prueba (test@, prueba@, @example.com, correo@correo.com…);
--   • no mal escrito (gmial.com, hotmial.com, gmail.co…: se sugiere la corrección);
--   • no de un servicio de correos temporales (dominios_correo_temporales,
--     se edita en /admin/reglas).
-- Que el dominio exista (DNS) solo lo revisa el servidor de la app.
-- ---------------------------------------------------------------------

-- >>> REGLAS DE CORREO (generado con: npm run generar-sql-correo; no editar a mano)
create or replace function public.reglas_correo()
returns jsonb
language sql
immutable
set search_path = public, pg_catalog
as $$
  select '{
    "formato": "^[a-z0-9_%+-]+(\\.[a-z0-9_%+-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,24}$",
    "usuario_prueba": "^(test|tests|testing|tester|prueba|pruebas|ejemplo|example|demo|fake|falso|asdf|asdfg|qwerty|sincorreo|nocorreo|notiene|noaplica|ninguno|usuario|xxx+|a+)[0-9._-]*$",
    "etiquetas_prueba": ["example","ejemplo","prueba","pruebas","test","testing","fake","falso","sincorreo","nocorreo","nomail","noemail","asdf","qwerty","dominio","midominio","tudominio","sudominio"],
    "dominios_prueba": ["correo.com","correo.co","correo.com.co","usuario.com","cliente.com","empresa.com","email.co"],
    "terminaciones_reservadas": ["test","example","invalid","localhost","local","lan","internal"],
    "corregidos": {"gmial.com":"gmail.com","gamil.com":"gmail.com","gmai.com":"gmail.com","gmal.com":"gmail.com","gmil.com":"gmail.com","gnail.com":"gmail.com","gmaill.com":"gmail.com","gmail.com.co":"gmail.com","gemail.com":"gmail.com","gimail.com":"gmail.com","g-mail.com":"gmail.com","googlemail.co":"googlemail.com","hotmial.com":"hotmail.com","hotmal.com":"hotmail.com","hotmai.com":"hotmail.com","hotmil.com":"hotmail.com","hotamil.com":"hotmail.com","homail.com":"hotmail.com","hormail.com":"hotmail.com","hotmaill.com":"hotmail.com","jotmail.com":"hotmail.com","hotmail.com.co":"hotmail.com","hotmeil.com":"hotmail.com","outlok.com":"outlook.com","outllok.com":"outlook.com","otlook.com":"outlook.com","outlook.com.co":"outlook.com","yahooo.com":"yahoo.com","yaho.com":"yahoo.com","yahho.com":"yahoo.com","yhaoo.com":"yahoo.com","iclod.com":"icloud.com","icoud.com":"icloud.com","icloud.co":"icloud.com","live.co":"live.com","msn.co":"msn.com","aol.co":"aol.com"},
    "proveedores": [{"dominio":"gmail.com","difuso":true,"solo_com":true},{"dominio":"hotmail.com","difuso":true,"solo_com":false},{"dominio":"outlook.com","difuso":true,"solo_com":false},{"dominio":"yahoo.com","difuso":true,"solo_com":false},{"dominio":"icloud.com","difuso":true,"solo_com":true},{"dominio":"protonmail.com","difuso":true,"solo_com":true},{"dominio":"live.com","difuso":false,"solo_com":false}],
    "parecidos_reales": ["ymail","email","mail","gmx","cloud"],
    "terminaciones_malas_proveedor": ["co","cm","om","c","con","cmo","ocm","vom","xom","comm","coom","cpm","cim","comn"],
    "terminaciones_malas": ["con","cmo","ocm","vom","xom","comm","coom","cpm","cim","comn"],
    "temporales_iniciales": ["mailinator.com","yopmail.com","yopmail.fr","yopmail.net","guerrillamail.com","guerrillamail.info","guerrillamail.net","guerrillamail.org","sharklasers.com","grr.la","10minutemail.com","10minutemail.net","temp-mail.org","temp-mail.io","tempmail.com","tempmail.net","tempmail.dev","tempmailo.com","tempr.email","discard.email","throwawaymail.com","trashmail.com","trashmail.de","getnada.com","nada.email","maildrop.cc","mailnesia.com","mintemail.com","mohmal.com","dispostable.com","emailondeck.com","fakeinbox.com","fakemail.net","mailcatch.com","spamgourmet.com","mytemp.email","tmpmail.org","tmpmail.net","burnermail.io","inboxkitten.com","moakt.com","emailfake.com","generator.email","mail.tm","mail.gw","jetable.org","mailpoof.com","linshiyouxiang.net","spam4.me","tempail.com","minuteinbox.com","dropmail.me"]
  }'::jsonb;
$$;
-- <<< REGLAS DE CORREO

-- Dominios de correos temporales. Los edita el super_admin en
-- /admin/reglas. La lista inicial se carga solo la primera vez (si el
-- super_admin quita uno, no vuelve a aparecer al re-ejecutar).
do $$ begin
  if to_regclass('public.dominios_correo_temporales') is null then
    create table public.dominios_correo_temporales (
      dominio    text primary key
                   check (length(dominio) <= 120 and dominio ~ '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}$'),
      nota       text check (nota is null or length(nota) <= 200),
      creado_por uuid references auth.users (id) on delete set null,
      created_at timestamptz not null default now()
    );
    insert into public.dominios_correo_temporales (dominio, nota)
    select t.d, 'Valor inicial' from jsonb_array_elements_text(public.reglas_correo() -> 'temporales_iniciales') as t(d)
    on conflict do nothing;
  end if;
end $$;

-- ¿a y b se diferencian en UNA sola edición (una letra de más, de menos,
-- cambiada o dos seguidas invertidas)? Igual que casiIgual() en la app.
create or replace function public.casi_igual(a text, b text)
returns boolean
language plpgsql
immutable
set search_path = public, pg_catalog
as $$
declare
  la int := length(a);
  lb int := length(b);
  i int;
  j int;
  n int := 0;
  d1 int;
  d2 int;
  corto text;
  largo text;
  salto boolean := false;
begin
  if a is null or b is null or a = b or abs(la - lb) > 1 then
    return false;
  end if;
  if la = lb then
    for i in 1..la loop
      if substr(a, i, 1) <> substr(b, i, 1) then
        n := n + 1;
        if n = 1 then
          d1 := i;
        elsif n = 2 then
          d2 := i;
        else
          return false;
        end if;
      end if;
    end loop;
    if n = 1 then
      return true;
    end if;
    return n = 2 and d2 = d1 + 1 and substr(a, d1, 1) = substr(b, d2, 1) and substr(a, d2, 1) = substr(b, d1, 1);
  end if;
  if la < lb then
    corto := a;
    largo := b;
  else
    corto := b;
    largo := a;
  end if;
  i := 1;
  j := 1;
  while i <= length(corto) and j <= length(largo) loop
    if substr(corto, i, 1) = substr(largo, j, 1) then
      i := i + 1;
      j := j + 1;
    else
      if salto then
        return false;
      end if;
      salto := true;
      j := j + 1;
    end if;
  end loop;
  return true;
end;
$$;

-- Dominio corregido si parece mal escrito (gmial.com → gmail.com). null si está bien.
create or replace function public.sugerir_dominio_correo(p_dominio text)
returns text
language plpgsql
immutable
set search_path = public, pg_catalog
as $$
declare
  r jsonb := public.reglas_correo();
  v_partes text[] := string_to_array(p_dominio, '.');
  v_n int := cardinality(string_to_array(p_dominio, '.'));
  v_etiqueta text := split_part(p_dominio, '.', 1);
  v_resto text := substr(p_dominio, length(split_part(p_dominio, '.', 1)) + 2);
  v_mala boolean;
  p jsonb;
  pe text;
  pr text;
begin
  if r -> 'corregidos' ? p_dominio then
    return r -> 'corregidos' ->> p_dominio;
  end if;
  v_mala := (r -> 'terminaciones_malas_proveedor') ? v_resto;
  for p in select x.value from jsonb_array_elements(r -> 'proveedores') with ordinality as x(value, orden) order by x.orden loop
    pe := split_part(p ->> 'dominio', '.', 1);
    pr := substr(p ->> 'dominio', length(pe) + 2);
    if v_etiqueta = pe then
      if v_resto <> pr and ((p ->> 'solo_com')::boolean or v_mala) then
        return p ->> 'dominio';
      end if;
    elsif (p ->> 'difuso')::boolean and not ((r -> 'parecidos_reales') ? v_etiqueta) and public.casi_igual(v_etiqueta, pe) then
      return case when (p ->> 'solo_com')::boolean or v_mala then p ->> 'dominio' else pe || '.' || v_resto end;
    end if;
  end loop;
  if (r -> 'terminaciones_malas') ? v_partes[v_n] then
    return array_to_string(v_partes[1:v_n - 1], '.') || '.com';
  end if;
  return null;
end;
$$;

-- ¿Qué tiene de malo el correo (ya en minúsculas y sin espacios a los
-- lados)? null = está bien; si no, {motivo, sugerencia?}. Mismo orden y
-- mismos motivos que problemaCorreo() en la app:
--   vacio | espacios | formato | prueba | mal_escrito | temporal
create or replace function public.problema_correo(p_correo text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r jsonb := public.reglas_correo();
  c text := coalesce(p_correo, '');
  v_usuario text;
  v_dominio text;
  v_partes text[];
  v_sugerido text;
begin
  if c = '' then
    return jsonb_build_object('motivo', 'vacio');
  end if;
  if c ~ '\s' then
    return jsonb_build_object('motivo', 'espacios');
  end if;
  if length(c) > 254 or c !~ (r ->> 'formato') then
    return jsonb_build_object('motivo', 'formato');
  end if;
  v_usuario := substring(c from '^(.*)@[^@]*$');
  v_dominio := substring(c from '@([^@]*)$');
  if length(v_usuario) > 64 then
    return jsonb_build_object('motivo', 'formato');
  end if;
  v_partes := string_to_array(v_dominio, '.');
  if v_usuario ~ (r ->> 'usuario_prueba')
     or (r -> 'dominios_prueba') ? v_dominio
     or (r -> 'etiquetas_prueba') ? v_partes[1]
     or (r -> 'terminaciones_reservadas') ? v_partes[cardinality(v_partes)] then
    return jsonb_build_object('motivo', 'prueba');
  end if;
  v_sugerido := public.sugerir_dominio_correo(v_dominio);
  if v_sugerido is not null then
    return jsonb_build_object('motivo', 'mal_escrito', 'sugerencia', v_usuario || '@' || v_sugerido);
  end if;
  if exists (select 1 from public.dominios_correo_temporales t
              where v_dominio = t.dominio or right(v_dominio, length(t.dominio) + 1) = '.' || t.dominio) then
    return jsonb_build_object('motivo', 'temporal');
  end if;
  return null;
end;
$$;

-- Correo y celular de una activación (o de una fila de un lote): el
-- mensaje para el super_admin, o null si están bien. El celular es
-- obligatorio en una activación nueva; en un cliente previo es opcional,
-- pero si viene debe ser válido.
create or replace function public.problema_contacto_activacion(p_tipo text, p_correo text, p_celular text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb;
  v_cel text;
begin
  v := public.problema_correo(lower(trim(coalesce(p_correo, ''))));
  if v is not null then
    return 'Correo: ' || case v ->> 'motivo'
      when 'vacio' then 'es obligatorio'
      when 'espacios' then 'no puede tener espacios'
      when 'formato' then 'no es un correo válido (debe ser usuario@dominio.com)'
      when 'prueba' then 'parece un correo de prueba: escribe el correo real del cliente'
      when 'mal_escrito' then 'el dominio parece mal escrito: ¿quisiste decir ' || (v ->> 'sugerencia') || '?'
      when 'temporal' then 'es de un servicio de correos temporales: no se acepta'
      else 'no es válido'
    end;
  end if;
  if nullif(trim(coalesce(p_celular, '')), '') is null then
    return case when p_tipo = 'activacion_nueva' then 'Celular: es obligatorio en una activación nueva' end;
  end if;
  v_cel := public.problema_celular_libre(p_celular);
  if v_cel is null then
    return null;
  end if;
  return 'Celular: ' || case v_cel
    when 'falso' then 'parece un número inventado (repetido o en secuencia)'
    when 'bloqueado' then 'está en la lista de números bloqueados'
    else 'no es un celular válido (con indicativo, ej. 573104827756)'
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- Tabla: super_admins
-- ---------------------------------------------------------------------
create table if not exists public.super_admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ¿Recibe el correo diario de pagos pendientes? Cada super_admin lo
-- activa o desactiva en /admin (por defecto, activado).
alter table public.super_admins add column if not exists recibe_resumen boolean not null default true;

-- ¿El usuario que hace la consulta es super_admin?
-- "security definer" permite consultarlo sin abrir la tabla a todos.
create or replace function public.es_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.super_admins a where a.user_id = auth.uid());
$$;

-- ---------------------------------------------------------------------
-- Tabla: usuarios_comerciales (rol "comercial")
--   Personas del equipo comercial. SOLO entran a /admin/comercial y ven
--   lo necesario para contactar a los referidos que tienen ASIGNADOS (o a
--   todos, si el super_admin les activa "ve_todos"). No ven bonos,
--   montos, pagos, activaciones, bitácora ni configuración. Las asigna el
--   super_admin en /admin (asignar_comercial / cambiar_comercial).
-- ---------------------------------------------------------------------
create table if not exists public.usuarios_comerciales (
  user_id         uuid primary key references auth.users (id) on delete cascade,
  activo          boolean not null default true,
  ve_todos        boolean not null default false,  -- false = solo sus referidos asignados
  creado_por      uuid references auth.users (id) on delete set null,
  creado_en       timestamptz not null default now(),
  actualizado_por uuid references auth.users (id) on delete set null,
  actualizado_en  timestamptz not null default now()
);

-- Quién dio o quitó el rol y cuándo. Sin llaves foráneas: borrar un
-- usuario no borra este historial.
create table if not exists public.usuarios_comerciales_historial (
  id             bigint generated always as identity primary key,
  user_id        uuid not null,
  correo         text,
  usuario_id     uuid,
  usuario_correo text,
  accion         text not null,
  detalle        jsonb not null default '{}'::jsonb,
  creado_en      timestamptz not null default now()
);

create index if not exists usuarios_comerciales_historial_idx
  on public.usuarios_comerciales_historial (user_id, creado_en desc);

-- ¿El usuario de la consulta es del equipo comercial (y NO super_admin)?
create or replace function public.es_comercial()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.usuarios_comerciales c where c.user_id = auth.uid() and c.activo)
     and not public.es_super_admin();
$$;

-- ---------------------------------------------------------------------
-- Tabla: reglas_programa (UNA sola fila)
--   Se edita en /admin/reglas o en Supabase → Table Editor →
--   reglas_programa. Todas las reglas leen estos valores.
-- ---------------------------------------------------------------------
create table if not exists public.reglas_programa (
  id boolean primary key default true check (id),  -- garantiza una sola fila
  dias_vigencia_registro          int not null default 30 check (dias_vigencia_registro between 1 and 365),
  dias_permanencia_para_pagar     int not null default 10 check (dias_permanencia_para_pagar between 0 and 365),
  confirmacion_referido_por_correo boolean not null default false,
  dominios_excluidos              text not null default '',  -- ej: atomsolutionsdata.com,atomapp.com.co
  max_registros_por_link_por_hora int not null default 10 check (max_registros_por_link_por_hora between 1 and 1000),
  updated_at  timestamptz not null default now()
);

insert into public.reglas_programa (id) values (true) on conflict (id) do nothing;

-- Valor del SMMLV (salario mínimo mensual) para el resumen diario de
-- pagos: si un referente acumula 1 SMMLV o más en el mes, se le piden RUT,
-- cuenta de cobro y PILA (Términos, 7.6). Se cambia en /admin/reglas.
-- La PRIMERA vez que se agrega esta columna, la permanencia pasa a 10
-- días (decisión de operación; los Términos fijan 30 como máximo y
-- permiten reducirla). Al re-ejecutar el archivo no se vuelve a cambiar.
do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'reglas_programa' and column_name = 'valor_smmlv') then
    alter table public.reglas_programa
      add column valor_smmlv numeric(14, 2) not null default 1750905 check (valor_smmlv > 0);
    update public.reglas_programa set dias_permanencia_para_pagar = 10 where id;
  end if;
end $$;
alter table public.reglas_programa alter column dias_permanencia_para_pagar set default 10;

-- [migracion-comercial-embudo] inicio: reglas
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
-- [migracion-comercial-embudo] fin: reglas

drop trigger if exists reglas_updated_at on public.reglas_programa;
create trigger reglas_updated_at
  before update on public.reglas_programa
  for each row execute function public.actualizar_updated_at();

-- La fila de reglas no se puede borrar (sin ella el programa no funciona)
create or replace function public.impedir_borrar_reglas()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  raise exception 'La fila de reglas_programa no se puede borrar; edita sus valores' using errcode = '42501';
end;
$$;

drop trigger if exists reglas_no_borrar on public.reglas_programa;
create trigger reglas_no_borrar
  before delete on public.reglas_programa
  for each row execute function public.impedir_borrar_reglas();

-- Las reglas vigentes (la única fila)
create or replace function public.reglas()
returns public.reglas_programa
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r public.reglas_programa;
begin
  select * into r from public.reglas_programa where id;
  if not found then
    raise exception 'Falta la fila de reglas_programa: ejecuta de nuevo supabase/schema.sql';
  end if;
  return r;
end;
$$;

-- ¿El correo es de un dominio excluido (empleados)? Acepta subdominios.
create or replace function public.dominio_excluido(p_correo text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.reglas_programa r,
         unnest(string_to_array(lower(regexp_replace(r.dominios_excluidos, '\s', '', 'g')), ',')) as d(dominio)
    where r.id
      and ltrim(d.dominio, '@') <> ''
      and (
        split_part(lower(trim(p_correo)), '@', 2) = ltrim(d.dominio, '@')
        or split_part(lower(trim(p_correo)), '@', 2) like '%.' || ltrim(d.dominio, '@')
      )
  );
$$;

-- Historial de cambios en las reglas (también los hechos en el Table Editor)
create table if not exists public.reglas_historial (
  id             uuid primary key default gen_random_uuid(),
  usuario_id     uuid references auth.users (id) on delete set null,
  usuario_correo text,
  cambios        jsonb not null,
  created_at     timestamptz not null default now()
);

create or replace function public.registrar_historial_reglas()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  campo text;
  antes jsonb := to_jsonb(old) - 'updated_at';
  despues jsonb := to_jsonb(new) - 'updated_at';
  cambios jsonb := '{}'::jsonb;
begin
  for campo in select jsonb_object_keys(despues) loop
    if (antes -> campo) is distinct from (despues -> campo) then
      cambios := cambios || jsonb_build_object(campo, jsonb_build_object('antes', antes -> campo, 'despues', despues -> campo));
    end if;
  end loop;
  if cambios <> '{}'::jsonb then
    insert into public.reglas_historial (usuario_id, usuario_correo, cambios)
    values (auth.uid(), coalesce(auth.jwt() ->> 'email', 'Table Editor / sistema'), cambios);
  end if;
  return null;
end;
$$;

drop trigger if exists reglas_historial_cambios on public.reglas_programa;
create trigger reglas_historial_cambios
  after update on public.reglas_programa
  for each row execute function public.registrar_historial_reglas();

-- ---------------------------------------------------------------------
-- Tabla: planes (se edita en Supabase → Table Editor → planes)
--   bono  = valor que se paga al referente, una sola vez por referido
--   alias = otros nombres con que el plan puede aparecer en la Google
--           Sheet, ej. {"Escala mensual","ESCALA PRO"}
-- ---------------------------------------------------------------------
create table if not exists public.planes (
  id         text primary key check (id ~ '^[a-z0-9_-]{2,40}$'),
  nombre     text not null unique check (length(trim(nombre)) between 2 and 80),
  bono       numeric(14, 2) not null check (bono >= 0),
  alias      text[] not null default '{}',
  activo     boolean not null default true,  -- false = no aparece en el formulario
  orden      int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists planes_updated_at on public.planes;
create trigger planes_updated_at
  before update on public.planes
  for each row execute function public.actualizar_updated_at();

-- Valores iniciales. "do nothing": si ya los editaste, no se sobrescriben.
insert into public.planes (id, nombre, bono, orden) values
  ('escala',  'Plan Escala',   20000, 1),
  ('experto', 'Plan Experto',  80000, 2),
  ('control', 'Plan Control', 100000, 3)
on conflict (id) do nothing;

-- Encuentra el plan que corresponde al texto de la hoja (por nombre o alias).
create or replace function public.buscar_plan_id(t text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.id
  from public.planes p
  where public.normalizar_nombre_plan(t) is not null
    and (
      public.normalizar_nombre_plan(p.nombre) = public.normalizar_nombre_plan(t)
      or p.id = public.normalizar_nombre_plan(t)
      or exists (
        select 1 from unnest(p.alias) a
        where public.normalizar_nombre_plan(a) = public.normalizar_nombre_plan(t)
      )
    )
  order by p.orden
  limit 1;
$$;

-- ---------------------------------------------------------------------
-- Tabla: referentes
-- ---------------------------------------------------------------------
create table if not exists public.referentes (
  id           uuid primary key references auth.users (id) on delete cascade,
  nombre       text not null check (length(trim(nombre)) between 2 and 120),
  correo       text not null unique check (correo = lower(trim(correo))),
  telefono     text not null,
  telefono_normalizado text generated always as (public.normalizar_telefono(telefono)) stored,
  cuenta_dropi text not null,
  codigo       text not null unique default public.generar_codigo_referente()
                 check (codigo ~ '^[A-Z0-9]{6,16}$'),
  activo       boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.referentes
  -- Identidad comparable (ver funciones de arriba)
  add column if not exists correo_identidad  text generated always as (public.normalizar_correo_identidad(correo)) stored,
  add column if not exists dropi_normalizada text generated always as (public.normalizar_dropi(cuenta_dropi)) stored,
  -- Autorización de tratamiento de datos (Ley 1581 de 2012). Vacías en los
  -- referentes que se registraron antes de pedir la casilla.
  add column if not exists autoriza_datos   boolean,
  add column if not exists autorizado_en    timestamptz,
  add column if not exists version_politica text,
  -- Términos del programa aceptados al registrarse
  add column if not exists acepta_terminos       boolean,
  add column if not exists terminos_aceptados_en timestamptz,
  add column if not exists version_terminos      text,
  -- Suspensión (la decide el super_admin, con motivo)
  add column if not exists suspendido        boolean not null default false,
  add column if not exists suspendido_en     timestamptz,
  add column if not exists motivo_suspension text,
  -- Identificadores de la persona (correo, teléfono, cuenta Dropi). Se
  -- ACUMULAN: si el referente cambia su teléfono o su cuenta Dropi, los
  -- anteriores siguen contando (así no puede cambiarlos para referirse a
  -- sí mismo). Los mantiene el disparador referentes_identidad.
  add column if not exists identificadores text[] not null default '{}',
  -- País del celular (CO, MX, AR…). El teléfono va en el formato estándar.
  add column if not exists telefono_pais text check (telefono_pais is null or telefono_pais ~ '^[A-Z]{2}$');

create index if not exists referentes_suspendido_idx on public.referentes (suspendido);
create index if not exists referentes_telefono_idx on public.referentes (telefono_normalizado);
create index if not exists referentes_identificadores_idx on public.referentes using gin (identificadores);

-- Referentes que ya existían: se calculan sus identificadores (sin el
-- disparador, para no rechazar datos viejos; ver el reporte en
-- supabase/reporte-identidades.sql).
drop trigger if exists referentes_identidad on public.referentes;
update public.referentes f
   set identificadores = (
     select coalesce(array_agg(distinct x order by x), '{}'::text[])
     from unnest(f.identificadores || public.identificadores_persona(f.correo, f.telefono, f.cuenta_dropi)) as x)
 where not (public.identificadores_persona(f.correo, f.telefono, f.cuenta_dropi) <@ f.identificadores);

-- Un solo referente por persona: si el correo, el teléfono o la cuenta
-- Dropi (en cualquier campo) ya es de otro referente, se rechaza.
create or replace function public.validar_identidad_referente()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[] := public.identificadores_persona(new.correo, new.telefono, new.cuenta_dropi);
begin
  if tg_op = 'UPDATE' then
    -- Los identificadores nunca se pierden (ni se pueden escribir a mano)
    new.identificadores := (
      select coalesce(array_agg(distinct x order by x), '{}'::text[])
      from unnest(coalesce(old.identificadores, '{}'::text[]) || v_ids) as x);
    -- Sin datos nuevos, no hay nada que revisar
    if v_ids <@ coalesce(old.identificadores, '{}'::text[]) then
      return new;
    end if;
  else
    new.identificadores := v_ids;
  end if;

  perform public.bloquear_identidad(v_ids);
  if exists (select 1 from public.referentes f where f.id <> new.id and f.identificadores && v_ids) then
    raise exception 'REFERENTE_DUPLICADO' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger referentes_identidad
  before insert or update of correo, telefono, cuenta_dropi, identificadores on public.referentes
  for each row execute function public.validar_identidad_referente();

-- Celular válido (ver validar_telefono). El nombre empieza por "a" para
-- que corra antes que la revisión de identidad (orden alfabético).
drop trigger if exists referentes_a_telefono on public.referentes;
create trigger referentes_a_telefono
  before insert or update of telefono, telefono_pais on public.referentes
  for each row execute function public.validar_telefono();

drop trigger if exists referentes_updated_at on public.referentes;
create trigger referentes_updated_at
  before update on public.referentes
  for each row execute function public.actualizar_updated_at();

-- ¿El usuario con sesión es un referente NO suspendido?
create or replace function public.referente_habilitado()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.referentes f where f.id = auth.uid() and not f.suspendido);
$$;

-- Cuando alguien se registra como referente (login por link mágico),
-- la app envía nombre, teléfono, cuenta Dropi y las aceptaciones como
-- "metadata". Este disparador crea su fila de referente automáticamente.
-- Solo actúa si la metadata trae rol = 'referente' (así un super_admin
-- creado a mano no queda registrado como referente).
-- Los correos de dominios excluidos (empleados) se rechazan aquí también.
create or replace function public.crear_referente_desde_auth()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new.raw_user_meta_data ->> 'rol', '') = 'referente' then
    if public.dominio_excluido(new.email) then
      raise exception 'DOMINIO_EXCLUIDO' using errcode = 'P0001';
    end if;

    insert into public.referentes (
      id, nombre, correo, telefono, telefono_pais, cuenta_dropi,
      autoriza_datos, autorizado_en, version_politica,
      acepta_terminos, terminos_aceptados_en, version_terminos
    )
    values (
      new.id,
      trim(new.raw_user_meta_data ->> 'nombre'),
      lower(trim(new.email)),
      trim(new.raw_user_meta_data ->> 'telefono'),
      nullif(upper(trim(new.raw_user_meta_data ->> 'telefono_pais')), ''),
      trim(new.raw_user_meta_data ->> 'cuenta_dropi'),
      (new.raw_user_meta_data ->> 'autoriza_datos') = 'true',
      case when (new.raw_user_meta_data ->> 'autoriza_datos') = 'true' then now() end,
      nullif(trim(new.raw_user_meta_data ->> 'version_politica'), ''),
      (new.raw_user_meta_data ->> 'acepta_terminos') = 'true',
      case when (new.raw_user_meta_data ->> 'acepta_terminos') = 'true' then now() end,
      nullif(trim(new.raw_user_meta_data ->> 'version_terminos'), '')
    )
    on conflict (id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists al_crear_usuario on auth.users;
create trigger al_crear_usuario
  after insert on auth.users
  for each row execute function public.crear_referente_desde_auth();

-- Revisión previa del registro de referentes (la usa el servidor para
-- dar un mensaje claro; el disparador referentes_identidad lo vuelve a
-- revisar al crear la fila):
--   'mismo_correo' = ya es referente con ESE correo (se le manda el link para entrar)
--   'ocupada'      = otro referente ya tiene alguno de estos identificadores
--   'libre'        = puede registrarse
create or replace function public.estado_identidad_referente(p_correo text, p_telefono text, p_dropi text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when exists (select 1 from public.referentes f where f.correo = lower(trim(p_correo))) then 'mismo_correo'
    when exists (select 1 from public.referentes f
                  where f.identificadores && public.identificadores_persona(p_correo, p_telefono, p_dropi)) then 'ocupada'
    else 'libre'
  end;
$$;

-- Historial de suspensiones y reactivaciones
create table if not exists public.referentes_historial (
  id             uuid primary key default gen_random_uuid(),
  referente_id   uuid not null references public.referentes (id) on delete cascade,
  usuario_id     uuid references auth.users (id) on delete set null,
  usuario_correo text,
  accion         text not null,
  motivo         text,
  created_at     timestamptz not null default now()
);

create index if not exists referentes_historial_idx on public.referentes_historial (referente_id, created_at desc);

-- ---------------------------------------------------------------------
-- Tabla: pagos (un pago puede cubrir varios referidos de un referente)
-- ---------------------------------------------------------------------
create table if not exists public.pagos (
  id           uuid primary key default gen_random_uuid(),
  referente_id uuid not null references public.referentes (id) on delete restrict,
  fecha_pago   date not null,
  valor_pagado numeric(14, 2) not null check (valor_pagado >= 0),
  nota         text check (nota is null or length(nota) <= 500),
  soporte_path text not null,  -- ruta del archivo en el bucket "soportes-pagos"
  creado_por   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now()
);

create index if not exists pagos_referente_idx on public.pagos (referente_id);

-- ---------------------------------------------------------------------
-- Tabla: referidos
-- ---------------------------------------------------------------------
create table if not exists public.referidos (
  id            uuid primary key default gen_random_uuid(),
  referente_id  uuid not null references public.referentes (id) on delete restrict,

  -- Datos del formulario
  nombre        text check (nombre is null or length(trim(nombre)) between 2 and 120),
  correo        text not null check (correo = lower(trim(correo))),
  telefono      text not null,
  telefono_normalizado text generated always as (public.normalizar_telefono(telefono)) stored,
  cuenta_dropi  text not null,
  tipo          public.tipo_referido not null,
  plan_solicitado text references public.planes (id) on update cascade,

  -- Autorización de tratamiento de datos (Ley 1581 de 2012).
  -- Se guarda la prueba: que aceptó, cuándo, qué versión de la política
  -- y desde dónde (IP / navegador).
  autoriza_datos      boolean not null check (autoriza_datos = true),
  autorizado_en       timestamptz not null default now(),
  version_politica    text not null,
  ip_origen           inet,
  user_agent          text,

  -- Resultado del cruce con la Google Sheet de afiliados ATOM
  afiliado_atom       boolean,              -- ESTADO MANUAL = ACTIVE; null = todavía no se ha cruzado
  cruce_por           public.metodo_cruce,  -- cómo se encontró (correo o teléfono)
  plan_hoja           text,                 -- el plan tal como aparece en la hoja
  plan_afiliado_id    text references public.planes (id) on update cascade,
  cruce_actualizado_en timestamptz,

  -- Bono (pago único por referido)
  bono                numeric(14, 2) check (bono is null or bono >= 0),
  estado_bono         text not null default 'estimado',
  editado_manual      boolean not null default false, -- true = las reglas y el cruce ya no lo cambian
  pago_id             uuid references public.pagos (id) on delete restrict,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Columnas nuevas para bases de datos creadas con versiones anteriores
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'referidos' and column_name = 'plan')
     and not exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'referidos' and column_name = 'plan_hoja') then
    alter table public.referidos rename column plan to plan_hoja;
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'referidos' and column_name = 'valor_comision')
     and not exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'referidos' and column_name = 'bono') then
    alter table public.referidos rename column valor_comision to bono;
  end if;
end $$;

alter table public.referidos
  add column if not exists nombre text check (nombre is null or length(trim(nombre)) between 2 and 120),
  add column if not exists plan_solicitado text references public.planes (id) on update cascade,
  add column if not exists plan_hoja text,
  add column if not exists plan_afiliado_id text references public.planes (id) on update cascade,
  add column if not exists bono numeric(14, 2) check (bono is null or bono >= 0),
  add column if not exists estado_bono text not null default 'estimado',
  add column if not exists editado_manual boolean not null default false,
  add column if not exists pago_id uuid references public.pagos (id) on delete restrict;

-- El estado del bono antes era un "enum" de Postgres; ahora es texto con
-- una lista fija (así se pueden agregar estados sin pasos extra).
do $$ begin
  if to_regtype('public.estado_bono') is not null then
    drop function if exists public.editar_referido(uuid, text, boolean, numeric, public.estado_bono);
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'referidos'
                 and column_name = 'estado_bono' and udt_name = 'estado_bono') then
      alter table public.referidos drop constraint if exists referidos_pagado_con_pago;
      alter table public.referidos alter column estado_bono drop default;
      alter table public.referidos alter column estado_bono type text using estado_bono::text;
      alter table public.referidos alter column estado_bono set default 'estimado';
    end if;
    drop type public.estado_bono;
  end if;
end $$;

alter table public.referidos
  -- Identidad comparable (ver funciones de arriba)
  add column if not exists correo_identidad  text generated always as (public.normalizar_correo_identidad(correo)) stored,
  add column if not exists dropi_normalizada text generated always as (public.normalizar_dropi(cuenta_dropi)) stored,
  -- Confirmación por correo (si la regla está activa)
  add column if not exists requiere_confirmacion   boolean not null default false,
  add column if not exists token_confirmacion_hash text,          -- sha256 del token del correo
  add column if not exists confirmado_en           timestamptz,   -- null = pendiente de confirmar
  -- Vigencia del registro
  add column if not exists vence_en    timestamptz,               -- fin del plazo para activarse
  add column if not exists vencido_en  timestamptz,               -- cuándo venció (la persona quedó libre)
  -- Datos de la hoja para las reglas
  add column if not exists en_hoja                    boolean,    -- aparece en la hoja con cualquier estado
  add column if not exists cliente_previo             boolean,    -- ya estaba en la hoja al registrarse (null = sin revisar)
  add column if not exists fecha_activacion_hoja      date,       -- columna SHEET_COL_FECHA_ACTIVACION (opcional)
  add column if not exists fecha_activacion_detectada timestamptz, -- primera vez que el cruce vio ESTADO MANUAL = ACTIVE
  add column if not exists fecha_activacion           timestamptz, -- la que usan las reglas (hoja o detectada)
  add column if not exists fecha_activacion_origen    text check (fecha_activacion_origen is null or fecha_activacion_origen in ('hoja', 'cruce')),
  add column if not exists activo_desde               timestamptz, -- inicio de la racha ACTIVE actual (permanencia)
  -- Bono único y fijo
  add column if not exists bono_fijado_en       timestamptz,       -- cuándo se fijó el bono (activación válida)
  add column if not exists plan_hoja_activacion text,              -- plan de la hoja en el momento de activarse
  add column if not exists fecha_por_pagar      timestamptz,       -- cuándo pasa (o pasó) a por_pagar
  add column if not exists por_pagar_desde      timestamptz,       -- cuándo cumplió la permanencia
  -- Identidad cruzada (ver identificadores_persona)
  add column if not exists identificadores text[]
    generated always as (public.identificadores_persona(correo, telefono, cuenta_dropi)) stored,
  add column if not exists hoja_identificadores text[],            -- buyer_email y TELEFONO de su fila en la hoja
  add column if not exists es_referente boolean not null default false, -- al registrarse coincidía con OTRO referente
  -- Revisión del super_admin (no genera bono mientras tanto). Una vez
  -- puesta no se quita sola; se resuelve con una "Excepción manual".
  --   posible_auto_referido = su fila de la hoja coincide con el referente
  --   afiliado_duplicado    = esa fila de la hoja ya generó bono con otro referido
  --   revision_manual       = el módulo de activaciones no pudo decidir solo
  --                           (mismo día sin hora, varios registros posibles…)
  add column if not exists revision text,
  -- País del celular (CO, MX, AR…). El teléfono va en el formato estándar.
  add column if not exists telefono_pais text check (telefono_pais is null or telefono_pais ~ '^[A-Z]{2}$'),
  -- Lo único del contacto que ve el referente en su panel ('an•••@gmail.com')
  add column if not exists correo_oculto text generated always as (public.ocultar_correo(correo)) stored,
  -- Lo único del nombre que ve el referente ('Ana M.')
  add column if not exists nombre_parcial text generated always as (public.nombre_parcial(nombre)) stored,
  -- Pagado con riesgo: el bono ya se pagó, pero el referido dejó de estar
  -- ACTIVE antes de cumplir 30 días desde su activación (la permanencia
  -- de operación es más corta que la de los Términos). Es una ALERTA para
  -- revisar una posible compensación (Términos, 7.1): no descuenta nada y
  -- el estado sigue siendo "pagado". El super_admin la marca como revisada.
  add column if not exists pagado_con_riesgo_en timestamptz,
  add column if not exists riesgo_revisado_en   timestamptz;

-- Correo al referente cuando su bono pasa a "por pagar" (una sola vez).
-- La PRIMERA vez que se agrega la columna, los bonos que ya estaban por
-- pagar o pagados se marcan como avisados (no se envían correos viejos).
do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'referidos' and column_name = 'aviso_por_pagar_en') then
    alter table public.referidos add column aviso_por_pagar_en timestamptz;
    alter table public.referidos disable trigger user;
    update public.referidos set aviso_por_pagar_en = now()
     where estado_bono in ('por_pagar', 'pagado') or por_pagar_desde is not null;
    alter table public.referidos enable trigger user;
  end if;
end $$;

alter table public.referidos drop constraint if exists referidos_revision_check;
alter table public.referidos add constraint referidos_revision_check
  check (revision is null or revision in ('posible_auto_referido', 'afiliado_duplicado', 'revision_manual'));

-- Origen de la fecha de activación: la hoja, el cruce o el módulo de activaciones
alter table public.referidos drop constraint if exists referidos_fecha_activacion_origen_check;
alter table public.referidos add constraint referidos_fecha_activacion_origen_check
  check (fecha_activacion_origen is null or fecha_activacion_origen in ('hoja', 'cruce', 'modulo'));

create index if not exists referidos_riesgo_idx on public.referidos (pagado_con_riesgo_en)
  where pagado_con_riesgo_en is not null and riesgo_revisado_en is null;

alter table public.referidos drop constraint if exists referidos_estado_valido;
alter table public.referidos add constraint referidos_estado_valido check (estado_bono in (
  'pendiente_confirmacion', 'estimado', 'en_verificacion', 'por_pagar', 'pagado', 'vencido', 'ya_cliente', 'no_aplica',
  'posible_auto_referido', 'afiliado_duplicado', 'revision_manual'
));

do $$ begin
  alter table public.referidos
    add constraint referidos_pagado_con_pago
    check ((estado_bono = 'pagado') = (pago_id is not null));
exception when duplicate_object then null; end $$;

-- Antes un correo solo podía estar una vez. Ahora una persona puede
-- registrarse de nuevo cuando su registro anterior vence; la regla de
-- "un solo registro vigente" la valida validar_nuevo_referido().
drop index if exists public.referidos_correo_unico;
create index if not exists referidos_correo_idx     on public.referidos (correo_identidad);
create index if not exists referidos_telefono_idx   on public.referidos (telefono_normalizado);
create index if not exists referidos_dropi_idx      on public.referidos (dropi_normalizada);
create index if not exists referidos_identificadores_idx      on public.referidos using gin (identificadores);
create index if not exists referidos_hoja_identificadores_idx on public.referidos using gin (hoja_identificadores);
create index if not exists referidos_revision_idx   on public.referidos (revision) where revision is not null;
create index if not exists referidos_referente_idx  on public.referidos (referente_id, created_at);
create index if not exists referidos_ip_idx         on public.referidos (ip_origen, created_at);
create index if not exists referidos_afiliado_idx   on public.referidos (afiliado_atom);
create index if not exists referidos_estado_idx     on public.referidos (estado_bono);
create index if not exists referidos_pago_idx       on public.referidos (pago_id);
create unique index if not exists referidos_token_idx on public.referidos (token_confirmacion_hash);

drop trigger if exists referidos_updated_at on public.referidos;
create trigger referidos_updated_at
  before update on public.referidos
  for each row execute function public.actualizar_updated_at();

-- Celular válido (ver validar_telefono). "referidos_a_telefono" corre
-- antes que "referidos_alta_validar" (orden alfabético).
drop trigger if exists referidos_a_telefono on public.referidos;
create trigger referidos_a_telefono
  before insert or update of telefono, telefono_pais on public.referidos
  for each row execute function public.validar_telefono();

-- ---------------------------------------------------------------------
-- Celulares SOSPECHOSOS: el mismo celular en 3 o más registros
-- (referentes y referidos, vigentes o vencidos). No se bloquean: se
-- muestran en /admin para revisión. Solo el super_admin o el servidor.
-- ---------------------------------------------------------------------
create or replace function public.telefonos_sospechosos()
returns table (telefono text, registros int, referentes uuid[], referidos uuid[])
language sql
stable
security definer
set search_path = public
as $$
  select t.telefono,
         count(*)::int,
         coalesce(array_agg(t.id) filter (where t.tabla = 'referente'), '{}'::uuid[]),
         coalesce(array_agg(t.id) filter (where t.tabla = 'referido'), '{}'::uuid[])
  from (
    select f.telefono_normalizado as telefono, f.id, 'referente' as tabla from public.referentes f
    union all
    select x.telefono_normalizado, x.id, 'referido' from public.referidos x
  ) t
  where t.telefono is not null
    and (public.es_super_admin() or coalesce(auth.jwt() ->> 'role', '') = 'service_role')
  group by t.telefono
  having count(*) >= 3
  order by count(*) desc, t.telefono;
$$;

-- ---------------------------------------------------------------------
-- Intentos del formulario público (para el límite por IP). Se borran
-- solos a los 2 días (en el cruce diario).
-- ---------------------------------------------------------------------
create table if not exists public.registros_intentos (
  id         bigint generated always as identity primary key,
  codigo     text,
  ip         inet,
  created_at timestamptz not null default now()
);

-- 'referido' = formulario /r/CODIGO · 'ingreso' = pedir link de acceso ·
-- 'registro_referente' = formulario /registro
alter table public.registros_intentos
  add column if not exists tipo text not null default 'referido'
    check (tipo in ('referido', 'ingreso', 'registro_referente'));

create index if not exists registros_intentos_ip_idx on public.registros_intentos (ip, created_at);
create index if not exists registros_intentos_tipo_idx on public.registros_intentos (tipo, ip, created_at);

-- ---------------------------------------------------------------------
-- ¿Esta persona ya está "ocupada" en el programa?
--   Un registro ocupa a la persona si está VIGENTE: confirmado, sin
--   vencer y que no sea "no aplica". Con p_historico = true también la
--   ocupa cualquier registro que alguna vez generó bono (el bono es
--   único en la vida del programa), también si su fila de la hoja
--   coincide con esta persona.
--   La comparación es cruzada: cualquier identificador contra cualquiera.
-- ---------------------------------------------------------------------
drop function if exists public.identidad_ocupada(text, text, text, uuid, boolean);
create or replace function public.identidad_ocupada(p_ids text[], p_excluir uuid, p_historico boolean)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.referidos x
    where x.id is distinct from p_excluir
      and x.identificadores && p_ids
      and (
        (x.vencido_en is null and x.confirmado_en is not null and x.estado_bono <> 'no_aplica')
        or (p_historico and x.bono_fijado_en is not null)
      )
  ) or (p_historico and exists (
    select 1 from public.referidos x
    where x.id is distinct from p_excluir
      and x.hoja_identificadores && p_ids
      and x.bono_fijado_en is not null
  ));
$$;

-- ---------------------------------------------------------------------
-- Reglas al CREAR un referido (se ejecuta antes de guardar)
--   • El link debe estar activo y el referente no suspendido.
--   • No auto-referirse: ningún identificador (correo, teléfono o cuenta
--     Dropi, en cualquier campo) puede coincidir con los del referente.
--   • Sin duplicados: un solo registro vigente por persona (misma
--     comparación cruzada).
--   • Si coincide con OTRO referente, queda marcado (es_referente).
--   • Límite de registros por link y por IP en la última hora.
--   • Fija la vigencia o deja el registro pendiente de confirmación.
-- Los errores llevan una clave que la app traduce a un mensaje amable.
-- ---------------------------------------------------------------------
create or replace function public.validar_nuevo_referido()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.reglas_programa := public.reglas();
  f public.referentes;
  v_act record;
  -- (la columna "identificadores" todavía no está calculada aquí)
  v_ids text[] := public.identificadores_persona(new.correo, new.telefono, new.cuenta_dropi);
begin
  select * into f from public.referentes where id = new.referente_id;
  if not found or not f.activo or f.suspendido then
    raise exception 'LINK_NO_DISPONIBLE' using errcode = 'P0001';
  end if;

  -- Cruzado: el correo del referente escrito como cuenta Dropi (o al revés) también cuenta
  if v_ids && f.identificadores then
    raise exception 'AUTO_REFERIDO' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('referente:' || new.referente_id::text, 0));
  perform public.bloquear_identidad(v_ids);

  if public.identidad_ocupada(v_ids, null, true) then
    raise exception 'DUPLICADO' using errcode = 'P0001';
  end if;

  -- ¿Es otro referente del programa? No se bloquea: queda marcado para el super_admin
  new.es_referente := exists (
    select 1 from public.referentes g where g.id <> f.id and g.identificadores && v_ids);

  if (select count(*) from public.referidos x
       where x.referente_id = new.referente_id and x.created_at > now() - interval '1 hour')
     >= r.max_registros_por_link_por_hora then
    raise exception 'LIMITE' using errcode = 'P0001';
  end if;
  if new.ip_origen is not null
     and (select count(*) from public.referidos x
           where x.ip_origen = new.ip_origen and x.created_at > now() - interval '1 hour')
         >= r.max_registros_por_link_por_hora then
    raise exception 'LIMITE' using errcode = 'P0001';
  end if;

  -- Campos que solo calcula el sistema (nadie los puede enviar al crear)
  new.estado_bono := 'estimado';
  new.editado_manual := false;
  new.pago_id := null;
  new.afiliado_atom := null;
  new.en_hoja := null;
  new.cliente_previo := null;
  new.plan_afiliado_id := null;
  new.vencido_en := null;
  new.fecha_activacion_hoja := null;
  new.fecha_activacion_detectada := null;
  new.fecha_activacion := null;
  new.fecha_activacion_origen := null;
  new.activo_desde := null;
  new.bono_fijado_en := null;
  new.plan_hoja_activacion := null;
  new.fecha_por_pagar := null;
  new.por_pagar_desde := null;
  new.hoja_identificadores := null;
  new.revision := null;
  new.created_at := now();

  -- ¿Ya es cliente? (tiene una activación registrada en el módulo, de
  -- cualquier tipo) → ya_cliente, bono 0, heredando estado activo y plan.
  select a.*, p.nombre as nombre_plan
    into v_act
    from public.activaciones a
    join public.planes p on p.id = a.plan_id
   where a.estado <> 'anulado' and a.identificadores && v_ids
   order by (a.estado = 'activo') desc, a.fecha_activacion desc nulls last, a.creado_en desc
   limit 1;
  if found then
    new.cliente_previo := true;
    new.en_hoja := true;
    new.afiliado_atom := (v_act.estado = 'activo');
    new.cruce_por := case
      when public.normalizar_correo_identidad(v_act.buyer_email) = any(v_ids) then 'correo'::public.metodo_cruce
      when v_act.celular is not null and v_act.celular = any(v_ids) then 'telefono'::public.metodo_cruce
    end;
    new.plan_hoja := v_act.nombre_plan;
    new.plan_afiliado_id := v_act.plan_id;
    new.fecha_activacion_hoja := v_act.fecha_activacion;
    new.hoja_identificadores := v_act.identificadores;
    new.cruce_actualizado_en := now();
  end if;

  new.requiere_confirmacion := r.confirmacion_referido_por_correo;
  if new.requiere_confirmacion then
    if new.token_confirmacion_hash is null then
      raise exception 'Falta el token de confirmación' using errcode = '22023';
    end if;
    new.confirmado_en := null;
    new.vence_en := null;  -- el plazo empieza al confirmar
  else
    new.token_confirmacion_hash := null;
    new.confirmado_en := now();
    new.vence_en := now() + make_interval(days => r.dias_vigencia_registro);
  end if;
  return new;
end;
$$;

-- El nombre empieza por "alta" para que corra ANTES que el cálculo del
-- bono (Postgres ejecuta los disparadores en orden alfabético).
drop trigger if exists referidos_alta_validar on public.referidos;
create trigger referidos_alta_validar
  before insert on public.referidos
  for each row execute function public.validar_nuevo_referido();

-- ---------------------------------------------------------------------
-- Cálculo automático del estado y el bono (antes de cada guardado)
--   Si el super_admin lo editó a mano o ya está pagado: no se toca.
--   En orden:
--    0. En revisión (posible auto-referido o fila de la hoja que ya generó
--       bono con otro referido) → ese estado, bono 0, hasta que el
--       super_admin lo resuelva con una excepción manual.
--    1. Vencido           → se queda vencido (bono 0).
--    2. Ya era cliente    → ya_cliente (bono 0).
--    3. Referente suspendido → no_aplica.
--    4. Sin confirmar     → pendiente_confirmacion (vence si pasa el plazo).
--    5. Activación válida (después del registro y dentro de la vigencia)
--       → se FIJA el bono con el plan del momento. Nunca se recalcula.
--    6. Con bono fijado   → en_verificacion mientras cumple la permanencia,
--       luego por_pagar (definitivo). Si deja de estar ACTIVE antes, estimado.
--    7. Sin activarse y con el plazo vencido (y un cruce posterior al
--       plazo que lo confirma) → vencido.
--    8. Si no             → estimado, bono del plan solicitado.
-- ---------------------------------------------------------------------
create or replace function public.calcular_bono_referido()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.reglas_programa;
  v_bogota constant text := 'America/Bogota';
  v_valida boolean;
  v_cruce_anterior timestamptz;  -- fecha del cruce anterior a este cambio
begin
  if new.editado_manual or new.estado_bono = 'pagado' then
    return new;
  end if;
  r := public.reglas();
  if tg_op = 'UPDATE' then
    v_cruce_anterior := old.cruce_actualizado_en;
  end if;

  -- 0. En revisión del super_admin: nunca pasa a por_pagar
  if new.revision is not null then
    new.estado_bono := new.revision;
    new.bono := 0;
    new.fecha_por_pagar := null;
    return new;
  end if;

  -- 1. Vencido (definitivo)
  if new.vencido_en is not null then
    new.estado_bono := 'vencido';
    new.bono := 0;
    return new;
  end if;

  -- 2. Ya era cliente al registrarse
  if new.cliente_previo then
    new.estado_bono := 'ya_cliente';
    new.bono := 0;
    return new;
  end if;

  -- 3. Referente suspendido
  if exists (select 1 from public.referentes f where f.id = new.referente_id and f.suspendido) then
    new.estado_bono := 'no_aplica';
    return new;
  end if;

  -- 4. Pendiente de confirmación (no cuenta para la vigencia)
  if new.confirmado_en is null then
    if now() > new.created_at + make_interval(days => r.dias_vigencia_registro) then
      new.vencido_en := now();
      new.estado_bono := 'vencido';
      new.bono := 0;
    else
      new.estado_bono := 'pendiente_confirmacion';
      new.bono := (select p.bono from public.planes p where p.id = new.plan_solicitado);
    end if;
    return new;
  end if;

  -- 5. ¿Activación válida? (se revisa una sola vez)
  if new.bono_fijado_en is null and new.afiliado_atom and new.fecha_activacion is not null then
    if (new.fecha_activacion at time zone v_bogota)::date < (new.created_at at time zone v_bogota)::date then
      -- Se activó ANTES de registrarse: ya era cliente
      new.cliente_previo := true;
      new.estado_bono := 'ya_cliente';
      new.bono := 0;
      return new;
    end if;
    v_valida :=
      (new.fecha_activacion at time zone v_bogota)::date <= (new.vence_en at time zone v_bogota)::date
      -- Detectada por el cruce: pudo activarse en cualquier momento desde
      -- el cruce anterior. Si ese cruce fue dentro del plazo, se acepta.
      or (new.fecha_activacion_origen = 'cruce'
          and v_cruce_anterior is not null
          and v_cruce_anterior <= new.vence_en);
    -- Sin bono doble: si esa misma fila de la hoja (buyer_email o
    -- TELEFONO) ya generó bono con otro referido, este no genera otro.
    if v_valida and exists (
      select 1 from public.referidos x
       where x.id <> new.id
         and x.bono_fijado_en is not null
         and x.estado_bono not in ('no_aplica', 'vencido', 'posible_auto_referido', 'afiliado_duplicado')
         and x.hoja_identificadores && new.hoja_identificadores
    ) then
      new.revision := 'afiliado_duplicado';
      new.estado_bono := 'afiliado_duplicado';
      new.bono := 0;
      return new;
    end if;
    if v_valida then
      new.bono_fijado_en := now();
      new.plan_hoja_activacion := new.plan_hoja;
      new.plan_afiliado_id := null;  -- se resuelve abajo con el plan de este momento
    end if;
  end if;

  -- 6. Bono fijado: único y fijo
  if new.bono_fijado_en is not null then
    if new.plan_afiliado_id is null then
      new.plan_afiliado_id := public.buscar_plan_id(new.plan_hoja_activacion);
      new.bono := (select p.bono from public.planes p where p.id = new.plan_afiliado_id);
    end if;

    if new.por_pagar_desde is not null then
      new.estado_bono := 'por_pagar';
    elsif new.afiliado_atom and new.activo_desde is not null then
      new.fecha_por_pagar := new.activo_desde + make_interval(days => r.dias_permanencia_para_pagar);
      if now() >= new.fecha_por_pagar then
        new.por_pagar_desde := now();
        new.estado_bono := 'por_pagar';
      else
        new.estado_bono := 'en_verificacion';
      end if;
    else
      -- Dejó de estar ACTIVE antes de cumplir la permanencia
      new.fecha_por_pagar := null;
      new.estado_bono := 'estimado';
    end if;
    return new;
  end if;

  -- 7. Venció sin activarse (solo si hubo un cruce después del plazo)
  if new.vence_en is not null and now() > new.vence_en
     and new.cruce_actualizado_en is not null and new.cruce_actualizado_en > new.vence_en then
    new.vencido_en := now();
    new.estado_bono := 'vencido';
    new.bono := 0;
    return new;
  end if;

  -- 8. Vigente, aún sin activarse
  new.plan_afiliado_id := null;
  new.fecha_por_pagar := null;
  new.estado_bono := 'estimado';
  new.bono := (select p.bono from public.planes p where p.id = new.plan_solicitado);
  return new;
end;
$$;

drop trigger if exists referidos_calcular_bono on public.referidos;
create trigger referidos_calcular_bono
  before insert or update on public.referidos
  for each row execute function public.calcular_bono_referido();

-- Si cambias el bono, el nombre o los alias de un plan, se recalculan
-- los referidos que siguen las reglas. Los bonos ya FIJADOS no cambian.
create or replace function public.recalcular_por_planes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('app.accion', 'Cambio en la tabla de planes', true);
  update public.referidos
     set plan_hoja = plan_hoja  -- "toca" la fila para que se recalcule
   where not editado_manual and estado_bono not in ('pagado', 'vencido', 'ya_cliente');
  return null;
end;
$$;

drop trigger if exists planes_recalcular on public.planes;
create trigger planes_recalcular
  after insert or update on public.planes
  for each statement execute function public.recalcular_por_planes();

-- Igual cuando cambian las reglas del bono (por ejemplo, los días de
-- permanencia). Los ajustes de la gestión comercial no recalculan nada.
create or replace function public.recalcular_por_reglas()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('app.accion', 'Cambio en las reglas del programa', true);
  update public.referidos
     set plan_hoja = plan_hoja
   where not editado_manual and estado_bono not in ('pagado', 'vencido', 'ya_cliente');
  return null;
end;
$$;

-- [migracion-comercial-embudo] inicio: recalcular
drop trigger if exists reglas_recalcular on public.reglas_programa;
create trigger reglas_recalcular
  after update of dias_vigencia_registro, dias_permanencia_para_pagar, confirmacion_referido_por_correo,
                  dominios_excluidos, max_registros_por_link_por_hora, valor_smmlv
  on public.reglas_programa
  for each statement execute function public.recalcular_por_reglas();
-- [migracion-comercial-embudo] fin: recalcular

-- ---------------------------------------------------------------------
-- Historial: quién cambió qué, cuándo y por qué
-- ---------------------------------------------------------------------
create table if not exists public.referidos_historial (
  id             uuid primary key default gen_random_uuid(),
  referido_id    uuid not null references public.referidos (id) on delete cascade,
  usuario_id     uuid references auth.users (id) on delete set null, -- null = sistema
  usuario_correo text,
  accion         text not null,
  cambios        jsonb not null,  -- { "campo": { "antes": ..., "despues": ... } }
  created_at     timestamptz not null default now()
);

alter table public.referidos_historial add column if not exists motivo text;

create index if not exists historial_referido_idx on public.referidos_historial (referido_id, created_at desc);

create or replace function public.registrar_historial_referido()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  campos constant text[] := array[
    'afiliado_atom', 'en_hoja', 'plan_hoja', 'plan_afiliado_id', 'bono', 'estado_bono', 'editado_manual',
    'pago_id', 'confirmado_en', 'vence_en', 'vencido_en', 'cliente_previo', 'fecha_activacion', 'bono_fijado_en',
    'revision', 'pagado_con_riesgo_en', 'riesgo_revisado_en'
  ];
  campo text;
  antes jsonb := to_jsonb(old);
  despues jsonb := to_jsonb(new);
  cambios jsonb := '{}'::jsonb;
  v_motivo text := nullif(current_setting('app.motivo', true), '');
begin
  foreach campo in array campos loop
    if (antes -> campo) is distinct from (despues -> campo) then
      cambios := cambios || jsonb_build_object(
        campo, jsonb_build_object('antes', antes -> campo, 'despues', despues -> campo));
    end if;
  end loop;

  if cambios <> '{}'::jsonb or v_motivo is not null then
    insert into public.referidos_historial (referido_id, usuario_id, usuario_correo, accion, motivo, cambios)
    values (
      new.id,
      auth.uid(),
      auth.jwt() ->> 'email',
      coalesce(nullif(current_setting('app.accion', true), ''),
               case when auth.uid() is null then 'Sistema' else 'Cambio' end),
      v_motivo,
      cambios
    );
  end if;

  -- Referido asociado a una activación: los cambios de estado que NO hace
  -- el módulo (reglas automáticas, excepciones manuales) también quedan en
  -- la bitácora de activaciones.
  if (antes -> 'estado_bono') is distinct from (despues -> 'estado_bono')
     and coalesce(current_setting('app.activaciones', true), '') = '' then
    insert into public.bitacora_activaciones (usuario_id, usuario_correo, accion, activacion_id, referido_id, antes, despues, justificacion)
    select auth.uid(), auth.jwt() ->> 'email',
           case when auth.uid() is null then 'cambio_automatico' else 'cambio_en_referido' end,
           l.activacion_id, new.id,
           jsonb_build_object('estado_bono', old.estado_bono, 'bono', old.bono),
           jsonb_build_object('estado_bono', new.estado_bono, 'bono', new.bono),
           coalesce(v_motivo, nullif(current_setting('app.accion', true), ''), 'Reglas del programa')
      from public.activaciones_vinculos l
     where l.referido_id = new.id
     limit 1;
  end if;
  return null;
end;
$$;

drop trigger if exists referidos_historial_cambios on public.referidos;
create trigger referidos_historial_cambios
  after update on public.referidos
  for each row execute function public.registrar_historial_referido();

-- =====================================================================
--  ACTIVACIONES: la fuente única de clientes y activaciones de ATOM
-- ---------------------------------------------------------------------
--  Reemplaza a la Google Sheet de afiliados. El super_admin carga los
--  clientes a mano (/admin/activaciones/nueva) o por archivo
--  (/admin/activaciones/cargar). Dos tipos:
--    cliente_previo   = ya era cliente de ATOM. Todo referido que coincida
--                       (correo, celular o cuenta Dropi) queda "ya_cliente".
--    activacion_nueva = se activó y pagó desde ahora. Fecha obligatoria.
--  Al guardar, el sistema busca el referido (identidad cruzada) y le pasa
--  los datos de la activación; la lógica del bono es LA MISMA de siempre
--  (calcular_bono_referido), como si los datos vinieran de la hoja.
--
--  Tablas:
--    lotes_activaciones       → cada carga masiva (archivo, estado, aprobación)
--    lotes_activaciones_filas → filas del archivo con su validación (vista previa)
--    activaciones             → un registro por cliente (nunca se borra: se anula)
--    activaciones_vinculos    → referidos que cada activación modificó, con su
--                               estado ANTERIOR (para poder revertir)
--    notas_ajuste_pago        → ajustes para el siguiente pago (bonos ya pagados)
--    bitacora_activaciones    → TODO lo que pasa, solo inserción (nadie la edita)
--    Storage "activaciones-cargas" → archivos subidos (bucket PRIVADO, 90 días)
-- =====================================================================

create table if not exists public.lotes_activaciones (
  id                   uuid primary key default gen_random_uuid(),
  tipo                 text not null check (tipo in ('cliente_previo', 'activacion_nueva')),
  --  subiendo → validando → validado | pendiente_aprobacion → aprobado → procesando →
  --  completo | parcial | fallido → (revertido). También rechazado, descartado y
  --  con_errores (TODO O NADA: alguna fila tiene error → no se puede confirmar).
  estado               text not null default 'subiendo' check (estado in (
                         'subiendo', 'validando', 'rechazado', 'validado', 'pendiente_aprobacion', 'aprobado',
                         'procesando', 'completo', 'parcial', 'fallido', 'descartado', 'revertido', 'con_errores')),
  archivo_nombre       text not null check (length(archivo_nombre) between 1 and 200),
  archivo_path         text check (archivo_path is null or length(archivo_path) <= 300),
  archivo_tamano       bigint check (archivo_tamano is null or archivo_tamano between 1 and 10485760),
  archivo_sha256       text check (archivo_sha256 is null or archivo_sha256 ~ '^[0-9a-f]{64}$'),
  archivo_repetido_de  uuid,          -- otro lote con el MISMO archivo (solo es un aviso)
  archivo_borrado_en   timestamptz,   -- el archivo se borra a los 90 días
  resumen              jsonb,         -- cifras de la validación
  error                text check (error is null or length(error) <= 2000),
  requiere_aprobacion  boolean not null default false,  -- más de 20 bonos o más de $1.000.000
  bonos_previstos      int not null default 0,
  valor_bonos_previsto numeric(14, 2) not null default 0,
  filas_guardadas      int not null default 0,
  filas_fallidas       int not null default 0,
  creado_por           uuid references auth.users (id) on delete set null,
  creado_en            timestamptz not null default now(),
  validado_en          timestamptz,
  aprobado_por         uuid references auth.users (id) on delete set null,
  aprobado_en          timestamptz,
  confirmado_por       uuid references auth.users (id) on delete set null,
  confirmado_en        timestamptz,
  terminado_en         timestamptz,
  revertido_por        uuid references auth.users (id) on delete set null,
  revertido_en         timestamptz,
  motivo_reversion     text check (motivo_reversion is null or length(motivo_reversion) <= 1000),
  actualizado_en       timestamptz not null default now()
);

-- Bases creadas antes del estado con_errores
alter table public.lotes_activaciones drop constraint if exists lotes_activaciones_estado_check;
alter table public.lotes_activaciones add constraint lotes_activaciones_estado_check check (estado in (
  'subiendo', 'validando', 'rechazado', 'validado', 'pendiente_aprobacion', 'aprobado',
  'procesando', 'completo', 'parcial', 'fallido', 'descartado', 'revertido', 'con_errores'));

create index if not exists lotes_activaciones_creado_idx on public.lotes_activaciones (creado_en desc);
create index if not exists lotes_activaciones_sha_idx on public.lotes_activaciones (archivo_sha256);

-- Filas del archivo (vista previa). Estados:
--   valida    = se puede guardar (con "previsto": lo que pasará al guardarla)
--   error     = no se guarda (ver "errores")
--   duplicada = ya estaba cargada (misma persona, fecha y plan): no se repite
--   guardada  = se guardó (activacion_id)
--   fallida   = era válida pero falló al guardarla (ver "errores")
create table if not exists public.lotes_activaciones_filas (
  id            bigint generated always as identity primary key,
  lote_id       uuid not null references public.lotes_activaciones (id) on delete cascade,
  orden         int not null,
  archivo       text check (archivo is null or length(archivo) <= 200), -- archivo dentro del .zip
  fila          int not null,   -- número de fila como se ve en Excel
  datos         jsonb,          -- valores ya normalizados
  original      jsonb,          -- valores tal como venían en el archivo
  estado        text not null check (estado in ('valida', 'error', 'duplicada', 'guardada', 'fallida')),
  errores       text[] not null default '{}',
  previsto      jsonb,
  activacion_id uuid,
  unique (lote_id, orden)
);

create index if not exists lotes_activaciones_filas_estado_idx on public.lotes_activaciones_filas (lote_id, estado, orden);

create table if not exists public.activaciones (
  id               uuid primary key default gen_random_uuid(),
  tipo             text not null check (tipo in ('cliente_previo', 'activacion_nueva')),
  nombre           text not null check (length(trim(nombre)) between 2 and 120),
  -- Correo de la cuenta ATOM/Dropi (buyer_email): minúsculas y sin espacios
  buyer_email      text not null check (buyer_email = lower(trim(buyer_email)) and buyer_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- Celular en el formato estándar (E.164 sin "+"), opcional
  celular          text check (celular is null or celular ~ '^[1-9][0-9]{6,14}$'),
  cuenta_dropi     text check (cuenta_dropi is null or length(cuenta_dropi) between 3 and 120),
  identificadores  text[] generated always as (public.identificadores_persona(buyer_email, celular, cuenta_dropi)) stored,
  plan_id          text not null references public.planes (id) on update cascade,
  fecha_activacion date,   -- día en Colombia
  hora_activacion  time,   -- hora en Colombia (opcional)
  estado           text not null default 'activo'
                     check (estado in ('activo', 'inactivo', 'cancelado', 'reembolsado', 'anulado')),
  origen           text not null check (origen in ('manual', 'carga_masiva')),
  lote_id          uuid references public.lotes_activaciones (id) on delete restrict,
  referido_id      uuid references public.referidos (id) on delete restrict, -- referido asociado (activación nueva)
  referido_elegido boolean not null default false, -- true = el super_admin eligió el referido (o "ninguno")
  resultado        text,    -- resultado de las reglas la última vez que se aplicaron
  detalle          jsonb,   -- motivo, candidatos, cifras
  reactivado_en    timestamptz,
  notas            text check (notas is null or length(notas) <= 1000),
  creado_por       uuid references auth.users (id) on delete set null,
  creado_en        timestamptz not null default now(),
  actualizado_por  uuid references auth.users (id) on delete set null,
  actualizado_en   timestamptz not null default now(),
  constraint activaciones_fecha_obligatoria check (tipo = 'cliente_previo' or fecha_activacion is not null),
  constraint activaciones_hora_con_fecha check (hora_activacion is null or fecha_activacion is not null),
  constraint activaciones_origen_lote check ((origen = 'carga_masiva') = (lote_id is not null))
);

create index if not exists activaciones_identificadores_idx on public.activaciones using gin (identificadores);
create index if not exists activaciones_lote_idx on public.activaciones (lote_id);
create index if not exists activaciones_referido_idx on public.activaciones (referido_id);
create index if not exists activaciones_creado_idx on public.activaciones (creado_en desc);
create index if not exists activaciones_resultado_idx on public.activaciones (resultado);

-- Referidos que cada activación modificó y su estado ANTES (para revertir).
-- Un referido solo puede estar asociado a UNA activación.
create table if not exists public.activaciones_vinculos (
  activacion_id uuid not null references public.activaciones (id) on delete restrict,
  referido_id   uuid not null references public.referidos (id) on delete restrict,
  antes         jsonb not null,
  creado_en     timestamptz not null default now(),
  primary key (activacion_id, referido_id)
);

create unique index if not exists activaciones_vinculos_referido_idx on public.activaciones_vinculos (referido_id);

-- true = el módulo dejó al referido en "no aplica" porque el cliente se
-- reembolsó o canceló dentro de los 30 días (Términos 7.1 d). Si la
-- activación se anula o se vuelve a aplicar, ese referido sí se restaura.
alter table public.activaciones_vinculos add column if not exists por_reembolso boolean not null default false;

-- Bono YA PAGADO que una edición dejaría distinto: no se toca el pago,
-- queda una nota para tenerla en cuenta en el siguiente pago del referente.
create table if not exists public.notas_ajuste_pago (
  id            uuid primary key default gen_random_uuid(),
  referente_id  uuid not null references public.referentes (id) on delete restrict,
  referido_id   uuid references public.referidos (id) on delete restrict,
  activacion_id uuid references public.activaciones (id) on delete restrict,
  nota          text not null check (length(nota) between 5 and 2000),
  creado_por    uuid references auth.users (id) on delete set null,
  creado_en     timestamptz not null default now(),
  resuelta_por  uuid references auth.users (id) on delete set null,
  resuelta_en   timestamptz,
  resolucion    text check (resolucion is null or length(resolucion) <= 1000)
);

create index if not exists notas_ajuste_referente_idx on public.notas_ajuste_pago (referente_id, creado_en desc);

-- ---------------------------------------------------------------------
-- BITÁCORA: solo inserción. Nadie puede editar ni borrar registros (ni el
-- super_admin, ni el servidor con la clave secreta): lo impiden los
-- permisos Y los disparadores de abajo. Sin llaves foráneas a propósito:
-- borrar un usuario o un referido nunca cambia la bitácora.
-- ---------------------------------------------------------------------
create table if not exists public.bitacora_activaciones (
  id             bigint generated always as identity primary key,
  creado_en      timestamptz not null default now(),
  usuario_id     uuid,          -- null = el sistema (reglas automáticas, cron)
  usuario_correo text,
  accion         text not null check (length(accion) <= 60),
  activacion_id  uuid,
  lote_id        uuid,
  referido_id    uuid,
  antes          jsonb,
  despues        jsonb,
  justificacion  text check (justificacion is null or length(justificacion) <= 2000),
  ip             inet,
  navegador      text check (navegador is null or length(navegador) <= 500)
);

create index if not exists bitacora_activaciones_fecha_idx on public.bitacora_activaciones (creado_en desc);
create index if not exists bitacora_activaciones_activacion_idx on public.bitacora_activaciones (activacion_id, creado_en desc);
create index if not exists bitacora_activaciones_lote_idx on public.bitacora_activaciones (lote_id, creado_en desc);

create or replace function public.bitacora_solo_insercion()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  raise exception 'BITACORA_SOLO_INSERCION: la bitácora no se puede modificar ni borrar' using errcode = '42501';
end;
$$;

drop trigger if exists bitacora_no_editar on public.bitacora_activaciones;
create trigger bitacora_no_editar
  before update or delete on public.bitacora_activaciones
  for each row execute function public.bitacora_solo_insercion();

drop trigger if exists bitacora_no_vaciar on public.bitacora_activaciones;
create trigger bitacora_no_vaciar
  before truncate on public.bitacora_activaciones
  for each statement execute function public.bitacora_solo_insercion();

-- IP y navegador de quien hace la acción (los envía el servidor de la app).
-- También marca que la transacción la hace el módulo (así el disparador
-- del historial no anota dos veces el mismo cambio).
create or replace function public.fijar_contexto_bitacora(p_ctx jsonb)
returns void
language plpgsql
set search_path = public, pg_catalog
as $$
declare
  v_ip inet;
begin
  begin
    v_ip := nullif(trim(coalesce(p_ctx ->> 'ip', '')), '')::inet;
  exception when others then
    v_ip := null;
  end;
  perform set_config('app.bitacora_ip', coalesce(v_ip::text, ''), true);
  perform set_config('app.bitacora_navegador', left(coalesce(p_ctx ->> 'navegador', ''), 500), true);
  perform set_config('app.activaciones', 'si', true);
end;
$$;

create or replace function public.anotar_bitacora(
  p_accion text, p_activacion uuid, p_lote uuid, p_referido uuid,
  p_antes jsonb, p_despues jsonb, p_justificacion text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.bitacora_activaciones
    (usuario_id, usuario_correo, accion, activacion_id, lote_id, referido_id, antes, despues, justificacion, ip, navegador)
  values (
    auth.uid(), auth.jwt() ->> 'email', p_accion, p_activacion, p_lote, p_referido, p_antes, p_despues,
    nullif(left(trim(coalesce(p_justificacion, '')), 2000), ''),
    nullif(current_setting('app.bitacora_ip', true), '')::inet,
    nullif(current_setting('app.bitacora_navegador', true), '')
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Una sola activación (no anulada) por PERSONA (identidad cruzada).
-- Al CREAR también se revisan el correo y el celular con las reglas
-- estrictas (problema_contacto_activacion): ni el servidor ni el SQL
-- Editor pueden guardar uno inválido. Los registros ya existentes no se
-- tocan (y sus datos de contacto no se pueden editar).
-- ---------------------------------------------------------------------
create or replace function public.validar_activacion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[];
  v_otra uuid;
  v_problema text;
  v_celular text := nullif(trim(coalesce(new.celular, '')), '');
begin
  new.nombre := trim(new.nombre);
  new.buyer_email := lower(trim(new.buyer_email));
  new.celular := public.normalizar_telefono(nullif(trim(coalesce(new.celular, '')), ''));
  new.cuenta_dropi := nullif(trim(coalesce(new.cuenta_dropi, '')), '');
  new.notas := nullif(trim(coalesce(new.notas, '')), '');
  new.actualizado_en := now();

  if new.fecha_activacion > (now() at time zone 'America/Bogota')::date then
    raise exception 'FECHA_FUTURA' using errcode = '22023';
  end if;
  if new.fecha_activacion < date '2015-01-01' then
    raise exception 'FECHA_ANTIGUA' using errcode = '22023';
  end if;

  if tg_op = 'UPDATE' then
    -- Los datos de la persona no se cambian (si están mal, se anula y se crea otro)
    if new.buyer_email is distinct from old.buyer_email or new.celular is distinct from old.celular
       or new.cuenta_dropi is distinct from old.cuenta_dropi or new.tipo is distinct from old.tipo then
      raise exception 'Los datos de la persona y el tipo no se pueden cambiar: anula el registro y crea otro' using errcode = '22023';
    end if;
    if old.estado = 'anulado' and (
         new.estado is distinct from old.estado or new.plan_id is distinct from old.plan_id
         or new.fecha_activacion is distinct from old.fecha_activacion
         or new.hora_activacion is distinct from old.hora_activacion) then
      raise exception 'Este registro está anulado: no se puede cambiar' using errcode = '22023';
    end if;
    return new;
  end if;

  -- El celular se revisa como lo escribieron (normalizar no lo "arregla")
  v_problema := public.problema_contacto_activacion(
    new.tipo, new.buyer_email,
    case when v_celular is null then null else coalesce(new.celular, v_celular) end);
  if v_problema is not null then
    raise exception '%', v_problema using errcode = '22023';
  end if;

  if new.estado <> 'anulado' then
    v_ids := public.identificadores_persona(new.buyer_email, new.celular, new.cuenta_dropi);
    perform public.bloquear_identidad(v_ids);
    select a.id into v_otra from public.activaciones a
     where a.id <> new.id and a.estado <> 'anulado' and a.identificadores && v_ids
     order by a.creado_en limit 1;
    if v_otra is not null then
      raise exception 'ACTIVACION_DUPLICADA' using errcode = 'P0001', detail = v_otra::text;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists activaciones_validar on public.activaciones;
create trigger activaciones_validar
  before insert or update on public.activaciones
  for each row execute function public.validar_activacion();

-- Activación vigente de una persona (para avisar duplicados): null si no hay.
create or replace function public.activacion_de_persona(p_ids text[])
returns public.activaciones
language sql
stable
security definer
set search_path = public
as $$
  select a.* from public.activaciones a
   where a.estado <> 'anulado' and a.identificadores && p_ids
   order by a.creado_en
   limit 1;
$$;

-- ---------------------------------------------------------------------
-- Foto de los datos del referido que usa la regla del bono (antes de que
-- una activación los cambie) y cómo volver a dejarlos así.
-- ---------------------------------------------------------------------
create or replace function public.foto_referido(x public.referidos)
returns jsonb
language sql
immutable
set search_path = public, pg_catalog
as $$
  select jsonb_build_object(
    'en_hoja', x.en_hoja, 'afiliado_atom', x.afiliado_atom, 'cruce_por', x.cruce_por, 'plan_hoja', x.plan_hoja,
    'fecha_activacion_hoja', x.fecha_activacion_hoja, 'cliente_previo', x.cliente_previo,
    'fecha_activacion_detectada', x.fecha_activacion_detectada, 'fecha_activacion', x.fecha_activacion,
    'fecha_activacion_origen', x.fecha_activacion_origen, 'activo_desde', x.activo_desde,
    'bono_fijado_en', x.bono_fijado_en, 'plan_hoja_activacion', x.plan_hoja_activacion,
    'plan_afiliado_id', x.plan_afiliado_id, 'fecha_por_pagar', x.fecha_por_pagar, 'por_pagar_desde', x.por_pagar_desde,
    'hoja_identificadores', x.hoja_identificadores, 'revision', x.revision, 'vencido_en', x.vencido_en,
    'cruce_actualizado_en', x.cruce_actualizado_en, 'bono', x.bono, 'estado_bono', x.estado_bono);
$$;

create or replace function public.restaurar_referido(p_id uuid, f jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.referidos
     set editado_manual = false,  -- solo se restauran los que maneja el módulo
         en_hoja = (f ->> 'en_hoja')::boolean,
         afiliado_atom = (f ->> 'afiliado_atom')::boolean,
         cruce_por = (f ->> 'cruce_por')::public.metodo_cruce,
         plan_hoja = f ->> 'plan_hoja',
         fecha_activacion_hoja = (f ->> 'fecha_activacion_hoja')::date,
         cliente_previo = (f ->> 'cliente_previo')::boolean,
         fecha_activacion_detectada = (f ->> 'fecha_activacion_detectada')::timestamptz,
         fecha_activacion = (f ->> 'fecha_activacion')::timestamptz,
         fecha_activacion_origen = f ->> 'fecha_activacion_origen',
         activo_desde = (f ->> 'activo_desde')::timestamptz,
         bono_fijado_en = (f ->> 'bono_fijado_en')::timestamptz,
         plan_hoja_activacion = f ->> 'plan_hoja_activacion',
         plan_afiliado_id = case when exists (select 1 from public.planes p where p.id = f ->> 'plan_afiliado_id')
                                 then f ->> 'plan_afiliado_id' end,
         fecha_por_pagar = (f ->> 'fecha_por_pagar')::timestamptz,
         por_pagar_desde = (f ->> 'por_pagar_desde')::timestamptz,
         hoja_identificadores = case when jsonb_typeof(f -> 'hoja_identificadores') = 'array'
           then array(select jsonb_array_elements_text(f -> 'hoja_identificadores')) end,
         revision = f ->> 'revision',
         vencido_en = (f ->> 'vencido_en')::timestamptz,
         cruce_actualizado_en = (f ->> 'cruce_actualizado_en')::timestamptz,
         bono = (f ->> 'bono')::numeric,
         estado_bono = f ->> 'estado_bono'
   where id = p_id;
end;
$$;

-- Suelta los referidos que una activación había modificado: vuelven a su
-- estado anterior (y las reglas los recalculan). Los PAGADOS y los
-- editados a mano no se tocan: siguen asociados, salvo que la activación
-- se anule (p_todos), en cuyo caso solo se suelta la asociación.
create or replace function public.soltar_vinculos(p_activacion uuid, p_todos boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v record;
begin
  for v in
    select l.referido_id, l.antes, l.por_reembolso, x.estado_bono, x.editado_manual
      from public.activaciones_vinculos l
      join public.referidos x on x.id = l.referido_id
     where l.activacion_id = p_activacion
     order by l.referido_id
       for update of x
  loop
    if v.estado_bono = 'pagado' or (v.editado_manual and not v.por_reembolso) then
      if p_todos then
        delete from public.activaciones_vinculos where activacion_id = p_activacion and referido_id = v.referido_id;
      end if;
      continue;
    end if;
    perform public.restaurar_referido(v.referido_id, v.antes);
    delete from public.activaciones_vinculos where activacion_id = p_activacion and referido_id = v.referido_id;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- REGLAS de una activación (se aplican al crearla, al editarla y al
-- resolver una revisión). Devuelve lo que pasó, para mostrarlo.
--   Cliente previo   → todo referido que coincida: ya_cliente (bono 0).
--                      Si ya tenía bono fijado: revisión manual.
--   Activación nueva → se busca el referido por identidad cruzada:
--     sin referido                      → activacion_sin_referido
--     varios posibles                   → revision_manual
--     fecha ANTES del registro          → ya_cliente (bono 0)
--     MISMO día sin hora                → revision_manual
--     mismo día con hora                → se compara con la hora del registro
--     más de los días de vigencia (30)  → vencido (bono 0)
--     identificadores = los del referente → posible_auto_referido (bono 0)
--     si no                             → flujo normal del bono
--                                         (en_verificacion → por_pagar)
--   Referidos ya PAGADOS o editados a mano: se asocian pero no se tocan.
-- ---------------------------------------------------------------------
create or replace function public.aplicar_activacion(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bogota constant text := 'America/Bogota';
  a public.activaciones;
  pl public.planes;
  x public.referidos;
  f public.referentes;
  v_ts timestamptz;
  v_cand uuid[];
  v_posibles uuid[];
  v_tomados int;
  v_rid uuid;
  v_decision text;
  v_motivo text;
  v_resultado text;
  v_detalle jsonb := '{}'::jsonb;
  v_marcados int := 0;
  v_intactos int := 0;
  v_reg date;
begin
  select * into a from public.activaciones where id = p_id for update;
  if not found then
    raise exception 'El registro no existe' using errcode = 'P0002';
  end if;
  perform set_config('app.accion', 'Módulo de activaciones', true);

  -- 1. Lo que la activación había cambiado vuelve a como estaba
  perform public.soltar_vinculos(a.id, a.estado = 'anulado');

  if a.estado = 'anulado' then
    update public.activaciones set resultado = 'anulado', detalle = '{}'::jsonb where id = a.id;
    return jsonb_build_object('resultado', 'anulado');
  end if;

  select * into pl from public.planes where id = a.plan_id;
  v_ts := case when a.fecha_activacion is not null
               then (a.fecha_activacion + coalesce(a.hora_activacion, time '00:00'))::timestamp at time zone v_bogota end;

  -- 2. Candidatos
  if a.referido_elegido then
    v_cand := case when a.referido_id is null then '{}'::uuid[] else array[a.referido_id] end;
    if a.referido_id is not null and exists (
      select 1 from public.activaciones_vinculos l where l.referido_id = a.referido_id and l.activacion_id <> a.id) then
      raise exception 'Ese referido ya está asociado a otra activación' using errcode = '22023';
    end if;
    v_tomados := 0;
  else
    select coalesce(array_agg(x2.id order by x2.created_at), '{}'::uuid[]) into v_cand
      from public.referidos x2
     where x2.identificadores && a.identificadores
       and not exists (select 1 from public.activaciones_vinculos l where l.referido_id = x2.id and l.activacion_id <> a.id);
    select count(*) into v_tomados
      from public.referidos x2
     where x2.identificadores && a.identificadores
       and exists (select 1 from public.activaciones_vinculos l where l.referido_id = x2.id and l.activacion_id <> a.id);
  end if;

  v_detalle := jsonb_build_object('candidatos', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x2.id, 'nombre', coalesce(x2.nombre, x2.correo_oculto), 'referente', g.nombre,
             'registrado', x2.created_at, 'vence_en', x2.vence_en, 'estado_bono', x2.estado_bono) order by x2.created_at), '[]'::jsonb)
      from public.referidos x2 join public.referentes g on g.id = x2.referente_id
     where x2.id = any(v_cand)));

  -- 3a. Cliente previo: todos los que coinciden quedan como ya_cliente
  if a.tipo = 'cliente_previo' then
    foreach v_rid in array v_cand loop
      select * into x from public.referidos where id = v_rid for update;
      insert into public.activaciones_vinculos (activacion_id, referido_id, antes)
      values (a.id, v_rid, public.foto_referido(x)) on conflict do nothing;
      if x.estado_bono = 'pagado' or x.editado_manual then
        v_intactos := v_intactos + 1;
        continue;
      end if;
      update public.referidos
         set en_hoja = true,
             afiliado_atom = (a.estado = 'activo'),
             cruce_por = null,
             plan_hoja = pl.nombre,
             fecha_activacion_hoja = a.fecha_activacion,
             fecha_activacion = v_ts,
             fecha_activacion_detectada = v_ts,
             fecha_activacion_origen = case when v_ts is not null then 'modulo' end,
             activo_desde = null,
             cliente_previo = true,
             bono_fijado_en = null, plan_hoja_activacion = null, plan_afiliado_id = a.plan_id,
             fecha_por_pagar = null, por_pagar_desde = null,
             hoja_identificadores = a.identificadores,
             -- Ya tenía un bono fijado (por la hoja): que lo revise el super_admin
             revision = case when x.bono_fijado_en is not null then 'revision_manual' end,
             vencido_en = null,
             cruce_actualizado_en = now()
       where id = v_rid;
      v_marcados := v_marcados + 1;
    end loop;
    v_resultado := 'cliente_previo';
    v_detalle := v_detalle || jsonb_build_object('marcados', v_marcados, 'intactos', v_intactos);
    update public.activaciones
       set resultado = v_resultado, detalle = v_detalle,
           referido_id = case when cardinality(v_cand) > 0 then v_cand[1] end
     where id = a.id;
    return jsonb_build_object('resultado', v_resultado, 'marcados', v_marcados, 'intactos', v_intactos,
                              'candidatos', v_detalle -> 'candidatos');
  end if;

  -- 3b. Activación nueva
  if v_tomados > 0 then
    v_decision := 'revision_manual';
    v_motivo := 'Un referido de esta persona ya está asociado a otra activación';
  elsif cardinality(v_cand) = 0 then
    v_resultado := 'sin_referido';
  elsif a.referido_elegido then
    v_rid := v_cand[1];
  else
    -- Posibles: los que no habían vencido antes de la activación
    select coalesce(array_agg(x2.id order by x2.created_at), '{}'::uuid[]) into v_posibles
      from public.referidos x2
     where x2.id = any(v_cand)
       and not (x2.vence_en is not null and a.fecha_activacion > (x2.vence_en at time zone v_bogota)::date)
       and not (x2.editado_manual and x2.estado_bono in ('no_aplica', 'vencido'));
    if cardinality(v_posibles) > 1 then
      v_decision := 'revision_manual';
      v_motivo := 'Hay ' || cardinality(v_posibles) || ' registros de referido que podrían ser de esta persona';
    elsif cardinality(v_posibles) = 1 then
      v_rid := v_posibles[1];
    else
      -- Todos vencieron antes de la activación: el más reciente queda vencido
      v_rid := v_cand[cardinality(v_cand)];
      v_decision := 'vencido';
    end if;
  end if;

  if v_rid is null then
    v_resultado := coalesce(v_resultado, v_decision);
    v_detalle := v_detalle || jsonb_build_object('motivo', v_motivo);
    update public.activaciones
       set resultado = v_resultado, detalle = v_detalle,
           referido_id = case when referido_elegido then referido_id end
     where id = a.id;
    return jsonb_build_object('resultado', v_resultado, 'motivo', v_motivo, 'candidatos', v_detalle -> 'candidatos');
  end if;

  select * into x from public.referidos where id = v_rid for update;
  select * into f from public.referentes where id = x.referente_id;
  insert into public.activaciones_vinculos (activacion_id, referido_id, antes)
  values (a.id, v_rid, public.foto_referido(x)) on conflict do nothing;

  if x.estado_bono = 'pagado' then
    v_resultado := 'referido_pagado';
    v_motivo := 'El bono de este referido ya se pagó: no se modifica';
  elsif x.editado_manual then
    v_resultado := 'excepcion_manual';
    v_motivo := 'El referido tiene una excepción manual: no se modifica';
  else
    v_reg := (x.created_at at time zone v_bogota)::date;
    if v_decision is null then
      if a.fecha_activacion < v_reg then
        v_decision := 'ya_cliente';
        v_motivo := 'Se activó antes de registrarse como referido';
      elsif a.fecha_activacion = v_reg and a.hora_activacion is null then
        v_decision := 'revision_manual';
        v_motivo := 'Se activó el mismo día en que se registró y no se indicó la hora';
      elsif a.fecha_activacion = v_reg and v_ts < x.created_at then
        v_decision := 'ya_cliente';
        v_motivo := 'Se activó el mismo día, antes de la hora en que se registró';
      elsif x.vence_en is not null and a.fecha_activacion > (x.vence_en at time zone v_bogota)::date then
        v_decision := 'vencido';
        v_motivo := 'Se activó después de la vigencia del registro';
      else
        v_decision := 'valida';
      end if;
    elsif v_decision = 'vencido' then
      v_motivo := 'Se activó después de la vigencia del registro';
    end if;

    -- Posible auto-referido: los datos del cliente coinciden con los del referente
    if v_decision in ('valida', 'revision_manual') and a.identificadores && f.identificadores then
      v_decision := 'auto';
      v_motivo := 'Los datos del cliente coinciden con los del referente';
    end if;

    update public.referidos
       set en_hoja = true,
           afiliado_atom = (a.estado = 'activo'),
           cruce_por = case
             when public.normalizar_correo_identidad(a.buyer_email) = any(x.identificadores) then 'correo'::public.metodo_cruce
             when a.celular is not null and a.celular = any(x.identificadores) then 'telefono'::public.metodo_cruce
           end,
           plan_hoja = pl.nombre,
           fecha_activacion_hoja = a.fecha_activacion,
           fecha_activacion = v_ts,
           fecha_activacion_detectada = v_ts,
           fecha_activacion_origen = 'modulo',
           activo_desde = case when a.estado = 'activo' then greatest(v_ts, coalesce(a.reactivado_en, v_ts)) end,
           cliente_previo = (v_decision = 'ya_cliente'),
           bono_fijado_en = null, plan_hoja_activacion = null,
           plan_afiliado_id = case when v_decision = 'ya_cliente' then a.plan_id end,
           fecha_por_pagar = null, por_pagar_desde = null,
           hoja_identificadores = a.identificadores,
           revision = case v_decision when 'revision_manual' then 'revision_manual'
                                      when 'auto' then 'posible_auto_referido' end,
           vencido_en = case when v_decision = 'vencido' then coalesce(x.vencido_en, now()) end,
           cruce_actualizado_en = now()
     where id = v_rid
    returning * into x;
    v_resultado := x.estado_bono;
  end if;

  v_detalle := v_detalle || jsonb_build_object('motivo', v_motivo, 'decision', v_decision);
  update public.activaciones set resultado = v_resultado, detalle = v_detalle, referido_id = v_rid where id = a.id;

  return jsonb_build_object(
    'resultado', v_resultado,
    'motivo', v_motivo,
    'referido_id', x.id,
    'referido_nombre', coalesce(x.nombre, x.correo_oculto),
    'referido_registrado', x.created_at,
    'referente_id', f.id,
    'referente_nombre', f.nombre,
    'estado_bono', x.estado_bono,
    'bono', x.bono,
    'fecha_por_pagar', x.fecha_por_pagar,
    'candidatos', v_detalle -> 'candidatos'
  );
end;
$$;

-- Datos de una activación para la bitácora (sin campos calculados)
create or replace function public.foto_activacion(a public.activaciones)
returns jsonb
language sql
immutable
set search_path = public, pg_catalog
as $$
  select jsonb_build_object(
    'tipo', a.tipo, 'nombre', a.nombre, 'buyer_email', a.buyer_email, 'celular', a.celular,
    'cuenta_dropi', a.cuenta_dropi, 'plan_id', a.plan_id, 'fecha_activacion', a.fecha_activacion,
    'hora_activacion', a.hora_activacion, 'estado', a.estado, 'origen', a.origen, 'lote_id', a.lote_id,
    'referido_id', a.referido_id, 'referido_elegido', a.referido_elegido, 'resultado', a.resultado, 'notas', a.notas);
$$;

-- Estado y bono de los referidos asociados (para la bitácora y la vista previa)
create or replace function public.referidos_de_activacion(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'nombre', coalesce(x.nombre, x.correo_oculto), 'estado_bono', x.estado_bono, 'bono', x.bono)
           order by x.created_at), '[]'::jsonb)
    from public.activaciones_vinculos l join public.referidos x on x.id = l.referido_id
   where l.activacion_id = p_id;
$$;

-- ---------------------------------------------------------------------
-- Crear (interno): valida, guarda, aplica las reglas y anota la bitácora.
-- p = {tipo, nombre, buyer_email, celular, cuenta_dropi, plan_id, fecha,
--      hora, estado, notas, referido_id}
-- ---------------------------------------------------------------------
create or replace function public.crear_activacion_interna(p jsonb, p_origen text, p_lote uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_res jsonb;
  v_estado text := coalesce(nullif(p ->> 'estado', ''), 'activo');
  v_referido uuid := nullif(p ->> 'referido_id', '')::uuid;
  a public.activaciones;
begin
  if coalesce(p ->> 'tipo', '') not in ('cliente_previo', 'activacion_nueva') then
    raise exception 'Elige el tipo: cliente previo o activación nueva' using errcode = '22023';
  end if;
  if v_estado not in ('activo', 'inactivo', 'cancelado', 'reembolsado') then
    raise exception 'Estado no válido' using errcode = '22023';
  end if;
  if not exists (select 1 from public.planes where id = p ->> 'plan_id') then
    raise exception 'El plan no existe' using errcode = '22023';
  end if;
  if p ->> 'tipo' = 'activacion_nueva' and nullif(p ->> 'fecha', '') is null then
    raise exception 'La fecha de activación es obligatoria en una activación nueva' using errcode = '22023';
  end if;
  if v_referido is not null and not exists (select 1 from public.referidos where id = v_referido) then
    raise exception 'El referido elegido no existe' using errcode = '22023';
  end if;

  insert into public.activaciones (
    tipo, nombre, buyer_email, celular, cuenta_dropi, plan_id, fecha_activacion, hora_activacion,
    estado, origen, lote_id, referido_id, referido_elegido, notas, creado_por, actualizado_por)
  values (
    p ->> 'tipo', p ->> 'nombre', p ->> 'buyer_email', nullif(p ->> 'celular', ''), nullif(p ->> 'cuenta_dropi', ''),
    p ->> 'plan_id', nullif(p ->> 'fecha', '')::date, nullif(p ->> 'hora', '')::time,
    v_estado, p_origen, p_lote, v_referido, v_referido is not null, nullif(p ->> 'notas', ''), auth.uid(), auth.uid())
  returning id into v_id;

  v_res := public.aplicar_activacion(v_id);
  select * into a from public.activaciones where id = v_id;
  perform public.anotar_bitacora(
    case when p_lote is null then 'creacion_manual' else 'creacion_carga_masiva' end,
    v_id, p_lote, a.referido_id, null,
    public.foto_activacion(a) || jsonb_build_object('referidos', public.referidos_de_activacion(v_id)),
    null);
  return v_res || jsonb_build_object('id', v_id);
end;
$$;

-- Traduce un error de la base a un mensaje para el super_admin
create or replace function public.mensaje_error_activacion(p_mensaje text, p_detalle text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_mensaje = 'ACTIVACION_DUPLICADA' then
      coalesce((select 'Ya existe un registro para esta persona (' ||
                       case a.tipo when 'cliente_previo' then 'cliente previo' else 'activación nueva' end ||
                       coalesce(', ' || to_char(a.fecha_activacion, 'DD/MM/YYYY'), '') ||
                       ', plan ' || coalesce(p.nombre, a.plan_id) || '). Si algo cambió, edítalo.'
                  from public.activaciones a left join public.planes p on p.id = a.plan_id
                 where a.id::text = p_detalle),
               'Ya existe un registro para esta persona')
    when p_mensaje = 'FECHA_FUTURA' then 'La fecha de activación no puede ser futura'
    when p_mensaje = 'FECHA_ANTIGUA' then 'La fecha de activación es anterior a 2015: revísala'
    when p_mensaje like '%activaciones_buyer_email_check%' then 'El correo no es válido'
    when p_mensaje like '%activaciones_nombre_check%' then 'El nombre debe tener entre 2 y 120 caracteres'
    when p_mensaje like '%activaciones_celular_check%' then 'El celular no es válido'
    when p_mensaje like '%activaciones_cuenta_dropi_check%' then 'La cuenta Dropi debe tener entre 3 y 120 caracteres'
    when p_mensaje like 'invalid input syntax for type date%' or p_mensaje like 'date/time field value out of range%'
      then 'La fecha no es válida'
    when p_mensaje like 'invalid input syntax for type time%' then 'La hora no es válida'
    else p_mensaje
  end;
$$;

-- Simulación: hace TODO (con las mismas reglas) y lo deshace. Devuelve
-- lo que pasaría, o {error, mensaje} si no se puede guardar.
create or replace function public.simular_activacion(p jsonb, p_origen text, p_lote uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
  v_msg text;
  v_det text;
begin
  begin
    perform set_config('app.activaciones', 'si', true);
    v := public.crear_activacion_interna(p, p_origen, p_lote);
    raise exception 'SIMULACION' using errcode = 'P0099';
  exception
    when sqlstate 'P0099' then
      return v - 'id';
    when others then
      get stacked diagnostics v_msg = message_text, v_det = pg_exception_detail;
      return jsonb_build_object(
        'error', case when v_msg = 'ACTIVACION_DUPLICADA' then 'duplicada' else 'invalida' end,
        'existente', case when v_msg = 'ACTIVACION_DUPLICADA' then v_det end,
        'mensaje', public.mensaje_error_activacion(v_msg, v_det));
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- Funciones del super_admin: carga manual
-- ---------------------------------------------------------------------
create or replace function public.previsualizar_activacion(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cargar activaciones' using errcode = '42501';
  end if;
  return public.simular_activacion(p, 'manual', null);
end;
$$;

create or replace function public.crear_activacion(p jsonb, p_ctx jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_msg text;
  v_det text;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cargar activaciones' using errcode = '42501';
  end if;
  perform public.fijar_contexto_bitacora(p_ctx);
  return public.crear_activacion_interna(p, 'manual', null);
exception
  when sqlstate 'P0001' or sqlstate '23514' or sqlstate '22007' or sqlstate '22008' then
    get stacked diagnostics v_msg = message_text, v_det = pg_exception_detail;
    raise exception '%', public.mensaje_error_activacion(v_msg, v_det)
      using errcode = '22023', detail = coalesce(case when v_msg = 'ACTIVACION_DUPLICADA' then v_det end, '');
  when sqlstate '22023' then
    get stacked diagnostics v_msg = message_text, v_det = pg_exception_detail;
    raise exception '%', public.mensaje_error_activacion(v_msg, v_det) using errcode = '22023';
end;
$$;

-- ---------------------------------------------------------------------
-- Edición (plan, fecha, hora, estado y referido asociado) con
-- justificación OBLIGATORIA (mínimo 15 caracteres). Reglas:
--   • Cambiar plan, fecha, hora o referido → se vuelven a aplicar las reglas.
--   • Solo cambiar el estado:
--       activo → inactivo/cancelado/reembolsado: el referido deja de estar
--         activo (si no había cumplido la permanencia, el bono vuelve a
--         "estimado", como con la hoja).
--       inactivo/cancelado → activo = REACTIVACIÓN: nunca genera un bono
--         nuevo (bono único, Términos 6 y 7.3). Si ya tenía bono fijado,
--         retoma el MISMO bono; si no, no se genera ninguno.
--   • anulado: se revierte lo que la activación cambió (nunca se borra).
--   • Bono ya PAGADO: no se modifica; queda una nota de ajuste para el
--     siguiente pago (y la alerta "pagado con riesgo" si deja de estar
--     activo antes de 30 días desde la activación).
-- p_cambios = {plan_id?, fecha?, hora?, estado?, referido?: 'auto'|'ninguno'|<id>, notas?}
-- ---------------------------------------------------------------------
create or replace function public.editar_activacion_interna(p_id uuid, p_cambios jsonb, p_justificacion text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.activaciones;
  n public.activaciones;
  v_antes jsonb;
  v_ref_antes jsonb;
  v_accion text;
  v_reglas boolean;
  v_res jsonb;
  v_ref text := p_cambios ->> 'referido';
  v_notas int := 0;
  v_pagados uuid[];
  v_ts timestamptz;
  v_regla_71d boolean := false;
  v record;
begin
  select * into a from public.activaciones where id = p_id for update;
  if not found then
    raise exception 'El registro no existe' using errcode = 'P0002';
  end if;
  if a.estado = 'anulado' then
    raise exception 'Este registro está anulado: no se puede editar' using errcode = '22023';
  end if;
  v_antes := public.foto_activacion(a);
  v_ref_antes := public.referidos_de_activacion(a.id);
  -- Referidos asociados con el bono YA PAGADO (no se modifican)
  select coalesce(array_agg(l.referido_id), '{}'::uuid[]) into v_pagados
    from public.activaciones_vinculos l join public.referidos x on x.id = l.referido_id
   where l.activacion_id = a.id and x.estado_bono = 'pagado';

  n := a;
  if p_cambios ? 'plan_id' then n.plan_id := p_cambios ->> 'plan_id'; end if;
  if p_cambios ? 'fecha' then n.fecha_activacion := nullif(p_cambios ->> 'fecha', '')::date; end if;
  if p_cambios ? 'hora' then n.hora_activacion := nullif(p_cambios ->> 'hora', '')::time; end if;
  if p_cambios ? 'estado' then n.estado := p_cambios ->> 'estado'; end if;
  if p_cambios ? 'notas' then n.notas := nullif(trim(p_cambios ->> 'notas'), ''); end if;
  if v_ref is not null then
    if v_ref = 'auto' then
      n.referido_elegido := false;
    elsif v_ref = 'ninguno' then
      n.referido_elegido := true; n.referido_id := null;
    else
      n.referido_elegido := true; n.referido_id := v_ref::uuid;
      if not exists (select 1 from public.referidos where id = n.referido_id) then
        raise exception 'El referido elegido no existe' using errcode = '22023';
      end if;
    end if;
  end if;

  if n.estado not in ('activo', 'inactivo', 'cancelado', 'reembolsado', 'anulado') then
    raise exception 'Estado no válido' using errcode = '22023';
  end if;
  if not exists (select 1 from public.planes where id = n.plan_id) then
    raise exception 'El plan no existe' using errcode = '22023';
  end if;
  if n.tipo = 'activacion_nueva' and n.fecha_activacion is null then
    raise exception 'La fecha de activación es obligatoria en una activación nueva' using errcode = '22023';
  end if;

  v_reglas := n.plan_id is distinct from a.plan_id
           or n.fecha_activacion is distinct from a.fecha_activacion
           or n.hora_activacion is distinct from a.hora_activacion
           or n.referido_elegido is distinct from a.referido_elegido
           or (n.referido_elegido and n.referido_id is distinct from a.referido_id)
           or n.estado = 'anulado';
  if not v_reglas and n.estado = a.estado and n.notas is not distinct from a.notas then
    raise exception 'No hay cambios para guardar' using errcode = '22023';
  end if;

  -- El referido asociado ya está pagado: no se puede cambiar por otro
  if v_ref is not null and a.referido_id is not null
     and (n.referido_id is distinct from a.referido_id or not n.referido_elegido)
     and exists (select 1 from public.referidos x where x.id = a.referido_id and x.estado_bono = 'pagado') then
    raise exception 'El referido asociado ya tiene el bono pagado: no se puede cambiar por otro' using errcode = '22023';
  end if;

  v_accion := case
    when n.estado = 'anulado' then 'anulacion'
    when a.estado in ('inactivo', 'cancelado', 'reembolsado') and n.estado = 'activo' then 'reactivacion'
    else 'edicion' end;

  perform set_config('app.accion', 'Módulo de activaciones: ' || v_accion, true);
  perform set_config('app.motivo', p_justificacion, true);

  update public.activaciones
     set plan_id = n.plan_id,
         fecha_activacion = n.fecha_activacion,
         hora_activacion = n.hora_activacion,
         estado = n.estado,
         notas = n.notas,
         referido_id = n.referido_id,
         referido_elegido = n.referido_elegido,
         reactivado_en = case when v_accion = 'reactivacion' then now() else reactivado_en end,
         actualizado_por = auth.uid()
   where id = a.id;

  if v_reglas then
    v_res := public.aplicar_activacion(a.id);
  elsif n.estado is distinct from a.estado then
    -- Solo cambió el estado (activo ↔ inactivo / cancelado / reembolsado)
    --   Reembolsado o cancelado (Términos 7.1 d):
    --     • dentro de los 30 días desde la activación y sin pagar → el bono
    --       pasa a "no aplica" con bono 0 (definitivo: reactivar no lo revive);
    --     • ya pagado → no se toca (alerta "pagado con riesgo", más abajo);
    --     • después de 30 días → el reembolso no cambia el bono.
    v_ts := (n.fecha_activacion + coalesce(n.hora_activacion, time '00:00'))::timestamp at time zone 'America/Bogota';
    for v in
      select x.id, x.bono_fijado_en, x.cliente_previo, x.estado_bono
        from public.activaciones_vinculos l join public.referidos x on x.id = l.referido_id
       where l.activacion_id = a.id and x.estado_bono <> 'pagado' and not x.editado_manual
       for update of x
    loop
      if n.estado = 'activo' then
        -- Reactivación: solo retoma un bono que YA estaba fijado (nunca uno nuevo)
        if v.bono_fijado_en is not null or v.cliente_previo then
          update public.referidos set afiliado_atom = true, activo_desde = now() where id = v.id;
        end if;
      elsif n.estado in ('reembolsado', 'cancelado') and v_ts is not null and now() >= v_ts + interval '30 days' then
        null;  -- Después de 30 días desde la activación: no cambia el bono
      elsif n.estado in ('reembolsado', 'cancelado') and v_ts is not null
            and v.estado_bono not in ('ya_cliente', 'vencido', 'no_aplica') then
        perform set_config('app.accion', 'Módulo de activaciones: ' || n.estado || ' dentro de 30 días (Términos 7.1 d)', true);
        update public.referidos
           set estado_bono = 'no_aplica', bono = 0, editado_manual = true,
               afiliado_atom = false, activo_desde = null, fecha_por_pagar = null
         where id = v.id;
        update public.activaciones_vinculos set por_reembolso = true where activacion_id = a.id and referido_id = v.id;
        v_regla_71d := true;
      else
        update public.referidos set afiliado_atom = false, activo_desde = null where id = v.id;
      end if;
    end loop;
    v_res := jsonb_build_object('resultado', coalesce(
      (select x.estado_bono from public.referidos x where x.id = a.referido_id), a.resultado));
    update public.activaciones set resultado = coalesce(v_res ->> 'resultado', resultado) where id = a.id;
  else
    v_res := jsonb_build_object('resultado', a.resultado);
  end if;

  -- Bonos ya PAGADOS: no se tocan; nota de ajuste para el siguiente pago
  if v_reglas or n.estado is distinct from a.estado then
    for v in
      select x.id, x.referente_id, x.pagado_con_riesgo_en, x.fecha_activacion, x.bono_fijado_en, x.bono
        from public.referidos x
       where x.id = any(v_pagados)
       for update
    loop
      insert into public.notas_ajuste_pago (referente_id, referido_id, activacion_id, nota, creado_por)
      values (v.referente_id, v.id, a.id, left(
        case v_accion when 'anulacion' then 'Activación anulada' when 'reactivacion' then 'Cliente reactivado'
                      else 'Activación editada' end
        || ' después de pagar el bono (' || coalesce(to_char(v.bono, 'FM999G999G999'), '0') || '). Cambios: '
        || concat_ws(', ',
             case when n.plan_id is distinct from a.plan_id then 'plan ' || a.plan_id || ' → ' || n.plan_id end,
             case when n.fecha_activacion is distinct from a.fecha_activacion
                  then 'fecha ' || coalesce(to_char(a.fecha_activacion, 'DD/MM/YYYY'), '—') || ' → ' || coalesce(to_char(n.fecha_activacion, 'DD/MM/YYYY'), '—') end,
             case when n.hora_activacion is distinct from a.hora_activacion
                  then 'hora ' || coalesce(to_char(a.hora_activacion, 'HH24:MI'), '—') || ' → ' || coalesce(to_char(n.hora_activacion, 'HH24:MI'), '—') end,
             case when n.estado is distinct from a.estado then 'estado ' || a.estado || ' → ' || n.estado end)
        || '. Justificación: ' || p_justificacion, 2000), auth.uid());
      v_notas := v_notas + 1;
      if n.estado <> 'activo' and v.pagado_con_riesgo_en is null
         and now() < coalesce(v.fecha_activacion, v.bono_fijado_en) + interval '30 days' then
        update public.referidos set pagado_con_riesgo_en = now() where id = v.id;
      end if;
    end loop;
  end if;

  select * into n from public.activaciones where id = a.id;
  perform public.anotar_bitacora(
    v_accion, a.id, a.lote_id, n.referido_id,
    v_antes || jsonb_build_object('referidos', v_ref_antes),
    public.foto_activacion(n) || jsonb_build_object('referidos', public.referidos_de_activacion(a.id))
      || case when v_regla_71d then jsonb_build_object('regla', 'Términos 7.1 d: reembolso o cancelación dentro de 30 días, bono no aplica') else '{}'::jsonb end,
    p_justificacion);
  return v_res || jsonb_build_object('accion', v_accion, 'notas_ajuste', v_notas, 'regla_7_1d', v_regla_71d);
end;
$$;

create or replace function public.editar_activacion(p_id uuid, p_cambios jsonb, p_justificacion text, p_ctx jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_msg text;
  v_det text;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede editar activaciones' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_justificacion, ''))) < 15 then
    raise exception 'La justificación es obligatoria (mínimo 15 caracteres)' using errcode = '22023';
  end if;
  perform public.fijar_contexto_bitacora(p_ctx);
  return public.editar_activacion_interna(p_id, coalesce(p_cambios, '{}'::jsonb), trim(p_justificacion));
exception
  when sqlstate 'P0001' or sqlstate '23514' or sqlstate '22007' or sqlstate '22008' or sqlstate '22023' then
    get stacked diagnostics v_msg = message_text, v_det = pg_exception_detail;
    raise exception '%', public.mensaje_error_activacion(v_msg, v_det) using errcode = '22023';
end;
$$;

-- Vista previa de una edición: cómo cambia el bono, sin guardar nada.
create or replace function public.previsualizar_edicion_activacion(p_id uuid, p_cambios jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes jsonb;
  v_despues jsonb;
  v jsonb;
  v_msg text;
  v_det text;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede editar activaciones' using errcode = '42501';
  end if;
  v_antes := public.referidos_de_activacion(p_id);
  begin
    perform set_config('app.activaciones', 'si', true);
    v := public.editar_activacion_interna(p_id, coalesce(p_cambios, '{}'::jsonb), 'Vista previa (no se guarda)');
    v_despues := public.referidos_de_activacion(p_id);
    raise exception 'SIMULACION' using errcode = 'P0099';
  exception
    when sqlstate 'P0099' then
      return v || jsonb_build_object('antes', v_antes, 'despues', v_despues);
    when others then
      get stacked diagnostics v_msg = message_text, v_det = pg_exception_detail;
      return jsonb_build_object('error', 'invalida', 'mensaje', public.mensaje_error_activacion(v_msg, v_det));
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- CARGA MASIVA por lotes
--   1. crear_lote: el servidor da un permiso de subida al bucket privado.
--   2. registrar_archivo_lote + agregar_filas_lote: el servidor lee el
--      archivo, valida cada fila (formato) y las guarda para la vista previa.
--   3. simular_lote: aplica las reglas a cada fila SIN guardar (por partes).
--      Al terminar deja el resumen y, si hay más de 20 bonos o más de
--      $1.000.000, pide la aprobación de un SEGUNDO super_admin.
--   4. confirmar_lote + procesar_lote: guarda las filas válidas por partes
--      (cada parte en una transacción). Estado: completo, parcial o fallido.
--   5. revertir_lote: anula todo lo que creó, si ningún bono que generó se
--      pagó. Todo queda en la bitácora.
-- ---------------------------------------------------------------------
create or replace function public.exigir_super_admin_activaciones()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cargar activaciones' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.crear_lote_activaciones(p_tipo text, p_nombre text, p_tamano bigint, p_ctx jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform public.exigir_super_admin_activaciones();
  if p_tipo not in ('cliente_previo', 'activacion_nueva') then
    raise exception 'Elige el tipo de lote' using errcode = '22023';
  end if;
  if p_tamano is null or p_tamano < 1 or p_tamano > 10485760 then
    raise exception 'El archivo no puede pesar más de 10 MB' using errcode = '22023';
  end if;
  perform public.fijar_contexto_bitacora(p_ctx);
  insert into public.lotes_activaciones (tipo, archivo_nombre, archivo_tamano, creado_por)
  values (p_tipo, left(p_nombre, 200), p_tamano, auth.uid())
  returning id into v_id;
  perform public.anotar_bitacora('lote_subida', null, v_id, null, null,
    jsonb_build_object('tipo', p_tipo, 'archivo', left(p_nombre, 200), 'tamano', p_tamano), null);
  return v_id;
end;
$$;

-- El archivo ya está en el bucket: queda su huella (sha256) y empieza la validación.
create or replace function public.registrar_archivo_lote(p_lote uuid, p_path text, p_sha text, p_tamano bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  l public.lotes_activaciones;
  v_rep public.lotes_activaciones;
begin
  perform public.exigir_super_admin_activaciones();
  select * into l from public.lotes_activaciones where id = p_lote for update;
  if not found or l.estado <> 'subiendo' then
    raise exception 'Este lote ya no está esperando un archivo' using errcode = '22023';
  end if;
  if left(coalesce(p_path, ''), 37) <> p_lote::text || '/' then
    raise exception 'El archivo no corresponde a este lote' using errcode = '22023';
  end if;
  select * into v_rep from public.lotes_activaciones
   where archivo_sha256 = p_sha and id <> p_lote and estado not in ('descartado', 'rechazado', 'subiendo')
   order by creado_en desc limit 1;
  update public.lotes_activaciones
     set archivo_path = p_path, archivo_sha256 = p_sha, archivo_tamano = p_tamano,
         archivo_repetido_de = v_rep.id, estado = 'validando', actualizado_en = now()
   where id = p_lote;
  return jsonb_build_object('repetido_de', v_rep.id, 'repetido_estado', v_rep.estado, 'repetido_en', v_rep.creado_en);
end;
$$;

create or replace function public.rechazar_lote(p_lote uuid, p_error text, p_ctx jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.exigir_super_admin_activaciones();
  perform public.fijar_contexto_bitacora(p_ctx);
  update public.lotes_activaciones
     set estado = 'rechazado', error = left(p_error, 2000), validado_en = now(), actualizado_en = now()
   where id = p_lote and estado in ('subiendo', 'validando');
  if not found then
    raise exception 'Este lote ya no se puede rechazar' using errcode = '22023';
  end if;
  delete from public.lotes_activaciones_filas where lote_id = p_lote;
  perform public.anotar_bitacora('lote_validacion', null, p_lote, null, null,
    jsonb_build_object('estado', 'rechazado', 'error', left(p_error, 2000)), null);
end;
$$;

-- Filas ya leídas y validadas por formato (las envía el servidor por partes).
-- p_filas = [{orden, archivo, fila, datos, original, estado, errores}]
create or replace function public.agregar_filas_lote(p_lote uuid, p_filas jsonb)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
  v_tipo text;
begin
  perform public.exigir_super_admin_activaciones();
  select tipo into v_tipo from public.lotes_activaciones where id = p_lote and estado = 'validando';
  if not found then
    raise exception 'Este lote no está en validación' using errcode = '22023';
  end if;
  if (select count(*) from public.lotes_activaciones_filas where lote_id = p_lote) + jsonb_array_length(p_filas) > 5000 then
    raise exception 'Máximo 5.000 filas por carga' using errcode = '22023';
  end if;
  insert into public.lotes_activaciones_filas (lote_id, orden, archivo, fila, datos, original, estado, errores)
  select p_lote, r.orden, left(r.archivo, 200), r.fila, r.datos, r.original,
         case when r.estado in ('valida', 'error', 'duplicada') then r.estado else 'error' end,
         coalesce(r.errores, '{}'::text[])
    from jsonb_to_recordset(p_filas) as r(orden int, archivo text, fila int, datos jsonb, original jsonb, estado text, errores text[]);
  get diagnostics n = row_count;

  -- La base vuelve a revisar el correo y el celular de las filas válidas
  -- (por si alguien se salta la validación del servidor)
  update public.lotes_activaciones_filas f
     set estado = 'error', errores = array[x.problema]
    from (select g.id,
                 public.problema_contacto_activacion(v_tipo, g.datos ->> 'buyer_email', nullif(g.datos ->> 'celular', '')) as problema
            from public.lotes_activaciones_filas g
           where g.lote_id = p_lote and g.estado = 'valida'
             and g.orden in (select (e ->> 'orden')::int from jsonb_array_elements(p_filas) e)) x
   where f.id = x.id and x.problema is not null;
  return n;
end;
$$;

-- ¿Ya existe esa persona? Igual (misma fecha y plan) → duplicada. Distinta → error.
create or replace function public.revisar_existente_fila(p_lote_tipo text, d jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  e public.activaciones;
begin
  e := public.activacion_de_persona(public.identificadores_persona(d ->> 'buyer_email', d ->> 'celular', d ->> 'cuenta_dropi'));
  if e.id is null then
    return null;
  end if;
  if e.plan_id = d ->> 'plan_id' and e.fecha_activacion is not distinct from nullif(d ->> 'fecha', '')::date then
    return jsonb_build_object('estado', 'duplicada', 'mensaje', 'Ya estaba cargado (misma persona, fecha y plan): no se repite', 'existente', e.id);
  end if;
  return jsonb_build_object('estado', 'error', 'existente', e.id,
    'mensaje', public.mensaje_error_activacion('ACTIVACION_DUPLICADA', e.id::text));
end;
$$;

-- Resumen del lote a partir de sus filas
create or replace function public.resumen_lote(p_lote uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'total', count(*),
    'validas', count(*) filter (where estado in ('valida', 'guardada', 'fallida')),
    'errores', count(*) filter (where estado = 'error'),
    'duplicadas', count(*) filter (where estado = 'duplicada'),
    'bonos', count(*) filter (where estado in ('valida', 'guardada') and previsto ->> 'resultado' in ('en_verificacion', 'por_pagar')
                                    and coalesce((previsto ->> 'bono')::numeric, 0) > 0),
    'valor_bonos', coalesce(sum((previsto ->> 'bono')::numeric) filter (
                     where estado in ('valida', 'guardada') and previsto ->> 'resultado' in ('en_verificacion', 'por_pagar')), 0),
    'ya_cliente', count(*) filter (where estado in ('valida', 'guardada') and previsto ->> 'resultado' in ('ya_cliente', 'cliente_previo')),
    'revision_manual', count(*) filter (where estado in ('valida', 'guardada') and previsto ->> 'resultado' in
                                          ('revision_manual', 'posible_auto_referido', 'afiliado_duplicado')),
    'sin_referido', count(*) filter (where estado in ('valida', 'guardada') and previsto ->> 'resultado' = 'sin_referido'),
    'vencidos', count(*) filter (where estado in ('valida', 'guardada') and previsto ->> 'resultado' = 'vencido'),
    'otros', count(*) filter (where estado in ('valida', 'guardada') and coalesce(previsto ->> 'resultado', '') not in
               ('en_verificacion', 'por_pagar', 'ya_cliente', 'cliente_previo', 'revision_manual', 'posible_auto_referido',
                'afiliado_duplicado', 'sin_referido', 'vencido')),
    'guardadas', count(*) filter (where estado = 'guardada'),
    'fallidas', count(*) filter (where estado = 'fallida'))
  from public.lotes_activaciones_filas where lote_id = p_lote;
$$;

-- Campo de un mensaje de error de una fila ("Correo: …" → "Correo"), para
-- la bitácora sin guardar el valor rechazado.
create or replace function public.campo_de_error(p_error text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select coalesce(substring(p_error from '^(Nombre|Correo|Celular|Cuenta Dropi|Plan|Fecha|Hora|Estado|Notas):'), 'Otro');
$$;

-- Vista previa por partes: aplica las reglas a las filas pendientes sin
-- guardarlas. Devuelve cuántas faltan; con 0, el lote queda validado
-- (o "con_errores" si alguna fila tiene error: TODO O NADA).
create or replace function public.simular_lote(p_lote uuid, p_limite int, p_ctx jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  l public.lotes_activaciones;
  r record;
  v jsonb;
  e jsonb;
  v_resumen jsonb;
  v_pendientes int;
  v_bonos int;
  v_valor numeric;
  v_errores int;
  v_aprobar boolean;
begin
  perform public.exigir_super_admin_activaciones();
  perform public.fijar_contexto_bitacora(p_ctx);
  select * into l from public.lotes_activaciones where id = p_lote for update;
  if not found or l.estado <> 'validando' then
    raise exception 'Este lote no está en validación' using errcode = '22023';
  end if;

  for r in
    select id, datos from public.lotes_activaciones_filas
     where lote_id = p_lote and estado = 'valida' and previsto is null
     order by orden limit greatest(1, least(coalesce(p_limite, 200), 1000))
  loop
    e := public.revisar_existente_fila(l.tipo, r.datos);
    if e is not null then
      update public.lotes_activaciones_filas
         set estado = e ->> 'estado', errores = array[e ->> 'mensaje'], previsto = e
       where id = r.id;
      continue;
    end if;
    v := public.simular_activacion(r.datos || jsonb_build_object('tipo', l.tipo), 'carga_masiva', p_lote);
    if v ? 'error' then
      update public.lotes_activaciones_filas
         set estado = 'error',
             errores = array[v ->> 'mensaje'], previsto = v
       where id = r.id;
    else
      update public.lotes_activaciones_filas set previsto = v where id = r.id;
    end if;
  end loop;

  select count(*) into v_pendientes from public.lotes_activaciones_filas
   where lote_id = p_lote and estado = 'valida' and previsto is null;
  if v_pendientes > 0 then
    return jsonb_build_object('pendientes', v_pendientes, 'estado', 'validando');
  end if;

  v_resumen := public.resumen_lote(p_lote);
  v_bonos := (v_resumen ->> 'bonos')::int;
  v_valor := (v_resumen ->> 'valor_bonos')::numeric;
  v_errores := (v_resumen ->> 'errores')::int;
  v_aprobar := v_errores = 0 and (v_bonos > 20 or v_valor > 1000000);
  -- TODO O NADA: si alguna fila tiene error, el lote no se puede confirmar
  -- (queda "con_errores"); hay que corregir el archivo y subirlo de nuevo.
  update public.lotes_activaciones
     set resumen = v_resumen,
         bonos_previstos = v_bonos,
         valor_bonos_previsto = v_valor,
         requiere_aprobacion = v_aprobar,
         estado = case when v_errores > 0 then 'con_errores' when v_aprobar then 'pendiente_aprobacion' else 'validado' end,
         validado_en = now(),
         actualizado_en = now()
   where id = p_lote
  returning * into l;
  perform public.anotar_bitacora('lote_validacion', null, p_lote, null, null,
    jsonb_build_object('estado', l.estado, 'resumen', v_resumen, 'archivo_sha256', l.archivo_sha256,
                       'archivo_repetido_de', l.archivo_repetido_de), null);
  if v_errores > 0 then
    -- Intento rechazado: qué filas y qué campos fallaron, SIN los valores
    perform public.anotar_bitacora('intento_rechazado', null, p_lote, null, null,
      jsonb_build_object(
        'origen', 'carga_masiva',
        'tipo', l.tipo,
        'filas_con_error', v_errores,
        'por_campo', (select coalesce(jsonb_object_agg(c.campo, c.n), '{}'::jsonb) from (
            select public.campo_de_error(m.texto) as campo, count(*) as n
              from public.lotes_activaciones_filas f, unnest(f.errores) as m(texto)
             where f.lote_id = p_lote and f.estado = 'error'
             group by 1) c),
        'filas', (select coalesce(jsonb_agg(jsonb_build_object(
                    'fila', f.fila, 'archivo', f.archivo,
                    'campos', (select jsonb_agg(distinct public.campo_de_error(m.texto)) from unnest(f.errores) as m(texto)))
                    order by f.orden), '[]'::jsonb)
                    from (select * from public.lotes_activaciones_filas
                           where lote_id = p_lote and estado = 'error' order by orden limit 500) f)),
      null);
  end if;
  return jsonb_build_object('pendientes', 0, 'estado', l.estado);
end;
$$;

-- Segunda aprobación: la da OTRO super_admin (no quien subió el archivo).
create or replace function public.aprobar_lote(p_lote uuid, p_ctx jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  l public.lotes_activaciones;
begin
  perform public.exigir_super_admin_activaciones();
  perform public.fijar_contexto_bitacora(p_ctx);
  select * into l from public.lotes_activaciones where id = p_lote for update;
  if not found or l.estado <> 'pendiente_aprobacion' then
    raise exception 'Este lote no está esperando aprobación' using errcode = '22023';
  end if;
  if l.creado_por is not distinct from auth.uid() then
    raise exception 'La segunda aprobación debe darla OTRO super_admin (no quien subió el archivo)' using errcode = '22023';
  end if;
  update public.lotes_activaciones
     set estado = 'aprobado', aprobado_por = auth.uid(), aprobado_en = now(), actualizado_en = now()
   where id = p_lote;
  perform public.anotar_bitacora('lote_segunda_aprobacion', null, p_lote, null, null,
    jsonb_build_object('bonos_previstos', l.bonos_previstos, 'valor_bonos_previsto', l.valor_bonos_previsto), null);
end;
$$;

create or replace function public.confirmar_lote(p_lote uuid, p_ctx jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  l public.lotes_activaciones;
  v_errores int;
begin
  perform public.exigir_super_admin_activaciones();
  perform public.fijar_contexto_bitacora(p_ctx);
  select * into l from public.lotes_activaciones where id = p_lote for update;
  if not found then
    raise exception 'El lote no existe' using errcode = 'P0002';
  end if;
  -- TODO O NADA: con una sola fila con error no se confirma nada
  select count(*) into v_errores from public.lotes_activaciones_filas where lote_id = p_lote and estado = 'error';
  if l.estado = 'con_errores' or v_errores > 0 then
    raise exception 'El lote tiene % fila(s) con error: no se puede confirmar. Descarga el reporte, corrige el archivo y súbelo de nuevo (no se guardó nada).',
      v_errores using errcode = '22023';
  end if;
  if l.estado = 'pendiente_aprobacion' then
    raise exception 'Este lote necesita la aprobación de un segundo super_admin antes de confirmarlo' using errcode = '22023';
  end if;
  if l.estado not in ('validado', 'aprobado') then
    raise exception 'Este lote no se puede confirmar (estado: %)', l.estado using errcode = '22023';
  end if;
  if l.requiere_aprobacion and l.aprobado_en is null then
    raise exception 'Este lote necesita la aprobación de un segundo super_admin' using errcode = '22023';
  end if;
  if not exists (select 1 from public.lotes_activaciones_filas where lote_id = p_lote and estado = 'valida') then
    raise exception 'El lote no tiene filas válidas para guardar' using errcode = '22023';
  end if;
  update public.lotes_activaciones
     set estado = 'procesando', confirmado_por = auth.uid(), confirmado_en = now(), actualizado_en = now()
   where id = p_lote;
  perform public.anotar_bitacora('lote_confirmacion', null, p_lote, null, null, l.resumen, null);
end;
$$;

-- Guarda una parte de las filas válidas (cada llamada = una transacción).
create or replace function public.procesar_lote(p_lote uuid, p_limite int, p_ctx jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  l public.lotes_activaciones;
  r record;
  v jsonb;
  e jsonb;
  v_msg text;
  v_det text;
  v_pendientes int;
  v_guardadas int;
  v_fallidas int;
  v_estado text;
begin
  perform public.exigir_super_admin_activaciones();
  perform public.fijar_contexto_bitacora(p_ctx);
  perform pg_advisory_xact_lock(hashtextextended('lote:' || p_lote::text, 0));
  select * into l from public.lotes_activaciones where id = p_lote for update;
  if not found or l.estado <> 'procesando' then
    raise exception 'Este lote no se está procesando' using errcode = '22023';
  end if;

  for r in
    select id, datos from public.lotes_activaciones_filas
     where lote_id = p_lote and estado = 'valida'
     order by orden limit greatest(1, least(coalesce(p_limite, 200), 1000))
  loop
    e := public.revisar_existente_fila(l.tipo, r.datos);
    if e is not null then
      update public.lotes_activaciones_filas
         set estado = case when e ->> 'estado' = 'duplicada' then 'duplicada' else 'fallida' end,
             errores = array[e ->> 'mensaje']
       where id = r.id;
      continue;
    end if;
    begin
      v := public.crear_activacion_interna(r.datos || jsonb_build_object('tipo', l.tipo), 'carga_masiva', p_lote);
      update public.lotes_activaciones_filas
         set estado = 'guardada', activacion_id = (v ->> 'id')::uuid, previsto = v - 'id', errores = '{}'
       where id = r.id;
    exception when others then
      get stacked diagnostics v_msg = message_text, v_det = pg_exception_detail;
      update public.lotes_activaciones_filas
         set estado = 'fallida', errores = array[public.mensaje_error_activacion(v_msg, v_det)]
       where id = r.id;
    end;
  end loop;

  select count(*) filter (where estado = 'valida'),
         count(*) filter (where estado = 'guardada'),
         count(*) filter (where estado = 'fallida')
    into v_pendientes, v_guardadas, v_fallidas
    from public.lotes_activaciones_filas where lote_id = p_lote;

  if v_pendientes > 0 then
    update public.lotes_activaciones
       set filas_guardadas = v_guardadas, filas_fallidas = v_fallidas, actualizado_en = now()
     where id = p_lote;
    return jsonb_build_object('pendientes', v_pendientes, 'guardadas', v_guardadas, 'fallidas', v_fallidas, 'estado', 'procesando');
  end if;

  v_estado := case when v_guardadas = 0 then 'fallido' when v_fallidas = 0 then 'completo' else 'parcial' end;
  update public.lotes_activaciones
     set estado = v_estado, filas_guardadas = v_guardadas, filas_fallidas = v_fallidas,
         resumen = public.resumen_lote(p_lote), terminado_en = now(), actualizado_en = now()
   where id = p_lote;
  perform public.anotar_bitacora('lote_procesado', null, p_lote, null, null,
    jsonb_build_object('estado', v_estado, 'guardadas', v_guardadas, 'fallidas', v_fallidas), null);
  return jsonb_build_object('pendientes', 0, 'guardadas', v_guardadas, 'fallidas', v_fallidas, 'estado', v_estado);
end;
$$;

-- Revertir un lote completo (justificación obligatoria). No se puede si
-- algún bono que el lote generó ya se pagó.
create or replace function public.revertir_lote(p_lote uuid, p_justificacion text, p_ctx jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  l public.lotes_activaciones;
  v_pagados int;
  v public.activaciones;
  n int := 0;
begin
  perform public.exigir_super_admin_activaciones();
  if length(trim(coalesce(p_justificacion, ''))) < 15 then
    raise exception 'La justificación es obligatoria (mínimo 15 caracteres)' using errcode = '22023';
  end if;
  perform public.fijar_contexto_bitacora(p_ctx);
  perform pg_advisory_xact_lock(hashtextextended('lote:' || p_lote::text, 0));
  select * into l from public.lotes_activaciones where id = p_lote for update;
  if not found or l.estado not in ('completo', 'parcial') then
    raise exception 'Solo se puede revertir un lote ya procesado (completo o parcial)' using errcode = '22023';
  end if;

  -- Bonos pagados DESPUÉS de que el lote los asociara
  select count(*) into v_pagados
    from public.activaciones a
    join public.activaciones_vinculos k on k.activacion_id = a.id
    join public.referidos x on x.id = k.referido_id
    join public.pagos p on p.id = x.pago_id
   where a.lote_id = p_lote and a.estado <> 'anulado' and p.created_at >= k.creado_en;
  if v_pagados > 0 then
    raise exception 'No se puede revertir: % bono(s) que generó este lote ya se pagaron', v_pagados using errcode = '22023';
  end if;

  perform set_config('app.accion', 'Reversión de un lote de activaciones', true);
  perform set_config('app.motivo', trim(p_justificacion), true);
  for v in select * from public.activaciones where lote_id = p_lote and estado <> 'anulado' order by creado_en for update loop
    update public.activaciones set estado = 'anulado', actualizado_por = auth.uid() where id = v.id;
    perform public.aplicar_activacion(v.id);
    perform public.anotar_bitacora('anulacion', v.id, p_lote, v.referido_id,
      public.foto_activacion(v), jsonb_build_object('estado', 'anulado'), trim(p_justificacion));
    n := n + 1;
  end loop;

  update public.lotes_activaciones
     set estado = 'revertido', revertido_por = auth.uid(), revertido_en = now(),
         motivo_reversion = left(trim(p_justificacion), 1000), actualizado_en = now()
   where id = p_lote;
  perform public.anotar_bitacora('lote_reversion', null, p_lote, null,
    jsonb_build_object('estado', l.estado), jsonb_build_object('estado', 'revertido', 'anuladas', n), trim(p_justificacion));
  return jsonb_build_object('anuladas', n);
end;
$$;

-- Descartar un lote que todavía no se confirmó (no guarda nada).
create or replace function public.descartar_lote(p_lote uuid, p_ctx jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.exigir_super_admin_activaciones();
  perform public.fijar_contexto_bitacora(p_ctx);
  update public.lotes_activaciones
     set estado = 'descartado', actualizado_en = now()
   where id = p_lote and estado in ('subiendo', 'validando', 'rechazado', 'validado', 'pendiente_aprobacion', 'aprobado', 'con_errores');
  if not found then
    raise exception 'Este lote ya no se puede descartar' using errcode = '22023';
  end if;
  delete from public.lotes_activaciones_filas where lote_id = p_lote;
  perform public.anotar_bitacora('lote_descartado', null, p_lote, null, null, null, null);
end;
$$;

-- Intento RECHAZADO de la carga manual (correo, celular u otro campo
-- inválido). El servidor envía qué campos fallaron y por qué, con los
-- valores tapados (a•••@gmial.com, 57•••••••756): nunca el dato completo.
create or replace function public.registrar_intento_rechazado(p_detalle jsonb, p_ctx jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.exigir_super_admin_activaciones();
  if p_detalle is null or jsonb_typeof(p_detalle) <> 'object' or length(p_detalle::text) > 4000 then
    raise exception 'Detalle no válido' using errcode = '22023';
  end if;
  perform public.fijar_contexto_bitacora(p_ctx);
  perform public.anotar_bitacora('intento_rechazado', null, null, null, null, p_detalle, null);
end;
$$;

-- Nota de ajuste aplicada en un pago (o descartada), con lo que se decidió.
create or replace function public.resolver_nota_ajuste(p_id uuid, p_resolucion text, p_ctx jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.notas_ajuste_pago;
begin
  perform public.exigir_super_admin_activaciones();
  if length(trim(coalesce(p_resolucion, ''))) < 15 then
    raise exception 'Escribe qué se decidió (mínimo 15 caracteres)' using errcode = '22023';
  end if;
  perform public.fijar_contexto_bitacora(p_ctx);
  update public.notas_ajuste_pago
     set resuelta_por = auth.uid(), resuelta_en = now(), resolucion = left(trim(p_resolucion), 1000)
   where id = p_id and resuelta_en is null
  returning * into v;
  if not found then
    raise exception 'La nota no existe o ya se resolvió' using errcode = 'P0002';
  end if;
  perform public.anotar_bitacora('nota_ajuste_resuelta', v.activacion_id, null, v.referido_id,
    jsonb_build_object('nota', v.nota), jsonb_build_object('resolucion', v.resolucion), trim(p_resolucion));
end;
$$;

-- ---------------------------------------------------------------------
-- Tareas del servidor (cron diario)
-- ---------------------------------------------------------------------

-- Archivos de más de 90 días: el servidor los borra del bucket y llama a
-- marcar_archivos_borrados. La bitácora se conserva.
create or replace function public.archivos_activaciones_por_borrar()
returns table (lote_id uuid, archivo_path text)
language sql
stable
security definer
set search_path = public
as $$
  select l.id, l.archivo_path from public.lotes_activaciones l
   where l.creado_en < now() - interval '90 days' and l.archivo_borrado_en is null
   order by l.creado_en limit 500;
$$;

create or replace function public.marcar_archivos_borrados(p_lotes uuid[])
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  update public.lotes_activaciones
     set archivo_borrado_en = now(), actualizado_en = now()
   where id = any(p_lotes) and archivo_borrado_en is null and creado_en < now() - interval '90 days';
  get diagnostics n = row_count;
  -- Las filas del archivo (con datos personales) también se borran
  delete from public.lotes_activaciones_filas where lote_id = any(p_lotes)
     and exists (select 1 from public.lotes_activaciones l where l.id = lote_id and l.archivo_borrado_en is not null);
  if n > 0 then
    perform public.anotar_bitacora('archivos_borrados', null, null, null, null,
      jsonb_build_object('lotes', to_jsonb(p_lotes), 'cantidad', n), 'Borrado automático a los 90 días');
  end if;
  return n;
end;
$$;

-- Cuando la hoja se desactiva (el módulo es la única fuente): los
-- referidos sin activación quedan "revisados" cada día, para que la regla
-- de vencimiento (plazo sin activarse) siga funcionando sin la hoja.
create or replace function public.marcar_revision_sin_hoja()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  perform set_config('app.accion', 'Revisión diaria (módulo de activaciones)', true);
  update public.referidos x
     set cruce_actualizado_en = now()
   where not x.editado_manual
     and x.estado_bono in ('pendiente_confirmacion', 'estimado')
     and x.bono_fijado_en is null
     and not exists (select 1 from public.activaciones_vinculos l where l.referido_id = x.id);
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Un referido NUEVO cuya persona ya tiene una activación: queda asociado
-- (para poder revertirlo si esa activación se anula) y en la bitácora.
create or replace function public.vincular_referido_nuevo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_act uuid;
begin
  if not coalesce(new.cliente_previo, false) then
    return null;
  end if;
  select a.id into v_act from public.activaciones a
   where a.estado <> 'anulado' and a.identificadores && new.identificadores
   order by (a.estado = 'activo') desc, a.fecha_activacion desc nulls last, a.creado_en desc limit 1;
  if v_act is null then
    return null;
  end if;
  insert into public.activaciones_vinculos (activacion_id, referido_id, antes)
  values (v_act, new.id, public.foto_referido(new) || jsonb_build_object(
    'cliente_previo', null, 'estado_bono', 'estimado', 'bono', null, 'en_hoja', null, 'afiliado_atom', null))
  on conflict do nothing;
  perform public.anotar_bitacora('cambio_automatico', v_act, null, new.id, null,
    jsonb_build_object('estado_bono', new.estado_bono, 'bono', new.bono),
    'Nuevo referido que ya era cliente (tiene una activación registrada)');
  return null;
end;
$$;

drop trigger if exists referidos_vinculo_activacion on public.referidos;
create trigger referidos_vinculo_activacion
  after insert on public.referidos
  for each row execute function public.vincular_referido_nuevo();

-- ---------------------------------------------------------------------
-- STORAGE: archivos de carga masiva (bucket PRIVADO, máx. 10 MB, solo
-- .xlsx, .csv y .zip). Ruta: <id del lote>/<archivo>. Solo el
-- super_admin puede verlos; nadie sube directamente: el servidor da un
-- permiso de un solo uso después de verificar al super_admin.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('activaciones-cargas', 'activaciones-cargas', false, 10485760,
        array['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv', 'application/zip'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "activaciones: solo super_admin" on storage.objects;
create policy "activaciones: solo super_admin"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'activaciones-cargas' and public.es_super_admin());

-- ---------------------------------------------------------------------
-- Seguridad de las tablas del módulo: SOLO el super_admin las ve (RLS);
-- nadie las cambia directo (solo las funciones de arriba, que verifican
-- el rol). Los referentes no ven nada de esto.
-- ---------------------------------------------------------------------
alter table public.lotes_activaciones       enable row level security;
alter table public.lotes_activaciones_filas enable row level security;
alter table public.activaciones             enable row level security;
alter table public.activaciones_vinculos    enable row level security;
alter table public.notas_ajuste_pago        enable row level security;
alter table public.bitacora_activaciones    enable row level security;

drop policy if exists "super_admin ve lotes"        on public.lotes_activaciones;
drop policy if exists "super_admin ve filas lote"   on public.lotes_activaciones_filas;
drop policy if exists "super_admin ve activaciones" on public.activaciones;
drop policy if exists "super_admin ve vinculos"     on public.activaciones_vinculos;
drop policy if exists "super_admin ve notas ajuste" on public.notas_ajuste_pago;
drop policy if exists "super_admin ve bitacora"     on public.bitacora_activaciones;

create policy "super_admin ve lotes"        on public.lotes_activaciones       for select to authenticated using (public.es_super_admin());
create policy "super_admin ve filas lote"   on public.lotes_activaciones_filas for select to authenticated using (public.es_super_admin());
create policy "super_admin ve activaciones" on public.activaciones             for select to authenticated using (public.es_super_admin());
create policy "super_admin ve vinculos"     on public.activaciones_vinculos    for select to authenticated using (public.es_super_admin());
create policy "super_admin ve notas ajuste" on public.notas_ajuste_pago        for select to authenticated using (public.es_super_admin());
create policy "super_admin ve bitacora"     on public.bitacora_activaciones    for select to authenticated using (public.es_super_admin());

revoke all on public.lotes_activaciones, public.lotes_activaciones_filas, public.activaciones,
              public.activaciones_vinculos, public.notas_ajuste_pago, public.bitacora_activaciones
  from anon, authenticated, service_role;
grant select on public.lotes_activaciones, public.lotes_activaciones_filas, public.activaciones,
                public.activaciones_vinculos, public.notas_ajuste_pago, public.bitacora_activaciones
  to authenticated, service_role;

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
-- La bitácora: NADIE (ni el servidor) puede insertar directo, editar,
-- borrar ni vaciar. Solo las funciones del módulo escriben en ella.

-- Funciones del módulo: internas (nadie las llama directo), del
-- super_admin (verifican el rol) y del servidor (cron).
do $$
declare
  f text;
begin
  foreach f in array array[
    'bitacora_solo_insercion()', 'fijar_contexto_bitacora(jsonb)',
    'anotar_bitacora(text, uuid, uuid, uuid, jsonb, jsonb, text)', 'validar_activacion()',
    'activacion_de_persona(text[])', 'foto_referido(public.referidos)', 'restaurar_referido(uuid, jsonb)',
    'soltar_vinculos(uuid, boolean)', 'aplicar_activacion(uuid)', 'foto_activacion(public.activaciones)',
    'referidos_de_activacion(uuid)', 'crear_activacion_interna(jsonb, text, uuid)',
    'mensaje_error_activacion(text, text)', 'simular_activacion(jsonb, text, uuid)',
    'editar_activacion_interna(uuid, jsonb, text)', 'exigir_super_admin_activaciones()',
    'revisar_existente_fila(text, jsonb)', 'resumen_lote(uuid)', 'vincular_referido_nuevo()',
    'previsualizar_activacion(jsonb)', 'crear_activacion(jsonb, jsonb)',
    'editar_activacion(uuid, jsonb, text, jsonb)', 'previsualizar_edicion_activacion(uuid, jsonb)',
    'crear_lote_activaciones(text, text, bigint, jsonb)', 'registrar_archivo_lote(uuid, text, text, bigint)',
    'rechazar_lote(uuid, text, jsonb)', 'agregar_filas_lote(uuid, jsonb)', 'simular_lote(uuid, integer, jsonb)',
    'aprobar_lote(uuid, jsonb)', 'confirmar_lote(uuid, jsonb)', 'procesar_lote(uuid, integer, jsonb)',
    'revertir_lote(uuid, text, jsonb)', 'descartar_lote(uuid, jsonb)', 'resolver_nota_ajuste(uuid, text, jsonb)',
    'archivos_activaciones_por_borrar()', 'marcar_archivos_borrados(uuid[])', 'marcar_revision_sin_hoja()',
    'registrar_intento_rechazado(jsonb, jsonb)', 'campo_de_error(text)',
    'problema_contacto_activacion(text, text, text)', 'problema_correo(text)', 'problema_celular_libre(text)',
    'sugerir_dominio_correo(text)', 'casi_igual(text, text)', 'reglas_correo()', 'celulares_paises()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated, service_role', f);
  end loop;
  -- Del super_admin (cada una verifica el rol por dentro)
  foreach f in array array[
    'previsualizar_activacion(jsonb)', 'crear_activacion(jsonb, jsonb)',
    'editar_activacion(uuid, jsonb, text, jsonb)', 'previsualizar_edicion_activacion(uuid, jsonb)',
    'crear_lote_activaciones(text, text, bigint, jsonb)', 'registrar_archivo_lote(uuid, text, text, bigint)',
    'rechazar_lote(uuid, text, jsonb)', 'agregar_filas_lote(uuid, jsonb)', 'simular_lote(uuid, integer, jsonb)',
    'aprobar_lote(uuid, jsonb)', 'confirmar_lote(uuid, jsonb)', 'procesar_lote(uuid, integer, jsonb)',
    'revertir_lote(uuid, text, jsonb)', 'descartar_lote(uuid, jsonb)', 'resolver_nota_ajuste(uuid, text, jsonb)',
    'registrar_intento_rechazado(jsonb, jsonb)'
  ] loop
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  -- Del servidor (cron diario y "npm run verificar", con la clave secreta)
  foreach f in array array[
    'archivos_activaciones_por_borrar()', 'marcar_archivos_borrados(uuid[])', 'marcar_revision_sin_hoja()',
    'problema_correo(text)', 'problema_celular_libre(text)'
  ] loop
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- El cruce con la Google Sheet ya no existe: el módulo de activaciones es
-- la única fuente. Su función se elimina (al re-ejecutar no hace nada).
-- ---------------------------------------------------------------------
drop function if exists public.aplicar_cruce(jsonb);

-- Revisión por tiempo (después del cruce diario y del botón "Actualizar
-- cruce"): vencimientos, pendientes sin confirmar y permanencias cumplidas.
-- También borra los intentos del formulario de hace más de 2 días.
create or replace function public.revisar_vencimientos()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  perform set_config('app.accion', 'Revisión de vencimientos', true);
  update public.referidos
     set plan_hoja = plan_hoja
   where not editado_manual
     and estado_bono in ('pendiente_confirmacion', 'estimado', 'en_verificacion')
     and (
       confirmado_en is null
       or (bono_fijado_en is null and vence_en < now())
       or (estado_bono = 'en_verificacion' and fecha_por_pagar <= now())
     );
  get diagnostics n = row_count;

  delete from public.registros_intentos where created_at < now() - interval '2 days';
  return n;
end;
$$;

-- Límite de intentos del formulario público por IP (última hora).
-- Devuelve false si ya llegó al límite; si no, anota el intento.
create or replace function public.registrar_intento_referido(p_codigo text, p_ip inet)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.reglas_programa := public.reglas();
begin
  if p_ip is not null then
    perform pg_advisory_xact_lock(hashtextextended('intento:' || p_ip::text, 0));
    if (select count(*) from public.registros_intentos i
         where i.ip = p_ip and i.tipo = 'referido' and i.created_at > now() - interval '1 hour')
       >= r.max_registros_por_link_por_hora then
      return false;
    end if;
  end if;
  insert into public.registros_intentos (codigo, ip, tipo) values (left(upper(p_codigo), 16), p_ip, 'referido');
  return true;
end;
$$;

-- Límite de intentos por IP para pedir el link de acceso ('ingreso') y
-- para registrarse como referente ('registro_referente'). El máximo por
-- hora lo pone la app (src/lib/limites.ts). Devuelve false si ya llegó al
-- límite; si no, anota el intento. Sin IP no se limita (lo protege el
-- límite propio de Supabase Auth).
create or replace function public.registrar_intento(p_tipo text, p_ip inet, p_max int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_tipo not in ('ingreso', 'registro_referente') then
    raise exception 'Tipo de intento no válido' using errcode = '22023';
  end if;
  if p_ip is null then
    return true;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('intento:' || p_tipo || ':' || p_ip::text, 0));
  if (select count(*) from public.registros_intentos i
       where i.ip = p_ip and i.tipo = p_tipo and i.created_at > now() - interval '1 hour')
     >= greatest(coalesce(p_max, 1), 1) then
    return false;
  end if;
  insert into public.registros_intentos (ip, tipo) values (p_ip, p_tipo);
  return true;
end;
$$;

-- ---------------------------------------------------------------------
-- Ejecuciones del cruce completo (cron diario y botón "Actualizar cruce")
--   Cada ejecución queda registrada (inicio, fin, resultado o error) y se
--   ve en /admin. Nunca corren dos a la vez: si ya hay una en curso, la
--   nueva queda como "omitido". Una "en curso" de más de 15 minutos se da
--   por interrumpida (Vercel corta las funciones mucho antes).
-- ---------------------------------------------------------------------
create table if not exists public.ejecuciones_cruce (
  id           bigint generated always as identity primary key,
  origen       text not null check (origen in ('cron', 'admin')),
  estado       text not null default 'en_curso' check (estado in ('en_curso', 'ok', 'error', 'omitido')),
  iniciado_en  timestamptz not null default now(),
  terminado_en timestamptz,
  resumen      jsonb,
  error        text check (error is null or length(error) <= 1000)
);

create index if not exists ejecuciones_cruce_idx on public.ejecuciones_cruce (iniciado_en desc);
create unique index if not exists ejecuciones_cruce_una_en_curso on public.ejecuciones_cruce (estado) where estado = 'en_curso';

-- Errores de servicios externos (correo, hoja, anti-robots) para verlos en
-- /admin. El mensaje llega sin correos ni teléfonos (src/lib/registro.ts).
create table if not exists public.errores_sistema (
  id         bigint generated always as identity primary key,
  origen     text not null check (length(origen) <= 60),
  mensaje    text not null check (length(mensaje) <= 1000),
  created_at timestamptz not null default now()
);

create index if not exists errores_sistema_idx on public.errores_sistema (created_at desc);

-- Correo diario de pagos pendientes para los super_admin (ver
-- src/lib/resumen-admin.ts). Cada día queda una fila: a quién se envió y
-- las cifras (sin datos personales de referidos). El índice único impide
-- enviarlo dos veces el mismo día; los envíos de PRUEBA no cuentan.
--   enviando       = reservado, enviándose
--   enviado        = enviado
--   sin_pendientes = no había pagos ni alertas: no se envió
--   error          = falló (se puede volver a intentar ese día)
create table if not exists public.resumenes_admin (
  id             bigint generated always as identity primary key,
  fecha          date not null default ((now() at time zone 'America/Bogota')::date),
  prueba         boolean not null default false,
  estado         text not null default 'enviando'
                   check (estado in ('enviando', 'enviado', 'sin_pendientes', 'error')),
  destinatarios  text[] not null default '{}',
  cifras         jsonb,
  error          text check (error is null or length(error) <= 1000),
  created_at     timestamptz not null default now(),
  terminado_en   timestamptz
);

create unique index if not exists resumenes_admin_un_envio_por_dia
  on public.resumenes_admin (fecha) where not prueba and estado <> 'error';
create index if not exists resumenes_admin_idx on public.resumenes_admin (created_at desc);

-- Devuelve el id de la ejecución, o null si ya hay otra en curso.
create or replace function public.iniciar_cruce(p_origen text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('iniciar_cruce', 0));
  update public.ejecuciones_cruce
     set estado = 'error', terminado_en = now(), error = 'Interrumpida: superó el tiempo máximo'
   where estado = 'en_curso' and iniciado_en < now() - interval '15 minutes';
  if exists (select 1 from public.ejecuciones_cruce where estado = 'en_curso') then
    insert into public.ejecuciones_cruce (origen, estado, terminado_en, error)
    values (p_origen, 'omitido', now(), 'Ya había un cruce en curso');
    return null;
  end if;
  insert into public.ejecuciones_cruce (origen) values (p_origen) returning id into v_id;
  -- Limpieza: ejecuciones de más de 180 días y errores de más de 90
  delete from public.ejecuciones_cruce where iniciado_en < now() - interval '180 days';
  delete from public.errores_sistema where created_at < now() - interval '90 days';
  delete from public.resumenes_admin where created_at < now() - interval '365 days';
  return v_id;
end;
$$;

create or replace function public.terminar_cruce(p_id bigint, p_ok boolean, p_resumen jsonb, p_error text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.ejecuciones_cruce
     set estado = case when p_ok then 'ok' else 'error' end,
         terminado_en = now(),
         resumen = p_resumen,
         error = left(p_error, 1000)
   where id = p_id and estado = 'en_curso';
$$;

-- Confirmación del referido desde el link del correo.
-- Recibe el sha256 del token. Devuelve {resultado, referido_id, referente_id}:
--   ok · ya_confirmado · no_valido · vencido · duplicado · no_disponible
create or replace function public.confirmar_referido(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.reglas_programa := public.reglas();
  v public.referidos;
  f public.referentes;
begin
  select * into v from public.referidos where token_confirmacion_hash = p_token_hash for update;
  if not found then
    return jsonb_build_object('resultado', 'no_valido');
  end if;
  if v.confirmado_en is not null then
    return jsonb_build_object('resultado', 'ya_confirmado', 'referido_id', v.id);
  end if;
  if v.vencido_en is not null or v.estado_bono = 'vencido'
     or now() > v.created_at + make_interval(days => r.dias_vigencia_registro) then
    update public.referidos set plan_hoja = plan_hoja where id = v.id;  -- queda vencido
    return jsonb_build_object('resultado', 'vencido');
  end if;

  select * into f from public.referentes where id = v.referente_id;
  if not found or not f.activo or f.suspendido then
    return jsonb_build_object('resultado', 'no_disponible');
  end if;

  perform public.bloquear_identidad(v.identificadores);
  if public.identidad_ocupada(v.identificadores, v.id, true) then
    perform set_config('app.accion', 'Confirmación rechazada: ya tiene otro registro vigente', true);
    update public.referidos set vencido_en = now() where id = v.id;
    return jsonb_build_object('resultado', 'duplicado');
  end if;

  perform set_config('app.accion', 'Confirmación del referido por correo', true);
  update public.referidos
     set confirmado_en = now(),
         vence_en = now() + make_interval(days => r.dias_vigencia_registro)
   where id = v.id;
  return jsonb_build_object('resultado', 'ok', 'referido_id', v.id, 'referente_id', v.referente_id);
end;
$$;

-- ---------------------------------------------------------------------
-- Acciones del super_admin (cada una verifica el rol antes de actuar)
-- ---------------------------------------------------------------------

-- Excepción manual a las reglas. Queda marcado "editado_manual", con
-- motivo obligatorio en el historial, y las reglas y el cruce dejan de
-- cambiarlo.
drop function if exists public.editar_referido(uuid, text, boolean, numeric, text);
create or replace function public.editar_referido(
  p_id uuid,
  p_plan_afiliado_id text,
  p_afiliado_atom boolean,
  p_bono numeric,
  p_estado text,
  p_vence_en timestamptz,
  p_motivo text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.reglas_programa := public.reglas();
  v public.referidos;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede editar referidos' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'Escribe el motivo de la excepción (mínimo 5 caracteres)' using errcode = '22023';
  end if;
  if p_estado = 'pagado' then
    raise exception 'Para marcar como pagado usa "Registrar pago"' using errcode = '22023';
  end if;
  if p_estado not in ('estimado', 'en_verificacion', 'por_pagar', 'vencido', 'ya_cliente', 'no_aplica') then
    raise exception 'Estado no válido' using errcode = '22023';
  end if;
  if p_bono is not null and p_bono < 0 then
    raise exception 'El bono no puede ser negativo' using errcode = '22023';
  end if;
  if p_plan_afiliado_id is not null and not exists (select 1 from public.planes where id = p_plan_afiliado_id) then
    raise exception 'El plan no existe' using errcode = '22023';
  end if;

  select * into v from public.referidos where id = p_id for update;
  if not found or v.estado_bono = 'pagado' then
    raise exception 'El referido no existe o ya está pagado' using errcode = 'P0002';
  end if;

  -- Aun con excepción, una persona no puede quedar con dos registros vigentes
  if p_estado in ('estimado', 'en_verificacion', 'por_pagar', 'ya_cliente') then
    perform public.bloquear_identidad(v.identificadores);
    if public.identidad_ocupada(v.identificadores, v.id, false) then
      raise exception 'Esta persona tiene otro registro vigente. Márcalo primero como vencido o no aplica.' using errcode = '22023';
    end if;
  end if;

  perform set_config('app.accion', 'Excepción manual', true);
  perform set_config('app.motivo', trim(p_motivo), true);
  update public.referidos
     set plan_afiliado_id = p_plan_afiliado_id,
         afiliado_atom    = p_afiliado_atom,
         bono             = p_bono,
         estado_bono      = p_estado,
         confirmado_en    = coalesce(confirmado_en, now()),
         vence_en         = coalesce(p_vence_en, vence_en, now() + make_interval(days => r.dias_vigencia_registro)),
         vencido_en       = case when p_estado = 'vencido' then coalesce(vencido_en, now()) end,
         cliente_previo   = (p_estado = 'ya_cliente'),
         bono_fijado_en   = case when p_estado in ('en_verificacion', 'por_pagar')
                                 then coalesce(bono_fijado_en, now()) else bono_fijado_en end,
         editado_manual   = true
   where id = p_id;
end;
$$;

-- Quitar la marca de edición manual: el referido vuelve a seguir las reglas.
drop function if exists public.volver_a_usar_hoja(uuid);
create or replace function public.volver_a_usar_hoja(p_id uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede hacer esto' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'Escribe el motivo (mínimo 5 caracteres)' using errcode = '22023';
  end if;

  perform set_config('app.accion', 'Volver a seguir las reglas', true);
  perform set_config('app.motivo', trim(p_motivo), true);
  update public.referidos
     set editado_manual = false
   where id = p_id and estado_bono <> 'pagado';

  if not found then
    raise exception 'El referido no existe o ya está pagado' using errcode = 'P0002';
  end if;
end;
$$;

-- Suspender a un referente: no entra al panel, su link deja de recibir
-- referidos y sus bonos no pagados pasan a "no aplica".
create or replace function public.suspender_referente(p_id uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede suspender referentes' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'Escribe el motivo de la suspensión (mínimo 5 caracteres)' using errcode = '22023';
  end if;

  update public.referentes
     set suspendido = true, suspendido_en = now(), motivo_suspension = trim(p_motivo)
   where id = p_id and not suspendido;
  if not found then
    raise exception 'El referente no existe o ya está suspendido' using errcode = 'P0002';
  end if;

  insert into public.referentes_historial (referente_id, usuario_id, usuario_correo, accion, motivo)
  values (p_id, auth.uid(), auth.jwt() ->> 'email', 'Suspensión', trim(p_motivo));

  perform set_config('app.accion', 'Suspensión del referente', true);
  perform set_config('app.motivo', trim(p_motivo), true);
  -- Los editados a mano también pasan a "no aplica" (y siguen siendo manuales)
  update public.referidos set estado_bono = 'no_aplica'
   where referente_id = p_id and estado_bono <> 'pagado' and editado_manual;
  update public.referidos set plan_hoja = plan_hoja
   where referente_id = p_id and estado_bono <> 'pagado' and not editado_manual;
end;
$$;

create or replace function public.reactivar_referente(p_id uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede reactivar referentes' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'Escribe el motivo de la reactivación (mínimo 5 caracteres)' using errcode = '22023';
  end if;

  update public.referentes
     set suspendido = false, suspendido_en = null, motivo_suspension = null
   where id = p_id and suspendido;
  if not found then
    raise exception 'El referente no existe o no está suspendido' using errcode = 'P0002';
  end if;

  insert into public.referentes_historial (referente_id, usuario_id, usuario_correo, accion, motivo)
  values (p_id, auth.uid(), auth.jwt() ->> 'email', 'Reactivación', trim(p_motivo));

  perform set_config('app.accion', 'Reactivación del referente', true);
  perform set_config('app.motivo', trim(p_motivo), true);
  -- Personas que durante la suspensión registró otro referente: su
  -- registro con este referente vence (no puede haber dos vigentes).
  update public.referidos x
     set vencido_en = now()
   where x.referente_id = p_id
     and x.estado_bono <> 'pagado' and not x.editado_manual
     and x.vencido_en is null and x.bono_fijado_en is null
     and public.identidad_ocupada(x.identificadores, x.id, true);
  -- El resto vuelve a seguir las reglas (los manuales quedan como están)
  update public.referidos set plan_hoja = plan_hoja
   where referente_id = p_id and estado_bono <> 'pagado' and not editado_manual;
end;
$$;

-- Cambiar las reglas del programa desde /admin/reglas
drop function if exists public.actualizar_reglas(int, int, boolean, text, int);
create or replace function public.actualizar_reglas(
  p_dias_vigencia int,
  p_dias_permanencia int,
  p_confirmacion boolean,
  p_dominios text,
  p_max_por_hora int,
  p_smmlv numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dominios text;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cambiar las reglas' using errcode = '42501';
  end if;

  -- "Atom.com, @atomapp.com.co ,," → "atom.com,atomapp.com.co"
  select coalesce(string_agg(distinct ltrim(d, '@'), ',' order by ltrim(d, '@')), '')
    into v_dominios
    from unnest(string_to_array(lower(regexp_replace(coalesce(p_dominios, ''), '\s', '', 'g')), ',')) as d
   where ltrim(d, '@') <> '';
  if v_dominios <> '' and v_dominios !~ '^([a-z0-9-]+\.)+[a-z]{2,}(,([a-z0-9-]+\.)+[a-z]{2,})*$' then
    raise exception 'Revisa los dominios: escríbelos separados por coma, ej. atomapp.com.co' using errcode = '22023';
  end if;

  update public.reglas_programa
     set dias_vigencia_registro           = p_dias_vigencia,
         dias_permanencia_para_pagar      = p_dias_permanencia,
         confirmacion_referido_por_correo = p_confirmacion,
         dominios_excluidos               = v_dominios,
         max_registros_por_link_por_hora  = p_max_por_hora,
         valor_smmlv                      = p_smmlv
   where id;
exception
  when check_violation then
    raise exception 'Algún valor está fuera del rango permitido' using errcode = '22023';
end;
$$;

-- Marcar como revisada la alerta "pagado con riesgo" (con motivo: ej. se
-- compensará contra el próximo bono, o el referido volvió a estar activo).
create or replace function public.revisar_riesgo_pago(p_id uuid, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede revisar alertas de pago' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then
    raise exception 'Escribe qué se decidió (mínimo 5 caracteres)' using errcode = '22023';
  end if;

  perform set_config('app.accion', 'Alerta de pago con riesgo revisada', true);
  perform set_config('app.motivo', trim(p_motivo), true);
  update public.referidos
     set riesgo_revisado_en = now()
   where id = p_id and pagado_con_riesgo_en is not null and riesgo_revisado_en is null;
  if not found then
    raise exception 'El referido no tiene una alerta de pago pendiente' using errcode = 'P0002';
  end if;
end;
$$;

-- Cada super_admin activa o desactiva SU correo diario de pagos pendientes.
create or replace function public.cambiar_resumen_admin(p_activo boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede cambiar esto' using errcode = '42501';
  end if;
  update public.super_admins set recibe_resumen = coalesce(p_activo, true) where user_id = auth.uid();
end;
$$;

-- Correos de los super_admin que reciben el resumen diario (solo el servidor).
create or replace function public.destinatarios_resumen_admin()
returns table (user_id uuid, correo text)
language sql
stable
security definer
set search_path = public
as $$
  select a.user_id, lower(trim(u.email))
  from public.super_admins a
  join auth.users u on u.id = a.user_id
  where a.recibe_resumen and coalesce(trim(u.email), '') <> ''
  order by 2;
$$;

-- Registrar un pago que cubre uno o varios referidos "por_pagar" de un
-- mismo referente. Todo o nada: si algo no cuadra, no se guarda nada.
create or replace function public.registrar_pago(
  p_referente_id uuid,
  p_referidos uuid[],
  p_fecha date,
  p_valor numeric,
  p_nota text,
  p_soporte_path text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pago uuid;
  v_validos int;
begin
  if not public.es_super_admin() then
    raise exception 'Solo un super_admin puede registrar pagos' using errcode = '42501';
  end if;
  if coalesce(array_length(p_referidos, 1), 0) = 0 then
    raise exception 'Elige al menos un referido' using errcode = '22023';
  end if;
  if p_valor is null or p_valor < 0 then
    raise exception 'El valor pagado no es válido' using errcode = '22023';
  end if;
  if p_soporte_path is null or left(p_soporte_path, length(p_referente_id::text) + 1) <> p_referente_id::text || '/' then
    raise exception 'El soporte no corresponde a este referente' using errcode = '22023';
  end if;

  -- Bloquea las filas para que dos pagos no cubran el mismo referido
  select count(*) into v_validos
    from (select 1 from public.referidos
           where id = any(p_referidos)
             and referente_id = p_referente_id
             and estado_bono = 'por_pagar'
           for update) s;

  if v_validos <> (select count(distinct x) from unnest(p_referidos) x) then
    raise exception 'Algunos referidos ya no están "por pagar" o no son de este referente' using errcode = '22023';
  end if;

  insert into public.pagos (referente_id, fecha_pago, valor_pagado, nota, soporte_path, creado_por)
  values (p_referente_id, p_fecha, p_valor, nullif(trim(p_nota), ''), p_soporte_path, auth.uid())
  returning id into v_pago;

  perform set_config('app.accion', 'Pago registrado', true);
  update public.referidos
     set estado_bono = 'pagado', pago_id = v_pago
   where id = any(p_referidos);

  return v_pago;
end;
$$;

-- =====================================================================
--  STORAGE: soportes de pago (bucket PRIVADO, máx. 5 MB, imagen o PDF)
--  Ruta de cada archivo: <id del referente>/<archivo>
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('soportes-pagos', 'soportes-pagos', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Ver (y generar links temporales firmados): el super_admin, o el
-- referente (no suspendido) dueño del pago al que pertenece ese soporte.
-- No hay políticas para subir/borrar: solo el servidor sube archivos,
-- con un permiso de un solo uso que crea después de verificar al super_admin.
drop policy if exists "soportes: ver los propios o super_admin" on storage.objects;
create policy "soportes: ver los propios o super_admin"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'soportes-pagos'
    and (
      public.es_super_admin()
      or (
        public.referente_habilitado()
        and exists (
          select 1 from public.pagos p
          where p.soporte_path = storage.objects.name
            and p.referente_id = auth.uid()
        )
      )
    )
  );

-- =====================================================================
--  ROW LEVEL SECURITY (reglas de quién ve qué)
-- =====================================================================
alter table public.super_admins         enable row level security;
alter table public.reglas_programa      enable row level security;
alter table public.reglas_historial     enable row level security;
alter table public.referentes           enable row level security;
alter table public.referentes_historial enable row level security;
alter table public.planes               enable row level security;
alter table public.referidos            enable row level security;
alter table public.pagos                enable row level security;
alter table public.referidos_historial  enable row level security;
alter table public.registros_intentos   enable row level security;
alter table public.telefonos_bloqueados enable row level security;
alter table public.dominios_correo_temporales enable row level security;
alter table public.ejecuciones_cruce    enable row level security;
alter table public.errores_sistema      enable row level security;
alter table public.resumenes_admin      enable row level security;

-- Limpieza de políticas previas (para poder re-ejecutar el archivo)
drop policy if exists "super_admin ve super_admins"       on public.super_admins;
drop policy if exists "super_admin ve las reglas"         on public.reglas_programa;
drop policy if exists "super_admin ve historial reglas"   on public.reglas_historial;
drop policy if exists "referente ve su perfil"            on public.referentes;
drop policy if exists "referente edita su perfil"         on public.referentes;
drop policy if exists "super_admin ve historial referentes" on public.referentes_historial;
drop policy if exists "usuarios ven los planes"           on public.planes;
drop policy if exists "referente ve sus referidos"        on public.referidos;
drop policy if exists "referente ve sus pagos"            on public.pagos;
drop policy if exists "super_admin ve el historial"       on public.referidos_historial;
drop policy if exists "super_admin ve bloqueados"         on public.telefonos_bloqueados;
drop policy if exists "super_admin agrega bloqueados"     on public.telefonos_bloqueados;
drop policy if exists "super_admin quita bloqueados"      on public.telefonos_bloqueados;
drop policy if exists "super_admin ve temporales"         on public.dominios_correo_temporales;
drop policy if exists "super_admin agrega temporales"     on public.dominios_correo_temporales;
drop policy if exists "super_admin quita temporales"      on public.dominios_correo_temporales;
drop policy if exists "super_admin ve ejecuciones"        on public.ejecuciones_cruce;
drop policy if exists "super_admin ve errores"            on public.errores_sistema;
drop policy if exists "super_admin ve resumenes"          on public.resumenes_admin;

-- La función del rol anterior ya no se usa
drop function if exists public.es_admin();

-- super_admins: solo los super_admin pueden ver la lista
create policy "super_admin ve super_admins"
  on public.super_admins for select
  to authenticated
  using (public.es_super_admin());

-- reglas y su historial: solo el super_admin (los cambios, con actualizar_reglas)
create policy "super_admin ve las reglas"
  on public.reglas_programa for select
  to authenticated
  using (public.es_super_admin());

create policy "super_admin ve historial reglas"
  on public.reglas_historial for select
  to authenticated
  using (public.es_super_admin());

-- referentes: cada uno ve su propia fila; el super_admin ve todas
create policy "referente ve su perfil"
  on public.referentes for select
  to authenticated
  using (id = auth.uid() or public.es_super_admin());

-- referentes: nadie edita su fila desde el navegador. (Antes había una
-- política "referente edita su perfil" que la app no usaba: permitía
-- agregarse identificadores de otras personas llamando la API directo.)

create policy "super_admin ve historial referentes"
  on public.referentes_historial for select
  to authenticated
  using (public.es_super_admin());

-- planes: cualquier usuario con sesión los puede ver (nombres y bonos),
-- MENOS el equipo comercial (no ve bonos ni montos: el nombre del plan le
-- llega por comercial_lista y comercial_ficha). Los visitantes sin sesión
-- (los referidos) tampoco ven los bonos.
create policy "usuarios ven los planes"
  on public.planes for select
  to authenticated
  using (not public.es_comercial());

-- referidos: cada referente (no suspendido) ve solo los suyos; el super_admin ve todos
create policy "referente ve sus referidos"
  on public.referidos for select
  to authenticated
  using ((referente_id = auth.uid() and public.referente_habilitado()) or public.es_super_admin());

-- pagos: cada referente (no suspendido) ve solo los suyos; el super_admin ve todos
create policy "referente ve sus pagos"
  on public.pagos for select
  to authenticated
  using ((referente_id = auth.uid() and public.referente_habilitado()) or public.es_super_admin());

-- historial: solo el super_admin
create policy "super_admin ve el historial"
  on public.referidos_historial for select
  to authenticated
  using (public.es_super_admin());

-- registros_intentos: sin políticas → nadie la lee desde el navegador.

-- telefonos_bloqueados: solo el super_admin la ve y la edita (/admin/reglas)
create policy "super_admin ve bloqueados"
  on public.telefonos_bloqueados for select
  to authenticated
  using (public.es_super_admin());

create policy "super_admin agrega bloqueados"
  on public.telefonos_bloqueados for insert
  to authenticated
  with check (public.es_super_admin() and creado_por = auth.uid());

create policy "super_admin quita bloqueados"
  on public.telefonos_bloqueados for delete
  to authenticated
  using (public.es_super_admin());

-- dominios_correo_temporales: solo el super_admin la ve y la edita (/admin/reglas)
create policy "super_admin ve temporales"
  on public.dominios_correo_temporales for select
  to authenticated
  using (public.es_super_admin());

create policy "super_admin agrega temporales"
  on public.dominios_correo_temporales for insert
  to authenticated
  with check (public.es_super_admin() and creado_por = auth.uid());

create policy "super_admin quita temporales"
  on public.dominios_correo_temporales for delete
  to authenticated
  using (public.es_super_admin());

-- ejecuciones del cruce y errores del sistema: solo el super_admin los ve
create policy "super_admin ve ejecuciones"
  on public.ejecuciones_cruce for select
  to authenticated
  using (public.es_super_admin());

create policy "super_admin ve errores"
  on public.errores_sistema for select
  to authenticated
  using (public.es_super_admin());

create policy "super_admin ve resumenes"
  on public.resumenes_admin for select
  to authenticated
  using (public.es_super_admin());

-- No hay políticas de INSERT / UPDATE / DELETE en referidos, pagos,
-- reglas ni historiales: nadie puede cambiarlos desde el navegador. Los
-- cambios se hacen con las funciones de arriba (que verifican el rol) o
-- desde el servidor con la clave secreta.

-- ---------------------------------------------------------------------
-- Permisos por tabla y columna
-- ---------------------------------------------------------------------
revoke all on public.super_admins, public.reglas_programa, public.reglas_historial, public.referentes,
              public.referentes_historial, public.planes, public.referidos, public.pagos,
              public.referidos_historial, public.registros_intentos, public.telefonos_bloqueados,
              public.ejecuciones_cruce, public.errores_sistema, public.resumenes_admin from anon;

revoke all on public.registros_intentos from authenticated;
revoke insert, update, delete on public.ejecuciones_cruce, public.errores_sistema, public.resumenes_admin from authenticated;
revoke insert, update, delete on public.super_admins, public.reglas_programa, public.reglas_historial,
              public.referentes, public.referentes_historial, public.planes, public.referidos,
              public.pagos, public.referidos_historial from authenticated;

-- Supabase da por defecto TODOS los permisos en las tablas nuevas,
-- incluido TRUNCATE (vacía una tabla saltándose RLS). Se quitan a anon y
-- authenticated en todas las tablas y secuencias de public.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon, authenticated;
revoke truncate, references, trigger on all tables in schema public from authenticated;
revoke update on public.telefonos_bloqueados from authenticated;
revoke all on public.dominios_correo_temporales from anon;
revoke update on public.dominios_correo_temporales from authenticated;

grant usage on schema public to authenticated, service_role;
grant select, insert, delete on public.telefonos_bloqueados to authenticated;
grant select, insert, delete on public.dominios_correo_temporales to authenticated;
grant select, insert, update, delete on public.dominios_correo_temporales to service_role;
grant select on public.super_admins, public.reglas_programa, public.reglas_historial, public.referentes,
                public.referentes_historial, public.planes, public.pagos, public.referidos_historial,
                public.ejecuciones_cruce, public.errores_sistema, public.resumenes_admin
  to authenticated;

-- referidos: con sesión NO se leen los datos de contacto (correo,
-- celular, cuenta Dropi y sus versiones normalizadas), la IP, el navegador
-- ni el token de confirmación. El referente ve correo_oculto
-- ('an•••@gmail.com') y el nombre PARCIAL ('Ana M.'), no el completo.
-- El super_admin ve todo desde el servidor, que
-- primero verifica su rol (src/lib/datos-admin.ts).
revoke select on public.referidos from authenticated;
grant select (
  id, referente_id, nombre_parcial, correo_oculto, tipo, plan_solicitado,
  autoriza_datos, autorizado_en, version_politica,
  afiliado_atom, cruce_por, plan_hoja, plan_afiliado_id, cruce_actualizado_en,
  bono, estado_bono, editado_manual, pago_id, created_at, updated_at,
  requiere_confirmacion, confirmado_en, vence_en, vencido_en,
  en_hoja, cliente_previo, fecha_activacion_hoja, fecha_activacion_detectada, fecha_activacion,
  fecha_activacion_origen, activo_desde, bono_fijado_en, plan_hoja_activacion, fecha_por_pagar, por_pagar_desde,
  es_referente, revision, telefono_pais
) on public.referidos to authenticated;

-- referentes: ninguna columna se puede cambiar desde el navegador
revoke update on public.referentes from authenticated;

-- El servidor (clave secreta = rol service_role) guarda el formulario
-- público y el cruce. Los proyectos nuevos de Supabase ya no dan estos
-- permisos automáticamente, por eso se dan aquí de forma explícita.
grant select, insert, update, delete
  on public.super_admins, public.reglas_programa, public.reglas_historial, public.referentes,
     public.referentes_historial, public.planes, public.referidos, public.pagos,
     public.referidos_historial, public.registros_intentos, public.telefonos_bloqueados,
     public.ejecuciones_cruce, public.errores_sistema, public.resumenes_admin
  to service_role;

-- Funciones: por defecto Postgres deja ejecutarlas a todos; se restringe.
revoke all on function public.es_super_admin()                                       from public, anon;
revoke all on function public.referente_habilitado()                                 from public, anon;
revoke all on function public.reglas()                                               from public, anon, authenticated;
revoke all on function public.dominio_excluido(text)                                 from public, anon, authenticated;
revoke all on function public.buscar_plan_id(text)                                   from public, anon, authenticated;
revoke all on function public.identidad_ocupada(text[], uuid, boolean)                from public, anon, authenticated;
revoke all on function public.bloquear_identidad(text[])                             from public, anon, authenticated;
revoke all on function public.revisar_vencimientos()                                 from public, anon, authenticated;
revoke all on function public.registrar_intento_referido(text, inet)                 from public, anon, authenticated;
revoke all on function public.registrar_intento(text, inet, int)                     from public, anon, authenticated;
revoke all on function public.iniciar_cruce(text)                                    from public, anon, authenticated;
revoke all on function public.terminar_cruce(bigint, boolean, jsonb, text)           from public, anon, authenticated;
revoke all on function public.confirmar_referido(text)                               from public, anon, authenticated;
revoke all on function public.estado_identidad_referente(text, text, text)            from public, anon, authenticated;
revoke all on function public.editar_referido(uuid, text, boolean, numeric, text, timestamptz, text) from public, anon;
revoke all on function public.volver_a_usar_hoja(uuid, text)                         from public, anon;
revoke all on function public.suspender_referente(uuid, text)                        from public, anon;
revoke all on function public.reactivar_referente(uuid, text)                        from public, anon;
revoke all on function public.actualizar_reglas(int, int, boolean, text, int, numeric) from public, anon;
revoke all on function public.revisar_riesgo_pago(uuid, text)                      from public, anon;
revoke all on function public.cambiar_resumen_admin(boolean)                       from public, anon;
revoke all on function public.destinatarios_resumen_admin()                        from public, anon, authenticated;
revoke all on function public.registrar_pago(uuid, uuid[], date, numeric, text, text) from public, anon;
revoke all on function public.problema_telefono(text, text)                         from public, anon, authenticated;
revoke all on function public.telefonos_sospechosos()                               from public, anon;

grant execute on function public.es_super_admin()       to authenticated, service_role;
grant execute on function public.referente_habilitado() to authenticated, service_role;
grant execute on function public.reglas()               to service_role;
grant execute on function public.dominio_excluido(text) to service_role;
grant execute on function public.buscar_plan_id(text)   to service_role;
grant execute on function public.identidad_ocupada(text[], uuid, boolean) to service_role;
grant execute on function public.revisar_vencimientos() to service_role;
grant execute on function public.registrar_intento_referido(text, inet) to service_role;
grant execute on function public.registrar_intento(text, inet, int) to service_role;
grant execute on function public.iniciar_cruce(text) to service_role;
grant execute on function public.terminar_cruce(bigint, boolean, jsonb, text) to service_role;
grant execute on function public.confirmar_referido(text) to service_role;
grant execute on function public.estado_identidad_referente(text, text, text) to service_role;
grant execute on function public.editar_referido(uuid, text, boolean, numeric, text, timestamptz, text) to authenticated;
grant execute on function public.volver_a_usar_hoja(uuid, text)  to authenticated;
grant execute on function public.suspender_referente(uuid, text) to authenticated;
grant execute on function public.reactivar_referente(uuid, text) to authenticated;
grant execute on function public.actualizar_reglas(int, int, boolean, text, int, numeric) to authenticated;
grant execute on function public.revisar_riesgo_pago(uuid, text) to authenticated;
grant execute on function public.cambiar_resumen_admin(boolean)  to authenticated;
grant execute on function public.destinatarios_resumen_admin()   to service_role;
grant execute on function public.registrar_pago(uuid, uuid[], date, numeric, text, text) to authenticated;
grant execute on function public.problema_telefono(text, text) to service_role;
grant execute on function public.telefonos_sospechosos()      to authenticated, service_role;

-- [migracion-comercial-embudo] inicio: comercial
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
-- [migracion-comercial-embudo] fin: comercial

-- [borrado-controlado] inicio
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
-- [borrado-controlado] fin

-- =====================================================================
--  DIAGNÓSTICO (lo usan /admin/estado y "npm run verificar")
--  Revisa que existan tablas, columnas, RLS, funciones, disparadores, el
--  bucket privado, las reglas y al menos un super_admin. No devuelve
--  datos personales. Solo lo puede ejecutar el servidor (clave secreta).
-- =====================================================================
-- [migracion-comercial-embudo] inicio: diagnostico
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
-- [migracion-comercial-embudo] fin: diagnostico

-- =====================================================================
--  Datos de versiones anteriores
-- =====================================================================
select set_config('app.accion', 'Actualización del sistema', true);

-- (El orden importa: cada "update" recalcula el estado de la fila.)

-- 1. Activos con la versión anterior (por pagar o pagados): su bono queda fijado
update public.referidos
   set confirmado_en = coalesce(confirmado_en, created_at),
       vence_en = coalesce(vence_en, created_at + make_interval(days => (public.reglas()).dias_vigencia_registro)),
       cliente_previo = coalesce(cliente_previo, false),
       bono_fijado_en = coalesce(bono_fijado_en, updated_at),
       plan_hoja_activacion = coalesce(plan_hoja_activacion, plan_hoja),
       fecha_activacion = coalesce(fecha_activacion, cruce_actualizado_en, updated_at),
       fecha_activacion_detectada = coalesce(fecha_activacion_detectada, cruce_actualizado_en, updated_at),
       fecha_activacion_origen = coalesce(fecha_activacion_origen, 'cruce'),
       activo_desde = case when afiliado_atom then coalesce(activo_desde, cruce_actualizado_en, updated_at) end,
       por_pagar_desde = case when estado_bono = 'pagado' then coalesce(por_pagar_desde, updated_at) else por_pagar_desde end
 where estado_bono in ('por_pagar', 'pagado') and bono_fijado_en is null;

-- 2. Registros creados antes de la vigencia: el plazo empieza en su fecha de registro.
--    Los ya cruzados con la versión anterior no se marcan como "ya cliente".
update public.referidos
   set confirmado_en = coalesce(confirmado_en, created_at),
       vence_en = coalesce(vence_en, created_at + make_interval(days => (public.reglas()).dias_vigencia_registro)),
       cliente_previo = case when cruce_actualizado_en is not null then coalesce(cliente_previo, false) else cliente_previo end
 where confirmado_en is null and not requiere_confirmacion;

-- 3. Recalcula el estado de los referidos con las reglas nuevas
update public.referidos set plan_hoja = plan_hoja
 where not editado_manual and estado_bono <> 'pagado';

-- 4. Teléfonos al FORMATO ESTÁNDAR (E.164 sin "+"). Los que no traen
--    indicativo se toman como de Colombia. No se rechaza ninguno: los
--    inválidos o sospechosos se ven con "npm run reporte-telefonos".
--    Sin disparadores, para no cambiar estados ni el historial.
--    Al re-ejecutar no cambia nada (la conversión ya está hecha).
alter table public.referentes disable trigger user;
update public.referentes
   set telefono = coalesce(public.normalizar_telefono(telefono), telefono),
       telefono_pais = coalesce(telefono_pais,
         case when public.normalizar_telefono(telefono) ~ '^57[0-9]{10}$' then 'CO' end)
 where telefono is distinct from coalesce(public.normalizar_telefono(telefono), telefono)
    or (telefono_pais is null and public.normalizar_telefono(telefono) ~ '^57[0-9]{10}$');
-- Los identificadores acumulados (teléfonos viejos de 10 dígitos) también
update public.referentes f
   set identificadores = (
     select coalesce(array_agg(distinct z.y order by z.y), '{}'::text[])
     from (select case when x ~ '^[0-9]+$' then public.normalizar_telefono(x) else x end as y
           from unnest(f.identificadores || public.identificadores_persona(f.correo, f.telefono, f.cuenta_dropi)) as x) z
     where z.y is not null)
 where exists (select 1 from unnest(f.identificadores) as x
               where x ~ '^[0-9]+$' and x is distinct from public.normalizar_telefono(x))
    or not (public.identificadores_persona(f.correo, f.telefono, f.cuenta_dropi) <@ f.identificadores);
alter table public.referentes enable trigger user;

alter table public.referidos disable trigger user;
-- (al tocar la fila se recalculan telefono_normalizado e identificadores)
update public.referidos x
   set telefono = coalesce(public.normalizar_telefono(x.telefono), x.telefono),
       telefono_pais = coalesce(x.telefono_pais,
         case when public.normalizar_telefono(x.telefono) ~ '^57[0-9]{10}$' then 'CO' end)
 where x.telefono is distinct from coalesce(public.normalizar_telefono(x.telefono), x.telefono)
    or (x.telefono_pais is null and public.normalizar_telefono(x.telefono) ~ '^57[0-9]{10}$')
    or x.identificadores is distinct from public.identificadores_persona(x.correo, x.telefono, x.cuenta_dropi);
update public.referidos x
   set hoja_identificadores = (
     select coalesce(array_agg(distinct z.y order by z.y), '{}'::text[])
     from (select case when h ~ '^[0-9]+$' then public.normalizar_telefono(h) else h end as y
           from unnest(x.hoja_identificadores) as h) z
     where z.y is not null)
 where exists (select 1 from unnest(x.hoja_identificadores) as h
               where h ~ '^[0-9]+$' and h is distinct from public.normalizar_telefono(h));
alter table public.referidos enable trigger user;

-- 5. Referidos marcados como "ya_cliente" sin plan_afiliado_id o afiliado_atom
--    heredados de una activación previa: sincroniza plan y estado activo.
update public.referidos x
   set en_hoja = true,
       afiliado_atom = coalesce(x.afiliado_atom, act.estado = 'activo'),
       plan_afiliado_id = coalesce(x.plan_afiliado_id, act.plan_id),
       plan_hoja = coalesce(x.plan_hoja, act.nombre_plan),
       fecha_activacion_hoja = coalesce(x.fecha_activacion_hoja, act.fecha_activacion),
       hoja_identificadores = coalesce(x.hoja_identificadores, act.identificadores),
       cruce_actualizado_en = coalesce(x.cruce_actualizado_en, now())
  from (
    select distinct on (x2.id)
           x2.id as referido_id, a.estado, a.plan_id, p.nombre as nombre_plan,
           a.fecha_activacion, a.identificadores
      from public.referidos x2
      join public.activaciones a
        on a.estado <> 'anulado' and a.identificadores && x2.identificadores
      join public.planes p on p.id = a.plan_id
     where x2.cliente_previo = true
       and not x2.editado_manual
       and (x2.afiliado_atom is null or x2.plan_afiliado_id is null)
     order by x2.id, (a.estado = 'activo') desc, a.fecha_activacion desc nulls last, a.creado_en desc
  ) act
 where x.id = act.referido_id;

-- =====================================================================
--  Para nombrar un super_admin (hazlo después de que esa persona
--  haya iniciado sesión al menos una vez):
--
--  insert into public.super_admins (user_id)
--  select id from auth.users where email = 'correo-del-super-admin@ejemplo.com';
-- =====================================================================
