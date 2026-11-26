/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { visualizer } from 'rollup-plugin-visualizer'

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // Генерируем stats.html только при запуске с флагом --mode analyze
    mode === 'analyze' && visualizer({ open: true, filename: 'stats.html' }),
  ].filter(Boolean),
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-3d',
              test: /node_modules[\\/](three|@react-three|camera-controls)/,
              priority: 20,
            },
            {
              name: 'vendor-xlsx',
              test: /node_modules[\\/]xlsx/,
              priority: 15,
            },
            {
              name: 'vendor-react',
              test: /node_modules[\\/](react|react-dom|scheduler)/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
}))
