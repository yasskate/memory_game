# Sistema de diseño: Noche ártica

Estado: **Aprobado** por el usuario el 2026-12-15, sobre el prototipo interactivo publicado como artefacto privado ("Memo Clash: prototipo de rediseño").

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
