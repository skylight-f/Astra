# Astra 网络管理独立预览插件

0.1.5 适用于 Apple Silicon macOS，需要支持 API 4 的 Astra 0.1.162 或更新宿主。请从已审核的预览入口安装签名版本并手动启用。宿主兼容旧版 API 3 插件，安装新宿主不会替换已安装的插件。

## 使用范围

导入订阅后，在「分流规则」中保存要使用代理的公网域名，再选择使用范围并启动。运行中修改节点、规则或范围后需点击「应用切换」。监听端口变更需停止后重新启动。代理不会随应用自动启动。

- **仅 Astra 使用**是新配置的默认值。命中规则的 Astra 受管请求通过带随机认证的回环 HTTP 端口转发。其他请求沿用原有网络设置。
- **共享给系统**需要确认并按 macOS 提示授权。当前 Wi-Fi 或以太网临时使用自动代理配置（PAC）。支持系统代理的应用可使用放行域名，其他目标保留原路径。可兼容普通本机静态代理，遇到既有自动配置、远程代理或无法保留的设置会拒绝覆盖。停止时只恢复仍属于本次共享的设置。
- **手动配置**保留本机 HTTP/SOCKS 混合端口，其他应用可手动连接。旧配置升级时保持此模式。

三种模式都只监听本机回环，不修改 TUN、VPN 或 DNS。切换期间现有连接可能断开。

## 节点检测与故障转移

在「节点」中可检测单个节点、全部节点或当前筛选结果，也可中途取消。延迟只计到节点的 TCP 握手耗时，不含 DNS、代理认证和目标站点耗时。结果在内存中保留，5 分钟后标为过期。地址无法按规则核验时不会发起连接。

自动故障转移默认关闭。启用后仅在代理运行且没有待应用配置时巡检，每 30 秒检查一次当前节点。可选用已放行域名追加 HTTPS HEAD 检查。连续 3 次失败后，在同一订阅中限时检测备用节点，复查原节点后才尝试延迟最低的可达备选。切换失败会尝试恢复原配置，两次切换至少相隔 2 分钟。自动切换保留首选节点，可手动切回。列表检测和单次 HTTPS 检查不计入连续失败。

## 导入订阅

在「扩展管理 → 插件设置 → Astra 网络管理」中输入提供方的公开 HTTPS 订阅地址。插件向原地址请求 Clash/Mihomo 格式，不改订阅参数，不跟随重定向，不使用第三方转换服务。支持内嵌 `proxies` 的 YAML，以及包含受支持节点链接的纯文本或一层 Base64。不是所有 Clash/Mihomo 协议和传输配置都可用：不会导入脚本、外部节点集、路由覆盖或关闭 TLS 校验的节点。读取失败会区分连接、证书、服务响应与内容不兼容，旧节点与代理状态保持不变。

## 构建与签名隔离

`pnpm --filter @astra/astra-network-plugin check:plugin` 检查本插件。正式构建只读取已经经独立审查、从上游取得的官方 gzip；脚本**不联网、不执行核心、不读取签名密钥、不复制官方二进制**。示例：

```sh
pnpm --filter @astra/astra-network-plugin package:release --arch arm64 \
  --core /absolute/path/to/mihomo-darwin-arm64-v1.19.35.gz \
  --out-dir /absolute/path/to/new-release-directory \
  --sequence 4 --expires-at 2027-01-10T00:00:00.000Z --unsigned
```

截止时间必须为未来 30 天内的 UTC 时间，序号由市场维护者递增，输出目录必须是仓库外的新目录。构建输出仅 `astra-network-0.1.5-darwin-arm64.astraplugin` 与 `unsigned-network-release.json`，未签名、不可安装、不可上传。索引字段包含内部通道 `experimental`、宿主/API、两级核心摘要与长度、插件摘要；许可和来源固定于官方 tag。AstraPlugins 的独立工作流按审核提交构建、收集对应源码，再由受保护的市场签名阶段使用既有可信发行 Secret（不传给 Astra 构建代码），最后公开预发布并回读校验后才更新预览索引。

离线演示将 `--unsigned` 改为 `--demo`，输入为独立临时目录中编译的原始合成 arm64 Mach-O 或其 gzip；输出额外含临时 gzip、一次性签名索引和 `DEMO-public-key.pem`。不得发布这些演示资产。宿主真实包永远不能信任演示密钥，演示只在未打包隔离测试实例使用。不需要连接真实订阅或企业 VPN。

## 上游核心及许可

Mihomo v1.19.35：[正式上游发行](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35)、[对应源码](https://github.com/MetaCubeX/mihomo/tree/v1.19.35)、[许可证](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/LICENSE)。固定上游提交 `af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0`；GPL-3.0-only。宿主自行从官方地址下载：

`https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-darwin-arm64-v1.19.35.gz`

先核验压缩文件（20,665,854 字节，SHA-256 `82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7`），再有界解压并核验 arm64 Mach-O（56,733,090 字节，SHA-256 `059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05`）。失败拒绝安装。Astra 不重发压缩包或核心、不修改上游，不包含于本插件或宿主发行资产；上游 GPL 对应源码/许可证可在上述确切版本获取。如以后 Astra 自行重发核心，须另行审查对应源码与 GPL 发行义务，不能沿用本模式的说明。

本独立插件延续其 package.json 已声明的 GPL-3.0-only，见本目录 LICENSE；不修改 Astra 仓库其他原有许可/版权。市场发行附件提供准确的插件源码提交（含锁定依赖、构建脚本、原有许可文件及本插件许可证）与签名发布证据。依赖说明见 THIRD-PARTY-NOTICES.md。
