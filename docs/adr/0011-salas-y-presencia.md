# ADR-0011: Salas en memoria y presencia de los jugadores

- Estado: Propuesto. El aviso con cuenta regresiva de 1 minuto lo decidió el usuario; lo que pasa al terminar esa cuenta es una propuesta.
- Fecha: 2026-12-08
- Relacionados: ADR-0005, ADR-0007, ADR-0012

## Contexto

Una partida en curso cambia varias veces por segundo y necesita temporizadores (espera tras un fallo, gracia por desconexión). Hay que decidir dónde vive ese estado y qué ve cada jugador cuando el otro no está.

## Opciones consideradas para el estado de la sala

1. **En memoria, en una sola instancia del servidor.**
   - A favor: simple y rápido.
   - En contra: un reinicio corta las partidas en curso; no escala horizontalmente.
2. **En Redis.**
   - A favor: sobrevive reinicios y permite varias instancias.
   - En contra: un servicio más que pagar y operar, sin necesidad a esta escala.

## Decisión

**Estado**

- Opción 1, con una réplica del servidor.
- La invitación se guarda en Postgres al crearse, así que el link sobrevive a reinicios.
- La partida en curso vive en memoria. Si el servidor se reinicia a mitad de partida, la partida queda `cancelled` y no cuenta en el historial.

**Presencia**

- **Cada dispositivo es un jugador.** Sin cuenta, abrir el link en otro dispositivo cuenta como otro jugador. Con cuenta, el mismo usuario retoma su asiento y la conexión anterior se cierra.
- **El retador espera en la sala** con su link y el texto "Esperando a tu rival".
- **El retador no está cuando llega el invitado** (cerró la app o se desconectó antes de empezar): el invitado ve "El retador salió de la sala. Esperemos 1 minuto a ver si tiene el valor de enfrentarte", con una cuenta regresiva de 60 s. En inglés: "The challenger left the room. Let's give them 1 minute to find the courage to face you." El texto final se ajusta en la implementación.
  - Si el retador vuelve antes de que termine la cuenta, la partida empieza.
  - Al terminar la cuenta, el invitado ve "No apareció" con dos acciones: "Seguir esperando" (el reto sigue abierto hasta su vencimiento de 24 h) o "Crear mi propio reto". No se registra resultado, porque la partida no empezó.
- **Desconexión durante la partida**: 60 s de gracia (`DISCONNECT_GRACE_MS`). El rival ve un aviso con cuenta regresiva. Al vencer, pierde por abandono quien se desconectó.
- `room:leave` durante la partida es abandono inmediato.

## Consecuencias

- Los deploys de Railway cortan las partidas en curso de la instancia anterior. Es aceptable a esta escala; si deja de serlo, se pasa a Redis.
- Hace falta un evento de presencia para la espera inicial, además del de la partida: `opponent:presence` con `graceEndsAt` cubre ambos casos.
- Los textos nuevos van en es y en.
