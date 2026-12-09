# ADR-0009: Apodos

- Estado: Propuesto
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgo R23)
- Relacionados: ADR-0007, ADR-0008, ADR-0018

## Contexto

El usuario propone apodos **únicos para los registrados** y **desechables para los anónimos**. Es viable, pero hay tres huecos:

- Un invitado podría usar el apodo de un registrado y hacerse pasar por él.
- Al vincular una cuenta, el apodo del invitado puede estar ocupado.
- Google llena el nombre del usuario con el **nombre real**, que no debe mostrarse como apodo.

## Opciones consideradas

1. Todos los apodos libres (como un juego casual): se pueden suplantar.
2. Todos únicos, incluidos los anónimos: miles de invitados desechables ocupan nombres para siempre.
3. **Únicos para registrados y libres para invitados, con distintivo**: la propuesta del usuario más las piezas que faltan.

## Decisión

Opción 3:

- **Columna propia `nickname`** en el usuario (campo adicional de Better Auth), separada de `name`, para no exponer nunca el nombre real de Google.
- **Invitados**: apodo libre, no único y editable en cualquier momento. En la interfaz se muestran con el distintivo "Invitado".
- **Normalización**: antes de validar o guardar, se quitan los espacios de los extremos y se normaliza a Unicode NFC.
- **Formato**: 3–20 caracteres (contados como *code points* después de NFC); solo letras (incluidas acentuadas y ñ), números, `_` y `-`. **Sin espacios.** Hay una lista de palabras reservadas (`admin`, `invitado`, `guest`, …). El filtro de groserías queda fuera del alcance.
- **Registrados**: apodo único sin distinguir mayúsculas. La clave de unicidad es `lower(NFC(nickname))`, con un índice único parcial para usuarios no anónimos. Editable siempre que el nuevo esté libre.
- **Disponibilidad**: el endpoint que comprueba si un apodo está libre es solo orientativo. La escritura es atómica: si choca con el índice único, responde el error tipado `nickname-taken`.
- **Al vincular**: si el apodo del invitado está libre, se conserva; si no, se pide uno nuevo antes de completar la vinculación.
- **Historial**: cada partida guarda el apodo que el jugador tenía **al iniciar la partida** (`match_players.nickname`); la lista de rivales muestra el apodo **actual**, porque se identifica por id.

## Consecuencias

- Migración propia sobre la tabla de usuarios de Better Auth para el índice parcial.
- Endpoint para comprobar si un apodo está disponible y para cambiarlo.
- Las reglas de formato se validan con los esquemas de ADR-0018.
