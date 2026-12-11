import { defineConfig } from 'vite';

// Service worker (manifest "type": "module"). Built after the content script,
// into the same dist/ folder, so it must not empty it.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome120',
    minify: false,
    lib: {
      entry: 'src/background.ts',
      formats: ['es'],
      fileName: () => 'background.js',
    },
  },
});
