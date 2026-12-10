# ADR-0008: Vincular un invitado con una cuenta que ya existe

- Estado: Aceptado; su implementación depende de la prueba de concepto descrita abajo.
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R1, R2, R3, R5, R20); 2026-12-09 (vencimiento, conteo del aviso y cierre de sesión)
- Relacionados: ADR-0007, ADR-0009, ADR-0011, ADR-0012, ADR-0017, ADR-0019

## Contexto

Un invitado que vincula una cuenta **nueva** conserva su historial: sus filas pasan del usuario anónimo al registrado.

El problema es cuando la cuenta **ya existe** (por ejemplo, la persona ya tenía cuenta en otro dispositivo). Fusionar ambos historiales tiene un caso roto: si el invitado y esa cuenta jugaron entre sí, la partida quedaría con el mismo usuario en los dos asientos, y sus estadísticas contra sí mismo no tienen sentido.

## Opciones consideradas

1. **Fusionar siempre**, excluyendo o borrando las partidas consigo mismo.
   - A favor: no se pierde nada más.
   - En contra: lógica compleja y casos borde difíciles de probar, para un caso poco frecuente.
2. **Bloquear y avisar** (propuesta del usuario): si la cuenta ya existe, no se fusiona y se avisa que esa cuenta ya está asignada.
   - A favor: simple, sin casos borde.
   - En contra: no dice qué pasa con las partidas del invitado ni cómo seguir.
3. **Bloquear, avisar y dejar elegir con información** (mejora de la opción 2): se avisa cuántas partidas tiene el invitado en este dispositivo y que **no** se van a transferir, y se ofrecen dos acciones: "Iniciar sesión con esa cuenta" (se descartan las partidas del invitado) o "Seguir como invitado".
   - A favor: igual de simple que la opción 2, pero la pérdida es explícita y la decisión es del jugador.
   - En contra: el invitado pierde esas partidas si elige iniciar sesión.

## Decisión

Opción 3, con estas reglas:

**Requisito previo: prueba de concepto.** Antes de implementar este ADR se hace una prueba contra la versión fijada de Better Auth que cubra: cuenta nueva, cuenta existente, cancelar la elección, apodo ocupado (ADR-0009) y fallos a mitad del proceso. Debe demostrar que la sesión anónima se conserva hasta que el jugador elige. Si la prueba falla, este ADR se revisa antes de seguir.

**Enlace mágico**

- La solicitud del enlace responde siempre igual, exista o no el correo, para que nadie pueda averiguar quién tiene cuenta.
- La elección de "cuenta existente" solo se muestra **después** de verificar el correo (al abrir el enlace). Queda ligada a la sesión anónima original, es de un solo uso y vence a los 15 minutos.
- Si el enlace se abre en otro navegador, ahí solo se inicia sesión; no se infiere ninguna vinculación con el invitado del navegador original.

**Google**

- El correo solo se conoce en el *callback* de OAuth. Ahí el servidor detecta el conflicto, conserva la sesión anónima y redirige a la web con un estado de "cuenta existente" (mismas reglas: ligado a la sesión, un solo uso, 15 minutos).

**El aviso**

Cuenta **todas** las partidas del invitado en ese dispositivo, versus y solitario: aunque las versus sigan en el historial de sus rivales, el jugador las pierde de su propio historial. Ejemplo: "Tienes 12 partidas como invitado en este dispositivo. Si inicias sesión con esta cuenta, no se transferirán."

Si los 15 minutos vencen sin elegir, no pasa nada: el jugador sigue como invitado y puede intentarlo de nuevo.

**Durante una partida**

- No se puede vincular ni cambiar de cuenta mientras el jugador tiene una partida activa; la web muestra un mensaje traducido ("Termina tu partida para vincular tu cuenta").

**Qué pasa con los datos del invitado**

| | Vincula una cuenta **nueva** | Inicia sesión con una cuenta **existente** |
|---|---|---|
| Partidas guardadas | Se reasignan a la cuenta nueva | Las partidas versus compartidas se **conservan anonimizadas** (ADR-0017); sus partidas en solitario se borran |
| Retos abiertos en espera | Se conservan y se reasignan | Se cancelan |
| Cola local de partidas en solitario | El servidor reasigna las ya enviadas; las pendientes se envían con la cuenta nueva | Se descarta |
| Usuario anónimo | Pasa a ser la cuenta (sin borrado) | Se borra según ADR-0017 |

**Cerrar sesión**

- Quien tiene cuenta y cierra sesión deja el dispositivo **sin identidad**. Si después crea o acepta un reto, se crea un invitado nuevo. Para recuperar su historial, vuelve a iniciar sesión.
- Cerrar sesión se bloquea durante una partida activa, igual que vincular.
- Los invitados no tienen "Cerrar sesión", porque perderían su identidad para siempre. Solo pueden borrarla a propósito con "Borrar mis datos" (ADR-0017), con una confirmación previa.

## Consecuencias

- Se cumple la spec ("al vincular una cuenta conservo mi historial") para cuentas nuevas. La spec dice que con una cuenta existente no se transfiere.
- Las partidas del invitado no desaparecen del historial de sus rivales: quedan como "Invitado eliminado".
- Bloquear la vinculación durante una partida evita que la sala quede con una identidad que ya no existe.
- Dependencia de Better Auth: el plugin anónimo borra al usuario anónimo por defecto al vincular; la opción `disableDeleteAnonymousUser` y la conservación de la sesión se validan en la prueba de concepto.
- Los textos nuevos van en es y en.
