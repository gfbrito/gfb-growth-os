import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/**
 * Carimba o public/sw.js copiado para dist/ com:
 *  - BUILD_ID: hash dos arquivos gerados. Muda a cada deploy com código novo, então o
 *    navegador instala o service worker novo e o app mostra "Nova versão disponível".
 *  - SHELL_ASSETS: JS/CSS de entrada citados no index.html (guardados na instalação).
 */
function pwaBuildStamp(): Plugin {
  let outDir = 'dist'
  return {
    name: 'gfb-pwa-build-stamp',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    writeBundle(_options, bundle) {
      const swPath = resolve(outDir, 'sw.js')
      const htmlPath = resolve(outDir, 'index.html')
      if (!existsSync(swPath) || !existsSync(htmlPath)) return
      const html = readFileSync(htmlPath, 'utf8')
      const hash = createHash('sha256')
      for (const name of Object.keys(bundle).sort()) hash.update(name)
      hash.update(html)
      const buildId = hash.digest('hex').slice(0, 12)
      const shell = Array.from(new Set(Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), (m) => m[1])))
      const sw = readFileSync(swPath, 'utf8')
        .replace("'__GFB_BUILD_ID__'", JSON.stringify(buildId))
        .replace('/* __GFB_SHELL_ASSETS__ */ []', JSON.stringify(shell))
      writeFileSync(swPath, sw)
    },
  }
}

export default defineConfig({
  plugins: [react(), pwaBuildStamp()],
  build: {
    rollupOptions: {
      // 1C.2: /conectar é uma página à parte (HTML próprio), com política de segurança própria no nginx.
      input: { main: resolve(__dirname, 'index.html'), conectar: resolve(__dirname, 'conectar.html') },
    },
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '^/s/.*': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '^/l/.*': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
})
