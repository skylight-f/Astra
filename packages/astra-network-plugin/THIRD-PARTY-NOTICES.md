# 独立插件第三方依赖声明

- Phosphor Icons 2.1.10 — MIT。设置页内嵌取自桌面端已有 `@phosphor-icons/react` 的静态图标，许可及版权声明随 `index.html` 保留。上游 https://github.com/phosphor-icons/react 。

- yaml 2.9.1 — ISC。运行时 worker 打包该模块，原始许可正文随 worker 文件完整嵌入，并保留 esbuild 法律注释。上游：https://github.com/eemeli/yaml 。
- esbuild 0.28.1 — MIT。仅构建时使用，不作为运行时依赖或二进制随插件发布。上游：https://github.com/evanw/esbuild 。
- TypeScript 5.9.3 — Apache-2.0；@types/node 24.19.0 — MIT。仅类型检查/构建开发工具，不随插件运行时分发。上游分别为 https://github.com/microsoft/TypeScript 和 https://github.com/DefinitelyTyped/DefinitelyTyped 。完整版本与传递依赖以精确源码提交中的 pnpm-lock.yaml 为准。
- Mihomo v1.19.35 — GPL-3.0-only，独立上游项目，准确 tag commit `af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0`。通过上游官方发行直接下载，不嵌入、不修改、不在 AstraPlugins 重发。对应源码及许可证见 https://github.com/MetaCubeX/mihomo/tree/v1.19.35 与 https://github.com/MetaCubeX/mihomo/blob/v1.19.35/LICENSE 。

本目录 LICENSE 是本独立插件已有 GPL-3.0-only 声明的标准许可证正文，仅适用于该插件，不替换 Astra 仓库其他目录、文件的原许可证与版权。第三方既有许可及版权不变。
