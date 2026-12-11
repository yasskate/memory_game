import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { versionFile } from './build/versionFile'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), versionFile()],
})
