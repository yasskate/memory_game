# ADR-0020: Alerta de gasto por workspace, sin límite duro

- Estado: Aceptado
- Fecha: 2026-12-12
- Reemplaza: la decisión de gasto de ADR-0018 ("alerta al llegar a 8 USD y límite duro en 10 USD") y la instrucción equivalente en los pasos manuales de ADR-0016. Ambos ADR conservan su texto original como registro histórico.
- Relacionados: ADR-0002, ADR-0016, ADR-0018

## Contexto

ADR-0018 decidió una alerta de gasto en 8 USD y un límite duro en 10 USD, suponiendo que se configuraban por proyecto. Al crear el proyecto `memo-clash` (fase 3b) se comprobó que en Railway **la alerta y el límite son por workspace**, y el workspace del usuario también contiene el proyecto "Huitzillin Server". Un límite duro detiene los servicios de todo el workspace al alcanzarse, así que uno de 10 USD podía apagar también Huitzillin.

## Opciones consideradas

1. **Alerta en 8 USD y límite duro más alto (por ejemplo, 20 USD)**, que cubra ambos proyectos.
   - A favor: hay un tope de gasto.
   - En contra: el tope sigue pudiendo apagar ambos proyectos.
2. **Solo alerta, sin límite duro.**
   - A favor: nada se apaga solo.
   - En contra: el gasto no tiene tope automático; depende de reaccionar al correo.
3. **Alerta en 8 USD y límite duro en 10 USD**, como en ADR-0018, aceptando que puede detener Huitzillin.

## Decisión

Opción 2 (decisión del usuario, 2026-12-12): **alerta por correo al llegar a 8 USD en el mes, sin límite duro**, configurada en el workspace "Yasser Batas's Projects" con `railway usage limit set --target workspace --soft 8`.

## Consecuencias

- Ningún servicio de Memo Clash ni de Huitzillin se detiene por gasto.
- El usuario es responsable de reaccionar a la alerta: revisar el consumo con `railway usage` y apagar lo que haga falta.
- La alerta cubre el gasto de **todo** el workspace, no solo de Memo Clash.
- El resto de ADR-0018 (validación, cuotas, logs y monitoreo) sigue vigente.
