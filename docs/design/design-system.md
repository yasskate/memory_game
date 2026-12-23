# Sistema de diseño: Noche ártica

Estado: **Aprobado** por el usuario el 2026-12-15, sobre el prototipo interactivo publicado como artefacto privado ("Memo Clash: prototipo de rediseño"). La sección "Sala 1 contra 1: avisos y diálogos" fue aprobada el 2026-12-23.

Esta guía rige toda la interfaz de `apps/web`. Reemplaza la regla anterior de "no hacer rediseños visuales": el rediseño ya está pedido y aprobado. Los cambios a esta guía se acuerdan con el usuario y se anotan al final, en "Historial".

## Idea

Fondo de noche polar, texto color pergamino y el dorado del reverso de las cartas como color de marca. El arte de las cartas (fauna ártica, estilo grabado) es el protagonista: la interfaz es oscura y tranquila para no competir con él. Nada de degradados decorativos ni emojis.

## Tokens

Viven en un solo módulo (`apps/web/src/styles/tokens.ts`); ningún componente escribe un color, tamaño o duración literal que exista como token.

### Color

| Token | Valor | Uso |
|---|---|---|
| `bg` (Noche) | `#0F1724` | Fondo de la página |
| `surface` (Glaciar) | `#141E33` | Paneles, tarjetas, diálogos |
| `surfaceHover` | `#1A2640` | Hover de botones secundarios |
| `inset` | `#121B2E` | Fondo de controles segmentados |
| `border` | `#26344F` | Bordes y divisores |
| `borderStrong` | `#33425F` | Borde de campos y botones secundarios |
| `borderHover` | `#4A5B7E` | Hover de borde |
| `text` (Pergamino) | `#F3EAD8` | Texto principal, anillo de foco |
| `textMuted` (Niebla) | `#B7C2D8` | Texto secundario |
| `textSubtle` (Escarcha) | `#8E9BB5` | Etiquetas, ayudas |
| `accent` (Oro) | `#E6B85C` | Acción principal, marca, hover de carta |
| `accentHover` | `#F2CB78` | Hover del botón primario |
| `onAccent` | `#1A1408` | Texto sobre dorado |
| `success` (Aurora) | `#5EE0B5` | Pareja encontrada, disponible |
| `successBg` | `#173A33` | Fondo de avisos de éxito |
| `danger` (Coral) | `#FF8A80` | Error, cartas que no coinciden |
| `dangerBg` | `#3A1F22` | Fondo de avisos de error |
| `player1` | `#6CB6FF` | Jugador local (fase 5) |
| `player2` | `#FF9A57` | Rival (fase 5) |
| `scrim` | `rgba(6, 10, 18, 0.72)` | Fondo detrás de los diálogos |

Contraste medido (WCAG): sobre `bg`, `text` 15:1, `textMuted` 10:1, `textSubtle` 6.4:1, `accent` 9.7:1, `success` 11:1, `danger` 7.9:1, `player1` 8.4:1, `player2` 8.6:1; sobre `surface`, `textSubtle` 5.9:1; `onAccent` sobre `accent` 9.9:1. Todo cumple AA (4.5:1). Un color nuevo debe medirse y cumplir AA antes de entrar.

### Tipografía

- **Bricolage Grotesque** (pesos 600 y 800) para títulos y cifras. **Inter** (400, 500, 600) para la interfaz.
- Se sirven desde el propio sitio (paquetes `@fontsource`), no desde Google Fonts: sin peticiones a terceros. `font-display: swap` y pila de respaldo `system-ui, sans-serif`.
- Escala: display `clamp(44px, 7vw, 72px)`/800, título 32/800, subtítulo 24/800, cifra 26/800 con números tabulares, cuerpo 16/400 (intro 18), control 15/600, etiqueta 12/600 en mayúsculas con `letter-spacing: 0.08em`.
- Interlineado 1.5 en texto, 1 a 1.05 en display.

### Espacio, forma y elevación

- Escala de 4 px: 4, 8, 12, 16, 24, 32, 48.
- Radios: carta `10px` (más chico en móvil, como hoy), control `12px`, panel `20px`, diálogo `24px`, píldora `999px`.
- Sombras: carta `0 6px 18px rgba(0,0,0,.4)`; diálogo `0 24px 60px rgba(0,0,0,.5)`.
- Área táctil mínima 44 x 44 px.

### Movimiento

- Hover y cambios de color: 150 ms. Volteo de carta: 450 ms, `cubic-bezier(.4, 0, .2, 1)`. Fallo: sacudida de 320 ms. Pulsar un botón: escala 0.97.
- Con `prefers-reduced-motion: reduce` se quitan transiciones, volteo animado y sacudida; el estado final se ve igual.

## Componentes y estados

| Componente | Estados |
|---|---|
| Botón primario (dorado, uno por pantalla) | normal, hover, pulsado, foco, desactivado (45% de opacidad), cargando (texto "…") |
| Botón secundario (contorno) | igual que el primario |
| Control segmentado (idioma, dificultad) | opción activa en pergamino sobre noche; `aria-pressed` |
| Campo de texto | normal, comprobando (borde dorado), válido (aurora), error (coral, `aria-invalid`); ayuda y mensaje debajo, enlazados con `aria-describedby` |
| Carta | oculta (reverso), hover y foco (borde dorado), descubierta, pareja (borde aurora; en 1 contra 1, color del jugador), no coinciden (borde coral y sacudida), desactivada |
| Indicador de estadística | etiqueta pequeña + cifra grande: movimientos, parejas `x/n`, tiempo `m:ss`, récord |
| Mensaje de estado | una línea bajo las estadísticas, `role="status"`: "¡Pareja!" (aurora), "No coinciden." (coral), pista inicial (niebla) |
| Diálogo de victoria | `<dialog>` nativo, velo `scrim`, ícono, título, resultado, insignia "¡Nuevo récord!" (aurora), acciones "Jugar de nuevo" (primario) y "Ver tablero" |
| Avisos (banners) | éxito sobre `successBg`, error sobre `dangerBg`; siempre con texto, nunca solo color |
| Marcador 1 contra 1 (fase 5) | panel por jugador con inicial, nombre, "En turno"/"Esperando" y parejas; el jugador en turno lleva borde de su color |

## Sala 1 contra 1: avisos y diálogos

Aprobada el 2026-12-23 (plan `docs/plans/versus-ux-plan.md`). Regla general: **lo que detiene la partida o la cierra va en un diálogo centrado; lo que pide jugar va junto al tablero; lo pasajero va en un aviso breve.** Nunca hay más de un diálogo a la vez; la prioridad es cierre de sala > pausa > resultado.

### Tokens nuevos

| Token | Valor | Uso |
|---|---|---|
| `typography.size.score` | `clamp(40px, 9vw, 56px)` / 800, números tabulares | Marcador del resultado ("8 – 5") |
| `motion.dialog` | `220ms ease-out` | Entrada de cualquier diálogo (hoy es un literal en el de victoria) |
| `motion.toast` | `3000ms` | Tiempo visible del aviso breve |
| `motion.resultDelay` | `800ms` | Espera entre la última pareja y el diálogo de resultado |
| `motion.rematchIntro` | `3000ms` | Duración del aviso "¡Revancha! Empieza X" |
| `opacity.dimmed` | `0.6` | Tablero cuando no es tu turno |
| `opacity.disabled` | `0.45` | Botón desactivado (hoy es un literal) |
| `ring.size` / `ring.stroke` | `96px` / `6px` | Anillo de cuenta regresiva de la pausa |

No hay colores nuevos: se usan los existentes. El anillo y las barras de progreso van en `accent` sobre una pista `border`; en la inactividad propia, en `danger`.

### Componentes

| Componente | Diseño y comportamiento |
|---|---|
| Diálogo base (`GameDialog`) | El del diálogo de victoria, compartido por solitario y 1 contra 1: `<dialog>` nativo con `showModal()`, velo `scrim`, panel `surface` con radio `dialog` y sombra `dialog`, ancho `min(100% - 2rem, 26rem)`, entrada `motion.dialog`, texto centrado. Foco inicial en la acción principal. Las acciones se apilan a 320 px y van en fila desde 30rem. |
| Diálogo de pausa | Ícono de pausa (dos barras redondeadas, `textMuted`), título "Partida en pausa", texto actual ("X se desconectó. Si no vuelve a tiempo, perderá por abandono."), anillo con la cuenta de 60 s y el número dentro (cifra `figure`). **No se cierra** con Escape ni tocando fuera. Una sola acción, secundaria: "Abandonar la partida", que pide confirmación en el mismo diálogo ("Si sales, pierdes la partida") porque salir a propósito de una partida en curso da la victoria al rival. Perder la conexión o cerrar la pestaña no es salir: pausa la partida y el jugador puede volver durante la gracia. Se cierra solo al volver el rival. |
| Aviso breve (toast) | Píldora `surface` con borde `border`, arriba al centro de la sala, texto `text`; dura `motion.toast` y entra con desvanecimiento. Solo informa ("¡X volvió!"), nunca lleva acciones ni toma el foco. |
| Diálogo de resultado | Ícono según el desenlace: victoria (el del solitario), derrota (círculo `textSubtle` con una carta boca abajo), empate (dos cartas iguales en `accent`). Título: "¡Ganaste!", "Ganó X: ¡la próxima es tuya!" o "Empate". Marcador grande `score` con tu cifra en `player1`, la del rival en `player2` y los nombres debajo con su inicial (el color nunca va solo). Debajo, por jugador: parejas y movimientos; luego duración y movimientos totales; si hubo abandono, la causa. Acciones: principal (revancha o reto nuevo, ver tabla), secundaria "Ver tablero" (Escape hace lo mismo) y terciaria "Volver al inicio" (botón de texto). |
| Oferta de revancha | Dentro del diálogo de resultado, bajo el marcador: "X quiere la revancha", barra de progreso de 4 px (`accent`, píldora) que se vacía en 30 s, y "Aceptar" (principal) / "Rechazar" (secundario). Si el jugador había cerrado el diálogo, la oferta lo vuelve a abrir. Quien pidió la revancha ve "Esperando la respuesta de X" con la misma barra. |
| Barra de resultado | Al cerrar el diálogo con "Ver tablero": una franja `surface` sobre el tablero con el titular corto, el marcador y la misma acción principal; un botón "Ver resultado" reabre el diálogo. |
| Diálogo de cierre | Sala cancelada (actualización del servidor) o vencida: mismo diálogo base, ícono informativo `textMuted`, el motivo actual y "Volver al inicio" como principal. |
| Indicador de turno | Píldora sobre el tablero: "Tu turno" con punto `player1`, o "Turno de X" con punto `player2`. Cuando no es tu turno, el tablero baja a `opacity.dimmed` (las cartas siguen siendo enfocables, con `aria-disabled`). |
| Aviso de inactividad | Banner `dangerBg` fijo (`position: sticky`) en la parte superior del área del tablero, con el texto actual y la cuenta en cifra; no bloquea el tablero. |
| Velo de reconexión | Sobre el tablero: velo `scrim` con "Reconectando…" en `text` y tres puntos que laten (sin animación con movimiento reducido). Bloquea los volteos mientras dura. |
| Aviso de revancha aceptada | Píldora sobre el tablero durante `motion.rematchIntro`: "¡Revancha! Empieza X". No bloquea jugadas ni toma el foco; desaparece al primer volteo. |
| Botón de sonido | Botón de ícono de 44 px junto al título de la sala, `aria-pressed`, con nombre "Sonido" y estado "activado"/"silenciado". Tres señales sintetizadas, cortas y suaves: pausa, oferta de revancha y tu turno; con vibración breve donde exista. |

### Acción principal del resultado

| Situación | Principal | Secundaria |
|---|---|---|
| Terminó y el rival sigue en la sala | "Pedir revancha" (también para quien perdió) | "Ver tablero" |
| Revancha rechazada o vencida, rival en la sala | "Pedir otra vez" (tras un rechazo, espera de 30 s con la cuenta en el botón) | "Crear reto nuevo" |
| Rival salió, revancha cancelada o no disponible | "Crear reto nuevo" (mismo nivel que la partida) | "Ver tablero" |

Si el rival salió, el diálogo lo dice ("X salió de la sala") y no ofrece la revancha.

### Pestaña en segundo plano

Con la pestaña oculta, el título cambia por prioridad: "En pausa · Memo Clash", "¡Revancha! · Memo Clash", "Tu turno · Memo Clash" (sin emojis, en los dos idiomas). Vuelve al título normal al desaparecer la condición, al volver a la pestaña o al salir de la sala.

### Movimiento reducido

Sin entrada animada de diálogos ni del aviso breve; el anillo y la barra muestran su valor sin transición; los puntos del velo no laten.

### Lector de pantalla

El diálogo se anuncia por su título y descripción al abrirse; la región `aria-live` de la sala no repite ese mismo aviso. Las cuentas regresivas solo se anuncian en los hitos 60, 30, 10 y 0.

## Pantallas

- **Encabezado:** logo (dos cartas superpuestas en SVG) y wordmark "Memo**Clash**" con "Clash" en dorado; a la derecha, selector de idioma ES/EN. El chip de apodo se agrega cuando la identidad se conecte (fase 5).
- **Partida solo:** barra con la dificultad (segmentado) y "Nueva partida"; fila de estadísticas; mensaje de estado; tablero; diálogo de victoria.
- **Inicio con modos** (Solo, Reto 1 contra 1, Salas "Próximamente"): implementado en la fase 5 (PR 9): la página abre en el inicio; «Reto 1 contra 1» se activa solo si la API responde `versus: true`.
- **Apodo:** el formulario existente adopta los tokens y estados del campo de texto.

## Reglas de UX

1. **Primero el móvil.** Se diseña a 320 px y se crece. Tablero de 4 columnas por debajo de 48rem, cartas de al menos 44 px de ancho; 6 columnas desde 48rem y 8 en difícil desde 64rem.
2. **Toda acción responde** en menos de 100 ms: la carta se voltea, el botón cambia o aparece un mensaje.
3. **Errores que dicen qué hacer:** qué pasó y cómo seguir, sin códigos ni culpas.
4. **El color nunca va solo:** pareja, fallo, turno y error también se dicen con texto, posición o ícono. Los jugadores se distinguen por nombre e inicial, no solo por azul y naranja.
5. **Teclado y lector de pantalla:** todo se usa con Tab y Enter, con foco visible (anillo pergamino de 3 px, separado 3 px). Los avisos de turno y resultado se anuncian con `aria-live`.
6. **Dos idiomas, mismo diseño:** cada texto existe en español e inglés, y los controles toleran textos 30% más largos sin romperse.

## Historial

- 2026-12-15: versión inicial aprobada.
- 2026-12-23: aprobada la sección "Sala 1 contra 1: avisos y diálogos".
