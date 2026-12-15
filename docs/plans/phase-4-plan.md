# Plan de implementación: fase 4 — identidad de invitado

- Estado: aprobado (2026-12-15). Ajustes de la ronda 1 del orquestador y decisiones del usuario incorporados.
- Autor: Codex `gpt-6.1-terra` (planificador). Revisión: sesión orquestadora.
- **La sección "Ajustes de la ronda 1 de revisión", al final, prevalece sobre el resto del plan.**

## Objetivo y alcance

Preparar una identidad anónima persistente para que, al crear o aceptar su primer reto, el jugador pueda elegir un apodo y conservar su sesión en ese navegador. El modo solitario seguirá funcionando sin identidad ni conexión.

La fase entrega el esquema, la sesión de Better Auth, las reglas de apodos, el transporte seguro y un flujo de interfaz reutilizable por la fase 5. Todavía no existen retos, salas ni botones reales para crearlos o aceptarlos; por ello, el punto de entrada definitivo al formulario se conectará en esa fase. La fase 4 debe permitir probar el flujo completo en staging sin presentar una función de juego incompleta al público.

Quedan fuera Google, enlaces mágicos, vinculación de cuentas, historial, banner posterior a la tercera partida y Socket.IO. Sus contratos futuros deben seguir siendo posibles sin cambiar las decisiones aceptadas.

## Estado de partida

- `main` contiene el servidor Fastify, Postgres y las tablas de partidas, pero todavía no tiene Better Auth, CORS, validación zod ni control de versión HTTP.
- `matches.created_by` y `match_players.user_id` ya son texto nullable; aún no tienen las FK hacia usuarios.
- `cleanup` ya corre como proceso independiente, pero no elimina invitados inactivos ni sesiones vencidas.
- `packages/game/src/protocol.ts` contiene tipos de Socket.IO, todavía sin esquemas zod ni `PROTOCOL_VERSION`.
- `App.tsx` solo presenta el juego solitario. Las traducciones están centralizadas en `translations.ts`.
- `.railway/railway.ts` ya declara `BETTER_AUTH_URL`, `WEB_ORIGIN` y `BETTER_AUTH_SECRET: preserve()` para `server`. `preserve()` **no crea el secreto**. El `cleanup` y las migraciones usan actualmente `loadConfig()`, por lo que exigirles variables exclusivas del servidor rompería esos procesos.
- No existe `docs/operations/`; la documentación operativa visible está en `README.md` y los ADR.
- El árbol consultado estaba en `main`, con `.claude/` sin seguimiento. No forma parte de este plan.

## Decisiones y bloqueos

### Decisiones ya aceptadas

1. **Identidad:** Better Auth con plugin anónimo; un navegador sin cuenta representa un jugador distinto. Se crea al iniciar el flujo de crear o aceptar un reto, no al abrir el solitario. ADR-0007.
2. **Apodos:** campo `nickname` propio, independiente de `name`; invitados pueden repetir apodo entre sí, pero no utilizar uno reservado por un usuario registrado. Normalización NFC y reglas de ADR-0009.
3. **Sesión:** seis meses con renovación deslizante por uso. Una sesión anónima vencida no es recuperable. ADR-0019.
4. **Cookies y CSRF:** `HttpOnly`, `Secure`, `SameSite=Lax`, prefijo `__Secure-` y sin `Domain`; credenciales solo para el origen web configurado. Las escrituras requieren `Origin` válido. ADR-0010.
5. **Contratos:** zod compartido en `packages/game`, validación en el servidor y versión HTTP conforme a ADR-0014 y ADR-0018.
6. **Persistencia:** migraciones aditivas; FK con `ON DELETE SET NULL` y unicidad parcial de apodos registrados. ADR-0006, ADR-0009 y ADR-0012.
7. **Despliegue:** staging y producción aislados, validación en staging y publicación mediante el proceso de release autorizado. ADR-0016 y proceso del proyecto.

### Bloqueos que deben resolverse antes de habilitar identidad pública

1. **Retención y borrado.** ADR-0017 exige borrar invitados tras seis meses sin actividad y permite solicitar el borrado desde la app; la arquitectura coloca datos y operación en fase 8. El cron actual no implementa el borrado de invitados. Además, el plan de 3b documenta que reaplicar borrados después de restaurar exige un registro independiente de la base restaurada. Antes de admitir datos reales, el dueño debe decidir cómo reconciliar la secuencia de fases con estas obligaciones. Si la respuesta cambia una decisión aceptada, se necesita un ADR nuevo. No presentar el cron actual como suficiente.
2. **Entrada pública a la identidad.** Los retos llegan en fase 5 y el plan no debe añadir una opción pública engañosa. Confirmar cómo se probará la interfaz de fase 4 en staging: integración temporal controlada o posponer su exposición hasta conectar los retos. Cualquier mecanismo de prueba debe estar ausente o desactivado en producción y no crear una ruta de evasión.
3. **Better Auth y creación atómica.** Antes de cerrar el contrato de creación, demostrar con la versión fijada que el plugin admite asignar y validar `nickname` en la misma operación que crea usuario y sesión. Una creación seguida de `PATCH` puede dejar usuarios huérfanos o sesiones sin apodo ante fallos o concurrencia. Si la biblioteca no ofrece un punto seguro, definir un adaptador o endpoint propio que mantenga Better Auth como autoridad; si no puede garantizarse la atomicidad, detener el corte y consultar.
4. **Inactividad y renovación.** ADR-0017 define actividad como la última sesión o última partida; ADR-0019 exige renovación por uso. Hay que demostrar que el dato usado por el cron refleja la actividad real, incluso si Better Auth limita la frecuencia de actualización de sesión. Precisar con el dueño cualquier ambigüedad de «seis meses» y de la cadencia de renovación sin acortar el plazo acordado.
5. **Concurrencia entre invitados y registrados.** El índice parcial protege la unicidad entre registrados, pero por sí solo no evita que un invitado elija simultáneamente un apodo que se está registrando. La implementación de fase 4 debe definir una operación de escritura que pueda coordinarse con la futura fase 7 y probar la carrera; antes de activar cuentas, la fase 7 deberá usar el mismo mecanismo. Si la regla de ADR-0009 no puede cumplirse con el mecanismo elegido, consultar y actualizar la decisión antes de liberar cuentas.

## Contratos compartidos

Los nombres de archivos y tipos siguientes son propuestas de implementación. Los comportamientos marcados como pendientes deben fijarse antes de que los PR dependientes se fusionen.

### Validación y tipos

En `packages/game/src/protocol.ts`, o en un módulo del paquete reexportado desde él:

- `PROTOCOL_VERSION = 1`.
- Esquema zod reutilizable de apodo, con tipo inferido. Primero quitar espacios de los extremos y normalizar a NFC; después comprobar **3–20 code points**, sin espacios internos y solo letras latinas del alfabeto permitido por ADR-0009, dígitos, `_` y `-`.
- Rechazar palabras reservadas sin distinguir mayúsculas. La lista exacta debe acordarse antes de implementarla; `admin`, `invitado` y `guest` son ejemplos del ADR, no una lista completa.
- Reutilizar la misma normalización y comparación en consulta, creación y edición. Probar explícitamente acentos, `ñ`, `ü`, formas descompuestas y comparación insensible a mayúsculas con la configuración real de Postgres. Si `lower()` con la configuración desplegada no coincide con la semántica acordada, detenerse para resolverlo; no confiar solo en pruebas de JavaScript.
- Tipos de respuesta y errores estables, inferidos de esquemas cuando corresponda. No exportar tokens ni datos internos de Better Auth a los componentes.

Las sugerencias se generan en el navegador con animal, adjetivo y número de dos dígitos, en el orden propio de cada idioma. Las listas viven junto a las traducciones y sus combinaciones deben cumplir la validación. Una sugerencia reservada o que choque con un registrado se reemplaza; debe existir una salida ante fallos de red o agotamiento de intentos para no crear un ciclo infinito.

### HTTP

Las rutas de aplicación usan JSON, límite de cuerpo de 16 KB, `credentials: 'include'` y, salvo las excepciones del ADR, `X-Protocol-Version: 1`.

| Método y ruta | Contrato propuesto |
|---|---|
| `POST /api/auth/*` | Better Auth y plugin anónimo, bajo el prefijo aceptado. La ruta y el cuerpo exactos de creación se fijan tras la prueba de atomicidad. Recibe un apodo validado y solo confirma éxito cuando usuario, apodo y sesión están persistidos. No debe permitir crear una segunda identidad desde una sesión válida por una petición repetida o concurrente sin comportamiento definido. |
| `GET /api/auth/*` | Recuperar la sesión mediante la operación soportada por la versión fijada de Better Auth. La interfaz recibe solo los datos necesarios: identidad estable, `nickname` e indicador de invitado. Una sesión ausente o vencida produce estado sin identidad. |
| `GET /api/nicknames/:nickname/availability` | Consulta orientativa para el apodo normalizado: disponible o no para un invitado. Valida parámetro, palabras reservadas y colisión con registrados. No sustituye la comprobación en la escritura. |
| `PATCH /api/me` | Requiere sesión válida; recibe `{ nickname }`, valida y cambia el apodo del invitado. Responde con la identidad pública actualizada. La lógica futura de registrados deberá añadir su regla de 30 días. |
| `GET /health` | Conserva su contrato actual y no requiere versión ni sesión. |

Errores de aplicación propuestos:

- `400 { error: 'invalid-request', details }` para entrada inválida, sin reflejar datos sensibles.
- `401 { error: 'unauthorized' }` cuando una operación protegida no tiene sesión válida.
- `409 { error: 'nickname-taken' }` cuando el apodo choca con uno registrado. La disponibilidad previa no garantiza el éxito.
- `426 { error: 'version-unsupported', client: 'old' | 'new' }` para versión incompatible o ausente, salvo excepciones. Debe acordarse cómo clasificar la ausencia antes de fijar las pruebas; no tratarla como autorizada.
- Errores de red o servidor separados de los de validación, sin mostrar mensajes internos.

**Pendiente de fijar tras probar Better Auth:** forma exacta de los cuerpos y respuestas de `/api/auth/*`, nombre de cookie y mapeo de errores de la biblioteca. Los clientes no deben asumir respuestas inventadas en este plan. Las rutas de Better Auth están exentas de versión; todas las demás rutas `/api/*` de aplicación la requieren. `OPTIONS` y `/health` están exentos. En versión 1 no existe una versión anterior real que prometer; al introducir la primera versión incompatible habrá que conservar y probar sus esquemas y adaptadores N-1.

La web distinguirá `unauthorized` de `version-unsupported`: cliente viejo ofrece recargar; cliente más nuevo reintenta cada 15 segundos durante cinco minutos y después ofrece reintento manual, según ADR-0014. Estos estados no deben bloquear el juego solitario.

### Orígenes y cookies

| Entorno | Web | API |
|---|---|---|
| Staging | `https://staging.memo-clash.eyasser-batas.dev` | `https://api.staging.memo-clash.eyasser-batas.dev` |
| Producción | `https://memo-clash.eyasser-batas.dev` | `https://api.memo-clash.eyasser-batas.dev` |

- CORS permite exactamente `WEB_ORIGIN`, credenciales y las cabeceras necesarias, incluida `X-Protocol-Version`. No usar `*` con credenciales.
- Toda escritura, incluidas las rutas de auth, rechaza `Origin` ausente o distinto del configurado. Verificar que Better Auth aplica esa regla también a los endpoints realmente expuestos; añadir protección en el adaptador cuando haga falta.
- La cookie de producción y staging es host-only, con los atributos de ADR-0010. No guardar el token en `localStorage`, `sessionStorage` ni estado serializado de la aplicación.
- Los previews `*.vercel.app` no son el entorno de aceptación de sesiones; deben mantener funcional el solitario sin enviar credenciales a producción.
- Para desarrollo local se necesita un esquema explícito y documentado compatible con navegadores y las restricciones de cookies. Si se usa una excepción local a `Secure` o al prefijo, debe limitarse inequívocamente a desarrollo y probar que es imposible activarla en Railway. Confirmar con el dueño si prefiere HTTPS local; no relajar producción o staging.

### Base de datos

Migración aditiva generada y revisada para:

- Tablas de Better Auth `user`, `session`, `account` y `verification`, según el esquema real de la versión fijada y su adaptador Drizzle.
- Campo propio `user.nickname` y marca de anonimato soportada por el plugin. La nulabilidad y los campos obligatorios de Better Auth se deciden con la prueba de creación atómica; ningún invitado utilizable puede quedar sin apodo válido.
- Índice único parcial de `lower(NFC(nickname))` para usuarios no anónimos. Comprobar la expresión SQL, collation y predicado reales; los invitados pueden compartir apodo.
- FK de `matches.created_by` y `match_players.user_id` a `user`, ambas `ON DELETE SET NULL`. Verificar antes de migrar que no existan referencias huérfanas: no borrar ni modificar datos existentes para que la migración pase.
- Conservar `match_players.nickname` como fotografía histórica y `deleted_kind` para la futura anonimización. Poner la FK a `NULL` por sí sola **no** completa el borrado de ADR-0017.
- Mantener `deletion_log` y el diseño de rechazo de escrituras de identidades borradas para el trabajo de borrado; la solución de registro independiente para restauraciones sigue bloqueada hasta decisión del dueño.

### Configuración y logs

- Servidor: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `WEB_ORIGIN`, además de las variables existentes. Validar al arranque URL, origen y secreto; no imprimir valores.
- Migración y limpieza: validar únicamente las variables que esos procesos necesitan. Separar la configuración compartida de la específica del servidor.
- Web: `VITE_API_URL` por entorno y validación de configuración que permita seguir jugando en solitario si la API no está configurada.
- Mantener el serializador y saneamiento de `apps/server/src/logging.ts`. Comprobar el adaptador y logger de Better Auth con peticiones reales: ni cookies, tokens, cabeceras de autorización, correos, consultas ni cuerpos sensibles aparecen en logs o errores.
- Cuota de creación de invitados de **20 por hora por IP**: ADR-0018 la sitúa en fase 5. Si se habilita creación pública en fase 4, consultar si debe adelantarse; no asumir que CORS es un límite de abuso.

## Cortes de código

Cada corte busca mantenerse por debajo de unas 800 líneas de cambios revisables. Si una migración generada hace superar ese tamaño, separar los cambios por responsabilidad sin dividir una operación que deba ser atómica. Cada PR sigue TDD: primero una prueba que falla, después la implementación y finalmente limpieza. Cada uno debe poder fusionarse con CI en verde y sin exponer una función incompleta.

### PR 1 — Contratos de apodo y versión

- **Objetivo:** fuente compartida de validación y tipos, con la primera versión del protocolo.
- **Archivos:** `packages/game/package.json`, `packages/game/src/protocol.ts`, `packages/game/src/index.ts`, pruebas del paquete y lockfile.
- **Pruebas, TDD:** NFC antes de contar; extremos 2/3/20/21; espacios exteriores e interiores; letras permitidas y alfabetos visualmente parecidos; números y símbolos; palabras reservadas; tipos y valores de error. Probar que el paquete sigue siendo puro y compila sin DOM.
- **Dependencias:** lista de reservados acordada. Puede desarrollarse en paralelo con PR 2.
- **Riesgos:** diferencias entre minúsculas de JavaScript y Postgres; el contrato no debe afirmar unicidad antes de probarla en la base.

### PR 2 — Esquema de Better Auth y configuración por proceso

- **Objetivo:** fijar la versión de Better Auth y preparar sus tablas, campo de apodo, índice parcial y FK; separar configuración del servidor de la de migración y limpieza.
- **Archivos:** `apps/server/package.json`, `apps/server/src/db/schema.ts`, migración y metadatos en `apps/server/drizzle/`, `apps/server/src/config.ts`, `src/migrate.ts`, `src/cleanup.ts`, `.env.example`, Compose y pruebas; lockfile.
- **Pruebas, TDD:** migrar desde la migración inicial sobre Postgres desechable con datos válidos y comprobar que se preservan; FK válidas e inválidas, `SET NULL`, índice parcial, invitados duplicados y registrados con variantes de mayúsculas y NFC; fallo seguro ante referencias huérfanas. Migración y cron deben arrancar sin secretos de auth; el servidor debe fallar cerrado si falta su configuración. Comprobar también imagen Docker y empaquetado de dependencias.
- **Dependencias:** comprobación de compatibilidad de Better Auth, Drizzle y Node; decisión sobre collation y normalización. Puede desarrollarse en paralelo con PR 1, coordinando el lockfile.
- **Riesgos:** migración no aditiva, falta de paridad entre esquema generado y plugin, o colisión de nombres de columnas. No eliminar datos para introducir las FK.

### PR 3 — Transporte seguro y versión HTTP

- **Objetivo:** aplicar CORS, control de origen para escrituras y control de protocolo a la API, sin alterar `/health`.
- **Archivos:** `apps/server/src/app.ts`, configuración, módulo de seguridad HTTP y sus pruebas; dependencias del servidor si hacen falta.
- **Pruebas, TDD:** origen permitido y rechazado, `Origin` ausente en escrituras, preflight sin versión, credenciales y cabeceras CORS; rutas auth y `/health` exentas de versión; versión 1 aceptada y versiones incompatibles rechazadas con `426`; no filtrar URL ni query en logs. Probar los hooks con rutas reales de auth cuando exista PR 4.
- **Dependencias:** PR 1 para `PROTOCOL_VERSION`; puede desarrollarse en paralelo con PR 2 y con la preparación del PR 4 sobre el contrato acordado.
- **Riesgos:** orden de hooks y preflight; aplicar CORS como si fuera protección CSRF; rechazar accidentalmente healthchecks.

### PR 4 — Sesión anónima y apodos en el servidor

- **Objetivo:** integrar Better Auth y su adaptador Fastify, creación atómica, recuperación y renovación de sesión, disponibilidad y edición de apodo.
- **Archivos:** nuevos módulos de auth y apodos bajo `apps/server/src/`, `app.ts`, `index.ts`, esquema y pruebas de integración; `protocol.ts` si se completa algún contrato acordado.
- **Pruebas, TDD:** creación con apodo válido y recuperación tras reinicio usando Postgres; ausencia, expiración y renovación deslizante con reloj controlado; cookie real y atributos; repetición y concurrencia de creación; fallo intermedio sin sesión válida ni usuario utilizable incompleto; duplicados entre invitados; colisión con registrado, incluidas variantes NFC y mayúsculas; edición autenticada y rechazo sin sesión. Probar la coordinación de escrituras concurrentes y dejar una prueba reutilizable para la futura creación de registrados. Verificar origen y logs con el handler real de Better Auth.
- **Dependencias:** PR 1–3 y resolución de atomicidad, duración y política de colisiones.
- **Riesgos:** endpoints por defecto que omitan las validaciones, expiración o renovación distintas de las esperadas, y cabeceras `Set-Cookie` perdidas al adaptar la respuesta al runtime de Fastify. No exponer rutas de cuenta o eliminación no previstas sin revisar su efecto. **El PR 4 debe demostrar que better-auth funciona desde la imagen empaquetada** (sin `node_modules`): el PR 2 solo lo importa desde pruebas, y el bundle lo incluye cuando `index.ts` lo importa.
- **Orden de bloqueos (fases 7 y 8):** `PATCH /api/me` y la creación repetida toman primero el bloqueo asesor del apodo, luego la fila de `session` (`FOR UPDATE`) y por último la de `user`. Todo borrado futuro de usuarios debe tomarlos en ese mismo orden para no provocar interbloqueos con el `ON DELETE CASCADE` de las sesiones.

### PR 5 — Cliente de identidad y formulario accesible

- **Objetivo:** crear un cliente y un componente reutilizables que consulten la sesión, pidan o editen apodo, ofrezcan sugerencias y presenten errores en español e inglés. La conexión a retos se deja preparada para fase 5.
- **Archivos:** nuevos módulos en `apps/web/src/` para cliente y flujo de identidad; `translations.ts`, estilos y pruebas; configuración de `VITE_API_URL` y documentación. Tocar `App.tsx` solo para el punto de prueba aprobado.
- **Pruebas, TDD:** sin sesión se pide apodo al iniciar el flujo; con sesión se reutiliza; sugerencia inicial y regeneración en ambos idiomas; todas las combinaciones cumplen el esquema; colisión y fallo de red son recuperables; doble envío no crea identidades duplicadas; edición refleja el valor confirmado; expiración vuelve al estado sin identidad. Cubrir teclado, etiqueta, mensajes anunciables y foco visible. Probar que solitario funciona sin API y que el navegador nunca guarda el token en almacenamiento local.
- **Dependencias:** PR 1 para validación; puede desarrollarse en paralelo con PR 2–4 mediante un cliente simulado conforme al contrato. La integración final y el merge requieren PR 4 y resolución del punto de prueba.
- **Riesgos:** discrepancias con el contrato real de Better Auth, bucle al regenerar sugerencias y una llamada automática que cree identidad solo por visitar la web.

### PR 6 — Retención y operación, condicionado a la decisión del dueño

- **Objetivo:** implementar la parte de retención que el dueño determine necesaria para habilitar invitados reales, de forma coherente con ADR-0017 y el plan de recuperación; documentar las operaciones efectivamente aplicables.
- **Archivos:** `apps/server/src/cleanup/`, pruebas de integración, posible servicio de borrado, documentación operativa nueva y, si cambia una decisión, un ADR nuevo aprobado.
- **Pruebas, TDD:** umbral de seis meses y actividad reciente; expiración de sesiones y tokens; ejecución repetida y fallo parcial; carrera entre actividad y limpieza; borrado y anonimización completos de partidas versus, borrado de solitario, cancelación de retos, sesiones y `deletion_log`, según los objetos que existan; imposibilidad de escribir con una identidad borrada. Si se adelanta la solución de restauración, ensayo de reaplicación desde el registro independiente.
- **Dependencias:** PR 2 y decisión sobre el bloqueo de retención. Puede diseñarse en paralelo con PR 3–5, pero no debe declarar cumplida una parte que siga en fase 8.
- **Riesgos:** borrar un invitado activo, dejar apodos históricos identificables, restaurar datos borrados o anunciar éxito del cron tras un fallo.

**Orden sugerido:** PR 1 y PR 2 en paralelo; PR 3 después de PR 1; PR 5 puede avanzar en paralelo con mocks; PR 4 integra PR 1–3; PR 6 depende de la decisión de retención y del esquema. Rebasar cada corte dependiente sobre `origin/main` actualizado y repetir las comprobaciones afectadas.

## Operaciones ordenadas — no son PRs

El proceso del proyecto pide confirmar con el usuario cada acción del orquestador sobre Railway, Vercel, GitHub u otros servicios. El usuario puede realizar directamente las operaciones de sus cuentas. Los secretos se introducen en las plataformas, nunca en el repositorio ni en logs.

| Orden | Responsable | Operación |
|---|---|---|
| 1 | Dueño y orquestador | Resolver los bloqueos de retención, acceso de prueba, atomicidad, seis meses, lista de reservados y eventual exposición pública. Aprobar cualquier ADR nuevo que haga falta. |
| 2 | Usuario; orquestador con confirmación | Comprobar estado efectivo de los cuatro dominios, DNS, TLS y asignación de ramas. No suponer que la declaración de infraestructura demuestra que están aplicados. |
| 3 | Usuario | Crear un `BETTER_AUTH_SECRET` aleatorio y distinto para cada entorno en Railway `server`; verificar que `preserve()` conserva cada valor. No rotar un secreto existente sin evaluar el efecto sobre sesiones. |
| 4 | Usuario; orquestador con confirmación | Verificar `BETTER_AUTH_URL`, `WEB_ORIGIN` y Postgres aislados por entorno. Revisar cualquier cambio de `.railway/railway.ts` con `railway config plan`; aplicar solo con aprobación explícita del dueño del **plan exacto**. |
| 5 | Usuario | Configurar `VITE_API_URL` en Vercel para que staging use solo su API y producción solo la suya. Comprobar que la configuración del entorno Preview de Vercel y la asignación por rama no hagan que previews arbitrarios utilicen credenciales de producción. Generar nuevos builds cuando cambien variables de Vite. |
| 6 | Equipo | Fusionar los PR según dependencias y CI. Confirmar que el pre-deploy ejecuta la migración antes de activar el servidor y que el cron sigue ejecutándose con su propia configuración. |
| 7 | Dueño y equipo | Ejecutar la tabla manual en staging con el contenido que se pretende publicar. Resolver cualquier bloqueo de retención y límites aplicable antes de crear identidades reales. |
| 8 | Usuario autoriza; orquestador ejecuta según proceso | Publicar mediante un tag `vX.Y.Z` del commit aprobado y el workflow existente. No mover `production` manualmente. Comprobar salud, versión y aislamiento; repetir las verificaciones aplicables en producción. |
| 9 | Equipo | Registrar la configuración no secreta y el procedimiento comprobado en la documentación operativa. Confirmar qué verificaciones de fase 5 permanecen pendientes. |

Los previews de Vercel sirven para revisar solitario y partes visuales; la aceptación real de cookies se hace en los dominios propios o en el entorno local acordado.

## Verificación manual de aceptación

| Qué comprobar | Cómo | Resultado esperado |
|---|---|---|
| Solitario sin identidad | Abrir la web en navegador limpio y con API inaccesible; jugar | El juego funciona y no se crea un invitado. |
| Primer acceso | En staging, iniciar el flujo aprobado de identidad | Se propone un apodo editable; solo al confirmar se crea la sesión. |
| Idiomas y accesibilidad | Repetir en es/en, solo con teclado y con lector de pantalla | Textos traducidos, controles etiquetados, foco visible y errores comprensibles. |
| Sugerencias | Generar varias en ambos idiomas | Formato válido; se puede editar y resolver una colisión o fallo de consulta. |
| Persistencia | Crear invitado, recargar, cerrar y abrir el navegador | Se recuperan el mismo identificador y apodo mientras la sesión sea válida. |
| Aislamiento de navegadores | Repetir en otro perfil limpio | Se crea otra identidad; puede usar el mismo apodo que el primer invitado. |
| Edición | Cambiar el apodo y recargar | Persiste el apodo confirmado; un apodo reservado o de registrado se rechaza con mensaje útil. |
| Cookies | Inspeccionar almacenamiento y tráfico HTTPS de staging | Cookie host-only del API con `__Secure-`, `HttpOnly`, `Secure` y `SameSite=Lax`; no hay token en almacenamiento web. |
| CORS y CSRF | Probar preflight, escritura desde el origen permitido y desde otro origen, y escritura sin `Origin` | Solo el origen permitido recibe CORS con credenciales; escrituras no autorizadas se rechazan. |
| Aislamiento de entornos | Crear identidades de prueba en staging y producción tras autorización | Cada una queda en su propia base y cookie del host correspondiente; staging no apunta a producción. |
| Protocolo | Enviar versión correcta, ausente, vieja y futura a una ruta de aplicación; probar `/health`, auth y `OPTIONS` | Versión correcta aceptada; incompatibles reciben `426`; excepciones funcionan. La web muestra el estado correspondiente. |
| Expiración y renovación | Ensayo controlado con reloj o datos de una base desechable | El uso renueva conforme al contrato; sesión vencida deja de autenticar y no se recupera la identidad anónima. |
| Limpieza | Ensayar en base desechable con invitados activos e inactivos y los datos que soporte el alcance aprobado | Solo se borran los que corresponden; se cumplen anonimización y registro aprobados. No usar datos reales para adelantar el reloj. |
| Logs | Revisar registros de peticiones y errores de auth de prueba | No aparecen cookies, tokens, correos, autorización, queries ni secretos. |
| Preview | Abrir un preview `*.vercel.app` | Solitario funcional; no se trata como prueba de sesión ni se envían credenciales al entorno equivocado. |
| Deploy y rollback | Verificar `/health`, SHA y logs de migración; ensayar rollback según proceso autorizado | Aplicación sana, migración aditiva conservada y versión antigua compatible con el esquema expandido. |

La partida completa entre dos navegadores de ADR-0016 sigue siendo requisito antes de publicar el **multijugador** en fase 5; esta fase todavía no tiene sala con la que ejecutarla.

## Definición de terminado

- Contratos acordados y PR aplicables fusionados tras las revisiones del proceso, con CI verde.
- `pnpm verify` y `pnpm test:integration` pasan; las pruebas de integración usan Postgres desechable. Se verifica también la imagen Docker y la migración desde el esquema anterior.
- Invitado creado y recuperado con apodo válido, escritura protegida, cookie y renovación verificadas; ningún flujo de solitario crea identidad.
- CORS, validación de `Origin`, versión HTTP, errores traducidos y saneamiento de logs comprobados con los handlers reales.
- Staging y producción tienen configuración aislada y secretos propios; dominios y TLS verificados. El flujo se ensaya en staging antes de cualquier publicación autorizada.
- La decisión del dueño sobre retención y borrado está resuelta y su alcance implementado antes de habilitar identidades reales. Si la decisión exige trabajo de fase 8, la función permanece sin exposición pública hasta cumplirlo.
- El formulario está listo para conectarse a retos en fase 5; no se afirma que el multijugador, las cuentas o el historial estén terminados.

## Preguntas y supuestos para el dueño

1. **Retención y publicación:** ¿debe adelantarse a fase 4 el borrado completo de invitados y la solución de reaplicación de borrados tras restaurar, o debe mantenerse la identidad sin exposición a usuarios reales hasta fase 8? La secuencia de fases no elimina los requisitos aceptados de ADR-0017.
2. **Prueba de interfaz:** ¿prefieres un acceso temporal controlado únicamente en staging para recorrer el formulario, o que la integración visible espere a los retos de fase 5?
3. **Palabras reservadas:** ¿cuál es la lista inicial completa además de `admin`, `invitado` y `guest`? ¿Debe tratarse como configurable o versionada con el código?
4. **Seis meses:** ¿se interpreta como seis meses de calendario o una duración fija en segundos compatible con Better Auth? ¿Cuál es la cadencia máxima aceptable para actualizar la actividad sin reducir la ventana prometida?
5. **Desarrollo local:** ¿se prefiere configurar HTTPS local o permitir una excepción de cookies limitada estrictamente al entorno de desarrollo?
6. **Exposición y cuotas:** si se decide habilitar la creación de invitados antes de fase 5, ¿se adelanta también el límite de 20 creaciones por hora por IP de ADR-0018?
7. **Disponibilidad durante fallos:** si la consulta orientativa de apodo falla, ¿se permite intentar la escritura y mostrar su resultado, o se exige conexión y consulta satisfactoria antes de confirmar?
8. **Estado operativo:** confirmar que la fase 3b está activa y que los cuatro dominios y la asignación de `VITE_API_URL` pueden verificarse en las plataformas. El repositorio describe la configuración deseada; por sí solo no demuestra el estado desplegado.
## Ajustes de la ronda 1 de revisión (prevalecen)

Decisiones del usuario (2026-12-15) y del orquestador. Donde contradigan el plan anterior, mandan estas.

1. **Retención (pregunta 1, decisión del usuario).** La fase 4 no expone la identidad al público, así que **el PR 6 sale de la fase 4**. El borrado de invitados con 6 meses de inactividad (ADR-0017) se implementa en el cron `cleanup` **antes de publicar el multijugador** (al cierre de la fase 5). La reaplicación de borrados tras una restauración queda en la fase 8 junto con los respaldos: antes de la fase 8 no hay respaldos, así que no hay nada que restaurar. Esto no cambia ninguna decisión aceptada, solo fija el orden; no requiere ADR nuevo.
2. **Prueba de interfaz (pregunta 2, decisión del usuario): esperar a la fase 5.** El PR 5 entrega el cliente de identidad y el formulario como módulos con pruebas automatizadas, **sin punto de entrada en `App.tsx`** ni acceso temporal en staging. La prueba manual en los dominios reales se hace en la fase 5, al conectar los retos. Las filas de la verificación manual que dependen de la interfaz («Primer acceso», «Persistencia», «Edición», «Cookies» desde el navegador) pasan a la fase 5; en la fase 4 se cubren con pruebas de integración contra el servidor real (cookies con `Set-Cookie` inspeccionado, CORS, `Origin`, versión).
3. **Palabras reservadas (pregunta 3, decisión del usuario).** Lista inicial versionada en `packages/game`, comparada sin distinguir mayúsculas y tras NFC: `admin`, `administrador`, `administrator`, `moderador`, `moderator`, `mod`, `staff`, `soporte`, `support`, `sistema`, `system`, `root`, `guest`, `invitado`, `anonimo`, `anónimo`, `anonymous`, `memoclash`, `memo-clash`, `memo_clash`, `null`, `undefined`, `oficial`, `official`.
4. **Desarrollo local (pregunta 5, decisión del usuario): excepción solo en desarrollo.** Si `NODE_ENV=development` **y** no existe `RAILWAY_ENVIRONMENT_NAME`, la cookie omite `Secure` y el prefijo `__Secure-`. Una prueba demuestra que con `RAILWAY_ENVIRONMENT_NAME` definido la excepción no se activa nunca, sea cual sea `NODE_ENV`. Staging y producción no se relajan.
5. **Seis meses (pregunta 4, orquestador).** Duración fija de **184 días** (`expiresIn` en segundos), el máximo de seis meses de calendario, para no acortar nunca el plazo acordado. Renovación deslizante con `updateAge` de **1 día**. Para el cron, la actividad de un invitado es la más reciente entre la última actualización de su sesión y su última partida; el umbral de borrado es el mismo de 184 días.
6. **Cuota de creación (pregunta 6, orquestador).** Sin exposición pública en la fase 4, el límite de 20 invitados por hora por IP (ADR-0018) se queda en la fase 5, como dice el ADR.
7. **Disponibilidad con fallos (pregunta 7, orquestador).** Si la consulta orientativa falla, el formulario permite intentar la escritura y muestra su resultado: la escritura es la comprobación autoritativa.
8. **Estado de la 3b (pregunta 8, orquestador).** Verificado en las plataformas el 2026-12-15: dominios de producción (web y API) y de staging (API; la web de staging queda asignada a `main` y sirve tras su siguiente despliegue). Documentado en `docs/operations/manual.md` (PR #27). `VITE_API_URL` aún no existe; se define antes de la fase 5, cuando la web empiece a llamar a la API.
9. **Comparación de apodos sin depender de la collation.** En vez de un índice sobre `lower(nickname)` (cuyo resultado con letras acentuadas depende de la configuración regional de Postgres), se guarda una columna **`nickname_key`**: NFC y minúsculas calculadas con la función compartida de `packages/game`, la misma que usan la consulta, la creación y la edición. El índice único parcial es sobre `nickname_key` para usuarios no anónimos. Una prueba de integración confirma que `Á`/`á`, `Ñ`/`ñ` y las formas descompuestas producen la misma clave.
10. **Concurrencia entre invitados y registrados (bloqueo 5).** Toda escritura de apodo (creación de invitado, edición y, en la fase 7, registro) toma `pg_advisory_xact_lock` sobre un hash de `nickname_key` dentro de su transacción, y comprueba la colisión con registrados bajo ese bloqueo. La fase 7 debe reutilizar el mismo helper. El PR 4 deja la prueba de carrera reutilizable.
11. **Creación atómica (bloqueo 3).** El PR 4 empieza con una prueba de concepto contra la versión fijada de Better Auth. Si el plugin anónimo no permite fijar `nickname` en la misma transacción que crea usuario y sesión, se usa un endpoint propio que crea usuario, apodo y sesión en una transacción con el adaptador de Better Auth. Si tampoco se puede garantizar, el ingeniero se detiene y el orquestador consulta al usuario.
12. **Cortes y paralelismo.** Quedan los PR 1 a 5. El PR 1 y el PR 2 empiezan en paralelo. El PR 5 puede empezar en paralelo con un cliente simulado, una vez fusionado el PR 1. Los PR 3 y 4 siguen el orden del plan. Como máximo trabajan 3 ingenieros a la vez, para no saturar la RAM.
13. **Operaciones de la fase 4.** El usuario crea `BETTER_AUTH_SECRET`, uno distinto en cada entorno, **antes de fusionar el PR 2**: desde ese PR el servidor lo exige y no arranca sin él (la migración corre en pre-deploy y puede aplicarse aunque el despliegue falle). `VITE_API_URL` pasa a la fase 5.
