# Plan de implementación: experiencia de la sala 1 vs 1

**Estado:** aprobado; el usuario aprobó el sistema de diseño del PR 1 el 2026-12-23.  
**Autor:** Codex, rol de planificación.

## Objetivo y alcance

Hacer visibles y accesibles los cambios de estado de una sala 1 vs 1 mientras se juega, especialmente en un teléfono. El servidor sigue siendo la autoridad sobre turnos, presencia, resultados y plazos. El estado de presentación permanece local a la sala; no se introduce un almacén global.

El alcance incluye diálogos de pausa, resultado y cierre; ofertas de revancha; indicadores de turno, inactividad y reconexión; título de pestaña, sonido y vibración; y creación de un reto nuevo con la dificultad de la partida terminada. El solitario conserva su comportamiento y apariencia.

Cada corte es un PR de un ingeniero Sonnet en su propio worktree, de hasta aproximadamente 800 líneas cambiadas. Se trabaja con TDD: registrar la prueba fallida antes de implementar. Los PR dependientes parten de `main` después de fusionar sus dependencias. El orquestador revisa cada PR con Codex y sigue el proceso de `docs/process/development-process.md`.

## Estado de partida

- `VersusRoom.tsx` muestra pausa, reconexión, inactividad y cierre en el panel superior; `ResultPanel.tsx` presenta el resultado y la revancha en línea.
- `RoomView` ya contiene jugadores, presencia, dificultad, resultado, resumen, turno y plazos absolutos. `useServerNow` y `clockSkewMs` permiten presentar las cuentas sin convertir el reloj del navegador en autoridad.
- `useRoomAnnouncements` mantiene una región `aria-live`; `useScreenFocus` mueve foco al encabezado y al resultado. Los nuevos diálogos deben coordinarse con ambos.
- `WinDialog` usa `<dialog>` nativo; `test/setup.ts` ya contiene un polyfill. `useVersusGame` sigue automáticamente la sucesora de una revancha.
- `match.ts` solo admite revancha con ambos jugadores conectados. Una oferta dura 30 s; el servidor acepta solicitudes cruzadas y crea una única sucesora. `PROTOCOL_VERSION` es 1.
- La ruta `{ name: 'create' }` toma actualmente la dificultad de solitario. Cambiarla mediante `changeDifficulty` reiniciaría esa partida.
- Una sala terminada reconstruida puede no tener tablero; el resultado y sus acciones deben funcionar igualmente.

## Decisiones

1. **Diseño primero.** El PR 1 documenta las adiciones al sistema de diseño y se presenta al usuario para aprobación antes de implementar la interfaz. Se especifican estados, jerarquía, comportamiento responsive, foco, movimiento reducido y tokens necesarios. La aprobación funcional de la solicitud no sustituye la aprobación de ese documento concreto.

2. **Insistencia en revancha: espera local de 30 s tras un rechazo.** Es una ayuda de experiencia, no una garantía contra abuso: se conserva en memoria por `matchId` y se pierde al recargar o cambiar de dispositivo. El servidor mantiene su límite existente de solicitudes y su autoridad; no se modifica la regla 18, ADR-0011 ni el protocolo. La espera se aplica solo al jugador cuya oferta fue rechazada; el rival puede solicitarla, y una oferta entrante sigue pudiendo aceptarse. Mostrar tiempo restante y permitir crear otro reto. Si se requiere una garantía entre dispositivos, será una regla de servidor y una decisión de spec aparte.

3. **Inicio de revancha: cuenta visual, sin bloquear jugadas.** Tras reconocer la sucesora, mostrar durante unos 3 s «¡Revancha! Empieza X» con cuenta regresiva discreta. El tablero es jugable en cuanto el servidor lo permite: el reloj de inactividad ya corre en el servidor y no debe descontar un bloqueo impuesto por el cliente. La indicación no cubre cartas ni roba el foco; desaparece al primer volteo, cambio de fase o vencimiento. No se promete sincronización exacta entre clientes.

4. **Sonido mediante Web Audio sintetizado.** Tres señales breves, locales y diferenciables para pausa, oferta entrante y turno propio; sin archivos ni solicitudes de red. Crear o reanudar el contexto solo tras una interacción del usuario, capturar rechazos y cerrar o liberar recursos al desmontar. `navigator.vibrate` es opcional; sonido y vibración obedecen el mismo control de silencio. Ninguno afecta al juego ni hace depender al solitario de una API.

5. **Prioridad de presentación.** Una sola superficie modal a la vez: cierre de sala, pausa, resultado/oferta. Una oferta entrante reabre el resultado cerrado. La pausa se cierra al reanudarse; la aceptación de revancha cierra el resultado. No abrir el resultado si la sala ya cambió de partida o fase durante su demora.

6. **Resultado tras el último par.** Demorar la apertura unos 800 ms solo cuando se observa la transición de juego a resultado con tablero. Una sala ya terminada al entrar, un abandono o un resultado sin tablero se presenta inmediatamente. La demora es de interfaz, cancelable e inyectable en pruebas; se usa el módulo compartido de tiempos solo si el valor representa un contrato realmente compartido, sin acoplar reglas puras a React.

## Cortes

### PR 1 — Contrato de diseño y aprobación

**Dependencias:** ninguna. Solo documentación.

- Actualizar `docs/design/design-system.md` con base visual de diálogo compartida para solitario y versus: scrim, entrada, iconos, jerarquía de texto y acciones; variantes de pausa, resultado y cierre.
- Documentar toast de regreso, indicador de turno, barra de resultado, aviso sticky de inactividad, anillo y barra de progreso, velo de reconexión, control de sonido y estados de foco, desactivación y movimiento reducido.
- Fijar valores propuestos y su correspondencia con `apps/web/src/styles/tokens.ts`; tamaños de interacción de al menos 44 px y funcionamiento a 320 px.
- Documentar la cuenta visual de revancha y la espera local tras rechazo, con sus límites. No cambiar la spec ni registrar un ADR: no cambia una regla autoritativa.
- Entregar el diff al usuario y esperar su aprobación explícita antes de los PR de interfaz.

### PR 2 — Base `GameDialog` y regresión de solitario

**Dependencias:** PR 1 aprobado.

- Extraer `components/gameDialog/GameDialog.tsx` y estilos compartidos desde `components/winDialog/winDialog.tsx` y `styles/winDialog.ts`. Conservar la apariencia y comportamiento de `WinDialog`.
- Contrato propuesto: `open`, `titleId`, `descriptionId?`, `initialFocusRef`, `onCancel`, `onClose` y contenido. Abrir con `showModal()`, cerrar y limpiar en cambios de estado y desmontaje; evitar llamadas duplicadas bajo Strict Mode.
- `onCancel` decide si Escape cierra; el consumidor controla la restauración de foco cuando cambia la pantalla. Probar apertura, cierre, Escape, foco inicial y limpieza con el polyfill de `test/setup.ts`; ampliarlo si falta comportamiento necesario.
- Añadir a `styles/tokens.ts` y `styles/tokens.test.ts` los tokens aprobados que falten; conservar `styled-components` y controles compartidos de `styles/controls.ts`.
- **TDD:** ampliar `App.test.tsx` y pruebas de `WinDialog`/`GameDialog` para verificar solitario, foco, Escape y ausencia de regresión visual funcional.

### PR 3 — Pausa, cierre y presencia visible

**Dependencias:** PR 2. Puede avanzar en paralelo con PR 4 y PR 5 después de acordar los contratos de abajo.

- Crear `PauseDialog.tsx`, `RoomClosureDialog.tsx` y un toast de sala. En `paused`, mostrar rival, `pausedBanner`, segundos desde `graceEndsAt` y anillo decreciente. Con `prefers-reduced-motion`, mostrar solo el número. Escape y clic exterior no cierran; foco inicial en «Salir de la sala».
- Al volver a fase activa, cerrar, mostrar «¡X volvió!» brevemente y devolver foco al contenedor del tablero si sigue montado y no existe otro diálogo prioritario.
- Presentar `cancelled` y `expired` con la misma base modal, causa traducida y acción de salida. Conservar los distintos motivos del servidor; no convertir la espera del retador ausente de la regla 26 en pausa de partida.
- Sustituir el banner de reconexión propia por un velo sobre el tablero y «Reconectando…». Mantener bloqueado el handler de volteo mientras no hay conexión; si no hay tablero, conservar un estado de conexión legible.
- **TDD:** `versusAccessibility.test.tsx` y nuevas pruebas de diálogo: pausa no descartable, cuenta con reloj falso, retorno de foco, reanudación, cierre por cancelación/vencimiento, reconexión y desmontaje.

### PR 4 — Resultado, revancha y reto nuevo

**Dependencias:** PR 2. Integración final con PR 3 mediante el coordinador de diálogos.

- Sustituir la presentación de `ResultPanel.tsx` por `ResultDialog.tsx` y `ResultBar.tsx`; mantener la lógica de textos y selección en `roomLogic.ts`. Mostrar icono y titular por resultado, marcador grande en orden jugador/rival, pares y movimientos de ambos, duración, movimientos totales y causa de abandono. Usar texto de derrota más amable.
- Acciones: «Pedir revancha» primaria cuando sea posible; «Ver tablero» secundaria; «Volver al inicio» terciaria. Escape equivale a «Ver tablero» y deja la barra compacta con resultado y acción disponible. Si no hay tablero, devolver foco a la barra o al encabezado de sala.
- Oferta entrante: reabrir el diálogo una sola vez por `offerId`; aceptar/rechazar y barra del plazo absoluto de 30 s. La oferta propia muestra espera. Al aceptar o recibir sucesora, cerrar sin esperar un temporizador local.
- Presencia: mostrar «X salió de la sala» cuando corresponda. Si `unavailable`, `cancelled` por salida o rival desconectado, ofrecer **«Crear reto nuevo» como primaria**, sin volver a ofrecer una acción que el servidor rechazaría. Cuando haya una acción de revancha deshabilitada, acompañarla de la explicación accesible.
- Para `rejected`/`expired` con rival conectado: «Pedir otra vez» primaria y crear reto secundaria; aplicar la espera local de la decisión 2 solo tras rechazo propio. Una oferta entrante prevalece sobre la espera.
- Ampliar `Route` en `routing/route.ts` a `{ name: 'create'; difficulty?: Difficulty }`; validar el valor restaurado desde history. En `App.tsx`, pasar la dificultad de `room.difficulty` a la creación, sin llamar `changeDifficulty`. Mantener la selección y confirmación de `CreateChallenge`, incluida la cuota, y el flujo de identidad. La creación normal sigue usando la dificultad inicial actual.
- **TDD:** `challengeFlow.test.tsx`, `route.test.ts`, `versusAccessibility.test.tsx` y nuevas pruebas de resultado: victoria/derrota/empate/abandono, oferta y reapertura, presencia, espera local, ausencia de tablero, navegación y preservación de la dificultad y estado de solitario. Actualizar pruebas existentes que esperan texto o estructura de `ResultPanel`.

### PR 5 — Tablero, avisos y título de pestaña

**Dependencias:** PR 1 aprobado; integrar con PR 3 y PR 4.

- Extraer `RoomBoardArea.tsx` para agrupar `Scoreboard`, indicador de turno, aviso sticky, velo y `VersusBoard`. Mostrar «Tu turno» o «Turno de X» encima del tablero. Atenuar visualmente fuera de turno sin quitar las cartas del orden de foco; conservar `aria-disabled` y la protección del handler.
- Mostrar la advertencia de inactividad junto al tablero, sin modal ni bloqueo. Usar el plazo y desfase existentes, tanto para jugador activo como para rival.
- Crear `useRoomTitle` o equivalente, coordinado con el efecto de título de `App.tsx`: solo en pestaña oculta, prioridad pausa → oferta entrante → turno propio; traducir ES/EN. Al cambiar condición, idioma, visibilidad o abandonar sala, restaurar el título normal vigente, sin que un cleanup sobrescriba el título de la pantalla nueva.
- Presentar el inicio visual de la decisión 3, identificado por `matchId` de sucesora, sin bloquear `canFlip`.
- **TDD:** `versusBoard.test.tsx`, `versusAccessibility.test.tsx`, `App.test.tsx`: foco de cartas, handler protegido, sticky/inactividad, prioridad y restauración del título, sucesora, primer volteo y limpieza de cuenta.

### PR 6 — Sonido, vibración y anuncios coordinados

**Dependencias:** PR 3, PR 4 y PR 5.

- Añadir control de silencio accesible en la sala y persistencia exclusivamente mediante `utils/progressStorage.ts`: lectura validada con valor por defecto, escritura tolerante a almacenamiento bloqueado o corrupto; no almacenar datos de sala.
- Extraer `useRoomFeedback.ts`: detectar transiciones por `matchId` y estado previo, no por cada `room:state`; emitir una vez por pausa, nueva oferta entrante y cambio real a turno propio. No sonar al montar una instantánea inicial, por ticks de reloj ni por actualizaciones repetidas. Comprobar soporte de vibración y capturar errores de Web Audio.
- Coordinar `useRoomAnnouncements.ts` con el diálogo activo: el nombre y descripción accesibles del diálogo anuncian pausa, resultado y oferta al abrir; la región viva no repite ese mismo anuncio. Mantener anuncios de cartas, turnos y los hitos 60/30/10/0 que correspondan, sin leer cada tick ni revelar cartas ocultas. Un cambio relevante posterior dentro de un diálogo abierto debe anunciarse una sola vez.
- **TDD:** `progressStorage.test.ts`, `versusAccessibility.test.tsx` y `useRoomFeedback.test.tsx`: bloqueo/corrupción, silencio persistido, APIs ausentes o rechazadas, deduplicación, hitos y anuncios únicos.

### PR 7 — Integración y regresión

**Dependencias:** PR 3–6.

- Reducir `VersusRoom.tsx` a composición y orquestación: `useVersusGame`, comandos y errores; extraer coordinación de superficies y transiciones a `useRoomPresentation.ts`. Mantener la liberación de reserva y sus protecciones existentes.
- Añadir pruebas de flujo con socket simulado: último par → demora → resultado → cerrar → oferta entrante → aceptar → sucesora; desconexión y cancelación durante cada transición; cambio de idioma y desmontaje con temporizadores pendientes.
- Completar la verificación manual en staging y corregir las discrepancias detectadas mediante PR revisados. No activar ni desplegar producción como parte de este plan.

## Contratos compartidos

- **Datos:** `RoomView` sigue siendo la fuente de verdad; no cambiar `protocol.ts` ni `PROTOCOL_VERSION`. Comparar versiones solo dentro del mismo `matchId`. `players[].connected` gobierna la disponibilidad visual; un ack fallido sigue siendo autoritativo y muestra su error traducido.
- **Tiempo:** cuentas de gracia, inactividad y oferta calculadas desde plazos absolutos y `useServerNow`. Demoras de presentación y espera local usan reloj y temporizadores controlables; limpiar al cambiar `matchId`, fase, ruta o desmontar. No retrasar comandos de juego por la animación de entrada.
- **Coordinación:** `useRoomPresentation` devuelve `activeDialog`, apertura/cierre del resultado, transición de regreso y presentación de sucesora. Los componentes reciben datos y callbacks; no poseen conexiones ni duplican comandos.
- **Navegación:** `onCreateChallenge(difficulty: Difficulty)` desde resultado; el flujo de retador ausente conserva su liberación de reserva antes de navegar. `onLeave` sigue enviando `room:leave` cuando corresponde.
- **Foco:** foco inicial en acción primaria; Escape cancelado en pausa y equivalente a «Ver tablero» en resultado. Ningún toast ni cambio de turno roba foco. En reanudación, enfocar el tablero solo si no hay otro diálogo; al cerrar resultado, tablero o alternativa estable.
- **Presentación:** todos los textos nuevos en `i18n/translations.ts`, ES/EN; colores, tamaños y duraciones mediante tokens aprobados; controles de 44 px, foco visible y alternativas de movimiento reducido. No confiar solo en color.
- **Servidor:** no se prevén cambios de servidor ni migraciones. Si una revisión demuestra que son necesarios, detener ese alcance y acordar spec/ADR; respetar migraciones aditivas ADR-0006, orden de bloqueos y logs sin códigos ni URL.

## Pruebas

- Cada PR ejecuta pruebas específicas y `pnpm verify` desde la raíz; documentar la prueba observada en rojo y su resultado en verde.
- Temporizadores falsos y reloj controlado para 800 ms, plazos de servidor, espera local y presentación de sucesora; probar saltos de tiempo, pestaña oculta, estados repetidos y limpieza.
- Probar semántica y foco con Testing Library; complementar el polyfill de `<dialog>` sin asumir que jsdom reproduce completamente el navegador.
- Mantener pruebas de reglas existentes. Si se cambia una regla de juego, añadir pruebas del reducer en `packages/game`; si aparece trabajo de servidor, ejecutar también `pnpm test:integration` contra Postgres desechable y cubrir `rematch.integration.test.ts`.

## Verificación manual en staging

Usar dos navegadores con identidades distintas: uno de escritorio y otro a 320 px. Repetir los recorridos de accesibilidad en ES y EN.

| Escenario | Acción | Resultado esperado |
|---|---|---|
| Pausa y regreso | Desconectar rival durante juego y reconectarlo antes de 60 s | Modal centrado, nombre y cuenta correctos; no se cierra con Escape; toast y foco en tablero al volver. |
| Abandono y cierre | Dejar vencer la gracia; probar cancelación por actualización y reto vencido | Resultado o cierre correcto según causa; sin inventar resultado para partida cancelada. |
| Resultado | Terminar con victoria, derrota, empate y abandono | Último par visible antes del diálogo; estadísticas y causa coinciden en ambos navegadores. |
| Revancha | Cerrar resultado, recibir oferta, rechazar, volver a pedir y aceptar | Reapertura, barra y acciones correctas; espera local tras rechazo; una sola sucesora y aviso de inicio sin bloquear jugadas. |
| Rival ausente | Salir tras terminar; crear reto nuevo | Explicación de ausencia; no se ofrece repetir una petición imposible; confirmación de creación con dificultad de la partida terminada. |
| Inactividad y reconexión propia | Esperar aviso; cortar y restaurar conexión propia | Aviso junto al tablero sin bloquearlo; velo de reconexión y recuperación del foco. |
| Teclado y lector | Jugar y recorrer todos los diálogos solo con teclado y lector de pantalla | Foco visible y coherente, Escape según diálogo, anuncios únicos y cuentas solo en hitos. |
| Movimiento reducido | Activar preferencia y repetir pausa y resultado | Sin animaciones innecesarias; pausa presenta número sin anillo animado. |
| Pestaña en segundo plano | Ocultar pestaña durante pausa, oferta y turno propio; volver y salir | Título traducido con prioridad correcta y restauración al desaparecer la condición o salir. |
| Sonido y vibración | Alternar silencio, recargar y repetir eventos en dispositivos compatibles | Señales una vez por transición, preferencia conservada; ausencia de API no interrumpe el juego. |
| Solitario | Jugar con API inaccesible y ganar | Sin dependencia del servidor; diálogo y comportamiento visual conservados. |

## Definición de terminado

- Sistema de diseño del PR 1 aprobado por el usuario antes de implementar la interfaz.
- PR fusionados tras revisión y CI verde; `pnpm verify` pasa y la tabla de staging está completada en ambos idiomas.
- Los diálogos, anuncios, temporizadores, foco y navegación cubren los estados y transiciones indicados, incluida una sala terminada sin tablero.
- La dificultad del reto nuevo procede de la partida terminada sin reiniciar solitario; la creación conserva su confirmación y sus cuotas.
- Sonido y vibración son opcionales, tolerantes a fallos y silenciosos cuando corresponde. No hay cambios de protocolo ni reglas de servidor.

## Riesgos

- Las pruebas actuales pueden depender del texto y estructura de `ResultPanel`; migrarlas a comportamiento y accesibilidad sin perder cobertura.
- Un diálogo y `aria-live` pueden anunciar el mismo evento dos veces; verificar con lector real además de jsdom.
- Los temporizadores pueden abrir un resultado obsoleto o sobrevivir a una sucesora; identificarlos por `matchId` y cancelarlos.
- Una apertura automática puede robar foco durante el juego. El resultado solo se abre tras confirmación autoritativa de fin; la pausa explica por qué se interrumpe la interacción.
- El par final puede llegar mientras el usuario interactúa con una carta: la demora preserva su visibilidad, pero debe cancelarse si cambia la fase o se abandona la sala.
- La espera local tras rechazo no impide insistencia desde otro dispositivo; el límite autoritativo existente sigue siendo la única protección entre clientes.
- La cuenta visual de revancha no sincroniza el inicio entre navegadores; el servidor puede aceptar jugadas durante ella y el indicador debe desaparecer al jugar.
## Ajustes de la ronda 1 de revisión (orquestador)

Esta sección prevalece sobre el resto del plan.

1. **Orden secuencial de los PR 3 a 6.** Los PR 3, 4 y 5 tocan `VersusRoom.tsx` y su render; en paralelo chocarían. El orden es PR 2 → PR 3 → PR 4 → PR 5 → PR 6 → PR 7, cada uno desde `origin/main` tras el merge del anterior.
2. **`useRoomPresentation` nace en el PR 3**, no en el PR 7: el PR 3 crea el coordinador con `activeDialog` y la prioridad cierre > pausa > resultado; los PR 4 y 5 lo amplían. El PR 7 queda para las pruebas de flujo completas y para dejar `VersusRoom.tsx` como composición.
3. **El PR 1 lo escribe el orquestador** (es diseño y se acuerda con el usuario): contiene este plan y la sección "Sala 1 contra 1: avisos y diálogos" de `docs/design/design-system.md`, que fija los tokens, componentes y textos. Los PR de interfaz siguen ese documento; si algo no cabe, se consulta antes de desviarse.
4. **Salir de una partida en curso da la victoria al rival** (`room:leave` en `playing`, `resolving` o `paused` abandona; `realtime.ts`). Por eso:
   - el diálogo de pausa no ofrece "Salir de la sala" como acción simple: su única acción es "Abandonar la partida", secundaria, con confirmación dentro del mismo diálogo ("Si sales, pierdes la partida"); el foco inicial va al título del diálogo, no a esa acción;
   - el botón "Salir de la sala" del encabezado pide la misma confirmación mientras la partida está activa (PR 3, con prueba). Fuera de una partida activa sale sin preguntar, como hoy.
5. **Sin emojis en el título de la pestaña** (regla "Nada de... emojis" del sistema de diseño): "En pausa · Memo Clash", "¡Revancha! · Memo Clash", "Tu turno · Memo Clash" y sus versiones en inglés.
6. **Decisión 2 aceptada**: espera local de 30 s tras un rechazo, sin cambio de servidor. El servidor ya limita las peticiones de revancha por conexión (`REMATCH_REQUEST_LIMIT` en `apps/server/src/socket/realtime.ts`); el hueco entre dispositivos queda como residual.
7. **Decisión 3 aceptada**: el aviso "¡Revancha! Empieza X" no bloquea jugadas; la inactividad la mide el servidor.
8. **Duraciones y opacidades como tokens** (`motion.dialog`, `motion.toast`, `motion.resultDelay`, `motion.rematchIntro`, `opacity.dimmed`, `opacity.disabled`, `typography.size.score`, `ring.*`), añadidos en el PR 2 con `tokens.test.ts`. El literal `220ms` de `styles/winDialog.ts` pasa a `motion.dialog`.
9. **El reto nuevo usa la dificultad de la partida**, pero si la ruta llega del historial sin dificultad o con una inválida, cae a la de solitario como hoy (prueba en `route.test.ts`).
10. **Solo un abandono voluntario pierde al instante** (decisión del usuario, 2026-12-23). Únicamente "Abandonar la partida" (pausa) y "Salir de la sala" confirmado envían `room:leave`. Perder la red, cerrar o recargar la pestaña, el botón Atrás del navegador o navegar a otra pantalla de la app solo desconectan el socket: la partida se pausa y hay 60 s de gracia para volver con el mismo enlace (regla 16). Hoy ya es así (el desmontaje de `useVersusGame` desconecta sin `room:leave`, y no hay manejador de `beforeunload`/`pagehide`); el PR 3 añade pruebas que lo fijan: desmontar la sala, cambiar de ruta y perder la conexión durante una partida activa nunca emiten `room:leave`. No se añade `beforeunload` ni `pagehide` que envíe `room:leave`.
