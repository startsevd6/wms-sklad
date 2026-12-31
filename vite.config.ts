/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { visualizer } from 'rollup-plugin-visualizer'

export default defineConfig(({ mode }) => ({
  // GitHub Pages публикует проект в подпапке /wms-sklad/.
  base: process.env.VERCEL ? '/' : mode === 'production' ? '/wms-sklad/' : '/',
  plugins: [
    react(),
    mode === 'analyze' && visualizer({ open: true, filename: 'stats.html' }),
  ].filter(Boolean),
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-3d', test: /node_modules[\\/](three|@react-three|camera-controls)/, priority: 20 },
            { name: 'vendor-xlsx', test: /node_modules[\\/]xlsx/, priority: 15 },
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler)/, priority: 10 },
          ],
        },
      },
    },
  },
}))
