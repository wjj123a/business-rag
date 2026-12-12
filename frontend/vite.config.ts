import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/',
  plugins: [react()],
  server: {
    proxy: { '/api': { target: process.env.VITE_API_TARGET || 'http://127.0.0.1:8000', ws: true } },
  },
  build: { chunkSizeWarningLimit: 1500, license: { fileName: 'third-party-licenses.txt' } },
})
