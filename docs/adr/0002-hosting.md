# ADR-0002: Frontend en Vercel; servidor y Postgres en Railway

- Estado: Aceptado
- Fecha: 2026-12-07
- Revisado: 2026-12-09 (planes, uso no comercial y región)
- Relacionados: ADR-0010, ADR-0014, ADR-0016

## Contexto

El frontend ya se despliega en Vercel como sitio estático. El servidor necesita conexiones WebSocket de larga duración y una base de datos, y el usuario ya tiene cuenta en Railway.

## Opciones consideradas

1. **Frontend en Vercel; servidor y Postgres en Railway.**
   - A favor: el deploy del frontend no cambia y se conservan los previews; Railway corre contenedores con WebSockets y ofrece Postgres.
   - En contra: dos plataformas que despliegan por separado (ver ADR-0014) y dos dominios (ver ADR-0010).
2. **Todo en Railway.**
   - A favor: una sola plataforma y deploys atómicos.
   - En contra: se pierden los previews de Vercel.

## Decisión

Opción 1. El servidor se despliega en Railway como imagen Docker; Postgres es el servicio administrado de Railway.

- **Planes**: Vercel **Hobby** y Railway **Hobby**.
- **Uso no comercial.** El plan Hobby de Vercel solo admite proyectos personales y no comerciales. Si el memorama se monetiza (anuncios, pagos o patrocinio), el frontend pasa a Vercel Pro.
- **Región**: el servidor y Postgres de todos los entornos van en **US East (Virginia)**, la región más cercana a los jugadores, que están en su mayoría en México y Latinoamérica. Cada volteo hace un viaje de ida y vuelta al servidor (ADR-0004). El frontend no depende de la región, porque Vercel lo sirve desde su red global.

## Consecuencias

- Hay que coordinar versiones entre web y servidor (ADR-0014).
- La sesión requiere subdominios del mismo sitio (ADR-0010).
- Railway Hobby cobra por consumo con un crédito mensual incluido. Con dos entornos (ADR-0016) hay dos Postgres y dos servidores, así que hay que vigilar el gasto con los límites y alertas de ADR-0018.
- Lo que el plan Hobby permite en respaldos de Postgres y en días de logs condiciona ADR-0017 y ADR-0018.
- Lo que el plan Hobby de Vercel permite para dar acceso a staging condiciona ADR-0016.
