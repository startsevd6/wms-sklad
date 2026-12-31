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
  resolve: {
    // Three's published bundle is monolithic; its supported source entry lets Rollup split
    // the renderer and scene primitives without changing the app-facing `three` imports.
    alias: [{ find: /^three$/, replacement: 'three/src/Three.js' }],
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-three-shaders', test: /node_modules[\\/]three[\\/]src[\\/]renderers[\\/]shaders[\\/]/, priority: 40 },
            { name: 'vendor-three-webgl', test: /node_modules[\\/]three[\\/]src[\\/]renderers[\\/]webgl[\\/]/, priority: 35 },
            { name: 'vendor-three-renderer', test: /node_modules[\\/]three[\\/]src[\\/]renderers[\\/]/, priority: 30 },
            { name: 'vendor-three-primitives', test: /node_modules[\\/]three[\\/]src[\\/](core|cameras|geometries|lights|materials|math|objects|textures)[\\/]/, priority: 25 },
            { name: 'vendor-three', test: /node_modules[\\/]three[\\/]src[\\/]/, priority: 20 },
            { name: 'vendor-r3f', test: /node_modules[\\/]@react-three[\\/](fiber|drei)[\\/]/, priority: 20 },
            { name: 'vendor-3d-utils', test: /node_modules[\\/](camera-controls|maath|meshline|troika-three-text)[\\/]/, priority: 15 },
            { name: 'vendor-xlsx', test: /node_modules[\\/]xlsx/, priority: 15 },
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler)/, priority: 10 },
          ],
        },
      },
    },
  },
}))
