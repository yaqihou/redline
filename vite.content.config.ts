import { defineConfig } from 'vite';

// Content script: injected on demand with chrome.scripting.executeScript({ files }),
// which cannot load ES modules, so it is bundled as one self-contained IIFE.
export default defineConfig({
  publicDir: 'public',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    minify: false,
    sourcemap: false,
    lib: {
      entry: 'src/content/index.ts',
      name: 'Redline',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
});
