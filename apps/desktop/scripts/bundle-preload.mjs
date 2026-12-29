#!/usr/bin/env node
import { build } from 'vite';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// sandbox: true 的 Electron preload 只能加载受限内建模块，项目内相对依赖必须内联进单文件。
for (const entry of ['index', 'browser-page', 'about-dialog']) {
  await build({
    configFile: false,
    // 文件图标只由渲染页面加载，三个 preload 入口都不需要再复制 public 目录。
    publicDir: false,
    logLevel: 'warn',
    build: {
      lib: {
        entry: join(desktopDir, 'src', 'preload', `${entry}.cts`),
        formats: ['cjs'],
        fileName: () => `${entry}.cjs`,
      },
      outDir: join(desktopDir, 'dist', 'preload'),
      emptyOutDir: false,
      target: 'node22',
      minify: false,
      sourcemap: true,
      rollupOptions: {
        external: ['electron'],
        output: { exports: 'auto' },
      },
    },
  });
}
