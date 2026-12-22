import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';

/** Compressed copies made once at build time, so a small server never compresses on the fly. */
const precompress = {
  name: 'precompress',
  apply: 'build',
  closeBundle() {
    const visit = (directory) => {
      for (const name of readdirSync(directory)) {
        const file = join(directory, name);
        if (statSync(file).isDirectory()) visit(file);
        else if (/\.(js|css|html|json|svg|webmanifest)$/.test(name) && statSync(file).size > 1024) {
          const content = readFileSync(file);
          writeFileSync(`${file}.br`, brotliCompressSync(content, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: content.length } }));
          writeFileSync(`${file}.gz`, gzipSync(content, { level: 9 }));
        }
      }
    };
    visit(join(import.meta.dirname, 'dist'));
  },
};

export default defineConfig({
  root: import.meta.dirname,
  // The security policy forbids data: fonts and scripts, so nothing is inlined.
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  plugins: [precompress],
  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },
});
