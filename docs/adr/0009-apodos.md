# ADR-0009: Apodos

- Estado: Propuesto
- Fecha: 2026-12-08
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
- **Registrados**: apodo único sin distinguir mayúsculas (índice único parcial sobre `lower(nickname)` para usuarios no anónimos), editable siempre que el nuevo esté libre.
- **Formato**: 3–20 caracteres; letras (incluidas acentuadas), números, `_` y `-`. Hay una lista de palabras reservadas (`admin`, `invitado`, `guest`, …). El filtro de groserías queda fuera del alcance.
- **Al vincular**: si el apodo del invitado está libre, se conserva; si no, se pide uno nuevo antes de completar la vinculación.
- **Historial**: cada partida guarda el apodo que tenía en ese momento (`match_players.nickname`); la lista de rivales muestra el apodo **actual**, porque se identifica por id.

## Consecuencias

- Migración propia sobre la tabla de usuarios de Better Auth para el índice parcial.
- Endpoint para comprobar si un apodo está disponible y para cambiarlo.
- Las reglas de formato se validan con los esquemas de ADR-0018.
