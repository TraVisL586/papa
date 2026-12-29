import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  root: fileURLToPath(new URL('./src/frontend/', import.meta.url)),
  server: {
    proxy: {
      '/api': {
        target: process.env.PAPA_API_ORIGIN || 'http://127.0.0.1:3000',
        changeOrigin: false,
        ws: true,
        configure(proxy) {
          proxy.on('proxyRes', (proxyRes) => {
            const contentType = proxyRes.headers['content-type']
            if (typeof contentType === 'string' && contentType.includes('text/event-stream')) {
              proxyRes.headers['cache-control'] = 'no-cache'
              proxyRes.headers['x-accel-buffering'] = 'no'
            }
          })
        },
      },
    },
  },
  build: {
    outDir: fileURLToPath(new URL('./dist/frontend/', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (
              id.includes('/react/') ||
              id.includes('/react-dom/') ||
              id.includes('/scheduler/')
            ) {
              return 'react-vendor'
            }
            if (
              id.includes('react-markdown') ||
              id.includes('remark-gfm') ||
              id.includes('micromark') ||
              id.includes('mdast') ||
              id.includes('hast') ||
              id.includes('unist') ||
              id.includes('unified') ||
              id.includes('vfile')
            ) {
              return 'markdown'
            }
            if (id.includes('/zod/')) {
              return 'zod'
            }
          }
          if (id.includes('/src/frontend/src/features/demo/')) {
            return 'demo'
          }
          return undefined
        },
      },
    },
  },
})
