import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const { PORT = '3001' } = loadEnv(mode, '.', '')

  return {
    devtools: {
      apply: 'serve',
    },
    plugins: [react()],
    server: {
      proxy: {
        '/api': `http://127.0.0.1:${PORT}`,
      },
    },
  }
})
