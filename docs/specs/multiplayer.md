# Especificación: partidas 1 vs 1 por invitación, historial y rachas

Estado: aprobada (2026-12-07), actualizada el 2026-12-08 con lo decidido en los ADR. Las decisiones técnicas están en [`docs/adr/`](../adr/README.md) y la vista general en [la arquitectura](../architecture/multiplayer.md).

## Historia de usuario

Como jugador quiero:

- seguir jugando solo (comportamiento actual);
- retar a otra persona mandándole un link por WhatsApp, Telegram u otra app de mensajería;
- conectarnos a la misma sala y jugar en tiempo real;
- consultar el historial de mis partidas y mi racha de victorias y derrotas contra cada rival;
- que se guarden los movimientos de cada jugador, los movimientos totales de la partida, el ganador y el perdedor.

## Supuestos resueltos

| # | Tema | Resolución |
|---|---|---|
| 1 | Formato | Solo 1 vs 1. |
| 2 | Turnos | Si encuentras un par, repites turno; si fallas, el turno pasa al rival. |
| 3 | Visibilidad | Ambos ven el mismo tablero en tiempo real, incluidos los volteos del rival. |
| 4 | Ganador | Gana quien junte más pares. Con los mismos pares es empate. |
| 5 | Movimientos | Un movimiento es voltear 2 cartas en tu turno. El total es la suma de los movimientos de ambos. |
| 6 | Dificultad | La elige quien crea la partida; el invitado no la cambia. |
| 7 | Primer turno | Se sortea al azar. |
| 8 | Tiempo por turno | Sin límite. |
| 9 | Identidad | Primero se juega como invitado, con un apodo y la identidad guardada en el dispositivo. Después se puede vincular una cuenta (Google o enlace mágico por correo), conservando el historial previo si la cuenta es nueva (ver 21). Apodos: únicos para registrados, libres para invitados (ADR-0009). |
| 10 | Reconocer al rival | Por su identidad (de invitado o de cuenta), no por el apodo. Dos apodos iguales son jugadores distintos. |
| 11 | Invitar = retar | Es la misma acción: crear una partida y compartir su link. |
| 12 | Compartir | Menú nativo de compartir, botones directos de WhatsApp y Telegram, y "copiar link". |
| 13 | Uso del link | Una partida y un solo invitado. A cualquier otra persona le aparece "partida llena / no disponible". |
| 14 | Vencimiento | Si nadie acepta, el link vence a las 24 h. |
| 15 | Inicio | La partida empieza sola cuando ambos jugadores están conectados. |
| 16 | Desconexión | 60 s de gracia para volver; después, se pierde por abandono. |
| 17 | Abandono | Cuenta como derrota para quien se fue y como victoria para el rival, en el historial y en la racha. |
| 18 | Revancha | Se puede pedir al terminar, con el mismo rival y sin link nuevo. |
| 19 | Alcance del historial | Incluye partidas en solitario y multijugador. Las partidas en solitario solo se registran si el jugador ya tiene identidad; las de quien nunca creó una no se guardan. |
| 20 | Datos por partida | Fecha, modo, dificultad, rival, movimientos y pares de cada jugador, movimientos totales, resultado (ganador/perdedor/empate) y si hubo abandono. |
| 21 | Acceso al historial | Como invitado, solo en ese dispositivo. Con cuenta vinculada, en cualquier dispositivo. Si el invitado intenta vincular una cuenta que ya existe, se le avisa que sus partidas de invitado no se transferirán y elige entre iniciar sesión con esa cuenta o seguir como invitado (ADR-0008). |
| 22 | Estadísticas por rival | Victorias, derrotas, empates y racha actual (por ejemplo, "3 victorias seguidas"). |
| 23 | Modo solitario | Sin cambios; conserva los mejores resultados por dificultad. |
| 24 | Exclusiones | Sin chat, espectadores, emparejamiento con desconocidos, lista de amigos ni notificaciones push. |
| 25 | Idioma | Cada jugador ve la interfaz en su propio idioma (es/en), sin importar el del rival. |
| 26 | Retador ausente | Si el invitado llega y el retador no está en la sala, ve "El retador salió de la sala. Esperemos 1 minuto a ver si tiene el valor de enfrentarte" con una cuenta regresiva. Si el retador no vuelve, puede seguir esperando (el reto vence a las 24 h) o crear su propio reto. No se registra resultado (ADR-0011). |
| 27 | Dispositivos | Cada dispositivo sin cuenta es un jugador distinto. Con cuenta, el mismo usuario retoma su asiento desde otro dispositivo (ADR-0007, ADR-0011). |

## Alcance

**Incluido**

- Crear y compartir retos.
- Sala 1 vs 1 en tiempo real, por turnos.
- Reconexión, abandono y revancha.
- Identidad de invitado con vinculación opcional de cuenta.
- Historial de partidas en solitario y multijugador.
- Estadísticas y racha por rival.

**Excluido**

- Chat, espectadores, emparejamiento con desconocidos, lista de amigos y notificaciones.
- Rankings globales.
- Partidas de más de 2 jugadores.
- Límite de tiempo por turno.

## Criterios de aceptación

### Retos

- [ ] Puedo crear un reto eligiendo la dificultad y obtengo un link para compartir.
- [ ] Puedo compartir el link con el menú nativo, con WhatsApp, con Telegram o copiándolo.
- [ ] Quien abre un link válido pone un apodo, si aún no tiene identidad, y entra a la sala.
- [ ] Un tercero que abre el link ve "partida llena / no disponible".
- [ ] Un link sin aceptar deja de funcionar a las 24 h.
- [ ] Si el retador no está cuando llega el invitado, el invitado ve el aviso con la cuenta regresiva de 1 minuto y, al terminar, puede seguir esperando o crear su propio reto.

### Partida

- [ ] La partida arranca sola cuando ambos están conectados, y el primer turno se sortea.
- [ ] Solo puede voltear cartas el jugador en turno; el otro ve cada volteo en tiempo real.
- [ ] Si hay acierto, el jugador repite turno; si falla, las cartas se voltean de nuevo y el turno pasa al rival.
- [ ] Gana quien tenga más pares al completar el tablero; con los mismos pares, se declara empate.
- [ ] Si un jugador se desconecta más de 60 s, el rival gana por abandono.
- [ ] Al terminar, cualquiera puede pedir la revancha, y si el otro acepta empieza una partida nueva con el mismo rival.

### Historial y rachas

- [ ] Cada partida multijugador terminada, y cada partida en solitario de un jugador con identidad, queda guardada con todos los datos del supuesto 20.
- [ ] Puedo ver mi historial ordenado por fecha.
- [ ] Puedo ver, contra cada rival, mis victorias, derrotas, empates y racha actual.
- [ ] Al vincular una cuenta nueva conservo el historial que tenía como invitado y lo veo desde otro dispositivo.
- [ ] Al intentar vincular una cuenta que ya existe, veo cuántas partidas de invitado no se transferirán y elijo entre iniciar sesión o seguir como invitado.
- [ ] No puedo registrarme con un apodo que ya usa otro jugador registrado.

### Sin regresiones

- [ ] El modo solitario funciona igual que hoy, sin necesidad de identidad ni conexión.
- [ ] Todos los textos nuevos existen en es y en.
- [ ] Los controles nuevos se pueden usar con teclado y tienen foco visible.

## Implicaciones técnicas

- **Backend nuevo.** La app es hoy un sitio estático en Vercel. Esta funcionalidad requiere tiempo real (salas y turnos), base de datos (partidas e historial) y autenticación con identidades anónimas vinculables a una cuenta.
- **Núcleo del juego.** El reducer actual es de un solo jugador. Hay que extenderlo con turnos y pares por jugador, manteniéndolo puro y con tests.
- **Servidor autoritativo.** El servidor valida turnos, volteos y resultado, para que un cliente no pueda hacer trampa.
