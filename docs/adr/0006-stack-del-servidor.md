# ADR-0006: Stack del servidor

- Estado: Propuesto
- Fecha: 2026-12-08
- Relacionados: ADR-0003, ADR-0005, ADR-0012, ADR-0018

## Contexto

El servidor expone una API HTTP pequeña, las conexiones Socket.IO y el acceso a Postgres, y se despliega como imagen Docker en Railway.

## Opciones consideradas

- **HTTP:** Fastify (ligero, tipado, logs con pino integrados) vs. Express (más conocido, menos tipado y más lento) vs. Hono (orientado a *edge*, menos maduro con Socket.IO).
- **Acceso a datos:** Drizzle (SQL tipado, migraciones SQL versionadas) vs. Prisma (motor binario, imagen más pesada) vs. SQL a mano (sin tipos).
- **Empaquetado:** bundle completo con tsup (la imagen no lleva `node_modules`) vs. compilar con `tsc` e instalar dependencias de producción en la imagen.

## Decisión

- **Fastify 5** para HTTP y como servidor de Socket.IO.
- **Drizzle ORM** con el driver `pg`; migraciones SQL generadas con `drizzle-kit` y versionadas en `apps/server/drizzle/`.
- **tsup 9** empaqueta `src/index.ts` y `src/migrate.ts` con **todas** las dependencias (incluido `@memory-game/game`). La imagen final solo copia `dist/` y `drizzle/`.
- **Desarrollo:** `tsx watch`; **tests:** Vitest.
- La configuración sale de variables de entorno, validadas al arrancar, y el proceso falla rápido si falta algo.

## Consecuencias

- Imagen pequeña y sin instalación en el *runtime*.
- Riesgo: alguna dependencia con `require` dinámico o binarios nativos puede no empaquetarse bien (por ejemplo, `pg-native`, que se marca como externa). El build de Docker en CI (ADR-0015) lo detecta.
- Hay que actualizar el borrador del PR #16 (hoy usa tsup 8).
