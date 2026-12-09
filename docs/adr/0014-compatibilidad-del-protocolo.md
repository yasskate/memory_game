# ADR-0014: Compatibilidad de versiones entre web y servidor

- Estado: Aceptado
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R18, R19); 2026-12-09 (reintentos, catálogo al empezar y regla de no quitar cartas)
- Relacionados: ADR-0002, ADR-0005, ADR-0013, ADR-0015, ADR-0016, ADR-0018

## Contexto

La web se despliega en Vercel y el servidor en Railway (ADR-0002), cada uno por su lado. Durante unos minutos tras cada deploy, o durante horas si un jugador deja la pestaña abierta, puede haber una web vieja hablando con un servidor nuevo, o al revés. Si el formato de los eventos de Socket.IO o de la API HTTP cambia de forma incompatible, la partida se rompe sin un error claro.

## Opciones consideradas

1. **Versión del protocolo en el *handshake* (elegida).** Un número entero compartido; el servidor acepta la versión actual y la anterior y rechaza las demás con un error tipado.
   - A favor: detecta el desfase de forma explícita, el jugador ve un mensaje útil y cuesta pocas líneas.
   - En contra: hay que acordarse de subir el número en cada cambio incompatible, y mantener la versión anterior durante una transición.
2. **Solo disciplina de deploy** (cambios siempre compatibles, primero el servidor).
   - A favor: no requiere código.
   - En contra: un error humano pasa desapercibido, y una pestaña abierta durante horas sigue rompiéndose.
3. **Servir la web desde el mismo deploy de Railway** (deploy atómico).
   - A favor: web y servidor siempre coinciden en un deploy nuevo.
   - En contra: se pierde Vercel y sus previews, lo que contradice ADR-0002. Las pestañas abiertas siguen con la versión vieja.
4. **Skew Protection de Vercel.**
   - En contra: según su documentación fija a un mismo deploy los assets, la navegación y los prefetch del frontend en Vercel, no un backend externo. Además solo está en los planes Pro y Enterprise. No resuelve este problema.

## Decisión

- `packages/game/src/protocol.ts` exporta `PROTOCOL_VERSION`, un entero que empieza en `1`.
- La web la envía en el `auth` del *handshake* de Socket.IO (`{ protocolVersion }`) y en la cabecera HTTP `X-Protocol-Version` de cada petición a la API.
- El servidor acepta `PROTOCOL_VERSION` y `PROTOCOL_VERSION - 1` (N-1).
  - **Compatibilidad real, no solo el número:** mientras soporta N-1, el servidor conserva los esquemas de esa versión y un adaptador que traduce sus mensajes de entrada y de salida. Aceptar el número sin entender los mensajes no cuenta como soporte.
  - Socket con otra versión (más vieja que N-1 **o más nueva que N**): rechaza la conexión con el error tipado `version-unsupported`, indicando si el cliente es viejo o nuevo.
  - Petición HTTP con otra versión: responde `426` con `{ error: 'version-unsupported', client: 'old' | 'new' }`.
  - Sin cabecera: se trata como incompatible, salvo `/health`, `/api/auth/*` y las peticiones `OPTIONS` (verificación previa de CORS), que nunca llevan la cabecera.
  - CORS permite la cabecera `X-Protocol-Version` (`Access-Control-Allow-Headers`).
- La web, al recibir `version-unsupported`:
  - si su versión es vieja: "Hay una versión nueva, recarga la página" / "A new version is available, reload the page", con un botón para recargar;
  - si su versión es más nueva que la del servidor (la web salió antes): "Estamos actualizando, intenta en un minuto" / "We're updating, try again in a minute", y reintenta sola **cada 15 s durante máximo 5 minutos**. Si sigue fallando, muestra "No pudimos conectar. Intenta más tarde" con un botón para reintentar.
- **Catálogo de cartas:** en el *handshake*, el cliente declara los `pairId` para los que tiene imagen. Una partida reparte solo de la intersección de las caras declaradas por los dos jugadores, fijada **al empezar la partida**, que es cuando se reparten las cartas. Así, una carta nueva nunca llega a una web que aún no tiene su imagen, sin necesidad de subir `PROTOCOL_VERSION`.
  - **Las cartas solo se agregan, nunca se quitan.** Para retirar una, se oculta del reparto con un cambio incompatible del protocolo.
  - Si las cartas comunes no alcanzan para la dificultad del reto, la partida no empieza y ambos ven "Actualiza la página para jugar este reto".
- Reglas de cambio:
  - Preferir cambios aditivos (*expand/contract*): agregar campos o eventos opcionales sin quitar los viejos, y quitarlos en un cambio posterior.
  - Subir `PROTOCOL_VERSION` solo en cambios incompatibles.
  - Orden de deploy en cambios de protocolo: primero el servidor (que acepta N y N-1), después la web.
- **Tests (CI, ADR-0015):**
  - *Fixtures* grabados de la versión N-1: una partida completa por Socket.IO y las llamadas HTTP, reproducidos contra el servidor actual.
  - Un cliente con `PROTOCOL_VERSION - 2` y otro con `PROTOCOL_VERSION + 1` deben ser rechazados.
  - Un cliente con un catálogo de cartas más viejo recibe solo cartas que conoce.

## Consecuencias

- Positivas: un desfase se ve como un aviso claro y no como una partida rota; los cambios del protocolo tienen un proceso explícito.
- Negativas: el servidor carga temporalmente con la compatibilidad de la versión anterior, y la regla N-1 hay que revisarla en cada PR que toque `protocol.ts`.
- Pendiente: agregar `version-unsupported` y la declaración del catálogo a `protocol.ts`, los textos a `translations.ts` (es/en), y los *fixtures* de N-1 cuando exista la primera versión incompatible (con `PROTOCOL_VERSION = 1` no hay N-1).
