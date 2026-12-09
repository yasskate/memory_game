# ADR-0007: Identidad: invitado primero, cuenta opcional

- Estado: Aceptado
- Fecha: 2026-12-07
- Revisado: 2026-12-09 (Better Auth, formas de inicio de sesión y proveedor de correo confirmados)
- Relacionados: ADR-0008, ADR-0009, ADR-0010, ADR-0019

## Contexto

Quien abre un link de WhatsApp debe poder jugar sin registrarse. Pero el historial y las rachas necesitan una identidad estable, y la spec pide verlos desde cualquier dispositivo una vez que el jugador tiene cuenta.

## Opciones consideradas

1. Invitado primero y cuenta opcional después.
2. Solo invitado, ligado al dispositivo.
3. Cuenta obligatoria para jugar en línea.
4. Código de recuperación, sin cuenta.

## Decisión

Opción 1, con **Better Auth** en el servidor:

- **Plugin anónimo**: al crear o aceptar el primer reto se crea un usuario anónimo, con el apodo que elige el jugador.
- **Google** y **enlace mágico por correo** (enviado con Resend) para vincular una cuenta.
- **Cada dispositivo sin cuenta es un jugador distinto.** No se intenta reconocer al mismo humano en dos dispositivos; solo una cuenta vinculada une dispositivos.
- El modo solitario no exige identidad.
- **Better Auth** es gratuito, de código abierto, corre en el servidor y guarda los datos en el Postgres propio. El caso de cuenta existente se valida con la prueba de concepto de ADR-0008; si falla, se reevalúa ese ADR, no esta decisión.
- **Formas de iniciar sesión**: solo Google y enlace mágico por correo. Apple (requiere una cuenta de Apple Developer de pago) y GitHub o Discord quedan fuera por ahora.
- **Correo**: Resend, con el dominio `eyasser-batas.dev` verificado, enviando desde una dirección como `no-reply@eyasser-batas.dev`. Su plan gratuito alcanza con los límites de ADR-0018; el límite exacto se confirma al crear la cuenta.
- La duración y la revocación de sesiones están en ADR-0019.

## Consecuencias

- Sin cuenta, el historial vive solo en ese navegador y se pierde si se borran sus datos.
- La vinculación con una cuenta que ya existe se define en ADR-0008, y los apodos en ADR-0009.
- La sesión viaja en cookie y requiere los subdominios de ADR-0010.
