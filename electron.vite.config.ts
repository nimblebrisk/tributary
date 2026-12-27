import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

/** Built pages may only load their own files. Development needs looser rules for live reload. */
const contentSecurityPolicy = {
  name: 'content-security-policy',
  apply: 'build' as const,
  transformIndexHtml: () => [
    {
      tag: 'meta',
      injectTo: 'head-prepend' as const,
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:"
      }
    }
  ]
}

const alias = { '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)) }

export default defineConfig({
  // The licences of the libraries in each part go into the installers.
  main: { resolve: { alias }, build: { license: { fileName: 'licenses.md' } } },
  // A sandboxed preload script has to be CommonJS.
  preload: {
    resolve: { alias },
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: { resolve: { alias }, build: { license: { fileName: 'licenses.md' } }, plugins: [react(), contentSecurityPolicy] }
})
