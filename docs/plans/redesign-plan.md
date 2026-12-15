# Plan de implementación: rediseño visual (Noche ártica)

- **Estado:** aprobado (2026-12-15), con los ajustes de la ronda 1 del orquestador.
- **Autor:** Codex `gpt-6.1-terra` (planificador). Revisión: sesión orquestadora.
- **Spec:** `docs/design/design-system.md` (aprobada por el usuario sobre el prototipo interactivo).
- **La sección "Ajustes de la ronda 1 de revisión", al final, prevalece sobre el resto del plan.**

## Objetivo y alcance

Aplicar el sistema aprobado en `docs/design/design-system.md` al solitario existente: encabezado, controles, estadísticas, mensaje de estado, tablero, estados de cartas y diálogo de victoria. Añadir tiempo transcurrido y mostrarlo también al ganar. Actualizar visualmente `NicknameForm` sin conectarlo a `App.tsx`.

Quedan fuera la pantalla de modos, el marcador 1 contra 1 y el chip de apodo de la fase 5. Se conservan las imágenes y el reverso de las cartas, el comportamiento del juego y el récord por movimientos.

## Estado de partida

- `App.tsx` abre directamente el solitario, gestiona idioma y diálogo, y obtiene el estado de `useGame.ts`. `BoardControllers` combina controles y dos estadísticas.
- `gameReducer` es puro. `resolving` conserva las dos cartas fallidas descubiertas hasta que `useGame` despacha `resolve-mismatch`. Las parejas correctas quedan marcadas con `isMatched`; el récord se guarda por dificultad y número de movimientos.
- `useGame` ya controla el timeout de fallo y la persistencia. No existe reloj de partida ni mensaje de resultado de la última jugada.
- `Card` mantiene ambas caras montadas; `Board` deshabilita el tablero durante `resolving`. `WinDialog` usa `<dialog>` y el polyfill de `test/setup.ts` solo imita parte del comportamiento nativo.
- Los estilos están repartidos en `src/styles/`, con valores visuales antiguos literales. `NicknameForm` ya tiene validación, estados asíncronos, mensajes accesibles y pruebas; no está conectado a la aplicación.
- `CLAUDE.md` aún contiene la regla anterior sobre rediseños. `README.md` describe las columnas de forma menos precisa que la regla vigente.

## Decisiones

1. **Fuente de verdad visual.** `apps/web/src/styles/tokens.ts` exportará los colores, tipografía, espacios, radios, sombras, movimiento y foco de la guía, incluidos los tokens reservados para fase 5. Los estilos de componentes consumirán esos valores; no repetirán literales que correspondan a tokens. Las medidas estructurales específicas y los breakpoints pueden mantenerse como tales. No añadir degradados ni emojis.
2. **Fuentes locales.** Declarar `@fontsource/bricolage-grotesque` y `@fontsource/inter` en `apps/web/package.json` y actualizar el lockfile desde la raíz. Importar en `main.tsx` únicamente CSS `latin` de los pesos aprobados: Bricolage 600/800 e Inter 400/500/600. Verificar la cobertura de acentos españoles y `font-display: swap` en el CSS instalado; ampliar el subconjunto solo si hace falta. Vite debe emitir las fuentes en `apps/web/dist` con URLs locales válidas en el preview de Vercel. Medir y registrar el peso adicional del build y de las fuentes transferidas; investigar duplicados o subconjuntos innecesarios si el aumento es considerable.
3. **Reloj en `useGame`.** Exponer `elapsedSeconds: number`, inicialmente `0`, sin tocar `packages/game` ni almacenamiento. El primer volteo **válido** fija un instante monotónico con `performance.now()`. Un intervalo solo refresca la presentación: el cálculo usa la diferencia de instantes, no el número de ticks. El tiempo incluye pestañas ocultas; al volver a ser visible se actualiza inmediatamente. El movimiento reducido no afecta al reloj.
4. **Inicio y fin exactos.** Registrar el instante de la acción válida en `selectCard`; al ganar, congelar el tiempo en el instante del segundo volteo ganador, no en el siguiente tick ni en un efecto posterior. La implementación debe mantener coherencia con las acciones aceptadas por el reductor, incluso ante selecciones rápidas o ignoradas; no iniciar el reloj por un ID inválido, una carta ya descubierta o una acción durante `resolving`. Limpiar intervalo y listener al reiniciar, cambiar realmente de dificultad o desmontar. Elegir la misma dificultad no reinicia. Formatear con `Math.floor`: `m:ss`, con minutos sin límite.
5. **Mensaje de jugada.** Mantener en la capa web una señal de presentación derivada de transiciones aceptadas: pista inicial hasta el primer volteo; en el segundo volteo válido, pareja o fallo; conservar el resultado hasta el siguiente volteo válido o reinicio. Limpiar la señal antes del siguiente resultado permite anunciar dos resultados iguales consecutivos. El texto siempre procede de `translations.ts`; un único nodo persistente `role="status"` comunica el resultado, sin anunciar el reloj cada segundo.
6. **Cartas y estadísticas.** `matchedPairs = cards.filter(c => c.isMatched).length / 2` y `totalPairs = cards.length / 2`. `Board` pasa a `Card` un indicador de fallo solo cuando `status === 'resolving' && card.isFaceUp && !card.isMatched`; `card.isMatched` determina el borde aurora. El fallo usa borde coral y sacudida de 320 ms; el volteo dura 450 ms. El color se acompaña del mensaje de estado.
7. **Accesibilidad.** Anillo de foco `text`, 3 px y separación de 3 px para botones y campo; objetivos mínimos de 44 × 44 px. Con `prefers-reduced-motion: reduce`, eliminar transiciones y animaciones, manteniendo visibles las caras y estados finales. Mantener nombres accesibles, `aria-pressed`, etiquetas, orden de teclado y diálogo nativo.
8. **Adaptación.** Cuatro columnas bajo 48rem para todas las dificultades; desde 48rem, seis para fácil y medio; difícil conserva cuatro hasta pasar a ocho desde 64rem. A 320 px las cartas miden al menos 44 px de ancho. Los controles pueden envolver texto y filas para ambos idiomas.
9. **Persistencia y reglas.** El récord sigue siendo el mínimo de movimientos; no cambiar el formato de `progressStorage.ts`. No se prevén cambios al reductor. Si una implementación exige cambiar reglas, añadir primero pruebas de reductor y justificar el cambio antes de integrarlo.

## Cortes

Cada corte es un PR de un ingeniero Sonnet en su propio worktree, con **TDD: observar primero la prueba relevante en rojo**, implementarla y verla pasar. Estimaciones orientativas de líneas cambiadas, incluidas pruebas; dividir un corte si se aproxima a 800. Cada PR pasa por las rondas de `$code-review`, correcciones y squash merge del proceso.

### PR 1 — Cimientos visuales y encabezado (~500–700 líneas)

- Crear `apps/web/src/styles/tokens.ts`; actualizar `styles/global.ts`, `styles/app.ts`, `main.tsx`, dependencias y lockfile.
- Sustituir el encabezado de `App.tsx` por logo SVG decorativo de dos cartas, wordmark accesible «Memo Clash» con «Clash» dorado y selector ES/EN con `aria-pressed`. Evitar duplicar el nombre accesible con el SVG.
- Definir estilos reutilizables para botones y segmentados en `src/styles/`, alimentados por los tokens; asegurar 44 px, foco, estados de interacción y movimiento reducido.
- Actualizar `App.test.tsx` para nombre de marca, selector, idioma y metadatos. Añadir una comprobación de imports locales/subconjuntos y verificar artefactos del build; las comprobaciones visuales corresponden al preview.
- Corregir en `CLAUDE.md` la regla de rediseño para apuntar a la guía aprobada, actualizar la descripción de timers de `useGame` cuando corresponda y precisar columnas en `README.md`.
- **Dependencias:** ninguna. Publicar los nombres de tokens y estilos compartidos como contrato para los demás cortes.
- **Riesgos:** pesos innecesarios de fuente, rutas de assets en Vercel y tests existentes que buscan los textos «Español»/«English».

### PR 2 — Reloj y señales de jugada (~500–750 líneas)

- Cambiar `apps/web/src/hooks/useGame.ts`; añadir `apps/web/src/hooks/useGame.test.tsx`. Exponer `elapsedSeconds` y `turnFeedback: 'initial' | 'match' | 'mismatch' | 'none'`.
- Probar primero con reloj simulado: inicio en el primer volteo válido; acciones inválidas; actualización por segundos; pestaña oculta y regreso; victoria entre ticks; reinicio, cambio real de dificultad, misma dificultad y desmontaje. Probar que la resolución de fallo sigue limpiándose y que dos resultados iguales separados por una selección generan dos transiciones.
- Mantener la señal de UI fuera de `GameState` y el cálculo de tiempo fuera del reductor. Evitar que una actualización del reloj cause escrituras adicionales en `localStorage`.
- **Dependencias:** ninguna. Puede desarrollarse y fusionarse en paralelo con PR 1; no cambia la interfaz visual.
- **Riesgos:** acciones agrupadas por React, deriva de timers y pruebas con `userEvent` y timers falsos. Usar `act`, controlar el reloj monotónico y restaurar timers/listeners tras cada prueba.

### PR 3 — Controles, estadísticas y estado (~500–750 líneas)

- Después de PR 1 y PR 2, actualizar `App.tsx`, `components/board/boardControllers.tsx`, `styles/board.ts` y `i18n/translations.ts`. Separar la barra de dificultad/nueva partida de la fila de cuatro estadísticas, mediante `GameStats` en `components/board/` o un componente equivalente explícito.
- Contrato de `GameStats`: `moves`, `matchedPairs`, `totalPairs`, `elapsedSeconds`, `bestMoves` y etiquetas traducidas. Presentar `x/n`, `m:ss` y `noBest`; no incluir la fila de tiempo en un live region.
- Crear el nodo persistente `role="status"` bajo estadísticas, con pista inicial y mensajes de pareja/fallo. Añadir en ambos idiomas `pairsLabel`, `timeLabel`, `initialHint`, `matchMessage`, `mismatchMessage` y las etiquetas que necesite el diálogo.
- Ampliar `App.test.tsx` y `translations.test.ts`: valores iniciales, conteo tras pareja, fallo, mensajes consecutivos, reset, inglés y ausencia de anuncios del reloj. Mantener los atributos de prueba existentes solo donde sigan siendo útiles; preferir consultas por rol y nombre.
- **Dependencias:** PR 1 y PR 2 fusionados. **Riesgos:** colisiones con cambios simultáneos en `App.tsx`, traducciones y `styles/board.ts`; no iniciar este corte hasta integrar ambos.

### PR 4 — Tablero y estados de carta (~400–650 líneas)

- Tras PR 1, actualizar `components/board/board.tsx`, `components/card/card.tsx`, `styles/card.ts` y la parte de tablero de `styles/board.ts`. Añadir `isMismatch: boolean` a `CardProps`; usar `card.isMatched` para el estado de pareja.
- Mantener ambas caras, imágenes, etiquetas y bloqueo durante resolución. Aplicar borde de estado en una capa visible durante y después del volteo; no atenuar las cartas emparejadas hasta ocultar el borde. El foco debe permanecer distinguible del borde dorado.
- Ampliar `components/card/card.test.tsx` y agregar `components/board/board.test.tsx`: fallo solo en las dos cartas descubiertas no emparejadas, limpieza tras resolver, pareja persistente, selección y deshabilitado. Mantener las pruebas actuales de ambas caras y accesibilidad.
- **Dependencias:** PR 1. Puede trabajar en paralelo con PR 2 y PR 3; coordinar `styles/board.ts` con PR 3 y rebasar el segundo PR antes de fusionarlo.
- **Riesgos:** selectores CSS ligados a clases, animación aplicada a una cara oculta, y tarjetas deshabilitadas que pierden indicación visual. Verificar CSS y geometría en navegador: jsdom no calcula layout ni reproduce animaciones.

### PR 5 — Diálogo y formulario de apodo (~450–700 líneas)

- Después de PR 1 y PR 3, actualizar `components/winDialog/winDialog.tsx`, `styles/winDialog.ts`, `App.tsx`, `components/nicknameForm/NicknameForm.tsx` y `styles/nicknameForm.ts`.
- Añadir a `WinDialogProps` una cadena `timeResult` traducida y formateada por el consumidor; conservar dificultad, movimientos, mejor resultado, insignia condicional, foco inicial, Escape, «Ver tablero» y «Jugar de nuevo». Usar ícono SVG decorativo, velo y estilos aprobados.
- En `NicknameForm`, exponer al estilo un estado de campo derivado de `availability` y `error`: comprobando dorado, disponible aurora, error coral; conservar `aria-invalid`, `aria-describedby`, mensajes, recuperación y envío autoritativo. Aplicar estilos de botón compartidos sin conectar el formulario a `App`.
- Ampliar `App.test.tsx` para tiempo congelado en diálogo y reinicio; ampliar `NicknameForm.test.tsx` para estados y relaciones accesibles. No fingir que el polyfill prueba trampa de foco o Escape nativos.
- **Dependencias:** PR 1 y PR 3. La parte del formulario puede prepararse en paralelo con PR 2–4, pero integrar y verificar el PR sobre la base actualizada.
- **Riesgos:** diferencias del `<dialog>` real respecto a jsdom; disponibilidad consultiva confundida con error autoritativo; textos largos en móvil.

**Orden sugerido:** PR 1 y PR 2 en paralelo; PR 4 tras PR 1; PR 3 tras PR 1 y PR 2; PR 5 tras PR 3. Rebasar tras cada merge, resolver conflictos y repetir verificaciones afectadas. Máximo tres ingenieros simultáneos según el proceso del proyecto.

## Contratos compartidos

- `tokens.ts`: una sola fuente para valores de la guía; usar nombres estables como `colors`, `typography`, `spacing`, `radii`, `shadows`, `motion` y `focus`. Los cortes posteriores no crean paletas paralelas.
- `useGame()`: conserva la API actual y agrega `elapsedSeconds` y `turnFeedback`; ni `Date` ni timers entran en `packages/game`.
- `CardProps.isMismatch`: solo afecta presentación y se calcula en `Board`; `isMatched` sigue siendo propiedad de `GameCard`.
- `GameStats`: recibe valores numéricos; formatea tiempo sin cambiar el dato persistido. El récord sigue expresado en movimientos.
- `TranslationStrings`: todas las cadenas nuevas existen en español e inglés. Los componentes reciben textos por props; no importan traducciones directamente.
- `NicknameForm`: conserva su API pública y su comportamiento de comprobación consultiva. No introduce red, identidad ni almacenamiento en el solitario.
- Las pruebas existentes de clases, `data-testid` o texto deben revisarse al cambiar markup; no eliminar cobertura de comportamiento para hacerlas pasar.

## Pruebas y verificación técnica

- Por cada PR: prueba nueva o ajustada observada en rojo, pruebas pertinentes en verde y `pnpm verify` desde la raíz. El build incluye `tsc`; no hay script de lint.
- Integración final: `pnpm verify`, revisión del diff y de la CI del commit final. Si se cambian reglas, añadir las pruebas correspondientes en `packages/game/src/gameReducer.test.ts` antes de integrarlas.
- Revisar `apps/web/dist`: fuentes locales, pesos/subconjuntos, URLs resueltas y comparación de tamaño antes/después. En Network del preview, confirmar ausencia de solicitudes a Google Fonts y que los acentos usan las fuentes previstas.
- La geometría, contraste real, animación, foco y comportamiento nativo del diálogo requieren navegador; jsdom no demuestra esos aspectos. Las pruebas de timers deben controlar `performance.now()` y los intervalos de forma coherente.

## Verificación manual de aceptación

Ejecutar en el **preview de Vercel del PR** con el contenido integrado, antes de aceptar el rediseño. Repetir los recorridos visibles en español e inglés.

| Qué comprobar | Cómo | Resultado esperado |
|---|---|---|
| Encabezado y fuentes | Abrir en escritorio; revisar Network y recargar | Logo, wordmark y ES/EN correctos; fuentes locales cargadas, sin Google Fonts ni errores de assets. |
| Escritorio y puntos de ruptura | Probar fácil/medio desde 48rem y difícil bajo y desde 64rem | Seis columnas para fácil/medio; difícil pasa de cuatro a ocho a 64rem. |
| Teléfono 320 px | Emular 320 px y recorrer dificultades e idiomas | Cuatro columnas, cartas de al menos 44 px y controles de 44 × 44 px; sin desbordamiento horizontal. |
| Jugada y estado | Voltear pareja correcta y luego incorrecta, repetir resultados | Contador `x/n`; aurora en pareja, coral y sacudida en fallo; mensajes comprensibles y repetibles. |
| Tiempo | Esperar antes del primer volteo, jugar, ocultar y recuperar la pestaña, ganar | Empieza en el primer volteo, incluye tiempo oculto, muestra `m:ss` y queda congelado al ganar. |
| Reinicio y récord | Reiniciar durante fallo, cambiar dificultad y completar una partida | Tablero y tiempo se reinician sin timeout residual; récord anterior por movimientos se conserva. |
| Teclado y lector de pantalla | Usar solo Tab, Enter y Escape; escuchar anuncios | Foco pergamino de 3 px separado 3 px; controles operables; resultados anunciados sin lectura del reloj cada segundo. |
| Movimiento reducido | Activar la preferencia del sistema y jugar | Sin transiciones, volteo animado ni sacudida; caras y estados finales siguen claros. |
| Victoria | Completar partida, cerrar con Escape o «Ver tablero», volver a ganar y usar «Jugar de nuevo» | Diálogo modal con movimientos, tiempo y récord; foco y retorno correctos; se abre de nuevo en otra victoria. |
| Sin API | Abrir el preview sin configuración de API y jugar | Solitario funcional y sin creación de identidad. |

`NicknameForm` no tiene entrada en el preview: sus estados y accesibilidad se verifican mediante pruebas automatizadas. Su comprobación visual y manual en navegador queda para la fase 5, cuando se conecte, sin crear una ruta pública temporal.

## Definición de terminado

- Los cinco PRs están revisados y fusionados conforme al proceso, con CI verde y `pnpm verify` satisfactorio sobre el contenido final.
- El solitario y el formulario reutilizable aplican los tokens y estados aprobados; no quedan valores visuales antiguos para los elementos rediseñados ni dependencias de fuentes externas.
- El reloj, mensajes, cartas, récord y diálogo cumplen los contratos y pruebas; `packages/game` permanece puro y el formato de progreso sigue compatible.
- La tabla aplicable se recorrió en el preview de Vercel en escritorio y 320 px, con teclado, movimiento reducido y ambos idiomas; cualquier incidencia quedó resuelta.
- `CLAUDE.md` y la descripción de estilos de `README.md` reflejan el sistema y los breakpoints vigentes. La comprobación visual del formulario queda registrada para la fase 5.
## Ajustes de la ronda 1 de revisión

Prevalecen sobre todo lo anterior.

1. **Textos exactos** (del prototipo aprobado), en `translations.ts`:
   - Pista inicial: reutiliza `intro` ("Encuentra todas las parejas con el menor número de movimientos." / "Find every pair in as few moves as you can."; ajustar el inglés actual si difiere). No se agrega `initialHint` aparte.
   - Pareja: "¡Pareja!" / "A pair!". Fallo: "No coinciden." / "No match."
   - Etiquetas: "Parejas" / "Pairs", "Tiempo" / "Time".
   - Diálogo: `timeResult` = "Tiempo: m:ss" / "Time: m:ss".
2. **Encabezado.** El `<h1>` es el wordmark del encabezado ("Memo Clash", con "Clash" en dorado dentro de un `<span>`, sin romper el nombre accesible). Se eliminan de la interfaz el `eyebrow` y el párrafo de introducción (su texto pasa a ser la pista inicial del mensaje de estado, ajuste 1); quitar `eyebrow` de `TranslationStrings`. El selector muestra "ES" / "EN", pero cada botón conserva un nombre accesible completo ("Español" / "English", vía `aria-label`) y su atributo `lang`.
3. **Mensaje al ganar.** Cuando `status === 'won'`, la línea de estado queda vacía: el diálogo comunica el resultado.
4. **Fuentes.** Paquetes estáticos `@fontsource/bricolage-grotesque` y `@fontsource/inter`, importando solo los CSS por peso y subconjunto latino (por ejemplo `@fontsource/inter/latin-400.css`); el subconjunto `latin` cubre los acentos y la ñ. Anotar en la descripción del PR 1 el peso añadido a `dist` (antes y después).
5. **Verificación con staging (fase 3b activa).** Cada merge a `main` despliega staging. Además de los previews de Vercel por PR, la tabla de verificación manual completa se recorre en staging después de fusionar el PR 5. La publicación a producción (primer tag `v0.1.0`) solo con autorización explícita del usuario.
6. **Paralelismo.** Arrancan ya PR 1 y PR 2, cada uno en su worktree (`../memory_game-redesign-foundations`, `../memory_game-redesign-clock`). PR 4 arranca tras el merge de PR 1 y puede ir en paralelo con PR 3; PR 5 tras el merge de PR 3.
7. **Pruebas del hook.** PR 2 usa `renderHook` de Testing Library en `src/hooks/useGame.test.tsx`, con timers falsos de Vitest y `performance.now()` controlado (`vi.spyOn`), restaurados en `afterEach`.
8. **Logo.** El SVG del prototipo: dos cartas superpuestas (contorno dorado y pergamino) con una marca de verificación aurora; `aria-hidden="true"`.
