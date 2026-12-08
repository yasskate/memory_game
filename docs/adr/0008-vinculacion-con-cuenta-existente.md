# ADR-0008: Vincular un invitado con una cuenta que ya existe

- Estado: Propuesto
- Fecha: 2026-12-08
- Relacionados: ADR-0007, ADR-0009, ADR-0012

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

Opción 3.

- **Enlace mágico**: el correo se conoce antes de enviarlo, así que se revisa si ya existe antes de mandarlo.
- **Google**: el correo solo se conoce en el *callback* de OAuth. Ahí el servidor detecta el conflicto, conserva la sesión anónima y redirige a la web con un estado de "cuenta existente" para mostrar la elección.
- Si elige iniciar sesión, se borra el usuario anónimo y sus partidas; sus rivales verán "Invitado eliminado" (ADR-0017).

## Consecuencias

- Se cumple la spec ("al vincular una cuenta conservo mi historial") para cuentas nuevas. La spec se actualiza para decir que con una cuenta existente no se transfiere.
- Hay que confirmar en la implementación cómo Better Auth permite interceptar ese caso: el plugin anónimo borra al usuario anónimo por defecto al vincular; existe la opción `disableDeleteAnonymousUser`.
- Los textos nuevos van en es y en.
