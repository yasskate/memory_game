# ADR-0019: Duración y revocación de sesiones

- Estado: Aceptado
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgo R4); 2026-12-10 (duración para ambos tipos de sesión, alcance y aviso al invitado)
- Relacionados: ADR-0007, ADR-0010, ADR-0011, ADR-0017

## Contexto

ADR-0007 promete que un invitado conserva su identidad en su navegador, pero no dice cuánto dura la sesión. Better Auth vence las sesiones a los 7 días por defecto, y un invitado no tiene forma de volver a iniciar sesión: si su sesión vence, su identidad, su historial y sus rachas se pierden para siempre.

Además, Socket.IO autentica una sola vez, al conectarse. Si después se cierra o se revoca la sesión, el socket seguiría jugando con una identidad que ya no es válida.

## Opciones consideradas

1. **Duración por defecto (7 días).** Un invitado que vuelve a la semana siguiente pierde todo.
2. **Sin vencimiento.** Las sesiones robadas o abandonadas valen para siempre.
3. **6 meses, renovados con el uso (elegida, decidida por el usuario).** Quien juega con cierta regularidad no la pierde nunca, y las abandonadas vencen.

## Decisión

- **Duración:** las sesiones, de invitados y de registrados, duran 6 meses y se renuevan con el uso (vencimiento deslizante), con las opciones de sesión de Better Auth (`session.expiresIn` y `session.updateAge`; a confirmar los nombres con la versión fijada).
- **Invitado con la sesión vencida:** su identidad se pierde para siempre; al volver, es un jugador nuevo. Sus datos se borran a los 6 meses de inactividad (ADR-0017). Para que no le tome por sorpresa, al terminar su **tercera partida versus** el invitado ve un banner discreto, no un modal: "Crea una cuenta para no perder tu historial", con un botón para vincular y la opción de cerrarlo. Si lo cierra, no reaparece en 30 días. El estado del banner se guarda en el navegador, a través de `progressStorage`.
- **Fuera del alcance**: "cerrar sesión en todos los dispositivos". Mientras tanto, borrar la cuenta revoca todas sus sesiones, y Better Auth permite agregarlo después sin cambiar el diseño.
- **Sockets:**
  - Se autentican en el *handshake* con la sesión.
  - Cuando una sesión se revoca o el usuario cierra sesión, el servidor desconecta los sockets de esa sesión.
  - En conexiones largas, el servidor revalida la sesión cada 10 minutos y desconecta los sockets cuya sesión ya no es válida.
- **Sesión revocada a mitad de partida:** se trata como una desconexión: 60 s de gracia y, si no vuelve con una sesión válida, pierde por abandono (ADR-0011).
- **Errores:** un fallo de autenticación usa el error tipado `unauthorized`, distinto de `version-unsupported` (ADR-0014), para que la web muestre lo correcto: pedir el apodo o iniciar sesión, en lugar de recargar.

## Consecuencias

- Un invitado activo no pierde su identidad; uno que no vuelve en 6 meses la pierde, y su limpieza coincide con ese plazo.
- La revalidación periódica añade una consulta por conexión cada 10 minutos; es despreciable a esta escala.
- Cerrar sesión no puede sacar a nadie de una partida, porque está bloqueado durante una partida activa (ADR-0008). Una sesión solo se revoca a mitad de partida por causas externas, como el borrado de la cuenta, y entonces aplican las reglas de desconexión.
- Pendiente: configurar la duración en Better Auth (fase 4) y la revalidación de sockets (fase 5).
