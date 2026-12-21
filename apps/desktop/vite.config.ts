import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** 普通渲染模块按此体积分块；有初始化依赖的运行库单独保留完整共享模块。 */
const rendererChunkTargetBytes = 360 * 1024;

export default defineConfig(({ command }) => ({
  root: '.',
  // Electron 打包后通过 file:// 加载 index.html，必须使用相对资源路径，避免 /assets 指向磁盘根目录导致白屏。
  base: './',
  // 启动入口含一次性宿主初始化，不可作为 Fast Refresh 边界重复执行。
  plugins: [react(command === 'serve' ? { exclude: /\/src\/renderer\/main\.tsx$/ } : {})],
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    // 保留匹配构建的错误栈映射，不向运行时脚本添加 sourceMappingURL。
    sourcemap: 'hidden',
    rolldownOptions: {
      output: {
        codeSplitting: {
          maxSize: rendererChunkTargetBytes,
          groups: [
            {
              // Vite 预加载助手也要独立，避免它把 Markdown 等业务运行库重新带回启动入口。
              name: 'startup-runtime',
              test: /(?:src[\\/]renderer[\\/]bootstrap\.ts$|vite\/preload-helper\.js$)/u,
              priority: 110,
            },
            {
              name: 'react-runtime',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/u,
              priority: 100,
            },
            {
              // 启动路径共享的轻量主题辅助单独成块，避免与按需任务/组件库运行库合并后被首屏带入。
              name: 'accent-color-runtime',
              test: /src[\\/]renderer[\\/]ui[\\/]accentColor\.ts$/u,
              priority: 106,
            },
            {
              // 组件库与 Markdown 共用的浮层/样式/时间基础库独立成块，避免按需运行库互相拖入首屏。
              name: 'ui-vendor-runtime',
              test: /node_modules[\\/](?:@floating-ui[\\/][^\\/]+|clsx|stylis|dayjs)[\\/]/u,
              priority: 105,
              maxSize: 2 * 1024 * 1024,
            },
            {
              // 会话资源解析与 Markdown 渲染共用的轻量解析器，不与完整 Markdown 渲染运行库合并。
              name: 'markdown-parser',
              test: /node_modules[\\/](?:markdown-it(?:-[^\\/]+)?|linkify-it|mdurl|uc\.micro|entities|punycode\.js)[\\/]/u,
              priority: 98,
              maxSize: 2 * 1024 * 1024,
            },
            {
              // 会话正文与文件预览共用同一 Markdown 渲染运行时，保持其内部模块在同一代码包中。
              name: 'markdown-runtime',
              test: /node_modules[\\/](?:markstream-react|markstream-core|stream-markdown-parser)[\\/]/u,
              priority: 95,
              maxSize: 2 * 1024 * 1024,
            },
            {
              // Mermaid 共享模块之间含初始化依赖，拆分会在首次加载时调用尚未初始化的函数。
              // 只合并主入口与共享模块，各图表类型继续按需加载，避免把所有图表放入首屏。
              name: 'mermaid-runtime',
              test: /node_modules[\\/]mermaid[\\/]dist[\\/](?:mermaid\.core\.mjs$|chunks[\\/]mermaid\.core[\\/]chunk-[^\\/]+\.mjs$)/u,
              priority: 94,
              maxSize: 2 * 1024 * 1024,
            },
            {
              // CodeMirror 与 Lezer 存在双向运行时引用，必须保持同一分块，避免体积拆分后构造器尚未初始化。
              name: 'code-editor-runtime',
              test: /node_modules[\\/](?:codemirror|@codemirror[\\/][^/]+|@lezer[\\/][^/]+|crelt|style-mod|w3c-keyname)[\\/]/u,
              priority: 96,
              // maxSize 依据压缩前模块体积切分；2 MiB 会把最终约 1.1 MiB 的运行时拆成循环依赖分块。
              // 提高内部切分阈值后，产物仍低于仓库 2 MiB 的实际单文件门禁，同时保证构造器初始化顺序。
              maxSize: 8 * 1024 * 1024,
            },
            {
              // sortable 在模块加载时读取 core 的 KeyboardCode，避免 utilities 与两者拆分后形成初始化环。
              name: 'dnd-kit-runtime',
              test: /node_modules[\\/]@dnd-kit[\\/]/u,
              priority: 96,
              maxSize: 2 * 1024 * 1024,
            },
            {
              // 下拉、表格和弹层共用键盘与动效模块，避免按体积拆入业务块后形成初始化环。
              name: 'tl-design-runtime',
              test: /node_modules[\\/](?:@skylight-f[\\/]tl-design|@ant-design[\\/][^\\/]+|@rc-component[\\/][^\\/]+)[\\/]/u,
              priority: 89,
              maxSize: 8 * 1024 * 1024,
            },
            {
              name: 'icon-runtime',
              test: /node_modules[\\/]@phosphor-icons[\\/]react[\\/]/u,
              priority: 80,
            },
            {
              name: 'vendor-runtime',
              test: /node_modules[\\/]/u,
              priority: 20,
            },
          ],
        },
      },
    },
  },
}));
