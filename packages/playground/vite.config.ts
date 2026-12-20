import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';

const shim = (name: string) => fileURLToPath(new URL(`./src/shims/${name}.ts`, import.meta.url));

// the compiler expects node, so point its imports at our browser stand-ins
const shims = {
  'node:crypto': shim('crypto'),
  'node:events': shim('events'),
  'node:fs': shim('fs'),
  'node:path': shim('path'),
  'node:url': shim('url'),
  'node:worker_threads': shim('worker-threads')
};

export default defineConfig({
  base: '/playground/',
  plugins: [preact(), vanillaExtractPlugin()],
  resolve: {
    alias: shims
  },
  worker: {
    format: 'es'
  },
  build: {
    target: 'es2022'
  }
});
