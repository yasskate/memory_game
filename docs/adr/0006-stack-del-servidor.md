# ADR-0006: Stack del servidor

- Estado: Aceptado
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R26, R27); 2026-12-09 (imagen base, versión de Postgres y tiempos límite confirmados)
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
- **Un solo historial de migraciones:** las tablas de Better Auth se generan como esquema de Drizzle con su CLI (`@better-auth/cli generate`; a confirmar el nombre exacto con la versión fijada) y pasan por `drizzle-kit` como el resto.
- **tsup 9** empaqueta **tres** puntos de entrada con **todas** las dependencias (incluido `@memory-game/game`): `src/index.ts` (servidor), `src/migrate.ts` (migraciones) y `src/cleanup.ts` (limpieza diaria, ADR-0017). La imagen final solo copia `dist/` y `drizzle/`.

**Política de migraciones**

- **Compatibles con el servidor anterior (*expand/contract*).** El comando *pre-deploy* corre mientras el servidor anterior sigue atendiendo, así que una migración solo agrega (tablas, columnas nulas o con valor por defecto, índices). Quitar o renombrar se hace en un release posterior, cuando ningún servidor en ejecución usa lo viejo.
- **Una sola ejecución por deploy**, en el *pre-deploy*; el servidor nunca migra al arrancar.
- **Tiempos límite:** `lock_timeout` (5 s) y `statement_timeout` (60 s) en la sesión de migración, para que una migración bloqueada falle en lugar de congelar la base.
- **Si un deploy falla, se corrige hacia adelante** con una migración nueva; no se revierte el esquema.
- **Imagen base**: `node:24.11-alpine`, más liviana. Es viable porque no hay dependencias nativas: todo va en el bundle y `pg` es JavaScript puro. Si algún día entra una dependencia nativa, se cambia a `node:24.11-slim`.
- **Versión de Postgres**: la versión mayor que Railway asigne al crear la base de producción se fija también en docker-compose y en la CI (ADR-0015), para que local, CI y producción coincidan.
- **Versiones**: Drizzle sigue en 0.x y puede cambiar su API entre versiones menores. El lockfile fija las versiones exactas, y la revisión mensual (ADR-0003) las actualiza leyendo sus notas de cambios.
- **Desarrollo:** `tsx watch`; **tests:** Vitest.
- La configuración sale de variables de entorno, validadas al arrancar, y el proceso falla rápido si falta algo.

## Consecuencias

- Imagen pequeña y sin instalación en el *runtime*.
- Riesgo: alguna dependencia con `require` dinámico o binarios nativos puede no empaquetarse bien (por ejemplo, `pg-native`, que se marca como externa). El build de Docker en CI (ADR-0015) lo detecta.
- La CI ejecuta la imagen final con los tres puntos de entrada contra un Postgres efímero y prueba la actualización de migraciones desde `main` (ADR-0015).
- Hay que actualizar el borrador del PR #16 (hoy usa tsup 8 y dos puntos de entrada).
