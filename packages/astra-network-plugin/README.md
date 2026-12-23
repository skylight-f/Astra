# Astra 网络管理独立预览插件

0.1.4（Apple Silicon macOS、API 3）是**显式预览版**，最低宿主 0.1.146；需宿主已审核的预览入口及用户明确启用。仅创建应用内受管的本机回环 HTTP/SOCKS 代理，不修改系统代理、TUN、VPN、DNS 或全局路由。清除或禁用必须验证核心已退出。Intel 与其他平台暂不开放。预览入口受宿主自身的进程生命周期、防误导和签名门禁控制，Astra 0.1.146 可以直接更新该插件；更早的宿主版本没有可用入口。

## 导入订阅

在「扩展管理 → 插件设置 → Astra 网络管理」中输入提供方的公开 HTTPS 订阅地址。插件向原地址请求 Clash/Mihomo 格式，不改订阅参数，不跟随重定向，不使用第三方转换服务。支持内嵌 `proxies` 的 YAML，以及包含受支持节点链接的纯文本或一层 Base64。不是所有 Clash/Mihomo 协议和传输配置都可用：不会导入脚本、外部节点集、路由覆盖或关闭 TLS 校验的节点。读取失败会区分连接、证书、服务响应与内容不兼容，旧节点与代理状态保持不变。

## 构建与签名隔离

`pnpm --filter @astra/astra-network-plugin check:plugin` 检查本插件。正式构建只读取已经经独立审查、从上游取得的官方 gzip；脚本**不联网、不执行核心、不读取签名密钥、不复制官方二进制**。示例：

```sh
pnpm --filter @astra/astra-network-plugin package:release --arch arm64 \
  --core /absolute/path/to/mihomo-darwin-arm64-v1.19.35.gz \
  --out-dir /absolute/path/to/new-release-directory \
  --sequence 3 --expires-at 2027-01-10T00:00:00.000Z --unsigned
```

截止时间必须为未来 30 天内的 UTC 时间，序号由市场维护者递增，输出目录必须是仓库外的新目录。构建输出仅 `astra-network-0.1.4-darwin-arm64.astraplugin` 与 `unsigned-network-release.json`，未签名、不可安装、不可上传。索引字段包含内部通道 `experimental`、宿主/API、两级核心摘要与长度、插件摘要；许可和来源固定于官方 tag。AstraPlugins 的独立工作流按审核提交构建、收集对应源码，再由受保护的市场签名阶段使用既有可信发行 Secret（不传给 Astra 构建代码），最后公开预发布并回读校验后才更新预览索引。

离线演示将 `--unsigned` 改为 `--demo`，输入为独立临时目录中编译的原始合成 arm64 Mach-O 或其 gzip；输出额外含临时 gzip、一次性签名索引和 `DEMO-public-key.pem`。不得发布这些演示资产。宿主真实包永远不能信任演示密钥，演示只在未打包隔离测试实例使用。不需要连接真实订阅或企业 VPN。

## 上游核心及许可

Mihomo v1.19.35：[正式上游发行](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35)、[对应源码](https://github.com/MetaCubeX/mihomo/tree/v1.19.35)、[许可证](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/LICENSE)。固定上游提交 `af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0`；GPL-3.0-only。宿主自行从官方地址下载：

`https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-darwin-arm64-v1.19.35.gz`

先核验压缩文件（20,665,854 字节，SHA-256 `82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7`），再有界解压并核验 arm64 Mach-O（56,733,090 字节，SHA-256 `059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05`）。失败拒绝安装。Astra 不重发压缩包或核心、不修改上游，不包含于本插件或宿主发行资产；上游 GPL 对应源码/许可证可在上述确切版本获取。如以后 Astra 自行重发核心，须另行审查对应源码与 GPL 发行义务，不能沿用本模式的说明。

本独立插件延续其 package.json 已声明的 GPL-3.0-only，见本目录 LICENSE；不修改 Astra 仓库其他原有许可/版权。市场发行附件提供准确的插件源码提交（含锁定依赖、构建脚本、原有许可文件及本插件许可证）与签名发布证据。依赖说明见 THIRD-PARTY-NOTICES.md。
