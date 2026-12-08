# ADR-0018: Validación de entradas y logs del servidor

- Estado: Propuesto
- Fecha: 2026-12-08
- Relacionados: ADR-0004, ADR-0005, ADR-0006, ADR-0014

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
| Apodo | 3 a 20 caracteres; letras (incluidos acentos y ñ), números, espacio, `_` y `-`; sin espacios al inicio ni al final |
| Código de invitación | Exactamente 10 caracteres base62 |
| `cardIndex` | Entero entre 0 y el tamaño del mazo menos uno (además del chequeo del reducer) |
| `difficulty` | `easy`, `medium` o `hard` |
| Cuerpo HTTP | Máximo 16 KB (`bodyLimit` de Fastify) |
| Mensaje de Socket.IO | Máximo 16 KB (`maxHttpBufferSize`) |

**Logs**

- **Formato y destino:** el pino integrado de Fastify escribe JSON a stdout, y Railway lo recoge.
- **Identificador por petición o conexión:** `reqId` de Fastify, y un id propio por conexión de Socket.IO.
- **Eventos de partida:** se registran `created`, `joined`, `started`, `finished`, `forfeit` y `cancelled`, con `matchId`, `code` y los ids de usuario.
- **Lo que nunca se registra:** correos, cookies, tokens ni la cabecera `authorization`. Se garantiza con `redact` de pino (`req.headers.cookie`, `req.headers.authorization` y los campos `email` y `token`).
- **Niveles:** `info` en producción y staging, `debug` en local (variable `LOG_LEVEL`).
- **Retención de logs:** depende del plan de Railway. Su documentación lo dice pero no da cifras para cada plan; a confirmar con el plan del usuario.
- **Fuera de alcance por ahora:** el rastreo de errores (por ejemplo, Sentry).

## Consecuencias

- Positivas: una entrada inválida nunca llega al reducer ni a la base; los tipos y la validación no se desincronizan; los logs permiten seguir una partida sin exponer datos personales.
- Negativas: zod se suma al bundle de la web si esta importa los esquemas; cada evento nuevo requiere su esquema.
- Pendiente: convertir los tipos de `protocol.ts` a esquemas zod; configurar `bodyLimit`, `maxHttpBufferSize` y `redact` en el servidor (PR #16 y fase de retos y sala); confirmar las *peer dependencies* del *type provider*.
