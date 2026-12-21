import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
export default defineConfig({
  base: './', publicDir: false,
  server: { host: '0.0.0.0', allowedHosts: true },
  preview: { host: '0.0.0.0', allowedHosts: true },
  plugins: [VitePWA({ registerType: 'autoUpdate', manifest: {
    name: 'Inventaire DSP', short_name: 'Inventaire', description: 'Inventaire hors connexion des colis au dépôt.',
    lang: 'fr-FR', start_url: './', scope: './', display: 'standalone', background_color: '#eff5fc', theme_color: '#eff5fc'
  }, workbox: { globPatterns: ['**/*.{js,css,html,png,webmanifest}'], navigateFallback: 'index.html' } })]
});
