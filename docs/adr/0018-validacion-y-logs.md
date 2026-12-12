# ADR-0018: Validación de entradas y logs del servidor

- Estado: Aceptado. **La decisión de gasto en Railway fue reemplazada por ADR-0020** (2026-12-12); el resto sigue vigente.
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R23, R24, R25, R31); 2026-12-10 (embudo por SQL, aviso de tareas programadas, límite de gasto y retención de logs)
- Relacionados: ADR-0004, ADR-0005, ADR-0006, ADR-0009, ADR-0011, ADR-0014, ADR-0017

## Contexto

**Validación.** Todo lo que llega al servidor desde un cliente (cuerpos y parámetros HTTP, eventos de Socket.IO) puede venir mal formado o manipulado a propósito: un `cardIndex` de texto, un apodo de 10 000 caracteres o un código de invitación inventado. TypeScript no protege en tiempo de ejecución, porque los tipos desaparecen al compilar. Hay que comprobar cada entrada en el borde, antes de que toque la lógica o la base de datos.

**Logs.** Son el registro de lo que hace el servidor: peticiones, partidas y errores. Sin ellos no hay forma de diagnosticar una partida rota en producción. Con datos sensibles, en cambio, filtrarían correos o sesiones.

## Opciones consideradas

**Validación**

1. **Esquemas zod compartidos en `packages/game` (elegida).** Una sola fuente para la validación y los tipos (`z.infer`), reutilizable por la web.
   - En contra: agrega una dependencia al paquete de reglas.
2. **JSON Schema/TypeBox de Fastify.** Es nativo de Fastify, pero no cubre los eventos de Socket.IO de forma natural y duplica los tipos del protocolo.
3. **Validación manual.** Sin dependencias, pero propensa a olvidos e inconsistente.

**Logs**

1. **pino, el logger integrado de Fastify, con JSON a stdout (elegida).** Railway lo recoge sin configuración.
2. **Un servicio externo de logs.** Requiere otra cuenta y otro costo.

## Decisión

**Validación**

- **Esquemas en `packages/game/src/protocol.ts`:** cuerpos y parámetros de la API, y los *payloads* de cada evento de `ClientToServerEvents`. Los tipos actuales del protocolo se derivan con `z.infer`.
- **zod en `packages/game`:** se agrega como dependencia de `packages/game` (hoy v4). Es puro y no usa APIs del navegador, así que respeta el `tsconfig` sin DOM.
- **REST:** validación con un *type provider* de zod para Fastify. El candidato es `fastify-type-provider-zod` (v7, para Fastify 5 y zod ≥ 4.1.5). **A confirmar:** declara `@fastify/swagger` y `openapi-types` como *peer dependencies*; hay que verificar si son opcionales.
  - Una entrada inválida responde `400` con un código estable: `{ error: 'invalid-request', details }`.
- **Socket.IO:** cada handler valida el *payload* antes de ejecutarse. Un evento inválido se ignora (no cambia el estado) y se registra con nivel `warn`.
- **Límites:**

| Entrada | Límite |
|---|---|
| Apodo | Reglas de ADR-0009: NFC, 3 a 20 *code points*, solo letras latinas (incluidas á, é, í, ó, ú, ü y ñ), números, `_` y `-`; sin espacios |
| Código de invitación | Exactamente 10 caracteres base62 |
| `cardIndex` | Entero entre 0 y el tamaño del mazo menos uno (además del chequeo del reducer) |
| `difficulty` | `easy`, `medium` o `hard` |
| Cuerpo HTTP | Máximo 16 KB (`bodyLimit` de Fastify) |
| Mensaje de Socket.IO | Máximo 16 KB (`maxHttpBufferSize`) |
| Lote de partidas en solitario | Máximo 50 por petición |

**Cuotas y límites de frecuencia** (activos desde la fase 5, cuando las salas se abren al público; valores iniciales, ajustables con el uso real):

| Qué | Límite |
|---|---|
| Retos abiertos a la vez | 3 por identidad |
| Partidas activas a la vez | 1 por identidad |
| Crear retos | 10 por hora por identidad |
| Crear sesiones de invitado | 20 por hora por IP |
| Enlaces mágicos | 5 por hora por correo y 5 por hora por IP |
| Entrar a salas (`room:join`) | 30 por minuto por IP |
| Volteos (`card:flip`) | 10 por segundo por conexión |
| Pedir revancha | 5 por minuto por conexión |
| Envíos de partidas en solitario | 10 peticiones por minuto por identidad |

- Al pasarse de un límite, el servidor responde con un error tipado (`quota-exceeded` o `rate-limited`, con el límite que aplicó) y la web lo traduce ("Ya tienes 3 retos abiertos", "Espera un momento").
- Los volteos que exceden el límite se descartan y se registran **agregados** (un evento por conexión y minuto con el conteo), no una línea por volteo.
- Los códigos de invitación se generan con aleatoriedad criptográfica (`crypto.randomInt`), 10 caracteres base62.

**Logs**

- **Formato y destino:** el pino integrado de Fastify escribe JSON a stdout, y Railway lo recoge.
- **Identificador por petición o conexión:** `reqId` de Fastify, y un id propio por conexión de Socket.IO.
- **Eventos de partida:** se registran `created`, `joined`, `started`, `finished`, `forfeit` y `cancelled`, con `matchId` y los ids de usuario. El código de invitación **no** se registra, porque sirve para entrar a la sala: se usa el `matchId`.
- **Rutas sin query:** se registra el patrón de la ruta (por ejemplo, `/api/auth/magic-link/verify`), nunca la URL completa ni la *query string*, porque los tokens del enlace mágico viajan en la query. Esto requiere un serializador de petición propio; `redact` de pino solo oculta campos con nombre y no basta.
- **Lo que nunca se registra:** correos, cookies, tokens, la cabecera `authorization` ni códigos de invitación. Además de las rutas sin query, `redact` cubre `req.headers.cookie`, `req.headers.authorization` y los campos `email`, `token` y `code`, y los mensajes de error se sanean antes de registrarse. Un test con los *callbacks* reales de autenticación verifica que no aparezcan.
- **Ids de usuario:** son datos personales seudónimos; siguen la retención de logs del plan de Railway.
- **Niveles:** `info` en producción y staging, `debug` en local (variable `LOG_LEVEL`).
- **Retención de logs:** en el plan Hobby de Railway solo se pueden consultar los últimos **7 días**. Según el equipo de Railway, los guarda 90 días y no se pueden borrar antes. Los logs sirven para depurar problemas recientes, no para análisis históricos.
- **Fuera de alcance por ahora:** el rastreo de errores (por ejemplo, Sentry).

**Monitoreo mínimo** (sin herramientas de métricas aparte por ahora):

- **Embudo de producto con consultas SQL**, no con logs: reto creado → aceptado → iniciado → terminado, y revanchas, a partir de `matches` (estados, fechas y `rematch_of`). Así no hay límite de 7 días.
- **Eventos operativos en los logs**, para depurar: fallos al guardar resultados, reconexiones, partidas canceladas por deploy y límites excedidos.
- **Aviso si una tarea programada deja de correr**: la limpieza diaria y el respaldo semanal llaman a **Healthchecks.io** (nivel gratuito) al terminar bien. Si la limpieza no avisa en un día, o el respaldo en una semana, llega un correo al usuario. La URL de cada aviso es una variable de entorno de su servicio.
- **Gasto en Railway**: alerta al llegar a **8 USD** en el mes y **límite duro en 10 USD**. Si se alcanza el límite, Railway detiene los servicios hasta el mes siguiente o hasta que el usuario lo suba.
- **Responsable de las alertas:** el usuario.

## Consecuencias

- Positivas: una entrada inválida nunca llega al reducer ni a la base; los tipos y la validación no se desincronizan; los logs permiten seguir una partida sin exponer datos personales.
- Negativas: zod se suma al bundle de la web si esta importa los esquemas; cada evento nuevo requiere su esquema.
- Pendiente: convertir los tipos de `protocol.ts` a esquemas zod; configurar `bodyLimit`, `maxHttpBufferSize`, el serializador de rutas y `redact` en el servidor (PR #16); implementar cuotas y límites en la fase 5; confirmar las *peer dependencies* del *type provider*.
- Residual aceptado (revisión del PR #16, ronda 4): los códigos de error con prefijo `ERR_` o `FST_` se registran sin lista explícita, porque Node y Fastify tienen cientos y ningún código propio usa esos prefijos para datos sensibles.
