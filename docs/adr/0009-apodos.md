# ADR-0009: Apodos

- Estado: Aceptado
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgo R23); 2026-12-09 (suplantación, alfabeto, frecuencia de cambio, groserías y apodo sugerido)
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
- **Invitados**: apodo no único y editable en cualquier momento, pero **no pueden usar el apodo de un registrado** (misma consulta al índice de unicidad), para evitar suplantaciones. En la interfaz se muestran con el distintivo "Invitado".
- **Normalización**: antes de validar o guardar, se quitan los espacios de los extremos y se normaliza a Unicode NFC.
- **Formato**: 3–20 caracteres (contados como *code points* después de NFC); solo **letras latinas** (a–z, incluidas á, é, í, ó, ú, ü y ñ, en mayúscula o minúscula), números, `_` y `-`. **Sin espacios.** Se excluyen otros alfabetos para que nadie registre un apodo que se vea idéntico a otro con letras parecidas (por ejemplo, una "ѕ" cirílica). Hay una lista de palabras reservadas (`admin`, `invitado`, `guest`, …). El filtro de groserías queda fuera del alcance por ahora: los apodos solo los ve el rival, sin rankings públicos.
- **Registrados**: apodo único sin distinguir mayúsculas. La clave de unicidad es `lower(NFC(nickname))`, con un índice único parcial para usuarios no anónimos. Se puede cambiar **una vez cada 30 días**, si el nuevo está libre.
- **Disponibilidad**: el endpoint que comprueba si un apodo está libre es solo orientativo. La escritura es atómica: si choca con el índice único, responde el error tipado `nickname-taken`.
- **Apodo sugerido**: la primera vez que se pide el apodo, el campo viene lleno con una sugerencia aleatoria y editable, y un botón genera otra.
  - Se arma **en el navegador**, sin llamar al servidor, combinando un animal, un adjetivo y un número de dos dígitos, en el idioma de la interfaz: "ZorroVeloz42" en español, "SwiftFox42" en inglés.
  - Las listas viven junto a las traducciones (`translations.ts`) y se eligen para que toda combinación cumpla el formato (máximo 20 caracteres, sin espacios). Los animales son los de las cartas del juego. En español se usan adjetivos sin género gramatical (Veloz, Feliz, Audaz, Valiente, Ágil…), para que siempre concuerden.
  - Con unos 30 animales, 20 adjetivos y 90 números hay unas 54 000 combinaciones. La sugerencia pasa por las mismas validaciones que un apodo escrito a mano: si coincide con el de un registrado o una palabra reservada, se genera otra.
- **Al vincular**: si el apodo del invitado está libre, se conserva; si no, se pide uno nuevo antes de completar la vinculación.
- **Historial**: cada partida guarda el apodo que el jugador tenía **al iniciar la partida** (`match_players.nickname`); la lista de rivales muestra el apodo **actual**, porque se identifica por id.

## Consecuencias

- Migración propia sobre la tabla de usuarios de Better Auth para el índice parcial.
- Endpoint para comprobar si un apodo está disponible y para cambiarlo.
- Las reglas de formato se validan con los esquemas de ADR-0018.
