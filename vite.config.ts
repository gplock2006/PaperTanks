import { defineConfig } from 'vite';

// base './' damit das Spiel sowohl auf GitHub Pages (Unterordner) als auch in der Desktop-App (file://) läuft
export default defineConfig({
  base: './',
  build: { outDir: 'dist', target: 'es2022' },
});
