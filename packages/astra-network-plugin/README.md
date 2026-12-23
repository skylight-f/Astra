# Astra 官方可选网络插件

插件是独立工作区，不是桌面宿主依赖。它只建立应用内受管本机代理，显示企业 VPN 状态，不承诺改变 VPN 路由，不启用 TUN、系统代理、DNS、全局路由或企业安全策略绕行。插件和核心需用户明确安装及启用，关闭或卸载时应由宿主管理退出。

## 正式市场发布闸

本次桌面宿主发行仅包含受限制的签名安装桥及隔离演示支持，**正式网络插件尚未开放**。宿主中的静态 `officialNetworkReleaseOpen` 默认为 false；正式构建不查询市场、不读取持久化网络配置或密钥、不启动核心。隔离演示仅在未打包的 test 实例使用一次性签名根及独立临时目录，不是正式插件或可安装证明。

另行发行并改源码开放闸门之前，必须补齐网络 worker 异常退出（进程崩溃、强制结束、宿主升级等）时对已启动核心的准确身份回收与退出验证；独立审查真实上游核心、签名密钥和对应源/许可义务；上传正式签名索引及对应架构的两个发行资产并验证远端可得性。不得使用演示签名、临时核心或环境变量放行正式版本。

## 本地构建（不下载、不启动、不发布）

先安装 Astra 工作区锁定依赖。以下命令只打包现有本机文件，不进行任何网络请求或启动核心：

```sh
pnpm --filter @astra/astra-network-plugin check:plugin
pnpm --filter @astra/astra-network-plugin package:release --arch arm64 \
  --core /absolute/path/to/reviewed-mihomo-v1.19.35-darwin-arm64 \
  --core-sha256 "<已审核原始核心的64位小写SHA-256>" \
  --sequence 1 --expires-at 2027-01-01T00:00:00.000Z \
  --signing-key /absolute/path/outside-repository/ed25519.pem \
  --out-dir /absolute/path/to/new-release-directory
```

按实际发行架构替换 `arm64` 或 `x64`；sequence 由发行者在各架构严格递增，截止日期须为未来 UTC 时间。正式 core 必须是当前架构的原始 Mach-O，不接受压缩包或脚本。签名前还必须在独立发行环境中核对来源、版本和许可证；格式检查及哈希本身不能证明输入文件来自上游或已完成审计。

生成三个相互独立的文件：`.astraplugin`（仅 HTML、JS、CSS、esbuild 产出的 Node CJS worker），原始外部 Mihomo core，以及包含两份 SHA-256/字节数、固定发行 URL、架构和过期时间的 Ed25519 签名索引。工具不访问发行仓库，不能产生发布行为。正式密钥必须与宿主已钉住的发布者公钥对应，并仅从显式指定的仓库外文件临时读取，不打印、不复制、不纳入产物。发布者须另行保管并维护对应公钥。

离线演示去掉 `--core-sha256 ... --signing-key ...`，改用 `--demo`，并使用不访问外网、与目标架构相符的隔离编译 Mach-O 模拟核心与独立临时目录。该模式每次生成一次性 Ed25519 签名，只写出演示公钥和禁止发布标识，不保存私钥；正式宿主不得信任演示公钥。演示文件不得上传。此流程不替代真实核心审计。

## 第三方许可及发行检查

- [Mihomo v1.19.35 的官方发行](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35) 对应已公开的 tag（发行页提交 `af0c8cd`），[该 tag 的许可证](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/LICENSE) 为 GNU GPL 第 3 版。不要使用其他分支的占位说明推断二进制许可。签名索引以 `GPL-3.0-only` 标记此固定核心版本。
- 核心不提交到 Astra 仓库，不放入桌面应用，也不嵌入插件 JSON。原始核心文件作为独立发布资产，并提供对应的完整 GPL 源码、许可/版权及依赖通知、准确构建脚本和任何实际补丁；如另有安装信息义务也应一并满足。仅链接上游 tag 或仅散布二进制哈希不能取代对发布二进制对应源的核验和持续可获取义务。参考 [GPLv3 第 6 条](https://www.gnu.org/licenses/gpl-3.0.html#section6)。
- 审核时从确切 tag 和提交独立构建或核对上游该架构原始二进制，记录获得渠道、构建工具链版本、依赖清单、原始及最终哈希。发布者须在相同发布位置或明确链接的等效来源提供完整对应源，并核对所有许可和校验结果后才使用正式密钥。
- `yaml@2.9.1` 的许可声明随 worker 内嵌；esbuild 只用于构建，应用运行不依赖其安装。插件源码继续遵循 Astra 的 GPL-3.0-only 许可证。
