import process from 'node:process'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const { PORT = '3001' } = loadEnv(mode, '.', '')
  const apiProxyTarget =
    process.env.API_PROXY_TARGET ?? `http://127.0.0.1:${PORT}`

  return {
    devtools: {
      apply: 'serve',
    },
    plugins: [react()],
    server: {
      proxy: {
        '/api': apiProxyTarget,
      },
    },
  }
})
