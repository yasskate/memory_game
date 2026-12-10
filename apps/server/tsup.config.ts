import { defineConfig } from 'tsup'

// Bundle everything (the shared game package and npm dependencies) into dist/,
// so the runtime image needs no node_modules (ADR-0006).
export default defineConfig({
  entry: ['src/index.ts', 'src/migrate.ts', 'src/cleanup.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: [/.*/],
  // Optional native bindings that pg only loads when present.
  external: ['pg-native'],
  // Bundled CommonJS dependencies still call require(); give ESM output one.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
})
