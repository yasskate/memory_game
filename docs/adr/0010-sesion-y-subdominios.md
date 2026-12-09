# ADR-0010: Sesión con cookies en subdominios del mismo sitio

- Estado: Aceptado
- Fecha: 2026-12-07
- Revisado: 2026-12-09 (nombre del juego, subdominios y protección contra CSRF)
- Relacionados: ADR-0002, ADR-0007, ADR-0016

## Contexto

`*.vercel.app` y `*.up.railway.app` son sitios distintos, así que una cookie de sesión del servidor sería de terceros, y Safari (entre otros) la bloquea. El usuario es dueño de `eyasser-batas.dev`.

## Opciones consideradas

1. **Subdominios propios**, para que la cookie sea del mismo sitio.
2. **Token *bearer*** guardado en `localStorage`: funciona sin dominio, pero complica el OAuth de Google y expone el token a cualquier script de la página.

## Decisión

Opción 1:

- **Nombre del juego: Memo Clash.** Los subdominios usan `memo-clash`:
  - Producción: web en `memo-clash.eyasser-batas.dev` (Vercel) y API en `api.memo-clash.eyasser-batas.dev` (Railway).
  - Los dominios de staging siguen el mismo patrón (ADR-0016).
  - Se eligió después de buscar nombres parecidos: "Brain Wars", "MindClash" y "Project Memory War" ya existen con formatos de duelo similares; "Memo Clash" no aparece con ese nombre exacto. No se revisaron registros de marcas, lo que es aceptable para un proyecto no comercial (ADR-0002).
- **Cookie de sesión**: `HttpOnly`, `Secure`, `SameSite=Lax`, **sin** atributo `Domain` (solo la recibe el host del API) y con el prefijo `__Secure-`, que obliga al navegador a enviarla solo por HTTPS.
- **CORS**: la web llama con `credentials: 'include'`. El servidor responde con credenciales solo para `WEB_ORIGIN`, y Socket.IO valida el mismo origen.
- **Protección contra peticiones falsificadas (CSRF)**, sin tokens extra:
  - `SameSite=Lax` impide que la cookie viaje en peticiones originadas desde otros sitios.
  - Toda petición que modifica algo, y toda conexión de Socket.IO, se rechaza si la cabecera `Origin` no es la de la web. Better Auth lo hace con su lista de orígenes de confianza, y el resto del API aplica la misma regla.
- `.dev` exige HTTPS: ambos lados usan los certificados automáticos de su plataforma.

## Consecuencias

- Los previews de Vercel en `*.vercel.app` no comparten sitio con el API: ahí solo funciona el modo solitario.
- Hay que crear registros DNS para cada subdominio (ADR-0016).
- El juego se renombra de "Memorama" a "Memo Clash" (título, traducciones y etiquetas para compartir) en un PR propio, antes de publicar el multijugador. Una vez que circulen links de invitación, cambiar el subdominio los rompería.
