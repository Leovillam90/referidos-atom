# Referidos ATOM

App web para el programa de referidos de ATOM.

- **Referente**: se registra, recibe un link único `/r/CODIGO` y ve solo sus referidos.
- **Referido**: llega por el link y llena un formulario corto (sin login), con autorización de datos según la Ley 1581 de 2012.
- **Administrador**: ve todo, ve los referidos que no cruzaron con la hoja de afiliados y exporta reportes.

Cada referido se cruza con la Google Sheet de afiliados ATOM: primero por correo y, si no aparece, por celular (en el [formato estándar](#celular)). El resultado muestra si está activo en ATOM (columna `ESTADO MANUAL` = `ACTIVE`) y con qué plan. Cada referido genera un **bono de pago único** para su referente, según la tabla `planes` y las [reglas del programa](#reglas-del-programa).

---

## ¿Qué hay en este proyecto?

| Carpeta / archivo | Para qué sirve |
|---|---|
| `src/app/` | Las páginas de la app |
| `src/components/ui/` | Botones, tarjetas, tablas, etc. (shadcn/ui) |
| `src/lib/supabase/` | Conexión con la base de datos |
| `src/lib/telefono.ts` | **Celular**: una sola función para validar y normalizar (libphonenumber-js), países, números falsos, formato en pantalla y WhatsApp |
| `src/lib/telefono-sql.ts` | Genera los patrones de celular por país que usa la base de datos (`npm run generar-sql-telefono`) |
| `src/lib/correo-valido.ts` | **Correo de los clientes** (activaciones): formato, correos de prueba, dominios mal escritos y temporales |
| `src/lib/correo-sql.ts` | Copia esas mismas listas a la base de datos (`npm run generar-sql-correo`) |
| `src/lib/correo-dns.ts` | Revisa en el DNS que el dominio del correo exista (solo en el servidor) |
| `src/lib/config-hoja.ts` | Lee la configuración de la Google Sheet (solo en el servidor) |
| `src/lib/hoja-afiliados.ts` | Lee la Google Sheet de afiliados |
| `src/lib/cruce.ts` | Cruza los referidos con la hoja (correo → teléfono) y revisa vencimientos |
| `src/lib/identidad.ts` | Regla de "la misma persona" (correo, teléfono o cuenta Dropi) |
| `src/lib/reglas.ts` | Lee las reglas del programa (tabla `reglas_programa`) |
| `src/lib/turnstile.ts` | Verificación anti-robots de Cloudflare Turnstile (opcional) |
| `src/app/admin/` | Panel del super_admin: referentes, referidos, edición, pagos y reportes |
| `src/lib/correo.ts` | Correos al referente (SMTP configurable) |
| `src/lib/config-programa.ts` | Enlaces de la página de gracias (Dropi, videos, WhatsApp) |
| `vercel.json` | Programa el cruce automático diario en Vercel |
| `supabase/schema.sql` | Tablas y reglas de seguridad de la base de datos |
| `.env.example` | Plantilla de las claves y ajustes que necesita la app |
| `.vscode/extensions.json` | Extensiones recomendadas para VS Code |

**Herramientas que usa:** Next.js (la app), Supabase (base de datos y login por link mágico al correo), Google Sheets API (lectura de afiliados), Vercel (publicación en internet).

---

## Paso 0 — Programas en tu computador

Necesitas tener instalados:

1. **Node.js** versión 20 o superior → https://nodejs.org (botón "LTS").
2. **Git** → https://git-scm.com
3. **VS Code** → https://code.visualstudio.com

Al abrir esta carpeta en VS Code aparecerá un aviso para instalar las extensiones recomendadas. Acéptalo (incluye el paquete de idioma español).

Para comprobar que todo está bien, abre la terminal de VS Code (menú **Terminal → Nueva terminal**) y escribe:

```
node -v
```

Debe mostrar un número como `v20...` o mayor.

---

## Paso 1 — Instalar las librerías del proyecto

En la terminal de VS Code, dentro de la carpeta del proyecto:

```
npm install
```

Esto descarga todo lo que la app necesita (carpeta `node_modules`). Solo se hace una vez, o cuando se agreguen librerías nuevas.

---

## Paso 2 — Crear la base de datos en Supabase

1. Entra a https://supabase.com y crea una cuenta.
2. Clic en **New project**. Ponle nombre (ej. `referidos-atom`), crea una contraseña segura para la base de datos (guárdala) y elige la región **South America (São Paulo)**.
3. Espera a que el proyecto termine de crearse (1–2 minutos).
4. En el menú izquierdo entra a **SQL Editor → New query**.
5. Abre el archivo `supabase/schema.sql` de este proyecto, copia **todo** su contenido, pégalo en Supabase y presiona **Run**.
6. Debe decir *Success*. En **Table Editor** verás las tablas `super_admins`, `reglas_programa`, `reglas_historial`, `referentes`, `referentes_historial`, `planes`, `referidos`, `pagos`, `referidos_historial` y `registros_intentos`. En **Storage** verás el bucket privado `soportes-pagos`.

> **¿Qué hace ese archivo?** Crea las tablas y activa el *Row Level Security*: reglas dentro de la base de datos que garantizan que cada referente solo vea sus propios registros, aunque alguien intente hacer trampa desde el navegador.

### Configurar el login por link mágico

1. En Supabase: **Authentication → Sign In / Providers → Email**. Verifica que esté activado.
2. **Authentication → URL Configuration**:
   - **Site URL**: `https://referidos.atomsolutionsdata.com` (el dominio propio, conectado en Vercel).
   - **Redirect URLs**: agrega `https://referidos.atomsolutionsdata.com/**` y `http://localhost:3000/**` (para probar en tu computador).
3. **Authentication → Emails → Templates**: cambia el link de dos plantillas para que el link mágico funcione aunque la persona lo abra en otro dispositivo (por ejemplo, pidió el link en el computador y lo abre en el celular).
   - En la plantilla **Magic link** reemplaza `{{ .ConfirmationURL }}` por:
     ```
     {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/panel
     ```
   - En la plantilla **Confirm signup** haz el mismo reemplazo.
   - Si no lo cambias, el link solo funciona en el mismo navegador donde se pidió.
4. (Recomendado para producción) **Authentication → Emails → SMTP Settings**: configura un servicio de correo propio (ej. Resend, Brevo). El correo gratuito de Supabase tiene un límite muy bajo de envíos por hora.

---

## Paso 3 — Preparar la Google Sheet (cuenta de servicio)

Una *cuenta de servicio* es un "usuario robot" de Google que la app usa para leer la hoja. Sus credenciales viven solo en el servidor; nunca llegan al navegador.

1. Entra a https://console.cloud.google.com y crea un proyecto (ej. `referidos-atom`).
2. Busca **Google Sheets API** en la barra superior y presiona **Habilitar**.
3. Ve a **IAM y administración → Cuentas de servicio → Crear cuenta de servicio**. Ponle un nombre (ej. `lector-referidos`) y termina sin asignar roles.
4. Entra a la cuenta creada → pestaña **Claves → Agregar clave → Crear clave nueva → JSON**. Se descarga un archivo `.json`.
   - **Guárdalo en un lugar seguro y NO lo pongas dentro de la carpeta del proyecto.**
5. Abre tu Google Sheet de afiliados → botón **Compartir** → pega el correo de la cuenta de servicio (termina en `...iam.gserviceaccount.com`) con permiso **Lector**.
6. Revisa la hoja: la **primera fila** debe tener los títulos de las columnas (por ejemplo: `Correo`, `Telefono`, `Plan`, `ESTADO MANUAL`). El valor del bono no sale de la hoja: sale de la tabla `planes`.
   - Solo cuenta como **activo** quien tenga en la columna de estado el valor `ACTIVE` (se puede cambiar con `SHEET_VALOR_ACTIVO`). `INACTIVE` o `CANCELED` aparecen en la hoja pero no están activos.
   - (Opcional) Si la hoja tiene una columna con la **fecha en que se activó** cada afiliado, escribe su título en `SHEET_COL_FECHA_ACTIVACION`. Si no, la app usa la fecha en que el cruce vio por primera vez el estado activo.

---

## Paso 4 — Crear el archivo `.env.local` (las claves)

1. En VS Code, copia el archivo `.env.example` y renombra la copia a **`.env.local`**.
2. Llena cada valor:

| Variable | Dónde la consigues |
|---|---|
| `NEXT_PUBLIC_SITE_URL` | `http://localhost:3000` en tu computador; `https://referidos.atomsolutionsdata.com` en Vercel |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → **Project Settings → Data API** (Project URL) |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase → **Project Settings → API Keys** → *Publishable key* (o la antigua *anon*) |
| `SUPABASE_SECRET_KEY` | Mismo lugar → *Secret key* (o la antigua *service_role*). **Es secreta.** |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | Campo `client_email` del archivo JSON |
| `GOOGLE_PRIVATE_KEY` | Campo `private_key` del JSON, entre comillas dobles, con los `\n` tal cual |
| `GOOGLE_SHEET_ID` | En la URL de la hoja: lo que va entre `/d/` y `/edit` |
| `GOOGLE_SHEET_RANGE` | Nombre de la pestaña con los afiliados (ej. `Afiliados`) |
| `SHEET_COL_CORREO`, `SHEET_COL_TELEFONO`, `SHEET_COL_PLAN`, `SHEET_COL_ESTADO` | Los títulos exactos de esas columnas en la hoja (estado: `ESTADO MANUAL`) |
| `SHEET_VALOR_ACTIVO` | (Opcional) El valor de la columna de estado que significa activo. Si queda vacía: `ACTIVE` |
| `SHEET_COL_FECHA_ACTIVACION` | (Opcional) Título de la columna con la fecha de activación |
| `POLITICA_DATOS_VERSION` | Una etiqueta de la versión de tu política de datos (ej. `2026-11-v1`) |
| `TERMINOS_VERSION` | Una etiqueta de la versión de los términos del programa (`/terminos`) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | (Opcional) Claves de Cloudflare Turnstile para frenar robots. Sin ellas los formularios funcionan igual |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Datos del correo `notificaciones@atomapp.com.co` que te da tu proveedor de correo. Sin `SMTP_HOST` no se envían correos |
| `LINK_DROPI_ATOM` | Link de registro en ATOM dentro de Dropi (paso 1 de la página de gracias) |
| `LINK_VIDEOS_ACTIVACION`, `LINK_AGENDA_CAPACITACION`, `WHATSAPP_CAPACITACION` | Videos, link para agendar la capacitación y número de WhatsApp (uno solo) de la página de gracias (ya traen valores) |
| `POLITICA_DATOS_URL` | Link del documento oficial de la política de datos (PDF). El link del formulario lleva ahí. Vacía = página interna `/politica-datos` |
| `CRON_SECRET` | Una clave larga inventada por ti (ver cómo generarla en `.env.example`). Protege el cruce automático diario y el correo diario de pagos |
| `RESUMEN_ADMIN_MODO_PRUEBA` | (Opcional) `true` = botón en /admin para enviarte una prueba del correo diario de pagos |

> **Importante:** `.env.local` **nunca** se sube a GitHub (ya está excluido en `.gitignore`). Si alguna vez una clave secreta se filtra, genérala de nuevo en Supabase o Google.

Si cambian los nombres de las columnas en la hoja, solo actualizas las variables `SHEET_COL_*`; no hay que tocar código.

---

## Paso 5 — Encender la app en tu computador

```
npm run dev
```

Abre http://localhost:3000 en el navegador. Para apagarla, en la terminal presiona `Ctrl + C`.

> Si cambias algo en `.env.local`, apaga la app (`Ctrl + C`) y vuelve a encenderla para que tome los cambios.

### Probar el registro de referentes

1. Entra a http://localhost:3000/registro y llena el formulario con tu correo real.
2. Abre el correo que te llega y haz clic en el link.
3. Debes quedar en **/panel**, con tu link `/r/CODIGO` y la tabla de referidos (vacía por ahora).
4. En Supabase → **Table Editor → referentes** debe aparecer tu fila con su código.

Páginas disponibles:

| Dirección | Qué es |
|---|---|
| `/registro` | Registro de referentes |
| `/ingresar` | Entrar con link mágico (para quien ya está registrado) |
| `/panel` | Panel del referente: su link y sus referidos (requiere sesión) |
| `/r/CODIGO` | Formulario público del referido (sin login) |
| `/politica-datos` | Política de tratamiento de datos que aceptan referentes y referidos |
| `/terminos` | Términos del programa que acepta el referente (texto legal oficial, versión 1.0, vigente desde el 01/12/2026) |
| `/confirmar/...` | Donde el referido confirma quién lo invitó (solo si la confirmación por correo está activa) |
| `/gracias` | Página que ve el referido al terminar: 3 pasos para activarse |
| `/admin` | Panel del super_admin: referentes, referidos, pagos y reportes |
| `/admin/reglas` | Reglas del programa (vigencia, permanencia, confirmación, dominios excluidos, límite por hora) |

### Probar el formulario de referidos

1. Copia tu link desde **/panel** y ábrelo en una ventana de incógnito.
2. Llena el formulario con **otro** correo (el tuyo propio no se acepta), elige proveedor o marca y marca la autorización.
3. Debe aparecer el mensaje "¡Listo! Recibimos tus datos".
4. Vuelve a **/panel**: el referido aparece en la tabla. Aparece con su plan solicitado y el bono **estimado**. Si ya está en la hoja de afiliados, en unos segundos pasa a **Por pagar** (recarga la página). Al referente le llega un correo si configuraste el SMTP.
5. Si intentas registrar a la misma persona otra vez (mismo correo, teléfono o cuenta Dropi), el formulario dice *"Ya estás registrado en el programa; si tienes dudas escríbenos por WhatsApp"*.

> **Antes de publicar:** completa en `src/app/(acceso)/politica-datos/page.tsx` los datos reales de la empresa (correo de contacto, razón social) y haz revisar el texto. Si lo cambias, sube la versión en `POLITICA_DATOS_VERSION`. Si cambias `src/app/(acceso)/terminos/page.tsx`, sube también `TERMINOS_VERSION`.

---

## Paso 6 — Nombrar un super_admin

Solo el **super_admin** entra a `/admin`, edita referidos y registra pagos.

1. La persona debe iniciar sesión en la app una vez (para que exista su usuario).
2. En Supabase → **SQL Editor**, ejecuta (cambiando el correo):

```sql
insert into public.super_admins (user_id)
select id from auth.users where email = 'correo-del-super-admin@ejemplo.com';
```

> Si el super_admin no es referente, no puede usar `/registro`. Créalo en Supabase → **Authentication → Users → Add user → Send invitation** (o *Create new user*), ejecuta el SQL de arriba y entra por `/ingresar`.
>
> Si ya habías nombrado administradores con la versión anterior, no tienes que hacer nada: al ejecutar `schema.sql` la tabla `administradores` se renombra a `super_admins` con las mismas personas.

### Planes y bonos (tabla `planes`)

Se editan en Supabase → **Table Editor → planes**, sin tocar código:

| Columna | Para qué sirve |
|---|---|
| `nombre` | Cómo se ve en el formulario y los paneles (ej. *Plan Experto*) |
| `bono` | Valor del bono, **pago único por referido** |
| `alias` | Otros nombres con que el plan aparece en la Google Sheet, ej. `{"Experto mensual"}` |
| `activo` | `false` = deja de aparecer en el formulario |
| `orden` | Orden en el formulario |

Valores iniciales: Plan Escala $20.000 · Plan Experto $80.000 · Plan Control $100.000. Si cambias un bono, se recalculan los referidos que no están pagados ni editados a mano. Los ya pagados conservan el valor que se pagó.

El plan de la hoja se reconoce sin importar mayúsculas, tildes ni la palabra "Plan" (`EXPERTO`, `plan experto` y `Plan Experto` son lo mismo). Si la hoja trae un nombre distinto, agrégalo en `alias`.

### Estados del bono

| Estado | Cuándo |
|---|---|
| **Pendiente de confirmación** | Se registró, pero falta que confirme por correo (solo si esa regla está activa). Todavía no cuenta |
| **Estimado** | Registro vigente, aún no activo en ATOM. Bono según el plan que le interesa. El referente ve "vence en N días" |
| **En verificación** | Se activó en ATOM dentro del plazo: el bono ya quedó **fijo**, y está cumpliendo los días de permanencia. Se ve la fecha en que pasa a *por pagar* |
| **Por pagar** | Cumplió la permanencia. Hay que pagarle al referente |
| **Pagado** | El super_admin registró el pago. Si el referido deja de estar activo antes de 30 días desde su activación, queda la alerta **pagado con riesgo** (ver [Permanencia](#reglas-del-programa)) |
| **Vencido** | Pasó el plazo sin activarse. Bono 0 y la persona queda libre |
| **Ya era cliente** | Ya era cliente al registrarse (en la hoja de afiliados o en el módulo de [Activaciones](#activaciones-adminactivaciones-la-fuente-de-clientes)). Bono 0 |
| **Revisión manual** | El módulo de Activaciones no pudo decidir solo (ej. se activó el mismo día sin hora). Bono 0 hasta revisarlo. El referente lo ve como "En revisión" |
| **No aplica** | El referente está suspendido, o el super_admin lo anuló |

### Reglas del programa

Se configuran en **/admin/reglas** (o en Supabase → **Table Editor → reglas_programa**, una sola fila). Ningún valor está fijo en el código: la base de datos las aplica y la app solo las lee.

| Regla | Valor inicial | Qué hace |
|---|---|---|
| `dias_vigencia_registro` | 30 | Días que tiene el referido para activarse |
| `dias_permanencia_para_pagar` | 10 | Días que debe seguir activo antes de pagar (0 = se paga apenas se activa). Los Términos fijan 30 como máximo y permiten pagar antes (7.1) |
| `confirmacion_referido_por_correo` | No | Si el referido debe confirmar por correo quién lo invitó |
| `dominios_excluidos` | (vacío) | Dominios de correo que no pueden ser referentes, ej. `atomsolutionsdata.com,atomapp.com.co` |
| `max_registros_por_link_por_hora` | 10 | Límite de registros por link y por conexión (IP) en una hora |
| `valor_smmlv` | 1.750.905 | Salario mínimo mensual (SMMLV) del año. El correo diario de pagos avisa qué referentes llegan a 1 SMMLV en el mes (se les piden RUT, cuenta de cobro y PILA). **Actualízalo cada enero** |

Cada cambio de reglas queda en un historial (también los hechos desde el Table Editor) y los referidos en curso se recalculan. La vigencia nueva aplica a los registros que se hagan desde ese momento.

**Las reglas, en lenguaje sencillo:**

1. **La misma persona.** Cada persona tiene un conjunto de identificadores: su correo, su teléfono y su cuenta Dropi. Dos personas son la misma si **cualquier** identificador de una coincide con **cualquiera** de la otra, sin importar el campo (el correo escrito como cuenta Dropi, o el teléfono escrito como cuenta Dropi, también cuentan). Todo lo que parece correo se compara en minúsculas y sin espacios (en Gmail no cuentan los puntos ni lo que va después de `+`); los celulares, en el [formato estándar](#celular) (`573104827756`); la cuenta Dropi, sin mayúsculas ni espacios. Respuestas como "no tengo" en la cuenta Dropi no cuentan. Los identificadores se guardan en la base (columnas `identificadores` con índice) y la comparación se hace allí.
2. **No auto-referirse.** Un referente no puede registrarse en su propio link con su correo, teléfono o cuenta Dropi, en ningún campo. Si el referente cambia su teléfono o su cuenta Dropi, los anteriores siguen contando. El visitante ve un mensaje amable que no revela los datos del referente. Si los datos coinciden con **otro** referente, el registro se guarda marcado como «también es referente» para que lo revises.
   - **En el cruce con la hoja (la capa más importante):** si el `buyer_email` o el `TELEFONO` de la fila del afiliado coincide con cualquier identificador del referente, el referido queda como **Posible auto-referido**: bono 0, aviso en /admin, y no pasa a *por pagar*. Si esa misma fila de la hoja ya generó bono con otro referido, queda como **Afiliado ya bonificado** (sin bono doble). Ambos se resuelven con una excepción manual (con motivo).
   - **Un solo referente por persona:** no se puede crear una segunda cuenta de referente con el correo, el teléfono o la cuenta Dropi de otro referente.
3. **Sin duplicados.** Una persona solo puede tener un registro vigente en todo el programa, con cualquier referente. Si lo intenta de nuevo ve: *"Ya estás registrado en el programa; si tienes dudas escríbenos por WhatsApp"*.
4. **Vigencia.** El registro es del primer referente durante los días de vigencia. Si en ese plazo no se activa, pasa a *vencido* (bono 0) y la persona queda libre: el mismo referente u otro la pueden registrar con un plazo nuevo. Los vencimientos se revisan en el cruce diario y con el botón **Actualizar cruce**. Para no perjudicar a nadie por el cruce diario, un registro solo vence después de un cruce posterior al plazo, y una activación que el cruce ve por primera vez justo después del plazo se acepta si el cruce anterior fue dentro del plazo.
5. **Ya era cliente.** Si al registrarse la persona ya aparece en la hoja (con cualquier estado), queda como *ya era cliente* con bono 0 y el super_admin ve un aviso en /admin. Si la hoja tiene fecha de activación anterior al registro, pasa lo mismo.
6. **Activación después del registro.** El bono solo aplica si la activación ocurre después del registro y dentro de la vigencia. Se usa la columna `SHEET_COL_FECHA_ACTIVACION` si existe; si no, la fecha en que el cruce vio por primera vez `ACTIVE` (se guarda en `fecha_activacion_detectada`).
7. **Permanencia.** Al activarse pasa a *en verificación*. Cuando cumple los días de permanencia (10 días calendario desde la activación) sin dejar de estar `ACTIVE`, pasa a *por pagar* (y ahí se queda). Se revisa en el cruce diario y con el botón **Actualizar cruce**. Si deja de estar activo antes, vuelve a *estimado*; si se vuelve a activar, la permanencia empieza de nuevo. El referente ve en su panel la fecha en que pasa a *por pagar*.
   - **Pagado con riesgo.** Como se paga antes de los 30 días de los Términos, el cruce sigue revisando los bonos ya pagados hasta 30 días después de la activación. Si el referido deja de estar `ACTIVE` (o ya no aparece en la hoja) en ese lapso, el referido queda con la alerta *pagado con riesgo*: aviso en /admin, filtro propio y en el correo diario, para decidir una posible compensación contra bonos futuros (Términos, 7.1). **No se descuenta nada automáticamente** y el estado sigue siendo *pagado*. En la página del referido se marca como revisada, con lo que se decidió (queda en el historial).
8. **Bono único y fijo.** Se fija con el plan que tenga al activarse y no se recalcula si cambia de plan, cancela o se vuelve a activar, ni si cambias el bono del plan después. Una persona genera bono una sola vez en la vida del programa.
9. **Confirmación por correo** (si está activa). El referido recibe un correo de `notificaciones@atomapp.com.co` para confirmar que lo invitó ese referente. Mientras no confirme queda *pendiente* y no ocupa a la persona: otro referente la puede registrar, y gana quien confirme primero. El plazo de vigencia empieza al confirmar. Si no confirma en los días de vigencia, vence.
10. **Anti-abuso.** Máximo de registros por hora por link y por IP. Verificación anti-robots con Cloudflare Turnstile si configuras sus dos claves. Si no, los formularios funcionan igual y la verificación lo muestra como aviso. Además, un campo trampa invisible.
11. **Exclusiones.** Los correos de los dominios excluidos no pueden registrarse como referentes.
12. **Suspensión.** El super_admin puede suspender a un referente desde su página en /admin, con motivo. Suspendido: no ve su panel, su link muestra *"Este link no está disponible"* y sus bonos no pagados pasan a *no aplica*. Mientras tanto sus referidos quedan libres. Al reactivarlo, sus referidos vuelven a seguir las reglas, salvo los que mientras tanto registró otro referente, que quedan vencidos. Todo queda en el historial.
13. **Términos.** El referente debe aceptar los términos del programa (`/terminos`) al registrarse. Se guardan la versión (`TERMINOS_VERSION`) y la fecha.
14. **Celular válido.** Ver [Celular](#celular): solo celulares reales de la lista de países, sin números falsos ni bloqueados. Si un mismo celular aparece en 3 o más registros, se marca como sospechoso en /admin (no se bloquea).

### Celular

Las mismas reglas en el registro de referentes y de referidos. Se validan en el navegador (para avisar rápido), en el servidor y en la base de datos (para que no se puedan saltar). Las reglas por país **no se programan a mano**: salen de la librería [libphonenumber-js](https://www.npmjs.com/package/libphonenumber-js) (metadata "max").

- **Países**: selector con bandera, nombre e indicativo. Colombia (+57) por defecto y primero; luego Argentina, Bolivia, Brasil, Chile, Costa Rica, Cuba, Ecuador, El Salvador, España, Estados Unidos, Guatemala, Honduras, México, Nicaragua, Panamá, Paraguay, Perú, Puerto Rico, República Dominicana, Uruguay y Venezuela.
- **Lo que escriba la persona** sirve: espacios, guiones, paréntesis, `+`, `00` o el indicativo. Si pega un número con `+` de otro país (ej. `+56 9 …`), el selector cambia solo a ese país. El ejemplo del campo cambia según el país (Colombia: `310 482 7756`).
- **Formato estándar** (en la base, el cruce, la identidad, Excel y WhatsApp): E.164 **sin** el `+`, solo dígitos. Colombia `573104827756`, México `525548273956`, Argentina `5491148273956` (el 9 de celular se agrega solo). El país (CO, MX, AR…) se guarda en la columna `telefono_pais`. En pantalla se ve legible: `+57 310 482 7756`. WhatsApp: `wa.me/573104827756`. En Excel salen las columnas **País** y **Celular**.
- **Se rechaza** con el mensaje *"Escribe un celular válido de [país], por ejemplo [ejemplo]"* si:
  - no es un número válido para el país, o es un **fijo** (se aceptan los tipos celular y "fijo o celular", como en Estados Unidos);
  - es **falso** (se mira el número sin indicativo): el mismo dígito 7 o más veces seguidas; el mismo dígito en el 80 % o más de las posiciones; una secuencia de 6 o más dígitos (`123456`, `987654`); o un patrón repetido (`3003003003`, `3121212121`, `3123123123`);
  - está en la lista de **números bloqueados** (tabla `telefonos_bloqueados`, se edita en **/admin/reglas**). Valores iniciales: 573000000000, 573001234567, 573111111111, 573123456789, 573333333333 y 573999999999.
- **Celulares sospechosos**: si un mismo celular aparece en 3 o más registros (referentes o referidos, vigentes o vencidos), aparece en /admin en «Celulares sospechosos» y con un aviso en la página del registro. No se bloquea.
- **Hoja de afiliados** (columna `TELEFONO`): se normaliza con la misma función. Si trae indicativo (con o sin `+`), se detecta el país; si no, se toma como Colombia. Un teléfono inválido no hace fallar el cruce: se ignora, la fila se cruza por `buyer_email` y se cuenta en el mensaje del cruce.
- **Datos que ya estaban**: al ejecutar `supabase/schema.sql` los celulares guardados pasan al formato estándar (sin indicativo = Colombia). No se borra ni se rechaza ninguno. Para ver los inválidos, fijos, falsos, bloqueados o sospechosos: `npm run reporte-telefonos` (solo lee).
- **Si actualizas libphonenumber-js**: corre `npm run generar-sql-telefono` (actualiza los patrones por país dentro de `supabase/schema.sql`) y vuelve a ejecutar el SQL. `npm test` avisa si quedaron desactualizados.

> Ojo con los ejemplos que parecen reales pero son secuencias: `55 1234 5678` (México), `11 2345 6789` (Argentina) o `+56 9 8765 4321` (Chile) se rechazan porque contienen 12345678, 23456789 o 98765432.

**Excepciones.** El super_admin puede hacer una excepción a cualquier regla desde la página del referido: cambiar estado, bono, plan, si está activo o la fecha de vencimiento. Escribe un motivo obligatorio, que queda en el historial, y el referido queda marcado como *editado a mano*, así que las reglas y el cruce dejan de cambiarlo. La única restricción es que no puede dejar a una persona con dos registros vigentes a la vez. Para liberar a una persona, marca su registro como *vencido*.

Todas las reglas se validan en la base de datos (funciones y disparadores de `supabase/schema.sql`), además de en el servidor de la app. Aunque alguien se salte la página, no las puede evitar.

### El panel del super_admin (`/admin`)

- **Por referente**: cada referente con sus totales (estimado, por pagar, pagado). Al entrar a uno puedes **registrar un pago**: eliges uno o varios referidos *por pagar*, la fecha, el valor (se sugiere la suma de los bonos), una nota opcional y el soporte (imagen o PDF de máximo 5 MB). El referente recibe un correo y ve el soporte en su panel.
- **Por referente**, con filtro **Suspendidos**. En la página de cada referente puedes **suspenderlo o reactivarlo** (con motivo) y ver ese historial.
- **Todos los referidos**, con filtros por cada estado (incluidos *vencido*, *ya era cliente*, *en verificación* y *pendiente de confirmación*) y *sin cruce con la hoja*. Al entrar a uno puedes hacer una **excepción manual**, con motivo obligatorio. Desde ese momento las reglas y el cruce ya no lo cambian, hasta que presiones **Volver a seguir las reglas**. Cada cambio queda en el **historial** con quién lo hizo, cuándo y por qué.
- **Aviso de clientes existentes**: si en los últimos 30 días se registraron personas que ya eran clientes, aparece un aviso con el link para revisarlas.
- **Reglas** (botón en la barra): los valores de las reglas del programa, su historial, la lista de **números de celular bloqueados** y la de **dominios de correos temporales** (agregar y quitar).
- **Celulares sospechosos**: los celulares que aparecen en 3 o más registros, con el link a cada uno.
- **Pagado con riesgo**: aviso y filtro con los bonos pagados cuyo referido dejó de estar activo antes de 30 días.
- **Correo diario de pagos pendientes**: cada super_admin lo activa o desactiva para sí mismo (ver [abajo](#correo-diario-de-pagos-pendientes-super_admin)) y ve el último envío.
- El celular de cada referente y referido se ve como `+57 310 482 7756` y abre WhatsApp.
- **Exportar a Excel**: la vista que estés viendo, o todos los pagos.

Los referidos pagados no se pueden editar.

### Activaciones (`/admin/activaciones`): la fuente de clientes

El módulo de **Activaciones** es donde se registra quién es cliente de ATOM y cuándo se activó. **Reemplaza a la Google Sheet**: cuando se carga un cliente, el sistema busca si alguien lo refirió (por correo, celular o cuenta Dropi, con la regla de "la misma persona") y aplica las reglas del bono. La lógica del bono es **la misma** de siempre: el módulo solo le entrega los datos que antes salían de la hoja.

**Dos tipos de registro**

| Tipo | Cuándo se usa | Qué pasa con los referidos que coinciden |
|---|---|---|
| **Cliente previo** | Ya era cliente de ATOM antes del programa. Fecha opcional | Quedan como **ya era cliente**, bono $0. Si alguien lo refiere **después**, también queda así |
| **Activación nueva** | Se activó y pagó desde ahora. Fecha obligatoria | Se aplican las reglas de abajo |

**Reglas al guardar una activación nueva** (fecha y hora en hora Colombia)

| Caso | Resultado |
|---|---|
| Se activó **después** de registrarse como referido | Bono normal: **en verificación** y a los 10 días **por pagar** |
| Se activó **antes** de registrarse | **Ya era cliente**, bono $0 |
| El **mismo día**, sin hora | **Revisión manual** (bono $0 hasta revisarlo: agrega la hora o decide) |
| El mismo día, con hora | Se compara con la hora exacta del registro |
| Se activó cuando el registro ya había **vencido** (más de 30 días) | **Vencido**, bono $0 |
| Hay **más de un** referido que podría ser esta persona | **Revisión manual**: en el registro eliges el correcto |
| **Nadie** lo refirió | **Activación sin referido** (no es un error: el cliente no vino por el programa) |
| Los datos del cliente coinciden con los del **referente** | Alerta de **posible auto-referido**, bono $0 hasta revisarlo |
| El bono de ese referido **ya estaba pagado** | Se asocia, pero no se toca |

- **Correos**: cargar una activación **nunca** envía correos. El referente recibe un correo solo cuando su bono pasa a **por pagar** (lo envía el cron diario, una vez por bono).
- **Estados del cliente**: activo, inactivo, cancelado, reembolsado y anulado. Si un cliente queda *inactivo* antes de cumplir la permanencia, el bono vuelve a *estimado* (igual que con la hoja).
- **Reembolso o cancelación** (Términos 7.1 d), contando desde la fecha de activación:

  | Cuándo | Bono sin pagar | Bono ya pagado |
  |---|---|---|
  | Dentro de los 30 días | Pasa a **no aplica**, bono $0 (queda en la bitácora; reactivar no lo revive) | No se toca: alerta **pagado con riesgo** y nota de ajuste |
  | Después de 30 días | No cambia | No cambia (queda la nota de ajuste) |
- **Reactivación**: cambiar un cliente inactivo o cancelado a *activo*, con justificación. **Nunca genera un bono nuevo** (bono único, Términos 6 y 7.3): si ya tenía bono, retoma el mismo; si no, no se genera ninguno.
- **Nunca se borra nada**: un registro equivocado se marca como **anulado** (con justificación) y lo que había cambiado en el referido vuelve a como estaba.

**Correo y celular del cliente** (carga manual y masiva). Se revisan en el navegador (para avisar junto al campo), en el servidor y en la base de datos (disparador de `activaciones` y la función que agrega las filas de un lote), así que no se pueden saltar:

- **Correo** (obligatorio): sin espacios y con formato `usuario@dominio.ext`. Se rechazan:
  - dominios **mal escritos** comunes, sugiriendo la corrección: `gmial.com`, `hotmial.com`, `gmail.co`, `hotmail.con`, `outlok.com`… (*"«gmial.com» parece mal escrito: ¿quisiste decir ana@gmail.com?"*);
  - correos **de prueba**: `test@`, `prueba@`, `ejemplo@`, `aaa@`, `correo@correo.com`, `@example.com`, `@prueba.co`…;
  - dominios de **correos temporales** (yopmail, mailinator…): la lista se edita en **/admin/reglas** (tabla `dominios_correo_temporales`);
  - dominios que **no existen** o no reciben correo: lo revisa solo el servidor, preguntando al DNS. Si el DNS no responde a tiempo, no se rechaza.
- **Celular**: las mismas reglas del sistema (ver [Celular](#celular): libphonenumber, solo celulares, números falsos y bloqueados), guardado en E.164 sin `+`. Con indicativo (`573104827756`, `+52 55…`); sin indicativo se toma como Colombia. **Obligatorio en activaciones nuevas**; en clientes previos es opcional, pero si viene debe ser válido.
- Cada intento rechazado queda en la **bitácora** («Intento rechazado»): qué campos fallaron y por qué, con el valor tapado (`a•••@gmial.com`, `57•••••••756`); en la carga masiva, solo el número de fila y el campo.
- Las listas viven en `src/lib/correo-valido.ts`. Si las cambias, corre `npm run generar-sql-correo` y vuelve a ejecutar `supabase/schema.sql`; `npm test` avisa si quedaron distintas.

**Carga manual** (`/admin/activaciones/nueva`): llena los datos o busca un referido pendiente para llenarlos. Si el correo o el celular no son válidos, el error aparece junto al campo y no se puede guardar. Antes de guardar presiona **Ver vista previa**: dice qué pasará, por ejemplo *"El referido Ana P. quedará en verificación con bono $80.000 para el referente Juan P."*. Si esa persona ya tiene un registro, te avisa y no crea otro.

**Carga masiva** (`/admin/activaciones/cargar`)

1. Descarga la **plantilla de Excel** (columnas, un ejemplo y las instrucciones). La misma plantilla sirve para los dos tipos de lote; los títulos pueden ir en mayúsculas, con o sin tildes. Si falta una columna obligatoria, el sistema te dice cuál y qué títulos encontró.
2. Elige el **tipo de lote** (*Clientes previos* o *Activaciones nuevas*) y sube un `.xlsx`, un `.csv` o un `.zip` con varios (máximo 20). El archivo va **directo a un almacenamiento privado** (no pasa por Vercel).
3. **Vista previa**: resumen (válidas, con error, duplicadas, bonos que se generarán, ya clientes, revisión manual, sin referido) y cada fila con la **fecha en palabras** ("5 de noviembre de 2026"), el referido y el referente. Las filas con error dicen el motivo y se pueden **descargar en Excel**.
4. **Todo o nada**: si **una sola fila** tiene un error (correo o celular inválido, plan que no existe, fecha…), el lote queda **«Con errores»**: se muestran todas las filas con error y su motivo, se descarga el reporte, y el lote **no se puede confirmar** (tampoco lo deja la base de datos). Se corrige el archivo y se sube de nuevo. Las filas *duplicadas* (la misma persona ya cargada con la misma fecha y plan) no son error: simplemente no se repiten.
5. **Confirmar**: se guardan las filas, por partes (con progreso). Estado final: **completo**, **parcial** (algunas fallaron al guardar porque algo cambió entre la vista previa y el guardado, por ejemplo otro super_admin cargó a la misma persona) o **fallido**. Si se cierra la página, se puede continuar sin duplicar.
6. Si el lote genera **más de 20 bonos o más de $1.000.000**, debe aprobarlo **otro super_admin** antes de confirmarlo.
7. **Revertir**: un lote completo se puede revertir (con justificación) si ningún bono que generó se ha pagado.

- **Sin duplicados**: volver a subir el mismo archivo o la misma persona (correo/celular + fecha + plan) no crea otro registro; se marca *duplicada*. Si el archivo es idéntico a uno anterior, te avisa.
- **Fechas**: `DD/MM/AAAA`, `AAAA-MM-DD` o una fecha de Excel. La hora es opcional (`14:30` o `2:30 pm`).
- **Límites**: 10 MB por archivo, 5.000 filas por carga, 50 MB descomprimido en un `.zip`. No se aceptan archivos con macros (`.xlsm`).

**Edición** (en cada registro): plan, fecha, hora, estado y el referido asociado. La **justificación es obligatoria** (mínimo 15 caracteres) y antes de guardar ves **cómo cambia el bono**. Si el bono ya estaba **pagado**, no se modifica: queda una **nota de ajuste** para el siguiente pago (aparece en la página del referente, donde se marca como resuelta).

**Bitácora** (`/admin/activaciones/bitacora`): todo lo que pasa (creaciones, lotes, segunda aprobación, confirmaciones, reversiones, ediciones, reactivaciones, anulaciones y cambios automáticos de las reglas) con fecha y hora, usuario, valores antes y después, justificación, IP y navegador. Tiene filtros y **exportación a Excel**, y cada registro muestra su historial completo. **Nadie puede editarla ni borrarla, ni siquiera un super_admin**: lo impide la base de datos.

**Resumen diario de las 9 a. m.**: incluye los registros cargados ayer, los lotes de ayer con su estado, los lotes esperando segunda aprobación y los casos en revisión manual.

#### Migración desde la Google Sheet

Mientras se cargan los clientes previos y las activaciones actuales, **la hoja y el módulo conviven** y **prima el módulo**: el cruce diario con la hoja sigue funcionando, pero ya no toca a los referidos que tienen una activación en el módulo.

Cuando todo esté cargado, se cambia `HOJA_ACTIVA` a `false` en [src/lib/fuente-activaciones.ts](src/lib/fuente-activaciones.ts) y se publica:

- El cron y el botón **Actualizar cruce** dejan de leer la hoja (el código se conserva por si hay que volver atrás).
- El cron diario sigue revisando vencimientos y permanencias.
- `npm run verificar` deja de pedir las variables `GOOGLE_*` y `SHEET_*` (después se pueden borrar de Vercel).

### Cómo funciona el cruce con la hoja

Cada referido se busca en la Google Sheet de afiliados, primero por **correo** y, si no aparece, por **celular** (en el formato estándar; los `TELEFONO` inválidos de la hoja se ignoran y se cuentan), con la regla de "la misma persona". Se guarda si aparece en la hoja, si está activo (`ESTADO MANUAL` = `ACTIVE`), el plan y la fecha de activación. Con eso la base de datos aplica las [reglas del programa](#reglas-del-programa): ya cliente, vigencia, permanencia y bono fijo.

El cruce se hace:

1. Justo después de que alguien llena el formulario de referido.
2. Cuando el super_admin presiona **Actualizar cruce con la hoja**.
3. Automáticamente una vez al día (6:00 a. m. hora Colombia) cuando la app está en Vercel. Ver `vercel.json` y la variable `CRON_SECRET`.

El cruce **no cambia** los referidos pagados, vencidos, ya clientes ni los editados a mano. Después del cruce diario y del botón se revisan los vencimientos y las permanencias cumplidas. De los pagados solo revisa, durante 30 días desde la activación, si siguen activos (alerta *pagado con riesgo*).

### Correos al referente

Se envían desde `notificaciones@atomapp.com.co` usando las variables `SMTP_*`:

- Cuando un referido se registra con su link (o cuando confirma, si la confirmación está activa): nombre, plan de interés, bono estimado y el plazo para activarse. Si ya era cliente, se lo dice.
- Al referido, si la confirmación por correo está activa: link para confirmar quién lo invitó.
- Cuando el bono de un referido pasa a **por pagar** (una sola vez por bono, lo envía el cron diario). Cargar una activación nunca envía correos.
- Cuando se registra un pago: valor, fecha y botón para ver el soporte en su panel.

### Correo diario de pagos pendientes (super_admin)

Todos los días a las **9:00 a. m. hora Colombia** (`/api/resumen-admin`, segundo cron de `vercel.json`, protegido con `CRON_SECRET`) se envía desde `notificaciones@atomapp.com.co`, con la marca de los demás correos:

- **Solo si hay algo**: bonos *por pagar* o alertas. Si no, no se envía.
- **A cada super_admin que lo tenga activado** (por defecto, activado; se cambia en /admin, tarjeta «Correo diario de pagos pendientes»).
- **Asunto**: `💰 [N] pagos pendientes · $[total] · Programa de Referidos ATOM`.
- **Contenido**: total por pagar, número de bonos y de referentes; **urgentes** primero (más de 20 días hábiles en *por pagar*, con los días hábiles que faltan para el plazo de 30 de los Términos; cuenta fines de semana y festivos de Colombia); tabla por referente (bonos, total, si tiene cuenta/Wallet Dropi registrada y si en el mes llega a 1 SMMLV: lo ya pagado este mes más lo pendiente); alertas (posibles auto-referidos, celulares sospechosos, referidos con más de 7 días de registrados que siguen sin cruce con la hoja y bonos *pagado con riesgo*); botón **Ir a pagos pendientes** (/admin filtrado en *por pagar*).
- **Privacidad**: sin correos, celulares ni cuentas Dropi; solo nombres parciales ("Ana P.") y cifras.
- **Registro**: cada envío queda en la tabla `resumenes_admin` (fecha, destinatarios, cifras) y la base impide enviarlo dos veces el mismo día. Si falla, se ve en /admin y se puede volver a intentar ese día.
- **Modo prueba**: con `RESUMEN_ADMIN_MODO_PRUEBA=true` aparece en /admin el botón **Enviarme una prueba ahora**: lo envía solo al super_admin que lo presiona, aunque no haya pendientes, y no cuenta como el envío del día.
- En el plan Hobby de Vercel los cron se ejecutan dentro de la hora indicada (entre 9:00 y 9:59 a. m.).

> **Siempre que actualices el proyecto:** vuelve a ejecutar todo `supabase/schema.sql` en el SQL Editor. Se puede ejecutar varias veces sin problema y no borra datos.

### Revisar que todo esté bien configurado

Hay dos formas, y las dos revisan lo mismo:

- En la terminal: `npm run verificar` (con `npm run verificar -- --produccion` revisa además que `NEXT_PUBLIC_SITE_URL` sea `https://referidos.atomsolutionsdata.com`, como se exige en producción)
- Pruebas automáticas: `npm test` y `npm run test:e2e` (ver **Pruebas automáticas** abajo). También `supabase/pruebas-identidad.sql` en el SQL Editor (base de datos; deshace todo al terminar)
- Reporte de los celulares ya guardados (inválidos, fijos, falsos, bloqueados y sospechosos): `npm run reporte-telefonos` (solo lee)
- Reporte de registros existentes que la regla de identidad habría bloqueado: `npm run reporte-identidades` (incluye la hoja; solo lee) o `supabase/reporte-identidades.sql`
- En la app: **/admin/estado** (solo super_admin; botón **Estado** en la barra de administración)

Muestran una lista con ✅ (bien), ⚠️ (aviso) o ❌ (por corregir) y **qué hacer** en cada caso:

- Variables de `.env.local`
- Conexión a Supabase con la clave publicable y con la secreta
- Tablas, columnas, funciones, reglas de seguridad y bucket privado de soportes
- **Reglas del celular**: los casos de prueba en la app y **los mismos en la base de datos** (deben dar igual), que los patrones por país de `schema.sql` estén al día, la lista de bloqueados, celulares sin convertir y cuántos celulares sospechosos hay
- **Reglas del correo (activaciones)**: los casos de prueba en la app y en la base de datos (deben dar igual), que las listas de `schema.sql` estén al día y cuántos dominios temporales hay en la lista
- Que `NEXT_PUBLIC_SITE_URL` sea `https://referidos.atomsolutionsdata.com` en producción (en Vercel lo revisa solo)
- Que haya un super_admin, los 3 planes con su bono y las reglas del programa (avisa si no hay dominios excluidos o si la confirmación por correo está activa sin SMTP)
- Acceso a la Google Sheet: pestaña, columnas (incluida la de estado), cuántos afiliados están activos, la columna opcional de fecha y qué planes de la hoja no coinciden
- Cloudflare Turnstile (aviso si no está configurado)
- Conexión SMTP (sin enviar ningún correo)
- Enlaces de la página de gracias
- Site URL de Supabase Auth
- Cruce diario
- Correo diario de pagos: el cron en `vercel.json`, cuántos super_admin lo reciben y si el modo prueba está activo

**Nunca muestra el valor de una clave.** Revisa la Site URL de Supabase Auth de forma automática solo si agregas el token opcional `SUPABASE_ACCESS_TOKEN` (ver `.env.example`); si no, te dice qué revisar a mano. En la terminal, el comando termina con código de error si hay algo ❌, así que también sirve antes de publicar.

### Monitoreo: `/api/salud` y estado del sistema en `/admin`

- **`/api/salud`** revisa la conexión a Supabase, a la Google Sheet y al SMTP (sin enviar correos) y responde `200` si todo está bien o `503` si algo falla. Pide `Authorization: Bearer <SALUD_SECRET>` (o `CRON_SECRET` si no configuras `SALUD_SECRET`), o la sesión de un super_admin. Úsala con un monitor gratis (UptimeRobot o Better Stack) para que te avise por correo.
- **En `/admin`**, arriba, se ve el último cruce completo (automático o con el botón), si falló, si lleva más de 36 horas sin correr y las fallas de correo, hoja o anti-robots de los últimos 7 días. Los registros de las personas se guardan aunque el correo o la hoja fallen.
- Cada cruce completo queda en la tabla `ejecuciones_cruce` (inicio, fin, resultado o error). Nunca corren dos a la vez: si el cron y el botón coinciden, el segundo se omite.

### Pruebas automáticas

**Ninguna prueba usa la base, la hoja ni el correo de producción.**

| Comando | Qué prueba | Qué necesita |
|---|---|---|
| `npm test` | Normalización de celular (todos los países y números falsos), correo (Gmail con puntos y "+") y cuenta Dropi; identidad cruzada; utilidades de seguridad. **Y `supabase/schema.sql` completo** en una base PostgreSQL en memoria (PGlite): estados del bono, vigencia, permanencia, ya cliente, vencido, bono único, auto-referidos, duplicados, celulares falsos, suspensión, pagos, pagado con riesgo, correo diario de pagos (contenido, privacidad, días hábiles y festivos, un envío por día), Row Level Security y permisos. **Activaciones** (`bd-activaciones`, `activaciones-archivo`): reglas de fecha (antes, después, mismo día con y sin hora, vencido), clientes previos, reactivación sin bono nuevo, duplicados, carga de Excel, CSV y ZIP, archivos con errores, macros y zip bomb, segunda aprobación, reversión de lote, edición sin justificación (falla) e intento de editar la bitácora (falla). | Nada (ni internet ni Docker). Tarda ~1 minuto. |
| `npm run test:e2e` | Navegador real (Chrome) en PC y celular: páginas públicas, accesos negados, cabeceras de seguridad, validaciones del registro, tamaños de pantalla (360 a 1920 px), teclado y "reducir movimiento". | Google Chrome instalado. Compila la app aparte (`.next-e2e`) con variables de prueba: **ignora `.env.local`**. |
| `npm run test:e2e` con `.env.e2e` | Además, los flujos completos: registro de referente y referido, auto-referidos, duplicados, cruce simulado, panel, acceso negado a `/admin`, suspensión. | Una base de **pruebas**: copia `.env.e2e.example` como `.env.e2e` y sigue sus pasos (Supabase local con Docker, o un segundo proyecto de Supabase). |

- Ver el informe del navegador después de `test:e2e`: `npm run test:e2e:informe`.
- La primera vez, `npm run test:e2e` tarda unos minutos porque compila la app.
- Si una prueba de `bd-reglas` falla después de un cambio, ese cambio alteró la lógica del bono: revísalo antes de publicar.

---

## Paso 7 — Publicar en Vercel con dominio propio

1. Sube el proyecto a un repositorio **privado** en GitHub.
2. Entra a https://vercel.com, inicia sesión con GitHub → **Add New → Project** → elige el repositorio → **Deploy**.
3. En Vercel → tu proyecto → **Settings → Environment Variables**: agrega las mismas variables de `.env.local`, pero con `NEXT_PUBLIC_SITE_URL` = `https://referidos.atomsolutionsdata.com`. Para `GOOGLE_PRIVATE_KEY` pega el valor sin las comillas externas.
4. **Settings → Domains** → agrega tu dominio y crea en tu proveedor de dominio el registro DNS que Vercel te indique.
5. Vuelve a Supabase → **Authentication → URL Configuration**: *Site URL* = `https://referidos.atomsolutionsdata.com`; *Redirect URLs* = `https://referidos.atomsolutionsdata.com/**` y `http://localhost:3000/**`. Si algún día cambias el dominio, cámbialo en los dos lugares (Vercel y Supabase).
6. En Vercel → **Deployments** → **Redeploy** para que tome las variables.

---

## Identidad de marca (ATOM Solutions Data)

- **Colores** (clases de Tailwind en `src/app/globals.css`): `dark-gunmetal` #1D2935 (fondo),
  `sea-green` #0DE8C0 (acento y botón principal), `silver-lake-blue` #6884C5 (botón secundario),
  `steel-pink` #C81FDA. Degradado de marca: `linea-degradado` y `subrayado-degradado`.
- **Estados del bono:** Estimado (azul), Por pagar (rosa), Pagado ✓ (verde), No aplica (gris).
  Los contrastes están revisados para WCAG AA (comentarios en `globals.css` y `components/ui/badge.tsx`).
  Nunca pongas texto blanco sobre el verde: no se lee.
- **Tipografía:** Satoshi, autoalojada en `src/fonts/satoshi/`. Su licencia (`LICENCIA-FFL.txt`)
  **no permite publicar los archivos de la fuente**: este repositorio debe seguir siendo **privado**.
- **Logos:** `public/brand/` (copiados del manual de marca, sin deformar). Favicon e íconos del
  celular: `src/app/favicon.ico`, `icon.png`, `apple-icon.png` y `public/brand/icono-*.png`.
- **Mascota:** `public/brand/mascota.webp` (965×1200, ~100 KB) y `mascota.png` de respaldo. Componente
  `src/components/mascota.tsx` (entrada con rebote, flotación, halo, parallax en PC y saludo al pasar por
  "Quiero ser referente"). Todas las animaciones son CSS y se apagan con "reducir movimiento" del sistema.
- **Bonos del inicio:** se leen de la tabla `planes` y se guardan en caché 1 hora (`bonosPublicos` en
  `src/lib/planes.ts`).
- **Correos:** los de la app están en `src/lib/correo.ts`; las plantillas para Supabase Auth
  (Magic link y Confirm signup) están en `emails/` con instrucciones para pegarlas.

---

## Seguridad: resumen

- **Row Level Security** activado en todas las tablas: un referente solo ve su perfil, sus referidos y sus pagos; el super_admin ve todo.
- Editar referidos y registrar pagos solo se puede con funciones de la base de datos que verifican que quien llama es super_admin, y cada cambio queda en el historial.
- Los soportes de pago están en un bucket **privado**. Se abren con links temporales firmados (60 segundos) y un referente solo puede abrir los de sus propios pagos.
- Los referidos (visitantes sin sesión) nunca ven el valor de los bonos.
- Los visitantes sin login **no** pueden leer ni escribir en la base de datos directamente. El formulario de referidos lo guarda el servidor después de validar los datos.
- Un referente **no puede leer el correo, el celular ni la cuenta Dropi de sus referidos** (permisos por columna en la base de datos): en su panel ve el nombre y una pista del correo (`an•••@gmail.com`). El super_admin los ve desde el servidor, que primero verifica su rol.
- Un referente no puede modificar su fila desde el navegador (ni código, ni correo, ni datos de contacto, ni suspensión).
- Cabeceras de seguridad en todas las páginas (Content-Security-Policy, HSTS, X-Frame-Options, Referrer-Policy, Permissions-Policy) y cookie de sesión con `Secure` y `SameSite=Lax` en producción.
- Límite de intentos por IP para pedir el link de acceso y para registrarse como referente (además del de Supabase Auth y Turnstile).
- Los soportes de pago se revisan por su contenido (firma del archivo), no por la extensión.
- Los mensajes de error que se guardan en los logs y en `/admin` ocultan correos, celulares y claves.
- La Google Sheet se lee solo desde el servidor, con permiso de **solo lectura**.
- Por cada referido se guarda la prueba de la autorización de datos (fecha, versión de la política, IP y navegador), como exige la Ley 1581 de 2012. Por cada referente, la versión y fecha de la política y de los términos que aceptó.
- Los referentes no pueden ver la IP, el navegador ni el token de confirmación de sus referidos (permisos por columna).
- Un referente suspendido no puede ver sus referidos, pagos ni soportes (lo impide la base de datos, no solo la página).
- Las reglas del programa (duplicados, auto-referidos, vigencia, límites por hora, dominios excluidos) se validan en la base de datos, además de en el servidor.
- Las tablas nuevas (`reglas_programa`, `reglas_historial`, `referentes_historial`, `registros_intentos`) tienen RLS: solo el super_admin las lee y nadie las cambia desde el navegador. Las IP de `registros_intentos` se borran a los 2 días.
- **Activaciones**: solo el super_admin las ve (servidor, RLS y Storage); los referentes no ven nada. Los archivos de carga van a un bucket **privado** (`activaciones-cargas`, máx. 10 MB) y se borran a los 90 días. Se revisa el tipo **real** de cada archivo, se rechazan las macros, los `.zip` con carpetas o rutas raras y los "zip bomb" (más de 50 MB descomprimido). Al exportar a Excel, los textos que parecen fórmulas (`=`, `+`, `-`, `@`) se guardan como texto.
- **Bitácora de activaciones** de solo inserción: ni el super_admin ni el servidor (clave secreta) pueden editarla, borrarla ni vaciarla (permisos + disparadores en la base de datos).

---

## Hoja de ruta

- [x] **Fase 1** — Proyecto base, esquema de base de datos, configuración y documentación.
- [x] **Fase 2** — Registro e inicio de sesión de referentes (link mágico) y panel del referente.
- [x] **Fase 3** — Formulario público `/r/CODIGO` con autorización de datos.
- [x] **Fase 4** — Cruce con la Google Sheet (correo → teléfono).
- [x] **Fase 5** — Panel de administrador, referidos sin cruce y exportación de reportes.
- [x] **Ajustes** — Rol super_admin, planes y bonos, estados del bono, edición manual con historial, pagos con soporte, página de gracias y correos.
- [x] **Reglas del programa** — Identidad, no auto-referirse, sin duplicados, vigencia, ya cliente, permanencia, bono fijo, confirmación por correo, anti-abuso, exclusiones, suspensión, términos y excepciones con motivo.
- [x] **Pagos** — Permanencia de 10 días, alerta *pagado con riesgo* y correo diario de pagos pendientes para los super_admin.
- [x] **Activaciones** — Fuente única de clientes y activaciones (manual y masiva), segunda aprobación, reversión, edición con justificación y bitácora de solo inserción.
- [ ] **Migración** — Cargar los clientes previos y las activaciones actuales; luego desactivar la hoja (`HOJA_ACTIVA = false`).
- [ ] **Fase 6** — Publicación en Vercel con dominio propio.
