import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { mockApi } from './mock/api-mock.ts'

// The FastAPI backend (uvicorn) serves the API on :5000.
const BACKEND = 'http://127.0.0.1:5000'

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  // `npm run dev:mock` serves fixture data instead of proxying to the backend.
  plugins: [react(), tailwindcss(), mode === 'mock' && mockApi()],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
  server: {
    port: 5173,
    proxy: { '/api': BACKEND },
  },
}))
