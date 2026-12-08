# ADR-0010: Sesión con cookies en subdominios del mismo sitio

- Estado: Aceptado
- Fecha: 2026-12-07
- Relacionados: ADR-0002, ADR-0007, ADR-0016

## Contexto

`*.vercel.app` y `*.up.railway.app` son sitios distintos, así que una cookie de sesión del servidor sería de terceros, y Safari (entre otros) la bloquea. El usuario es dueño de `eyasser-batas.dev`.

## Opciones consideradas

1. **Subdominios propios**, para que la cookie sea del mismo sitio.
2. **Token *bearer*** guardado en `localStorage`: funciona sin dominio, pero complica el OAuth de Google y expone el token a cualquier script de la página.

## Decisión

Opción 1:

- Producción: web en `memorama.eyasser-batas.dev` (Vercel) y API en `api.memorama.eyasser-batas.dev` (Railway). Los dominios de staging se definen en ADR-0016.
- Cookie de sesión `HttpOnly`, `Secure`, `SameSite=Lax`, **sin** atributo `Domain`, así que solo la recibe el host del API.
- La web llama con `credentials: 'include'`. El servidor responde CORS con credenciales solo para `WEB_ORIGIN`, y Socket.IO valida el mismo origen.
- `.dev` exige HTTPS: ambos lados usan los certificados automáticos de su plataforma.

## Consecuencias

- Los previews de Vercel en `*.vercel.app` no comparten sitio con el API: ahí solo funciona el modo solitario.
- Hay que crear registros DNS para cada subdominio (ADR-0016).
