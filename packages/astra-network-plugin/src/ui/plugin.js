/* global document, window, URL */
'use strict';

// iframe 只与 Astra 宿主交换白名单消息，不直接访问网络或系统。
(() => {
  const protocol = 'astra-network-v1';
  const methods = new Set([
    'getState',
    'loadSubscription',
    'refreshSubscription',
    'renameSubscription',
    'deleteSubscription',
    'loadExample',
    'selectNode',
    'probeNodes',
    'cancelProbes',
    'setScope',
    'setFailover',
    'setRules',
    'setPort',
    'apply',
    'start',
    'stop',
    'diagnose',
    'explainRule',
    'testConnection',
  ]);
  const phases = new Set(['idle', 'ready', 'starting', 'running', 'stopping', 'error']);
  const scopeNames = { astra: 'Astra', system: 'System', manual: 'Manual' };
  const healthLabels = { unknown: 'unchecked', checking: 'checking', reachable: 'reachable', timeout: 'timedOut', unreachable: 'unreachable', unverified: 'unverified', stale: 'stale' };
  const ruleKeys = ['publicDomains', 'enterpriseDomains', 'enterpriseCidrs'];
  const $ = (id) => document.getElementById(id);
  const copy = {
    'zh-CN': {
      refresh: '刷新状态',
      proxyTitle: '本机代理',
      selectedNode: '所选节点',
      activeNode: '在用节点',
      listenPort: '监听端口',
      start: '启动代理',
      stop: '停止代理',
      apply: '应用更改',
      diagnose: '运行检查',
      portHelp: '其他本机应用可使用这些地址。端口监听正常不代表外网可达。',
      subscriptionsTitle: '订阅',
      subscriptionsHelp: '支持内嵌节点的 Clash / Mihomo YAML 和部分节点链接列表（含 Base64）。仅提取兼容节点，忽略订阅中的规则、策略组和 DNS 设置。',
      subscriptionName: '订阅名称（可选）',
      subscriptionLabel: 'HTTPS 订阅地址',
      subscriptionHelp: '地址始终隐藏。导入成功后清空输入框，失败时仅保留在此处供重试，取消或关闭页面即清空。',
      importTitle: '导入订阅',
      import: '导入',
      fillDemoSubscription: '填入演示订阅地址',
      example: '加载离线演示节点',
      demoSubscriptionHelp: '仅离线样例验证，不使用真实订阅；导入的外部演示节点不代表可连接。',
      nodesTitle: '节点',
      nodesHelp: '延迟为 TCP 建连耗时，5 分钟后过期。运行中选定其他节点后，点击「应用更改」切换。',
      nodeStatus: '状态',
      nodeOrder: '排序',
      originalOrder: '订阅顺序',
      fastestFirst: '低延迟优先',
      failedFirst: '异常优先',
      allStatus: '全部',
      reachable: '可达',
      unreachable: '不可达',
      unavailable: '异常',
      unverified: '地址未通过校验',
      timedOut: '连接超时',
      unchecked: '待检测',
      checking: '检测中',
      stale: '已过期',
      tcpLatency: 'TCP 延迟',
      lastChecked: '最近检测',
      actions: '操作',
      probeOne: '检测',
      probeAll: '检测全部节点',
      probeFiltered: '检测筛选结果',
      cancelProbes: '取消检测',
      failoverTitle: '自动故障转移',
      failoverHelp: '运行时每 30 秒检测当前节点。连续失败 3 次后，从同一订阅中选取本轮可达且延迟最低的备用节点。切换后冷却 2 分钟。',
      failoverHttps: '每次还会通过代理向所选域名发送 HTTPS HEAD，备用节点也须通过检查。',
      failoverTcp: '只测 TCP 建连，无法判断认证或网站访问是否正常。',
      failoverMethod: '巡检方式',
      tcpOnly: '仅 TCP 建连',
      fo_off: '已关闭',
      fo_waiting: '等待启动',
      fo_healthy: '正常',
      fo_paused: '待应用，已暂停',
      fo_checking: '巡检中',
      fo_failed: '连续失败',
      fo_localError: '本机代理异常，请诊断',
      fo_searching: '正在检测备用节点',
      fo_noCandidate: '暂无可用备用节点',
      fo_switching: '转移中',
      fo_rollback: '切换失败，已尝试恢复',
      cooling: '冷却中',
      returnPreferred: '切回首选',
      backupActive: '正在使用备用节点',
      noBackup: '当前订阅没有其他节点可用作备用。',
      filterSubscription: '订阅来源',
      searchNodes: '搜索节点、协议或订阅',
      locateSelected: '定位所选',
      locateActive: '定位在用',
      checksCancelled: '已取消检测，保留已完成的结果。',
      allSubscriptions: '全部订阅',
      otherNodes: '其他 / 演示节点',
      testTitle: 'HTTPS 检查',
      testHelp: '通过在用节点发送一次 HTTPS HEAD 请求，不跟随跳转、不读取正文，也不触发节点切换。',
      testDemo: '演示模式不访问外网，可使用本机诊断。',
      testInactive: '启动代理后即可检查连接。',
      testNoDomains: '当前生效的规则中没有可检查的公网域名。',
      testChoose: '选择已放行的公网域名',
      configureRules: '添加公网域名',
      viewNodes: '查看节点',
      matchingNodes: '显示',
      noMatchingNodes: '没有符合筛选条件的节点。',
      testRun: '检查连接',
      testReceived: '已收到 HTTPS 响应',
      testHttpError: '目标返回错误状态，不代表业务访问成功。',
      testTime: '本次请求耗时',
      testFailed: 'HTTPS 检查未取得响应',
      portTitle: '本机监听端口',
      portSettingsHelp: '仅监听 127.0.0.1，端口范围 1024–65535。运行中修改端口需要停止后重新启动。',
      savePort: '保存端口',
      resetPort: '还原',
      rulesTitle: '分流规则',
      rulesHelp: '企业域名和直接访问的企业网段 IP 优先拒绝。上游 DNS 仍可能将已放行的域名解析到企业地址，请避免放行包含内网服务的域名后缀。',
      enterpriseDomains: '企业域名',
      enterpriseCidrs: '企业网段',
      publicDomains: '公网域名',
      reject: '拒绝',
      proxy: '允许经代理',
      addRule: '添加规则',
      removeRule: '移除',
      defaultRule: '默认未匹配的请求',
      saveRules: '保存规则',
      resetRules: '撤销修改',
      explainTitle: '检查分流规则',
      explainHelp: '按已保存的规则查看域名或 IP 的处理方式。仅在本机匹配，不发起网络请求。',
      explain: '查看命中',
      scopeTitle: '使用范围',
      scopeAstra: '仅 Astra',
      scopeSystem: '共享给系统',
      scopeManual: '手动配置',
      hintAstra: '包括内置浏览器。仅代理已放行的域名，不更改系统设置。',
      hintSystem: '确认后为当前 Wi-Fi 或以太网设置自动代理。仅对支持系统代理的应用生效，停止后恢复。',
      hintManual: '仅开放本机 HTTP / SOCKS5 端口。Astra 和其他应用需手动配置。',
      routingTitle: '分流范围',
      scopeText: '仅代理明确放行的公网域名，其他流量沿用原路径。直接发给本机代理的未匹配请求会被拒绝。不会自动启动或修改系统 DNS、TUN 和 VPN。',
      missingRules: '启动前，先在分流规则中放行要访问的公网域名。',
      scopeSaved: '使用范围已保存。',
      connecting: '正在连接 Astra 宿主…',
      disconnected: '请在 Astra 内打开插件，然后刷新状态。',
      readyDemo: '演示模式 · 离线样例，不使用真实订阅',
      waiting: '连接中',
      stateUnverified: '状态未确认',
      idle: '未启动',
      ready: '未启动',
      starting: '启动中',
      running: '运行中',
      stopping: '停止中',
      error: '运行异常',
      noNodes: '暂无节点',
      operationBusy: '正在处理，请稍候…',
      badPort: '请输入 1024–65535 的整数端口。',
      operationFailed: '操作未完成，请刷新状态后重试。',
      timeout: '宿主响应超时，请刷新状态。',
      loaded: '已导入订阅。',
      exampleLoaded: '已加载演示节点。',
      nodeChanged: '已保存节点选择。',
      rulesSaved: '分流规则已保存。',
      portSaved: '监听端口已保存。',
      diagnoseOk: '本机诊断完成。',
      diagnoseFailed: '诊断发现问题。',
      pending: '有待应用的更改，当前连接仍使用原配置。',
      portPending: '监听端口已更改，请停止代理后重新启动。',
      activeUnchanged: '切换未完成；宿主确认原节点仍在运行。',
      unknownNode: '节点详情未读取',
      selected: '已选',
      active: '在用',
      select: '选择',
      refreshSubscription: '刷新订阅',
      rename: '重命名',
      remove: '移除',
      cancel: '取消',
      renameTitle: '重命名订阅',
      removeTitle: '移除订阅',
      removeHint: '移除此订阅及其待用节点。若原节点正在运行，将继续使用现有配置，直到明确应用其他配置或停止代理。',
      renameHint: '仅修改订阅名称，不会重新读取订阅地址。',
      nameRequired: '请输入订阅名称。',
      refreshed: '订阅已刷新。',
      renamed: '订阅名称已保存。',
      removed: '订阅已移除。',
      lastRefresh: '上次更新',
      never: '尚无成功刷新',
      imported: '已导入',
      skipped: '已跳过',
      duplicates: '已去重',
      subscriptionFailed: '刷新失败，保留旧数据',
      subscriptionUnknown: '订阅操作结果未确认，请先刷新状态核对已有订阅，确认后再手动重试。',
      subscriptionExists: '此订阅已存在；请在订阅列表刷新。',
      subscriptionLimit: '订阅数量或节点配置已达上限。',
      subscriptionNameInvalid: '请输入有效的 1–80 个字符订阅名称。',
      subscriptionSaveFailed: '无法安全保存配置，原配置未变更。请检查宿主状态后重试。',
      subscriptionSaveUnconfirmed: '配置保存未确认，请重新打开插件并核对订阅列表。',
      subscriptionNoChange: '订阅未更新。请刷新状态核对列表后重试。',
      subscriptionFeedbackPending: '正在读取订阅，请稍候…',
      ASTRA_SUB_ADDRESS: '订阅地址无效。请使用提供方的公网 HTTPS 订阅链接。',
      ASTRA_SUB_DESTINATION: '订阅目标不是可核验的公网地址，已拒绝。请使用提供方明确公开的订阅地址。',
      ASTRA_SUB_DNS: '无法解析订阅服务域名。请核对链接并检查本机 DNS 或网络后重试。',
      ASTRA_SUB_NETWORK: '无法连接订阅服务器。请检查网络是否可达，稍后重试。',
      ASTRA_SUB_TLS: '订阅服务 HTTPS 证书无法核验。请联系提供方确认正确地址或证书。',
      ASTRA_SUB_TIMEOUT: '订阅服务响应超时。请检查网络、服务状态后重试。',
      ASTRA_SUB_AUTH: '订阅服务拒绝访问。请核对订阅是否已过期，必要时续订或获取新链接。',
      ASTRA_SUB_REDIRECT: '订阅服务要求跳转，已拒绝。请向提供方获取最终公网 HTTPS 订阅链接。',
      ASTRA_SUB_RATE_LIMIT: '订阅服务限制读取频率。请稍后重试。',
      ASTRA_SUB_NOT_FOUND: '订阅服务未找到此链接。请核对链接是否已失效或更换。',
      ASTRA_SUB_SERVER: '订阅服务暂时异常。请稍后重试或联系提供方。',
      ASTRA_SUB_HTTP: '订阅服务返回非正常状态。请核对正确的订阅链接或联系提供方。',
      ASTRA_SUB_WEBPAGE: '返回的是网页而不是订阅数据。请使用提供方的实际订阅链接，不是登录或套餐页面。',
      ASTRA_SUB_EMPTY: '订阅内容为空。请确认订阅有效且至少有可用节点。',
      ASTRA_SUB_TOO_LARGE: '订阅内容超过本机安全限制。请向提供方获取较小的订阅列表。',
      ASTRA_SUB_FORMAT: '订阅格式无法识别。请使用内嵌节点的 Clash/Mihomo YAML 或受支持的节点链接列表。',
      ASTRA_SUB_UNSUPPORTED: '未发现受支持的安全节点。请向提供方确认节点协议和配置是否兼容。',
      ASTRA_SUB_REFERENCES: '订阅包含间接节点引用。请使用含内嵌节点的 Clash/Mihomo 输出；不会自动请求间接地址。',
      ASTRA_SUB_ENCODING: '无法解码订阅数据。请使用提供方的标准 Clash/Mihomo 或节点链接输出。',
      ASTRA_SUB_CANCELLED: '订阅读取已取消。可再次手动导入或刷新。',
      savedRules: '已保存规则',
      activeRules: '生效中的规则',
      unsavedRules: '有未保存修改',
      noRules: '未添加规则',
      requiredRule: '请输入域名或 CIDR。',
      ruleEntryHelp: '可一次粘贴多条规则，每行一条。按 Enter 继续添加，⌘ / Ctrl + Enter 保存。',
      ruleLimit: '每组最多 512 条、32,768 个字符。请减少规则后重试。',
      rulePasted: '已填入 {count} 条规则，请核对后保存。',
      invalidDomain: '请输入完整域名，例如 example.com 或 .example.com，不含协议、端口或路径。',
      invalidCidr: '请输入带前缀长度的 IPv4 或 IPv6 网段，例如 10.0.0.0/8。',
      explainMissing: '请输入域名或 IP。',
      explainResult: '命中解释',
      reasonEnterpriseDomain: '企业域名优先拒绝',
      reasonEnterpriseCidr: '企业网段优先拒绝',
      reasonNonPublic: '非公网目的地拒绝',
      reasonPublicDomain: '命中明确公网域名',
      reasonDefaultReject: '未命中允许规则，默认拒绝',
      dnsNotResolved: '未进行 DNS 查询，仅按输入名称和 no-resolve 规则判断；实际企业 IP 或 split DNS 路径未知。',
      matchingRule: '命中规则',
      ariaSettings: '网络配置',
      demoNodeWarning: '该演示节点不代表真实连接。',
      plannedPort: '计划端口',
      preferredNode: '首选节点',
      pendingNode: '待切换节点',
      changeNode: '更换节点',
      chooseNode: '选择节点',
      chooseHint: '请选择要使用的节点。',
      firstStep: '先导入订阅，获取可用节点。',
      applying: '正在应用',
      diagnostics: '连接诊断',
      diagnoseTitle: '本机检查',
      diagnoseHelp: '检查监听端口和本机代理协议。检查失败时，插件会尝试停止代理。',
      configuredEndpoint: '仅限本机',
      authPort: '仅限本机，需认证',
      formatTitle: '支持的格式',
      privacyTitle: '地址与隐私',
      settingsTitle: '设置',
      resetFilters: '清除筛选',
      viewRules: '查看分流规则',
      missingPendingRules: '新的使用范围需要先放行公网域名。现有代理仍在运行。',
      readyHint: '已保存 {count} 条公网域名规则，启动后生效。',
      runningHint: '当前使用 {count} 条公网域名规则，其他请求沿用原有网络设置。',
      draftHint: '有未保存的修改。代理只会使用已保存的配置。',
      startSaved: '按已保存配置启动',
      applySaved: '应用已保存配置',
      pendingChanges: '{changes}已更改，应用后生效。',
      unconfirmedHint: '请刷新状态，确认本机代理是否在运行。',
      scopeUnknown: '连接 Astra 后可查看和更改使用范围。',
      publicHint: 'example.com 仅匹配该域名，.example.com 同时匹配其子域名。',
      renameLabel: '订阅名称',
      offline: '未连接',
      manualNoDomains: '端口可以启动。当前没有放行的公网域名，代理会拒绝未匹配的请求。',
      noSelection: '尚未选择',
      unconfirmedRules: '规则状态未确认',
      diagnoseInactive: '启动后可检查本机端口和代理协议。',
      checkingState: '正在读取代理状态…',
      activeSubscription: '所选节点来源',
    },
    'en-US': {
      refresh: 'Refresh status',
      proxyTitle: 'Local proxy',
      selectedNode: 'Selected node',
      activeNode: 'Active node',
      listenPort: 'Listener port',
      start: 'Start proxy',
      stop: 'Stop proxy',
      apply: 'Apply changes',
      diagnose: 'Run check',
      portHelp: 'Local apps can use these addresses. An open port alone does not confirm internet access.',
      subscriptionsTitle: 'Subscriptions',
      subscriptionsHelp: 'Import compatible nodes from Clash / Mihomo YAML with embedded nodes or supported link lists, including Base64. Subscription rules, groups and DNS settings are ignored.',
      subscriptionName: 'Subscription name (optional)',
      subscriptionLabel: 'HTTPS subscription URL',
      subscriptionHelp: 'The URL stays masked. The field clears on success. Failed URLs stay only in this field until you cancel or close the page.',
      importTitle: 'Import subscription',
      import: 'Import',
      fillDemoSubscription: 'Fill demo subscription URL',
      example: 'Load offline example nodes',
      demoSubscriptionHelp: 'Offline fixtures only; no real subscriptions. Imported demo nodes are not evidence of connectivity.',
      nodesTitle: 'Nodes',
      nodesHelp: 'TCP latency expires after 5 minutes. While running, select a different node and choose Apply changes to switch.',
      nodeStatus: 'Status',
      nodeOrder: 'Sort',
      originalOrder: 'Subscription order',
      fastestFirst: 'Lowest latency',
      failedFirst: 'Issues first',
      allStatus: 'All',
      reachable: 'Reachable',
      unreachable: 'Unreachable',
      unavailable: 'Issues',
      unverified: 'Unverified address',
      timedOut: 'Timed out',
      unchecked: 'Unchecked',
      checking: 'Checking',
      stale: 'Expired',
      tcpLatency: 'TCP latency',
      lastChecked: 'Last checked',
      actions: 'Actions',
      probeOne: 'Check',
      probeAll: 'Check all nodes',
      probeFiltered: 'Check filtered nodes',
      cancelProbes: 'Cancel checks',
      failoverTitle: 'Automatic failover',
      failoverHelp: 'Checks the active node every 30 seconds. After 3 consecutive failures, switches to the fastest reachable backup checked in the same subscription. Waits 2 minutes between switches.',
      failoverHttps: 'Also sends a proxied HTTPS HEAD to the selected domain. A backup must pass this check too.',
      failoverTcp: 'TCP alone cannot verify authentication or website access.',
      failoverMethod: 'Health check method',
      tcpOnly: 'TCP only',
      fo_off: 'Off',
      fo_waiting: 'Waiting to start',
      fo_healthy: 'Healthy',
      fo_paused: 'Paused until applied',
      fo_checking: 'Checking',
      fo_failed: 'Consecutive failures',
      fo_localError: 'Local issue. Run diagnostics.',
      fo_searching: 'Checking backups',
      fo_noCandidate: 'No reachable backup',
      fo_switching: 'Switching',
      fo_rollback: 'Switch failed. Recovery attempted.',
      cooling: 'Cooldown',
      returnPreferred: 'Use preferred node',
      backupActive: 'Using backup',
      noBackup: 'This subscription has no other nodes for failover.',
      filterSubscription: 'Subscription source',
      searchNodes: 'Search nodes, protocols or subscriptions',
      locateSelected: 'Find selected',
      locateActive: 'Find active',
      checksCancelled: 'Checks cancelled. Completed results have been kept.',
      allSubscriptions: 'All subscriptions',
      otherNodes: 'Other / demo nodes',
      testTitle: 'HTTPS check',
      testHelp: 'Send one HTTPS HEAD through the active node without following redirects, reading the body or triggering failover.',
      testDemo: 'Demo mode does not access the internet. Use local diagnostics.',
      testInactive: 'Start the proxy to check connectivity.',
      testNoDomains: 'No public domain is available in the active rules.',
      testChoose: 'Choose an allowed domain',
      configureRules: 'Add public domain',
      viewNodes: 'View nodes',
      matchingNodes: 'Showing',
      noMatchingNodes: 'No nodes match the current filters.',
      testRun: 'Check connection',
      testReceived: 'Received HTTPS response',
      testHttpError: 'The target returned an error status; this is not application success.',
      testTime: 'This request took',
      testFailed: 'HTTPS check did not receive a response',
      portTitle: 'Local listener port',
      portSettingsHelp: 'Listens on 127.0.0.1 only. Choose a port from 1024 to 65535. Restart the proxy to apply a port change.',
      savePort: 'Save port',
      resetPort: 'Reset',
      rulesTitle: 'Routing rules',
      rulesHelp:
        'Enterprise domains and literal IPs in enterprise ranges are denied first. Upstream DNS may still resolve an allowed name to a private address. Allow only approved public domains and avoid suffixes shared with internal services.',
      enterpriseDomains: 'Enterprise domains',
      enterpriseCidrs: 'Enterprise ranges',
      publicDomains: 'Public domains',
      reject: 'Reject',
      proxy: 'Allow via proxy',
      addRule: 'Add rule',
      removeRule: 'Remove',
      defaultRule: 'Unmatched requests',
      saveRules: 'Save rules',
      resetRules: 'Discard changes',
      explainTitle: 'Check routing rules',
      explainHelp: 'See how saved rules handle a domain or IP. This local check sends no network request.',
      explain: 'Explain match',
      scopeTitle: 'Scope',
      scopeAstra: 'Astra only',
      scopeSystem: 'Share with macOS',
      scopeManual: 'Manual',
      hintAstra: 'Includes the built-in browser. Only allowed domains use the proxy. System settings stay unchanged.',
      hintSystem: 'With approval, set an automatic proxy for the current Wi-Fi or Ethernet connection. Only apps using system settings are affected. Stopping restores those settings.',
      hintManual: 'Open local HTTP and SOCKS5 ports. Configure Astra and other apps manually.',
      routingTitle: 'Routing scope',
      scopeText: 'Only allowed public domains are proxied. Other traffic keeps its route. The proxy rejects unmatched requests sent to it directly. No automatic startup or changes to DNS, TUN or VPN.',
      missingRules: 'Allow a public domain in routing rules before starting.',
      scopeSaved: 'Scope saved.',
      connecting: 'Connecting to the Astra host…',
      disconnected: 'Open the plugin inside Astra and refresh its status.',
      readyDemo: 'Demo mode · Offline examples only',
      waiting: 'Connecting',
      stateUnverified: 'Status unconfirmed',
      idle: 'Stopped',
      ready: 'Stopped',
      starting: 'Starting',
      running: 'Running',
      stopping: 'Stopping',
      error: 'Error',
      noNodes: 'No nodes',
      operationBusy: 'Working…',
      badPort: 'Enter an integer port from 1024–65535.',
      operationFailed: 'Action could not be completed. Refresh and retry.',
      timeout: 'Host response timed out. Refresh status.',
      loaded: 'Subscription imported.',
      exampleLoaded: 'Example nodes loaded.',
      nodeChanged: 'Node selection saved.',
      rulesSaved: 'Routing rules saved.',
      portSaved: 'Listener port saved.',
      diagnoseOk: 'Local diagnosis complete.',
      diagnoseFailed: 'Diagnostics found a problem.',
      pending: 'Changes pending. The current connection still uses the previous configuration.',
      portPending: 'Stop and restart the proxy to use the new port.',
      activeUnchanged: 'Switch incomplete; the host confirms the original node remains active.',
      unknownNode: 'Node details unavailable',
      selected: 'Selected',
      active: 'Active',
      select: 'Select',
      refreshSubscription: 'Refresh subscription',
      rename: 'Rename',
      remove: 'Remove',
      cancel: 'Cancel',
      renameTitle: 'Rename subscription',
      removeTitle: 'Remove subscription',
      removeHint: 'Remove this subscription and its desired nodes. An already-running configuration remains active until you explicitly apply another one or stop.',
      renameHint: 'Only the name changes. The subscription will not be fetched again.',
      nameRequired: 'Enter a subscription name.',
      refreshed: 'Subscription refreshed.',
      renamed: 'Subscription name saved.',
      removed: 'Subscription removed.',
      lastRefresh: 'Last updated',
      never: 'Never refreshed successfully',
      imported: 'Imported',
      skipped: 'Skipped',
      duplicates: 'Duplicates',
      subscriptionFailed: 'Refresh failed; previous data retained',
      subscriptionUnknown: 'The subscription result is unconfirmed. Refresh status, check existing subscriptions, then retry manually.',
      subscriptionExists: 'This subscription already exists. Refresh it from the list.',
      subscriptionLimit: 'The subscription or node configuration limit has been reached.',
      subscriptionNameInvalid: 'Enter a valid subscription name of 1–80 characters.',
      subscriptionSaveFailed: 'Configuration could not be saved safely; previous data was unchanged. Check host status and retry.',
      subscriptionSaveUnconfirmed: 'Configuration saving was not confirmed. Reopen the plugin and check the subscription list.',
      subscriptionNoChange: 'The subscription was not updated. Refresh status and check the list before retrying.',
      subscriptionFeedbackPending: 'Reading subscription…',
      ASTRA_SUB_ADDRESS: 'Invalid subscription URL. Use a public HTTPS subscription link from your provider.',
      ASTRA_SUB_DESTINATION: 'The destination could not be verified as public and was rejected. Use your provider’s explicitly public subscription URL.',
      ASTRA_SUB_DNS: 'The subscription hostname could not be resolved. Check the link and your local DNS or network, then retry.',
      ASTRA_SUB_NETWORK: 'Could not reach the subscription server. Check connectivity and retry later.',
      ASTRA_SUB_TLS: 'The HTTPS certificate could not be verified. Ask your provider for the correct address or certificate.',
      ASTRA_SUB_TIMEOUT: 'The subscription server timed out. Check connectivity and the service status, then retry.',
      ASTRA_SUB_AUTH: 'The subscription service denied access. Check whether the subscription expired; renew it or obtain a new link if needed.',
      ASTRA_SUB_REDIRECT: 'The server requested a redirect, which was rejected. Ask your provider for the final public HTTPS subscription URL.',
      ASTRA_SUB_RATE_LIMIT: 'The subscription service is rate limiting requests. Try again later.',
      ASTRA_SUB_NOT_FOUND: 'The subscription link was not found. Check whether it expired or changed.',
      ASTRA_SUB_SERVER: 'The subscription service is temporarily unavailable. Try again later or contact the provider.',
      ASTRA_SUB_HTTP: 'The subscription service returned an unexpected HTTP status. Check the link or contact your provider.',
      ASTRA_SUB_WEBPAGE: 'The response is a webpage, not subscription data. Use the actual subscription link, not a sign-in or plan page.',
      ASTRA_SUB_EMPTY: 'The subscription is empty. Check that it is valid and contains nodes.',
      ASTRA_SUB_TOO_LARGE: 'The subscription exceeds the local safety limit. Ask your provider for a smaller list.',
      ASTRA_SUB_FORMAT: 'Unrecognized subscription format. Use embedded Clash/Mihomo YAML or a supported node-link list.',
      ASTRA_SUB_UNSUPPORTED: 'No supported safe nodes were found. Check protocol and configuration compatibility with your provider.',
      ASTRA_SUB_REFERENCES: 'The subscription uses indirect node references. Use embedded-node Clash/Mihomo output; indirect addresses are never fetched automatically.',
      ASTRA_SUB_ENCODING: 'The subscription data could not be decoded. Use standard Clash/Mihomo or node-link output from your provider.',
      ASTRA_SUB_CANCELLED: 'Subscription reading was cancelled. You can manually import or refresh again.',
      savedRules: 'Saved rules',
      activeRules: 'Active rules',
      unsavedRules: 'Unsaved changes',
      noRules: 'No rules added',
      requiredRule: 'Enter a domain or CIDR.',
      ruleEntryHelp: 'Paste one rule per line. Press Enter to add another, or ⌘ / Ctrl + Enter to save.',
      ruleLimit: 'Each group allows up to 512 rules and 32,768 characters. Reduce the list and try again.',
      rulePasted: 'Added {count} rules. Review before saving.',
      invalidDomain: 'Enter a full domain such as example.com or .example.com without a protocol, port or path.',
      invalidCidr: 'Enter an IPv4 or IPv6 network with a prefix length, such as 10.0.0.0/8.',
      explainMissing: 'Enter a domain or IP.',
      explainResult: 'Match explanation',
      reasonEnterpriseDomain: 'Enterprise domain denied first',
      reasonEnterpriseCidr: 'Enterprise range denied first',
      reasonNonPublic: 'Non-public destination denied',
      reasonPublicDomain: 'Explicit public domain matched',
      reasonDefaultReject: 'No allow match; rejected by default',
      dnsNotResolved: 'No DNS lookup: only the input name and no-resolve rules were evaluated. Actual enterprise IPs or split DNS paths are unknown.',
      matchingRule: 'Matched rule',
      ariaSettings: 'Network configuration',
      demoNodeWarning: 'This demo node is not evidence of a live connection.',
      plannedPort: 'Planned port',
      preferredNode: 'Preferred node',
      pendingNode: 'Pending node',
      changeNode: 'Change node',
      chooseNode: 'Choose a node',
      chooseHint: 'Choose a node to continue.',
      firstStep: 'Import a subscription to get nodes.',
      applying: 'Applying',
      diagnostics: 'Diagnostics',
      diagnoseTitle: 'Local check',
      diagnoseHelp: 'Check the local listener and proxy protocols. If the check fails, the plugin will try to stop the proxy.',
      configuredEndpoint: 'This Mac only',
      authPort: 'Local, authenticated',
      formatTitle: 'Supported formats',
      privacyTitle: 'URL privacy',
      settingsTitle: 'Settings',
      resetFilters: 'Clear filters',
      viewRules: 'View routing rules',
      missingPendingRules: 'Allow a public domain before applying this scope. The current proxy is still running.',
      readyHint: 'Saved public domain rules will take effect on start ({count}).',
      runningHint: 'Active public domain rules ({count}). Other requests keep their existing route.',
      draftHint: 'You have unsaved changes. The proxy will only use saved settings.',
      startSaved: 'Start with saved settings',
      applySaved: 'Apply saved settings',
      pendingChanges: 'Pending changes to {changes}. Apply to switch.',
      unconfirmedHint: 'Refresh the status to see whether the proxy is running.',
      scopeUnknown: 'Connect to Astra to see and change the scope.',
      publicHint: 'example.com matches the exact name. Use .example.com to include its subdomains.',
      renameLabel: 'Subscription name',
      offline: 'Disconnected',
      manualNoDomains: 'The port can start, but no public domains are allowed. Unmatched requests will be rejected.',
      noSelection: 'No selection',
      unconfirmedRules: 'Rules unconfirmed',
      diagnoseInactive: 'Start the proxy to check the local port and proxy protocols.',
      checkingState: 'Reading proxy status…',
      activeSubscription: 'Selected node source',
    },
  };
  let language = 'zh-CN',
    ready = false,
    hostStatus = 'connecting',
    demo = false,
    state = null,
    stateVerified = false,
    stateReadVersion = 0,
    busy = false,
    actionVersion = 0,
    rulesDirty = false,
    ruleSnapshot = null,
    ruleRows = {},
    portDirty = false,
    tab = 'subscriptions',
    tabChosen = false,
    importOpen = false,
    nodeStatus = '',
    refreshing = false,
    subscriptionEdit = null,
    refreshFeedback = null,
    filter = '',
    nextId = 1,
    transitionTimer,
    helloTimer;
  const waiting = new Map();
  const t = (key) => copy[language][key] ?? key;
  const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const finitePort = (value) => (Number.isInteger(value) && value > 0 && value <= 65535 ? value : null);
  const count = (value) => (Number.isInteger(value) && value >= 0 ? value : null);
  const validRules = (value) => isRecord(value) && ruleKeys.every((key) => typeof value[key] === 'string');
  const normalizeRules = (value) => Object.fromEntries(ruleKeys.map((key) => [key, value[key]]));
  const splitRules = (value) =>
    value
      .split(/\r?\n/u)
      .map((s) => s.trim())
      .filter(Boolean);
  function safeText(value, max = 1000) {
    if (typeof value !== 'string') return '';
    return Array.from(value)
      .filter((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 ? code !== 127 : code === 9 || code === 10 || code === 13;
      })
      .join('')
      .replace(/\b(?:https?|ss|ssr|vmess|vless|trojan):\/\/[^\s<>"']+/giu, '[URL]')
      .replace(/\b(?:token|password|secret|api[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/giu, '[redacted]')
      .replace(/\bBearer\s+[^\s,;]+/giu, '[redacted]')
      .slice(0, max);
  }
  // 编号顺序与旧版宿主允许的固定中文错误契约一致，不由显示语言推断。
  const subscriptionErrorCodes = [
    'ASTRA_SUB_ADDRESS',
    'ASTRA_SUB_DESTINATION',
    'ASTRA_SUB_DNS',
    'ASTRA_SUB_NETWORK',
    'ASTRA_SUB_TLS',
    'ASTRA_SUB_TIMEOUT',
    'ASTRA_SUB_AUTH',
    'ASTRA_SUB_REDIRECT',
    'ASTRA_SUB_RATE_LIMIT',
    'ASTRA_SUB_NOT_FOUND',
    'ASTRA_SUB_SERVER',
    'ASTRA_SUB_HTTP',
    'ASTRA_SUB_WEBPAGE',
    'ASTRA_SUB_EMPTY',
    'ASTRA_SUB_TOO_LARGE',
    'ASTRA_SUB_FORMAT',
    'ASTRA_SUB_UNSUPPORTED',
    'ASTRA_SUB_REFERENCES',
    'ASTRA_SUB_ENCODING',
    'ASTRA_SUB_CANCELLED',
  ];
  const subscriptionErrorKeys = new Set(subscriptionErrorCodes);
  const legacySubscriptionErrors = new Map([
    ['订阅地址无效。', 'ASTRA_SUB_ADDRESS'],
    ['订阅地址必须为有效的 HTTPS 地址。', 'ASTRA_SUB_ADDRESS'],
    ['该订阅已存在，请使用刷新。', 'subscriptionExists'],
    ['订阅数量已达上限。', 'subscriptionLimit'],
    ['订阅节点总数超过上限。', 'subscriptionLimit'],
    ['订阅配置大小超过上限。', 'subscriptionLimit'],
    ['请输入 1–80 个字符的订阅名称。', 'subscriptionNameInvalid'],
    ['无法安全保存网络配置，原配置未变更。', 'subscriptionSaveFailed'],
    ['配置保存结果不确定，请重新打开网络插件后核对。', 'subscriptionSaveUnconfirmed'],
    ['配置保存未获确认，请重新打开插件后核对。', 'subscriptionSaveUnconfirmed'],
    ['订阅读取已取消。', 'ASTRA_SUB_CANCELLED'],
    ['订阅读取失败或格式不受支持，原配置未变更。', 'subscriptionNoChange'],
    ['订阅刷新失败，旧节点已保留。', 'subscriptionNoChange'],
    ['订阅未提供可用节点，旧节点未变更。', 'ASTRA_SUB_UNSUPPORTED'],
  ]);
  const isSubscriptionRead = (action) => action === 'loadSubscription' || action === 'refreshSubscription';
  function subscriptionErrorKey(error) {
    const value = typeof error === 'string' ? error : isRecord(error) ? error.message : '';
    if (subscriptionErrorKeys.has(value)) return value;
    const wire = typeof value === 'string' ? /^订阅错误代码：([0-9]{2})$/u.exec(value) : null;
    if (wire && wire[0] === value) return subscriptionErrorCodes[Number(wire[1]) - 1] || 'subscriptionUnknown';
    return legacySubscriptionErrors.get(value) || 'subscriptionUnknown';
  }
  function hostError(error, action) {
    if (isSubscriptionRead(action)) return new Error(t(subscriptionErrorKey(error)));
    return new Error(safeText(typeof error === 'string' ? error : isRecord(error) ? error.message : '') || t('operationFailed'));
  }
  function request(action, input) {
    if (!ready || !methods.has(action)) return Promise.reject(new Error(t('disconnected')));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(
        () => {
          waiting.delete(id);
          reject(new Error(t('timeout')));
        },
        ['start', 'apply'].includes(action) ? 180000 : ['loadSubscription', 'refreshSubscription'].includes(action) ? 60000 : 35000,
      );
      waiting.set(id, { resolve, reject, timeout, action });
      try {
        window.parent.postMessage({ protocol, type: 'request', id, action, ...(input === undefined ? {} : { input }) }, '*');
      } catch {
        waiting.delete(id);
        window.clearTimeout(timeout);
        reject(new Error(t('disconnected')));
      }
    });
  }
  function hello() {
    if (ready) return;
    window.parent.postMessage({ protocol, type: 'hello' }, '*');
    window.clearTimeout(helloTimer);
    helloTimer = window.setTimeout(() => {
      if (!ready) setConnection('disconnected');
    }, 4000);
  }
  function setConnection(key) {
    hostStatus = key;
    $('connection').textContent = key === 'ready' ? '' : t(key);
    $('connection').dataset.tone = key === 'disconnected' ? 'warning' : 'neutral';
    $('connection').hidden = key === 'ready';
    if (!ready) renderService();
  }
  const dismissTimers = new Map();
  function setNotice(id, message, tone = 'neutral') {
    window.clearTimeout(dismissTimers.get(id));
    dismissTimers.delete(id);
    const e = $(id);
    const text = safeText(message);
    if (e.textContent !== text) e.textContent = text;
    e.dataset.tone = tone;
    e.hidden = !e.textContent;
    if (text && tone === 'success' && ['operation', 'node-operation', 'rules-operation', 'port-operation', 'subscription-status'].includes(id)) {
      dismissTimers.set(
        id,
        window.setTimeout(() => setNotice(id, ''), 3500),
      );
    }
  }
  function setBadge(id, label, tone = 'neutral') {
    const e = $(id);
    if (e.textContent !== label) e.textContent = label;
    e.dataset.tone = tone;
  }
  function element(tag, text, className) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (className) e.className = className;
    return e;
  }
  function button(label, handler, disabled = false, className = '') {
    const e = element('button', label, className);
    e.type = 'button';
    e.disabled = disabled;
    e.addEventListener('click', handler);
    return e;
  }
  function icon(name) {
    return $('icons').content.querySelector(`[data-name="${name}"]`).cloneNode(true);
  }
  function actionButton(name, label, context, handler, disabled = false) {
    const e = button('', handler, disabled, 'icon-button');
    e.append(icon(name));
    e.title = label;
    e.setAttribute('aria-label', `${label} · ${context}`);
    return e;
  }
  function parseHealth(health) {
    if (!isRecord(health) || !Object.hasOwn(healthLabels, health.status)) return { status: 'unknown' };
    return { status: health.status, latencyMs: count(health.latencyMs), checkedAt: count(health.checkedAt) };
  }
  function parseFailover(settings) {
    if (!isRecord(settings) || typeof settings.enabled !== 'boolean' || !Object.hasOwn(copy[language], 'fo_' + settings.status)) return null;
    const change = settings.lastSwitch;
    return {
      enabled: settings.enabled,
      target: safeText(settings.target, 253),
      status: settings.status,
      failures: count(settings.failures),
      failure: settings.failure === 'tcp' || settings.failure === 'https' ? settings.failure.toUpperCase() : '',
      threshold: count(settings.threshold),
      checkedAt: count(settings.checkedAt),
      retryAt: count(settings.retryAt),
      lastSwitch: isRecord(change) && count(change.at) !== null ? { at: change.at, from: change.from, to: change.to } : null,
    };
  }
  function parseState(value) {
    if (!isRecord(value) || !phases.has(value.phase) || !Array.isArray(value.nodes) || !validRules(value.rules)) throw new Error(t('operationFailed'));
    const nodes = new Map();
    for (const node of value.nodes) {
      if (isRecord(node) && typeof node.id === 'string' && node.id && typeof node.name === 'string' && typeof node.type === 'string' && !nodes.has(node.id))
        nodes.set(node.id, { id: node.id, name: safeText(node.name, 200), type: safeText(node.type, 50), subscriptionId: typeof node.subscriptionId === 'string' ? node.subscriptionId : null, health: parseHealth(node.health) });
    }
    const subscriptions = new Map();
    for (const sub of Array.isArray(value.subscriptions) ? value.subscriptions : []) {
      if (isRecord(sub) && typeof sub.id === 'string' && sub.id && !subscriptions.has(sub.id) && typeof sub.label === 'string')
        subscriptions.set(sub.id, {
          id: sub.id,
          label: safeText(sub.label, 80),
          imported: count(sub.imported),
          skipped: count(sub.skipped),
          duplicates: count(sub.duplicates),
          lastRefreshedAt: typeof sub.lastRefreshedAt === 'string' ? sub.lastRefreshedAt : null,
          error: typeof sub.error === 'string' && sub.error ? subscriptionErrorKey(sub.error) : '',
        });
    }
    return {
      phase: value.phase,
      scope: Object.hasOwn(scopeNames, value.scope) ? value.scope : null,
      activeScope: Object.hasOwn(scopeNames, value.activeScope) ? value.activeScope : null,
      usingBackup: value.usingBackup === true,
      probes: isRecord(value.probes) && count(value.probes.total) && count(value.probes.completed) !== null ? { total: value.probes.total, completed: value.probes.completed } : null,
      failover: parseFailover(value.failover),
      nodes: [...nodes.values()],
      subscriptions: [...subscriptions.values()],
      selectedNodeId: typeof value.selectedNodeId === 'string' && nodes.has(value.selectedNodeId) ? value.selectedNodeId : null,
      activeNodeId: typeof value.activeNodeId === 'string' ? value.activeNodeId : null,
      activeNode:
        isRecord(value.activeNode) && typeof value.activeNode.id === 'string' && value.activeNode.id === value.activeNodeId && typeof value.activeNode.name === 'string'
          ? { id: value.activeNode.id, name: safeText(value.activeNode.name, 200), type: safeText(value.activeNode.type, 50) }
          : null,
      port: finitePort(value.port),
      listenPort: finitePort(value.listenPort),
      rules: normalizeRules(value.rules),
      activeRules: validRules(value.activeRules) ? normalizeRules(value.activeRules) : null,
      configurationPending: value.configurationPending === true,
      error: safeText(value.error),
      v2: Array.isArray(value.subscriptions) && finitePort(value.listenPort) !== null,
    };
  }
  const unlocked = () => ready && stateVerified && Boolean(state) && !busy && !['starting', 'stopping'].includes(state?.phase);
  const v2Editable = () => unlocked() && state.v2;
  function dateText(value) {
    if (!value) return t('never');
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString(language) : t('never');
  }
  function nodeLabel(id) {
    if (!id) return '—';
    return state?.nodes.find((n) => n.id === id)?.name || t('unknownNode');
  }
  function openImport() {
    importOpen = true;
    setTab('subscriptions');
    setNotice('subscription-status', '');
    $('subscription').focus();
  }
  function clearImport() {
    importOpen = false;
    $('subscription').value = '';
    $('subscription').removeAttribute('aria-invalid');
    $('subscription-label').value = '';
    setNotice('subscription-import-status', '');
    renderSubscriptions();
  }
  function renderSubscriptions() {
    const list = $('subscription-list');
    const subscriptions = state?.subscriptions ?? [];
    const showImport = importOpen || !subscriptions.length;
    $('import-section').hidden = !showImport;
    $('cancel-import').hidden = !subscriptions.length;
    $('new-subscription').hidden = tab !== 'subscriptions' || showImport;
    list.hidden = !subscriptions.length;
    const source = stateVerified ? state.nodes.find((node) => node.id === state.selectedNodeId)?.subscriptionId : null;
    list.replaceChildren();
    for (const sub of subscriptions) {
      const row = element('article', undefined, 'record-row');
      const details = element('div', undefined, 'record-copy');
      const label = sub.label || t('renameLabel');
      const title = element('div', undefined, 'control-row');
      title.append(element('strong', label));
      if (source === sub.id) {
        const badge = element('span', t('activeSubscription'), 'badge');
        badge.dataset.tone = 'active';
        title.append(badge);
      }
      details.append(title, element('small', sub.lastRefreshedAt ? t('lastRefresh') + ' ' + dateText(sub.lastRefreshedAt) : t('never')));
      const metrics = element('dl', undefined, 'record-metrics');
      for (const key of ['imported', 'skipped', 'duplicates']) {
        const metric = element('div');
        metric.append(element('dt', t(key)), element('dd', String(sub[key] ?? '—')));
        metrics.append(metric);
      }
      const actions = element('div', undefined, 'row-actions');
      const view = button(t('viewNodes'), () => showNodes(sub.id), false, 'text-action');
      view.setAttribute('aria-label', t('viewNodes') + ' · ' + label);
      const refresh = actionButton('refresh', t('refreshSubscription'), label, () => void run('refreshSubscription', { id: sub.id }, 'refreshed'), !v2Editable() || (demo && sub.id === 'demo'));
      const rename = actionButton('rename', t('rename'), label, () => openSubscriptionEdit(sub, 'rename'), !v2Editable());
      const remove = actionButton('remove', t('remove'), label, () => openSubscriptionEdit(sub, 'remove'), !v2Editable());
      remove.classList.add('danger');
      actions.append(view, refresh, rename, remove);
      row.append(icon('link'), details, metrics, actions);
      const feedback = refreshFeedback?.id === sub.id ? refreshFeedback : null;
      if (feedback || sub.error) {
        const error = sub.error && feedback?.tone !== 'neutral' ? t(sub.error) : '';
        const p = element('p', error ? t('subscriptionFailed') + ' · ' + error : feedback.message, 'notice');
        p.setAttribute('role', 'status');
        p.dataset.tone = error ? 'error' : feedback.tone;
        row.append(p);
      }
      list.append(row);
    }
  }
  function openSubscriptionEdit(sub, kind) {
    subscriptionEdit = { id: sub.id, kind };
    const rename = kind === 'rename';
    $('subscription-edit-title').textContent = t(rename ? 'renameTitle' : 'removeTitle') + ' · ' + sub.label;
    $('rename-label').hidden = !rename;
    $('rename-subscription').hidden = !rename;
    $('rename-subscription').value = rename ? sub.label : '';
    $('subscription-edit-hint').textContent = t(rename ? 'renameHint' : 'removeHint');
    $('confirm-subscription-edit').className = rename ? 'primary' : 'danger';
    $('confirm-subscription-edit').textContent = t(kind);
    setNotice('subscription-edit-status', '');
    $('subscription-edit').showModal();
    if (rename) $('rename-subscription').select();
    else $('cancel-subscription-edit').focus();
  }
  function closeSubscriptionEdit() {
    subscriptionEdit = null;
    $('subscription-edit').close();
    $('rename-subscription').value = '';
    if (document.activeElement === document.body) $('subscriptions-tab').focus({ preventScroll: true });
  }
  function setOptions(select, options, selected) {
    if (select.options.length !== options.length || options.some(([id, label], index) => select.options[index].value !== id || select.options[index].textContent !== label)) {
      select.replaceChildren(
        ...options.map(([id, label]) => {
          const option = element('option', label);
          option.value = id;
          return option;
        }),
      );
    }
    if (select.value !== selected) select.value = selected;
  }
  function timeText(timestamp) {
    return timestamp ? new Date(timestamp).toLocaleTimeString(language, { hour12: false }) : '—';
  }
  function renderScope() {
    const scope = stateVerified ? state?.scope : null;
    const current = stateVerified ? state?.activeScope : null;
    for (const option of document.querySelectorAll('[data-scope]')) {
      option.setAttribute('aria-pressed', String(option.dataset.scope === scope));
      option.disabled = !unlocked() || !scope || demo;
    }
    $('active-scope').hidden = !current || current === scope;
    if (current) setBadge('active-scope', t('active') + ' · ' + t('scope' + scopeNames[current]), 'success');
    $('scope-hint').textContent = scope ? t('hint' + scopeNames[scope]) : t('scopeUnknown');
  }
  function renderFailover() {
    const settings = stateVerified ? state?.failover : null;
    const enabled = Boolean(settings?.enabled);
    const editable = Boolean(unlocked() && settings && !demo);
    const toggle = $('failover-switch');
    toggle.disabled = !editable;
    toggle.setAttribute('aria-checked', String(enabled));
    const method = $('failover-target');
    method.setAttribute('aria-label', t('failoverMethod'));
    const targets = settings && !demo ? publicHosts(state.rules) : [];
    setOptions(method, [['', t('tcpOnly')], ...targets.map((host) => [host, 'TCP + HTTPS · ' + host])], settings?.target || '');
    method.disabled = !editable || !targets.length;
    const status = settings?.status ?? 'off';
    const warning = ['failed', 'paused', 'rollback', 'noCandidate', 'localError'].includes(status);
    const details = [settings ? t('fo_' + status) : t('stateUnverified')];
    if (settings?.failures) details.push([settings.failure, settings.failures + '/' + settings.threshold].filter(Boolean).join(' '));
    if (settings?.retryAt > Date.now()) details.push(t('cooling'));
    if (settings?.checkedAt) details.push(timeText(settings.checkedAt));
    setBadge('failover-status', details.join(' · '), warning ? 'warning' : enabled ? 'success' : 'neutral');
    const sub = state?.nodes.find((node) => node.id === (state.activeNodeId || state.selectedNodeId))?.subscriptionId;
    const noBackup = enabled && sub && state.nodes.filter((node) => node.subscriptionId === sub).length < 2;
    $('failover-hint').textContent = demo ? t('testDemo') : [t('failoverHelp'), t(settings?.target ? 'failoverHttps' : 'failoverTcp'), noBackup ? t('noBackup') : ''].filter(Boolean).join(' ');
    const change = settings?.lastSwitch;
    const notice = [];
    if (stateVerified && state?.usingBackup) notice.push(t('backupActive'), ...(change ? [nodeLabel(change.from) + ' → ' + nodeLabel(change.to), timeText(change.at)] : []));
    if (enabled && (warning || ['searching', 'switching'].includes(status))) notice.push(t('failoverTitle') + ' · ' + details.join(' · '));
    setNotice('failover-runtime', notice.join(' · '), warning ? 'warning' : 'success');
  }
  function groupStatus(node) {
    const { status } = node.health;
    if (status === 'reachable' || status === 'checking') return status;
    return status === 'unknown' || status === 'stale' ? 'unknown' : 'failed';
  }
  function renderRuntimeHealth() {
    // 待应用时列表读数属于保存的配置，不能把它标成现有连接的读数。
    const current = stateVerified && state.phase === 'running' && !state.configurationPending ? state.activeNodeId : null;
    const selected = stateVerified && state.selectedNodeId !== current ? state.selectedNodeId : null;
    for (const [field, id] of [
      ['active-node-health', current],
      ['selected-node-health', selected],
    ]) {
      const output = $(field);
      const node = id && state.nodes.find((item) => item.id === id);
      output.hidden = !node || node.health.status === 'unknown';
      if (output.hidden) continue;
      const { status, latencyMs, checkedAt } = node.health;
      output.dataset.status = groupStatus(node);
      output.textContent = t(healthLabels[status]) + (status === 'reachable' && latencyMs !== null ? ' · ' + latencyMs + ' ms' : '');
      output.title = [t('tcpLatency'), checkedAt && dateText(checkedAt)].filter(Boolean).join(' · ');
    }
  }
  function showNodes(source = '') {
    filter = source;
    nodeStatus = '';
    $('node-search').value = '';
    setTab('nodes');
    $('node-search').focus();
  }
  function matchingNodes() {
    if (!stateVerified) return [];
    const terms = $('node-search').value.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    const sources = new Map(state.subscriptions.map((sub) => [sub.id, sub.label]));
    return state.nodes.filter((node) => {
      if (filter && (node.subscriptionId ?? 'other') !== filter) return false;
      if (!terms.length) return true;
      const text = `${node.name} ${node.type} ${sources.get(node.subscriptionId) || t('otherNodes')}`.toLocaleLowerCase();
      return terms.every((term) => text.includes(term));
    });
  }
  function visibleNodes(candidates = matchingNodes()) {
    const nodes = nodeStatus ? candidates.filter((n) => groupStatus(n) === nodeStatus) : candidates;
    const order = $('node-order').value;
    const latency = (node) => (node.health.status === 'reachable' ? (node.health.latencyMs ?? Infinity) : Infinity);
    if (order === 'fastest') nodes.sort((a, b) => latency(a) - latency(b));
    if (order === 'failed') nodes.sort((a, b) => Number(groupStatus(b) === 'failed') - Number(groupStatus(a) === 'failed'));
    return nodes;
  }
  function renderInspection(candidates, matches) {
    const labels = { '': 'allStatus', reachable: 'reachable', failed: 'unavailable', unknown: 'unchecked', checking: 'checking' };
    const counts = { '': candidates.length, reachable: 0, failed: 0, unknown: 0, checking: 0 };
    for (const node of candidates) counts[groupStatus(node)]++;
    for (const item of $('health-summary').querySelectorAll('[data-status]')) {
      const key = item.dataset.status;
      item.hidden = key === 'checking' && !counts[key] && nodeStatus !== key;
      item.setAttribute('aria-pressed', String(nodeStatus === key));
      const label = t(labels[key]) + ' ' + counts[key];
      if (item.textContent !== label) item.textContent = label;
    }
    const progress = stateVerified && state?.probes;
    $('probe-progress').hidden = !progress;
    if (progress) {
      $('probe-meter').max = progress.total;
      $('probe-meter').value = progress.completed;
      $('probe-count').textContent = `${t('checking')} ${progress.completed} / ${progress.total}`;
    }
    $('probe-nodes').hidden = Boolean(progress);
    $('probe-nodes').disabled = demo || !unlocked() || !matches.length;
    $('probe-nodes').textContent = !stateVerified || matches.length === state.nodes.length ? t('probeAll') : t('probeFiltered') + ' · ' + matches.length;
    $('cancel-probes').hidden = !progress;
    $('cancel-probes').disabled = !unlocked();
  }
  // 轮询期间保留未变化的节点行和焦点。分组、筛选或排序变化时再重建列表结构。
  const nodeRows = new Map();
  let displayedNodes = '';
  function locateNode(id) {
    if (!stateVerified || !state.nodes.some((node) => node.id === id)) return;
    if (!nodeRows.has(id)) showNodes();
    const row = nodeRows.get(id)?.row;
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'center' });
  }
  function renderNodes() {
    if (tab !== 'nodes') return;
    const filterField = $('subscription-filter');
    const options = [['', t('allSubscriptions')], ...(state?.subscriptions ?? []).map((sub) => [sub.id, sub.label])];
    if ((state?.nodes ?? []).some((n) => !n.subscriptionId)) options.push(['other', t('otherNodes')]);
    if (!options.some(([id]) => id === filter)) filter = '';
    setOptions(filterField, options, filter);
    const list = $('node-list');
    const candidates = matchingNodes();
    const matches = visibleNodes(candidates);
    const hasNodes = stateVerified && state.nodes.length > 0;
    document.querySelector('.node-search-module').hidden = !hasNodes;
    $('nodes-help').hidden = !hasNodes;
    $('probe-controls').hidden = !hasNodes || demo;
    $('node-empty').hidden = matches.length > 0;
    renderInspection(candidates, matches);
    $('node-match-count').textContent = stateVerified ? `${t('matchingNodes')} ${matches.length} / ${state.nodes.length}` : '';
    $('reset-filters').hidden = !filter && !nodeStatus && !$('node-search').value.trim();
    $('locate-selected').hidden = !hasNodes || !state.selectedNodeId;
    $('locate-active').hidden = !hasNodes || state.phase !== 'running' || state.activeNodeId === state.selectedNodeId || !state.nodes.some((node) => node.id === state.activeNodeId);
    if (!matches.length) {
      displayedNodes = '';
      nodeRows.clear();
      list.replaceChildren();
      $('node-empty-text').textContent = t(!stateVerified ? 'stateUnverified' : hasNodes ? 'noMatchingNodes' : 'noNodes');
      $('get-nodes').hidden = hasNodes || !stateVerified;
      $('get-nodes').disabled = !unlocked();
      return;
    }
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const focusedId = focused?.closest('.node-row')?.dataset.nodeId;
    const order = $('node-order').value;
    const sorted = order !== 'default';
    const sources = new Map(options);
    // 自定义排序跨订阅比较，来源改放在节点旁，避免重新分组打乱顺序。
    const layout = JSON.stringify([language, options, order, matches.map((node) => [node.id, node.subscriptionId])]);
    const rebuild = layout !== displayedNodes;
    if (rebuild) {
      const visible = new Set(matches.map((node) => node.id));
      for (const id of nodeRows.keys()) if (!visible.has(id)) nodeRows.delete(id);
    }
    const fragment = document.createDocumentFragment();
    const groups = new Map();
    for (const node of matches) {
      const group = sorted ? '' : (node.subscriptionId ?? 'other');
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(node);
    }
    for (const [id, nodes] of groups) {
      const section = rebuild ? element('section', undefined, 'node-group') : null;
      if (section) {
        const title = sorted ? $('node-order').selectedOptions[0].textContent : sources.get(id) || t('otherNodes');
        const headings = element('header', undefined, 'node-columns node-head');
        headings.append(element('h3', `${title} · ${nodes.length}`));
        for (const key of ['nodeStatus', 'tcpLatency', 'lastChecked', 'actions']) headings.append(element('span', t(key)));
        section.append(headings);
        fragment.append(section);
      }
      for (const node of nodes) {
        const selected = node.id === state.selectedNodeId;
        const active = stateVerified && state.phase === 'running' && node.id === state.activeNodeId;
        const reading = node.health;
        const disableProbe = demo || !unlocked() || Boolean(state.probes) || reading.status === 'checking';
        const disableSelect = !unlocked() || selected;
        const previous = nodeRows.get(node.id);
        const source = sorted ? sources.get(node.subscriptionId) || t('otherNodes') : '';
        const signature = JSON.stringify([language, node.name, node.type, source, selected, active, reading]);
        if (previous?.signature === signature) {
          previous.probe.disabled = disableProbe;
          previous.choose.disabled = disableSelect;
          section?.append(previous.row);
          continue;
        }
        const row = element('article', undefined, 'node-columns node-row');
        row.tabIndex = -1;
        row.dataset.nodeId = node.id;
        row.dataset.selected = String(selected);
        const description = element('div', undefined, 'record-copy');
        const identity = element('div', undefined, 'node-identity');
        identity.append(element('strong', node.name || t('unknownNode')));
        description.append(identity);
        identity.append(element('small', node.type.toUpperCase()));
        if (source) description.append(element('small', source, 'node-source'));
        const badges = element('div', undefined, 'row-actions');
        if (active) {
          const badge = element('span', t('active'), 'badge');
          badge.dataset.tone = 'success';
          identity.append(badge);
        }
        const status = element('span', t(healthLabels[reading.status]), 'health-state');
        status.dataset.status = groupStatus(node);
        const measured = reading.status === 'reachable' && reading.latencyMs !== null;
        const latency = element('span', measured ? reading.latencyMs + ' ms' : '—', 'node-latency');
        latency.setAttribute('aria-label', t('tcpLatency') + ' ' + latency.textContent);
        const time = element('span', timeText(reading.checkedAt), 'node-time');
        if (reading.checkedAt) time.title = dateText(reading.checkedAt);
        const probe = button(t('probeOne'), () => void run('probeNodes', { ids: [node.id] }), disableProbe);
        const choose = button(t(selected ? 'selected' : 'select'), () => void run('selectNode', { id: node.id }, 'nodeChanged'), disableSelect, selected ? 'chosen' : 'choose');
        if (selected) choose.prepend(icon('check'));
        probe.dataset.nodeAction = 'check-' + node.id;
        choose.dataset.nodeAction = 'select-' + node.id;
        for (const action of [probe, choose]) action.setAttribute('aria-label', action.textContent + ' ' + node.name);
        badges.append(probe, choose);
        row.append(description, status, latency, time, badges);
        nodeRows.set(node.id, { signature, row, probe, choose });
        if (section) section.append(row);
        else previous.row.replaceWith(row);
      }
    }
    if (rebuild) {
      list.replaceChildren(fragment);
      displayedNodes = layout;
    }
    if (focusedId && !list.contains(document.activeElement)) {
      const entry = nodeRows.get(focusedId);
      const action = focused.dataset.nodeAction;
      const control = entry && [entry.probe, entry.choose].find((item) => item.dataset.nodeAction === action && !item.disabled);
      (control || entry?.row || $('node-search')).focus({ preventScroll: true });
    }
  }
  function rulesInput() {
    return Object.fromEntries(
      ruleKeys.map((key) => [
        key,
        (ruleRows[key] ?? [])
          .map((value) => value.trim())
          .filter(Boolean)
          .join('\n'),
      ]),
    );
  }
  function updateRuleDirty() {
    clearRuleIssue();
    const input = rulesInput();
    rulesDirty = ruleKeys.some((key) => input[key] !== splitRules(ruleSnapshot?.[key] ?? '').join('\n') || ruleRows[key].some((value) => !value.trim()));
    setNotice('rules-operation', '');
    renderService();
    updateRuleControls();
    renderRuleStatus();
  }
  function syncRules(rules) {
    ruleSnapshot = rules;
    if (!rulesDirty) ruleRows = Object.fromEntries(ruleKeys.map((key) => [key, splitRules(rules[key])]));
  }
  // 和运行时接受的分隔符保持一致，避免粘贴到单行输入框时浏览器直接删掉换行。
  const ruleTokens = (text) => text.split(/[\s,;]+/u).filter(Boolean);
  const ruleFields = (key) => $('rule-list').querySelectorAll(`[data-rule-key="${key}"] input`);
  function ruleLimitExceeded(rows) {
    return rows.length > 512 || rows.join('\n').length > 32_768;
  }
  function pasteRules(event, key, index) {
    const text = event.clipboardData?.getData('text/plain');
    if (!text || !v2Editable() || !/[\r\n,;\t]/u.test(text)) return;
    event.preventDefault();
    const field = event.currentTarget;
    const tokens = ruleTokens(text);
    if (!tokens.length) return;
    if (tokens.length === 1) {
      field.setRangeText(tokens[0], field.selectionStart, field.selectionEnd, 'end');
      ruleRows[key][index] = field.value;
      updateRuleDirty();
      return;
    }
    // 已有输入只有在整行被选中时才被替换，否则在其后插入，保留原规则。
    const replace = !field.value.trim() || (field.selectionStart === 0 && field.selectionEnd === field.value.length);
    const start = replace ? index : index + 1;
    const rows = ruleRows[key].slice();
    if (tokens.length > 512) {
      setNotice('rules-operation', t('ruleLimit'), 'warning');
      return;
    }
    rows.splice(start, replace ? 1 : 0, ...tokens);
    if (ruleLimitExceeded(rows)) {
      setNotice('rules-operation', t('ruleLimit'), 'warning');
      return;
    }
    ruleRows[key] = rows;
    renderRuleRows();
    updateRuleDirty();
    setNotice('rules-operation', t('rulePasted').replace('{count}', String(tokens.length)), 'active');
    ruleFields(key)[start].focus();
  }
  function ruleIssue(key, value) {
    const tokens = ruleTokens(value);
    if (!tokens.length) return 'requiredRule';
    // 只提示输入格式。实际放行范围和企业规则优先级始终由运行时核验。
    for (const token of tokens) {
      if (key === 'enterpriseCidrs') {
        const match = /^([\da-f:.]+)\/(0|[1-9]\d{0,2})$/iu.exec(token);
        if (!match) return 'invalidCidr';
        const [, address, prefix] = match;
        if (address.includes(':')) {
          if (Number(prefix) > 128 || !URL.canParse('http://[' + address + ']')) return 'invalidCidr';
        } else if (Number(prefix) > 32 || address.split('.').length !== 4 || address.split('.').some((part) => !/^(0|[1-9]\d{0,2})$/u.test(part) || Number(part) > 255)) return 'invalidCidr';
      } else {
        const domain = token.replace(/^\*?\./u, '').replace(/\.$/u, '');
        if (/[/@:?#%\\*]/u.test(domain) || !URL.canParse('https://' + domain)) return 'invalidDomain';
        const host = new URL('https://' + domain).hostname;
        if (!host.includes('.') || host.length > 253 || /^\d+$/u.test(host.split('.').at(-1)) || host.split('.').some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(part))) return 'invalidDomain';
      }
    }
    return '';
  }
  function reportRuleIssue(field, issue) {
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', 'rule-issue');
    const message = element('p', t(issue), 'rule-issue');
    message.id = 'rule-issue';
    message.setAttribute('role', 'alert');
    field.parentElement.append(message);
    field.focus();
    field.parentElement.scrollIntoView({ block: 'nearest' });
  }
  function clearRuleIssue() {
    const field = $('rule-list').querySelector('[aria-invalid]');
    field?.removeAttribute('aria-invalid');
    field?.removeAttribute('aria-describedby');
    $('rule-issue')?.remove();
  }
  function addRule(key) {
    if (!v2Editable()) return;
    const empty = ruleRows[key].findIndex((item) => !item.trim());
    if (empty < 0) {
      if (ruleRows[key].length >= 512) {
        setNotice('rules-operation', t('ruleLimit'), 'warning');
        return;
      }
      ruleRows[key].push('');
      renderRuleRows();
      updateRuleDirty();
    }
    ruleFields(key)[empty < 0 ? ruleRows[key].length - 1 : empty]?.focus();
  }
  function openPublicRules() {
    setTab('rules');
    if (v2Editable() && !rulesInput().publicDomains) addRule('publicDomains');
    else if (rulesDirty) $('save-rules').focus();
    else $('rules-tab').focus();
  }
  function renderRuleRows() {
    const root = $('rule-list');
    root.replaceChildren();
    for (const key of ruleKeys) {
      const group = element('section', undefined, 'rule-group');
      const header = element('header');
      header.append(element('strong', t(key)), element('span', String(ruleRows[key].length), 'tab-count'));
      const badge = element('span', t(key === 'publicDomains' ? 'proxy' : 'reject'), 'badge');
      badge.dataset.tone = key === 'publicDomains' ? 'active' : 'warning';
      const add = button(t('addRule'), () => addRule(key), !v2Editable(), 'rule-add text-action');
      add.prepend(icon('plus'));
      add.setAttribute('aria-label', t('addRule') + ' · ' + t(key));
      header.append(badge, add);
      group.append(header);
      if (key === 'publicDomains') group.append(element('p', t('publicHint'), 'hint'));
      else if (!ruleRows[key].length) group.append(element('p', t('noRules'), 'hint'));
      for (const [index, value] of (ruleRows[key] ?? []).entries()) {
        const row = element('div', undefined, 'rule-row');
        row.dataset.ruleKey = key;
        const field = element('input');
        field.value = value;
        field.autocomplete = 'off';
        field.spellcheck = false;
        field.placeholder = key === 'enterpriseCidrs' ? '10.0.0.0/8' : 'example.com';
        field.setAttribute('aria-label', `${t(key)} ${index + 1}`);
        field.disabled = !v2Editable();
        field.addEventListener('input', () => {
          ruleRows[key][index] = field.value;
          updateRuleDirty();
        });
        field.addEventListener('paste', (event) => pasteRules(event, key, index));
        const remove = actionButton(
          'remove',
          t('removeRule'),
          t(key) + ' ' + (index + 1),
          () => {
            ruleRows[key].splice(index, 1);
            renderRuleRows();
            updateRuleDirty();
            const fields = ruleFields(key);
            (fields[Math.min(index, fields.length - 1)] || root.querySelectorAll('.rule-add')[ruleKeys.indexOf(key)])?.focus();
          },
          !v2Editable(),
        );
        remove.classList.add('danger');
        field.addEventListener('keydown', (event) => {
          if (event.isComposing || event.repeat || !v2Editable()) return;
          if (event.key === 'Escape' && !field.value.trim()) {
            event.preventDefault();
            remove.click();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            if (event.metaKey || event.ctrlKey) $('save-rules').click();
            else {
              clearRuleIssue();
              const issue = ruleIssue(key, field.value);
              if (issue) reportRuleIssue(field, issue);
              else if (index < ruleRows[key].length - 1) ruleFields(key)[index + 1].focus();
              else addRule(key);
            }
          }
        });
        row.append(field, remove);
        group.append(row);
      }
      root.append(group);
    }
  }
  function updateRuleControls() {
    const disabled = !v2Editable() || !rulesDirty;
    $('rule-actions').hidden = tab !== 'rules' || !rulesDirty;
    $('save-rules').disabled = disabled;
    $('reset-rules').disabled = disabled;
  }
  function renderRuleStatus() {
    const saved = stateVerified && state ? ruleKeys.reduce((sum, key) => sum + splitRules(state.rules[key]).length, 0) : '—';
    const actual = stateVerified && state?.phase === 'running' ? state.activeRules : null;
    const active = actual ? ruleKeys.reduce((sum, key) => sum + splitRules(actual[key]).length, 0) : null;
    $('active-rules-preview').hidden = !actual;
    const list = $('active-rules-list');
    list.replaceChildren();
    if (actual)
      for (const key of ruleKeys) {
        const row = element('div');
        row.append(element('strong', t(key)), element('p', splitRules(actual[key]).join(' · ') || t('noRules'), 'hint'));
        list.append(row);
      }
    $('rules-tab-dirty').hidden = !rulesDirty;
    $('rules-tab-dirty').setAttribute('aria-label', t('unsavedRules'));
    const pieces = [t('savedRules') + ' ' + saved];
    if (active !== null) pieces.push(t('activeRules') + ' ' + active);
    if (rulesDirty) pieces.push(t('unsavedRules'));
    $('rules-status').textContent = stateVerified ? pieces.join(' · ') : t('unconfirmedRules');
    $('rules-status').dataset.tone = rulesDirty ? 'warning' : 'neutral';
  }
  let testContext = '';
  let testTarget = '';
  function allowedTestDomains() {
    if (demo || !stateVerified || state?.phase !== 'running' || !state.activeNodeId || !state.activeNode || !state.activeRules || state.port === null) return [];
    return publicHosts(state.activeRules);
  }
  function publicHosts(rules) {
    const enterprise = splitRules(rules.enterpriseDomains);
    return [...new Set(splitRules(rules.publicDomains).map((value) => value.replace(/^\*?\./u, '').toLowerCase()))].filter((host) => {
      if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(host)) return false;
      return !enterprise.some((rule) => (rule.startsWith('.') ? host === rule.slice(1) || host.endsWith(rule) : host === rule));
    });
  }
  function renderConnectionTest() {
    const domains = allowedTestDomains();
    const identity = domains.length ? JSON.stringify([state.activeNodeId, state.port, state.activeRules]) : '';
    if (identity !== testContext) {
      testContext = identity;
      testTarget = '';
      setNotice('test-result', '');
    }
    if (!domains.includes(testTarget)) testTarget = '';
    const select = $('test-target');
    setOptions(select, [['', t('testChoose')], ...domains.map((host) => [host, host])], testTarget);
    select.setAttribute('aria-label', t('testChoose'));
    $('test-controls').hidden = !domains.length;
    $('test-rules-link').textContent = t(state?.rules.publicDomains ? 'viewRules' : 'configureRules');
    $('test-help').hidden = !domains.length;
    $('test-rules-link').hidden = demo || !stateVerified || state?.phase !== 'running' || Boolean(domains.length);
    $('test-unavailable').hidden = Boolean(domains.length);
    $('test-unavailable').textContent = t(demo ? 'testDemo' : !stateVerified || state?.phase !== 'running' || !state?.activeNodeId || !state.activeNode ? 'testInactive' : 'testNoDomains');
    select.disabled = !unlocked() || !domains.length;
    $('test-connection').disabled = !unlocked() || !testTarget || !domains.includes(testTarget);
  }
  // 与宿主启动、应用的前置条件保持一致。缺少配置时，把用户带到对应的编辑位置。
  function pendingHint() {
    const changes = [];
    if (!state.usingBackup && state.selectedNodeId !== state.activeNodeId) changes.push(t('selectedNode'));
    if (state.scope !== state.activeScope) changes.push(t('scopeTitle'));
    if (state.activeRules && ruleKeys.some((key) => state.rules[key] !== state.activeRules[key])) changes.push(t('rulesTitle'));
    return changes.length ? t('pendingChanges').replace('{changes}', changes.join(language === 'zh-CN' ? '、' : ', ')) : t('pending');
  }
  function renderService() {
    const phase = stateVerified ? state.phase : null;
    const running = phase === 'running';
    const switching = busy === 'apply';
    const starting = busy === 'start' || phase === 'starting';
    const stopping = busy === 'stop' || phase === 'stopping';
    const pending = running && state.configurationPending;
    const portPending = pending && state.port !== state.listenPort;
    const canApply = running && (pending || state.usingBackup) && !portPending;
    const unconfirmed = ready ? 'stateUnverified' : hostStatus === 'disconnected' ? 'offline' : 'waiting';
    const status = stopping ? 'stopping' : starting ? 'starting' : switching ? 'applying' : phase || unconfirmed;
    const tone = { starting: 'active', stopping: 'active', applying: 'active', running: 'success', error: 'error', stateUnverified: 'warning', offline: 'warning' }[status] || 'neutral';
    setBadge('proxy-status', t(status), tone);
    document.querySelector('.proxy-icon').dataset.tone = tone;

    let hint = '';
    let setup = '';
    if (!phase) {
      if (ready) hint = state || stateReadVersion ? 'unconfirmedHint' : 'checkingState';
    } else if (portPending) hint = 'portPending';
    else if (!state.nodes.length) {
      hint = 'firstStep';
      setup = 'importTitle';
    } else if (!state.selectedNodeId) {
      hint = 'chooseHint';
      setup = 'chooseNode';
    } else if (demo && state.selectedNodeId !== 'demo-loopback') {
      hint = 'demoNodeWarning';
      setup = 'importTitle';
    } else if (state.scope !== 'manual' && !state.rules.publicDomains) {
      hint = running ? 'missingPendingRules' : 'missingRules';
      setup = rulesDirty && rulesInput().publicDomains ? 'viewRules' : 'configureRules';
    } else if (pending) hint = 'pending';
    else if (rulesDirty || portDirty) hint = 'draftHint';
    else if (state.scope === 'manual' && !state.rules.publicDomains && !demo) hint = 'manualNoDomains';
    else if (running) hint = 'runningHint';
    else if (phase === 'ready') hint = 'readyHint';

    const transition = starting || stopping || switching;
    const hasDraft = rulesDirty || portDirty;
    $('runtime-hint').hidden = !hint || transition;
    const rules = running ? state.activeRules : state?.rules;
    $('runtime-hint').textContent = hint === 'pending' ? pendingHint() : hint ? t(hint).replace('{count}', rules ? String(splitRules(rules.publicDomains).length) : '—') : '';
    $('runtime-hint').dataset.tone = pending || hint === 'draftHint' ? 'warning' : 'neutral';
    const editingTarget = (setup === 'importTitle' && tab === 'subscriptions' && !$('import-section').hidden) || (['configureRules', 'viewRules'].includes(setup) && tab === 'rules' && ruleRows.publicDomains.length);
    $('setup').hidden = !setup || transition || editingTarget;
    $('setup').textContent = setup ? t(setup) : '';
    $('setup').dataset.step = setup;
    $('setup').disabled = !unlocked();
    $('start').hidden = Boolean(setup) || transition || !['ready', 'error'].includes(phase);
    $('start-label').textContent = t(hasDraft ? 'startSaved' : 'start');
    $('start').disabled = $('start').hidden || !unlocked();
    $('apply').hidden = Boolean(setup) || transition || !canApply;
    $('apply').textContent = t(state?.usingBackup && !pending ? 'returnPreferred' : hasDraft ? 'applySaved' : 'apply');
    $('apply').disabled = $('apply').hidden || !v2Editable();
    // 启动、切换和连接检测允许中断。状态读取失败时保留停止上一次运行的入口。
    $('stop').hidden = !ready || (!canInterrupt() && !['running', 'starting', 'stopping', 'error'].includes(state?.phase));
    $('stop').disabled = $('stop').hidden || stopping || (Boolean(busy) && !canInterrupt());
  }
  function updateControls() {
    const editable = unlocked();
    const v2 = v2Editable();
    renderService();
    for (const id of ['subscription', 'subscription-label', 'import', 'example', 'fill-demo-subscription', 'new-subscription']) $(id).disabled = !editable;
    $('cancel-import').disabled = Boolean(busy);
    const canDiagnose = stateVerified && state.phase === 'running';
    $('diagnose').hidden = !canDiagnose;
    $('diagnose').disabled = !editable || !canDiagnose;
    $('diagnose-help').textContent = t(canDiagnose ? 'diagnoseHelp' : 'diagnoseInactive');
    $('refresh').disabled = Boolean(busy) || refreshing;
    $('refresh').setAttribute('aria-busy', String(refreshing));
    $('open-port').disabled = !stateVerified || !state.v2;
    $('listen-port').disabled = !v2;
    $('reset-port').hidden = !portDirty;
    $('reset-port').disabled = !v2;
    $('save-port').disabled = !v2 || !portDirty;
    $('port-dirty').hidden = !portDirty;
    $('port-dirty').setAttribute('aria-label', t('unsavedRules'));
    updateRuleControls();
    $('explain').disabled = !v2 || !$('explain-target').value.trim();
    $('explain-target').disabled = !v2;
    $('confirm-subscription-edit').disabled = !v2;
    $('cancel-subscription-edit').disabled = Boolean(busy);
    $('rename-subscription').disabled = !v2;
    for (const e of $('rule-list').querySelectorAll('input,button')) e.disabled = !v2;
    const domains = allowedTestDomains();
    $('test-target').disabled = !editable || !domains.length;
    $('test-connection').disabled = !editable || !testTarget || !domains.includes(testTarget);
  }
  function renderOverview() {
    const running = stateVerified && state.phase === 'running';
    const sameNode = running && state.activeNodeId && state.activeNodeId === state.selectedNodeId;
    $('active-node').hidden = !running;
    $('active-node-label').textContent = running ? state.activeNode?.name || nodeLabel(state.activeNodeId) : '';
    $('selected-node').hidden = Boolean(sameNode);
    $('selected-node-title').textContent = t(running ? (state.configurationPending ? 'pendingNode' : 'preferredNode') : 'selectedNode');
    $('selected-node-label').textContent = !stateVerified ? '—' : state.selectedNodeId ? nodeLabel(state.selectedNodeId) : t(state.nodes.length ? 'noSelection' : 'noNodes');
    $('change-node').hidden = !stateVerified || !state.nodes.length || !state.selectedNodeId || tab === 'nodes';
    $('port-label').textContent = t(running ? 'listenPort' : 'plannedPort');
    const port = running ? state.port : state?.listenPort;
    $('configured-port-label').textContent = stateVerified && port ? String(port) : '—';
    const scope = running ? state.activeScope : state?.scope;
    $('port-hint').textContent = !stateVerified ? '' : running && state.port !== state.listenPort ? t('plannedPort') + ' ' + state.listenPort : t(scope === 'astra' ? 'authPort' : 'configuredEndpoint');
    const showPort = running && state.port !== null && state.activeScope !== 'astra';
    $('port-details').hidden = !showPort;
    $('http-address').textContent = showPort ? `http://127.0.0.1:${state.port}` : '';
    $('socks-address').textContent = showPort ? `socks5://127.0.0.1:${state.port}` : '';
    setNotice('runtime-error', stateVerified ? state.error : '', 'error');
    renderScope();
    renderRuntimeHealth();
    renderFailover();
  }
  function render() {
    document.documentElement.lang = language;
    document.querySelectorAll('[data-i18n]').forEach((e) => {
      const text = t(e.dataset.i18n);
      if (e.textContent !== text) e.textContent = text;
    });
    document.querySelectorAll('[data-label]').forEach((e) => {
      const text = t(e.dataset.label);
      e.setAttribute('aria-label', text);
      e.title = text;
    });
    document.querySelector('.tabs').setAttribute('aria-label', t('ariaSettings'));
    $('node-search').placeholder = t('searchNodes');
    $('demo-subscription').hidden = !demo;
    $('subscription-count').textContent = stateVerified ? String(state.subscriptions.length) : '—';
    $('node-count').textContent = stateVerified ? String(state.nodes.length) : '—';
    if (!portDirty) $('listen-port').value = stateVerified && state.listenPort ? String(state.listenPort) : '';
    renderSubscriptions();
    renderOverview();
    renderNodes();
    renderConnectionTest();
    if (!rulesDirty) renderRuleRows();
    renderRuleStatus();
    updateControls();
  }
  function setTab(value, chosen = true) {
    const returnToBar = value !== tab && document.querySelector('.management').getBoundingClientRect().top < 0;
    tab = value;
    tabChosen = chosen;
    for (const button of document.querySelectorAll('[data-tab]')) {
      const active = button.dataset.tab === tab;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      $(button.getAttribute('aria-controls')).hidden = !active;
    }
    $('probe-controls').hidden = true;
    $('new-subscription').hidden = tab !== 'subscriptions' || !$('import-section').hidden;
    $('rule-actions').hidden = tab !== 'rules' || !rulesDirty;
    if (tab === 'nodes') renderNodes();
    if (tab === 'subscriptions') renderSubscriptions();
    renderOverview();
    renderService();
    if (returnToBar) $(tab + '-panel').scrollIntoView({ block: 'start' });
  }
  function scheduleTransition() {
    window.clearTimeout(transitionTimer);
    if (busy || !state || document.hidden) return;
    const checking = state.probes || ['checking', 'searching', 'switching'].includes(state.failover?.status);
    const interval = !stateVerified ? 5000 : checking ? 750 : ['starting', 'stopping'].includes(state.phase) ? 1100 : state.phase === 'running' ? 4000 : 0;
    const expiry = Math.min(...state.nodes.filter((n) => n.health.checkedAt && n.health.status !== 'stale').map((n) => n.health.checkedAt + 300001));
    if (interval || Number.isFinite(expiry)) transitionTimer = window.setTimeout(() => void refreshState(false), interval || Math.max(1000, expiry - Date.now()));
  }
  async function refreshState(showError = true) {
    const revision = ++stateReadVersion;
    try {
      const current = parseState(await request('getState'));
      if (revision !== stateReadVersion) return;
      // 后台巡检只更新读数，不重建用户正在编辑的规则、端口和订阅表单。
      const stable = (snapshot) => JSON.stringify({ ...snapshot, nodes: null, probes: null, failover: null });
      if (!showError && !busy && stateVerified && state && stable(current) === stable(state)) {
        const updateList = tab === 'nodes' && (Boolean(state.probes || current.probes) || JSON.stringify(current.nodes) !== JSON.stringify(state.nodes));
        state = current;
        renderRuntimeHealth();
        renderFailover();
        if (updateList) renderNodes();
        scheduleTransition();
        return;
      }
      const openNodes = !tabChosen && !state && current.nodes.length > 0;
      state = current;
      stateVerified = true;
      if (openNodes) setTab('nodes', false);
      syncRules(state.rules);
      if (subscriptionEdit && !state.subscriptions.some((sub) => sub.id === subscriptionEdit.id)) closeSubscriptionEdit();
      render();
      scheduleTransition();
    } catch (error) {
      if (revision !== stateReadVersion) return;
      stateVerified = false;
      if (showError) setNotice('operation', error.message, 'error');
      render();
      scheduleTransition();
    }
  }
  function subscriptionNotice(action, input, message, tone) {
    if (action === 'loadSubscription') {
      setNotice('subscription-import-status', message, tone);
      return;
    }
    const sub = state?.subscriptions.find((item) => item.id === input.id);
    if (!sub || tone === 'success') {
      refreshFeedback = null;
      setNotice('subscription-status', sub?.label ? sub.label + ' · ' + message : message, tone);
    } else refreshFeedback = { id: input.id, message, tone };
  }
  const operationOutputs = {
    setRules: 'rules-operation',
    setPort: 'port-operation',
    setFailover: 'failover-operation',
    probeNodes: 'node-operation',
    cancelProbes: 'node-operation',
    selectNode: 'node-operation',
    diagnose: 'diagnostic',
    testConnection: 'test-result',
    explainRule: 'explain-result',
    renameSubscription: 'subscription-edit-status',
    deleteSubscription: 'subscription-edit-status',
    loadExample: 'subscription-import-status',
  };
  const canInterrupt = () => ['start', 'apply', 'testConnection'].includes(busy);
  async function run(action, input, successKey) {
    if (!ready || (busy && !(action === 'stop' && canInterrupt()))) return false;
    const version = ++actionVersion;
    busy = action;
    stateReadVersion++;
    window.clearTimeout(transitionTimer);
    const previousActive = state?.activeNodeId;
    if (['start', 'stop', 'apply'].includes(action)) {
      setNotice('test-result', '');
      testTarget = '';
    }
    const output = operationOutputs[action] || 'operation';
    setNotice('operation', '');
    if (['start', 'apply', 'stop'].includes(action)) setNotice('diagnostic', '');
    else if (isSubscriptionRead(action)) {
      setNotice('subscription-status', '');
      subscriptionNotice(action, input, t('subscriptionFeedbackPending'), 'neutral');
    } else setNotice(output, t('operationBusy'));
    render();
    try {
      const value = await request(action, input);
      if (version !== actionVersion) return false;
      if (action === 'setRules') {
        rulesDirty = false;
        setNotice('explain-result', '');
      }
      if (action === 'setPort') portDirty = false;
      if (action === 'testConnection') {
        if (!isRecord(value) || value.ok !== true || !Number.isInteger(value.status) || value.status < 100 || value.status > 599 || !Number.isFinite(value.durationMs) || value.durationMs < 0) throw new Error(t('operationFailed'));
        setNotice(
          'test-result',
          `${input.target} · ${t('testReceived')}：HTTPS ${value.status} · ${t('testTime')} ${Math.round(value.durationMs)} ms${value.status >= 400 ? ` · ${t('testHttpError')}` : ''}`,
          value.status >= 400 ? 'warning' : 'success',
        );
      }
      if (action === 'diagnose') {
        if (!isRecord(value) || typeof value.ok !== 'boolean' || typeof value.message !== 'string') throw new Error(t('operationFailed'));
        setNotice('diagnostic', safeText(value.message) || t(value.ok ? 'diagnoseOk' : 'diagnoseFailed'), value.ok ? 'success' : 'warning');
      }
      if (action === 'explainRule') {
        if (!isRecord(value) || !['ASTRA_PUBLIC', 'REJECT'].includes(value.action) || !['enterprise_domain', 'enterprise_cidr', 'non_public', 'public_domain', 'default_reject'].includes(value.reason)) throw new Error(t('operationFailed'));
        const reasons = { enterprise_domain: 'reasonEnterpriseDomain', enterprise_cidr: 'reasonEnterpriseCidr', non_public: 'reasonNonPublic', public_domain: 'reasonPublicDomain', default_reject: 'reasonDefaultReject' };
        setNotice(
          'explain-result',
          `${t('explainResult')}：${safeText(value.hostname) || '—'} · ${t(value.action === 'ASTRA_PUBLIC' ? 'proxy' : 'reject')} · ${t(reasons[value.reason])}${value.matchedRule ? ` · ${t('matchingRule')} ${safeText(value.matchedRule)}` : ''}${value.dnsNotResolved === true ? ` · ${t('dnsNotResolved')}` : ''}`,
          value.action === 'ASTRA_PUBLIC' ? 'success' : 'warning',
        );
      }
      if (!isSubscriptionRead(action) && !['diagnose', 'testConnection', 'explainRule'].includes(action)) {
        const editing = output === 'subscription-edit-status';
        setNotice(editing ? 'subscription-status' : output, successKey ? t(successKey) : '', 'success');
      }
      await refreshState(!isSubscriptionRead(action));
      if (version !== actionVersion) return false;
      if (isSubscriptionRead(action)) subscriptionNotice(action, input, stateVerified ? t(successKey) : t('subscriptionUnknown'), stateVerified ? 'success' : 'warning');
      return true;
    } catch (error) {
      if (version !== actionVersion) return false;
      await refreshState(false);
      if (version !== actionVersion) return false;
      if (isSubscriptionRead(action)) subscriptionNotice(action, input, error.message, 'error');
      else if (action === 'testConnection') setNotice(output, `${t('testFailed')} · ${error.message}`, 'error');
      else {
        const unchanged = action === 'apply' && previousActive && stateVerified && state.phase === 'running' && state.activeNodeId === previousActive;
        const duplicate = output === 'operation' && stateVerified && state.error === error.message && !unchanged;
        setNotice(output, duplicate ? '' : error.message + (unchanged ? ' · ' + t('activeUnchanged') : ''), 'error');
      }
      return false;
    } finally {
      if (version === actionVersion) {
        busy = false;
        render();
        scheduleTransition();
      }
    }
  }
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !isRecord(event.data) || event.data.protocol !== protocol) return;
    const message = event.data;
    if (message.type === 'ready') {
      if (!['light', 'dark'].includes(message.theme) || typeof message.language !== 'string' || !Object.hasOwn(copy, message.language) || typeof message.demo !== 'boolean') return;
      const first = !ready;
      ready = true;
      demo = message.demo;
      language = message.language;
      document.documentElement.dataset.theme = message.theme;
      window.clearTimeout(helloTimer);
      setConnection(demo ? 'readyDemo' : 'ready');
      render();
      if (first) void refreshState();
      return;
    }
    if (message.type !== 'response' || !Number.isSafeInteger(message.id) || message.id < 1 || typeof message.ok !== 'boolean') return;
    const pending = waiting.get(message.id);
    if (!pending) return;
    waiting.delete(message.id);
    window.clearTimeout(pending.timeout);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(hostError(message.error, pending.action));
  });
  $('refresh').addEventListener('click', async () => {
    if (!ready) {
      setConnection('connecting');
      hello();
      return;
    }
    if (refreshing || busy) return;
    refreshing = true;
    setNotice('operation', '');
    updateControls();
    try {
      await refreshState();
    } finally {
      refreshing = false;
      updateControls();
    }
  });
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  document.querySelector('.tabs').addEventListener('keydown', (event) => {
    const buttons = [...document.querySelectorAll('[data-tab]')];
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    const next = { ArrowLeft: (index + buttons.length - 1) % buttons.length, ArrowRight: (index + 1) % buttons.length, Home: 0, End: buttons.length - 1 };
    if (!Object.hasOwn(next, event.key)) return;
    event.preventDefault();
    const target = buttons[next[event.key]];
    setTab(target.dataset.tab);
    target.focus();
  });
  document.querySelectorAll('[data-scope]').forEach((b) =>
    b.addEventListener('click', () => {
      if (unlocked() && !demo && b.dataset.scope !== state.scope) void run('setScope', { scope: b.dataset.scope }, 'scopeSaved');
    }),
  );
  $('setup').addEventListener('click', () => {
    if ($('setup').dataset.step === 'importTitle') openImport();
    else if ($('setup').dataset.step === 'chooseNode') showNodes();
    else openPublicRules();
  });
  $('open-port').addEventListener('click', () => {
    setTab('settings');
    $('listen-port').focus();
    $('listen-port').select();
  });
  $('show-diagnostics').addEventListener('click', () => {
    const show = $('diagnostics').hidden;
    $('diagnostics').hidden = !show;
    $('show-diagnostics').setAttribute('aria-expanded', String(show));
    if (show) $('diagnostics').scrollIntoView({ block: 'nearest' });
  });
  $('test-rules-link').addEventListener('click', openPublicRules);
  $('new-subscription').addEventListener('click', openImport);
  $('cancel-import').addEventListener('click', () => {
    clearImport();
    renderService();
    $('new-subscription').focus();
  });
  async function submitSubscription() {
    if ($('import').disabled) return;
    const field = $('subscription');
    const url = field.value.trim();
    let valid = false;
    try {
      const parsed = new URL(url);
      valid = parsed.protocol === 'https:' && Boolean(parsed.hostname) && !parsed.username && !parsed.password && !parsed.hash && !url.includes('#') && (!parsed.port || parsed.port === '443') && url.length <= 4096;
    } catch {
      /* 不访问网络 */
    }
    if (!valid) {
      setNotice('subscription-import-status', t('ASTRA_SUB_ADDRESS'), 'warning');
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return;
    }
    const nameField = $('subscription-label');
    const label = nameField.value.trim();
    if (await run('loadSubscription', { url, ...(label ? { label } : {}) }, 'loaded')) {
      clearImport();
      renderService();
      setNotice('subscription-status', t(stateVerified ? 'loaded' : 'subscriptionUnknown'), stateVerified ? 'success' : 'warning');
      if (tab === 'subscriptions') $('new-subscription').focus({ preventScroll: true });
    }
  }
  $('import').addEventListener('click', submitSubscription);
  $('subscription').addEventListener('input', () => {
    $('subscription').removeAttribute('aria-invalid');
    setNotice('subscription-import-status', '');
  });
  document.querySelector('.import-fields').addEventListener('keydown', (event) => {
    if (event.target !== $('subscription') && event.target !== $('subscription-label')) return;
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      submitSubscription();
    }
  });
  $('fill-demo-subscription').addEventListener('click', () => {
    if (!demo || $('fill-demo-subscription').disabled) return;
    $('subscription').value = 'https://subscription.astra-demo.invalid/example.yaml';
    $('import').focus();
  });
  $('example').addEventListener('click', () => {
    if (demo && !$('example').disabled) void run('loadExample', undefined, 'exampleLoaded');
  });
  $('subscription-edit').addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!busy) closeSubscriptionEdit();
  });
  $('rename-subscription').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      $('confirm-subscription-edit').click();
    }
  });
  $('cancel-subscription-edit').addEventListener('click', closeSubscriptionEdit);
  $('confirm-subscription-edit').addEventListener('click', async () => {
    if (!subscriptionEdit || $('confirm-subscription-edit').disabled) return;
    const { id, kind } = subscriptionEdit;
    const label = $('rename-subscription').value.trim();
    if (kind === 'rename' && !label) {
      setNotice('subscription-edit-status', t('nameRequired'), 'warning');
      $('rename-subscription').focus();
      return;
    }
    const success = await run(kind === 'rename' ? 'renameSubscription' : 'deleteSubscription', kind === 'rename' ? { id, label } : { id }, kind === 'rename' ? 'renamed' : 'removed');
    if (success) closeSubscriptionEdit();
  });
  $('subscription-filter').addEventListener('change', (event) => {
    filter = event.currentTarget.value;
    renderNodes();
  });
  $('node-search').addEventListener('input', renderNodes);
  for (const item of $('health-summary').querySelectorAll('[data-status]')) {
    item.addEventListener('click', () => {
      nodeStatus = item.dataset.status;
      renderNodes();
    });
  }
  $('reset-filters').addEventListener('click', () => showNodes());
  $('locate-selected').addEventListener('click', () => locateNode(state?.selectedNodeId));
  $('locate-active').addEventListener('click', () => locateNode(state?.activeNodeId));
  $('node-search').addEventListener('keydown', (event) => {
    if (event.isComposing || event.key !== 'ArrowDown') return;
    event.preventDefault();
    $('node-list').querySelector('.node-row')?.focus();
  });
  $('node-list').addEventListener('keydown', (event) => {
    if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const row = event.target.closest('.node-row');
    if (!row) return;
    if (event.key === 'Enter' && event.target === row) {
      event.preventDefault();
      if (!event.repeat) nodeRows.get(row.dataset.nodeId)?.choose.click();
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    const rows = [...$('node-list').querySelectorAll('.node-row')];
    const index = rows.indexOf(row);
    const next = { ArrowUp: index - 1, ArrowDown: Math.min(index + 1, rows.length - 1), Home: 0, End: rows.length - 1, Escape: -1 };
    (rows[next[event.key]] || $('node-search')).focus();
  });
  $('change-node').addEventListener('click', () => showNodes());
  $('get-nodes').addEventListener('click', openImport);
  $('node-order').addEventListener('change', renderNodes);
  $('probe-nodes').addEventListener('click', () => {
    const ids = visibleNodes().map((node) => node.id);
    if (ids.length) void run('probeNodes', { ids });
  });
  $('cancel-probes').addEventListener('click', () => void run('cancelProbes', undefined, 'checksCancelled'));
  $('failover-switch').addEventListener('click', () => {
    if (state?.failover) void run('setFailover', { enabled: !state.failover.enabled, target: state.failover.target });
  });
  $('failover-target').addEventListener('change', (event) => {
    if (state?.failover) void run('setFailover', { enabled: state.failover.enabled, target: event.currentTarget.value });
  });
  $('listen-port').addEventListener('input', () => {
    portDirty = Number($('listen-port').value) !== state?.listenPort;
    $('listen-port').removeAttribute('aria-invalid');
    setNotice('port-operation', '');
    updateControls();
  });
  $('reset-port').addEventListener('click', () => {
    portDirty = false;
    $('listen-port').value = String(state.listenPort);
    $('listen-port').removeAttribute('aria-invalid');
    setNotice('port-operation', '');
    updateControls();
    $('listen-port').select();
  });
  $('listen-port').addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing && portDirty) {
      event.preventDefault();
      $('reset-port').click();
    }
  });
  $('save-port').addEventListener('click', () => {
    if ($('save-port').disabled) return;
    const port = Number($('listen-port').value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setNotice('port-operation', t('badPort'), 'warning');
      $('listen-port').setAttribute('aria-invalid', 'true');
      $('listen-port').focus();
      return;
    }
    void run('setPort', { port }, 'portSaved');
  });
  $('save-rules').addEventListener('click', () => {
    if ($('save-rules').disabled) return;
    clearRuleIssue();
    setNotice('rules-operation', '');
    const input = rulesInput();
    for (const key of ruleKeys) {
      const fields = ruleFields(key);
      for (const [index, value] of ruleRows[key].entries()) {
        const issue = ruleIssue(key, value);
        if (issue) return reportRuleIssue(fields[index], issue);
      }
      if (input[key].length > 32_768 || ruleTokens(input[key]).length > 512) return reportRuleIssue(fields[fields.length - 1], 'ruleLimit');
    }
    void run('setRules', input, 'rulesSaved');
  });
  $('reset-rules').addEventListener('click', () => {
    rulesDirty = false;
    if (ruleSnapshot) syncRules(ruleSnapshot);
    setNotice('rules-operation', '');
    render();
  });
  $('test-target').addEventListener('change', (event) => {
    testTarget = allowedTestDomains().includes(event.currentTarget.value) ? event.currentTarget.value : '';
    setNotice('test-result', '');
    updateControls();
  });
  $('test-connection').addEventListener('click', () => {
    if (!$('test-connection').disabled && testTarget && allowedTestDomains().includes(testTarget)) void run('testConnection', { target: testTarget }, '');
  });
  $('explain-target').addEventListener('input', () => {
    updateControls();
    setNotice('explain-result', '');
  });
  $('explain').addEventListener('click', () => {
    if ($('explain').disabled) return;
    const target = $('explain-target').value.trim();
    if (!target) {
      setNotice('explain-result', t('explainMissing'), 'warning');
      return;
    }
    void run('explainRule', { target }, '');
  });
  for (const [input, action] of [
    ['explain-target', 'explain'],
    ['listen-port', 'save-port'],
  ]) {
    $(input).addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        $(action).click();
      }
    });
  }
  for (const action of ['start', 'stop', 'apply', 'diagnose'])
    $(action).addEventListener('click', () => {
      if (!$(action).disabled) void run(action, ['start', 'apply'].includes(action) ? { scope: state.scope } : undefined, '');
    });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) window.clearTimeout(transitionTimer);
    else if (ready && !busy) void refreshState(false);
  });
  window.addEventListener('pagehide', () => {
    window.clearTimeout(transitionTimer);
    window.clearTimeout(helloTimer);
    for (const timer of dismissTimers.values()) window.clearTimeout(timer);
    dismissTimers.clear();
    for (const pending of waiting.values()) window.clearTimeout(pending.timeout);
    waiting.clear();
    $('subscription').value = '';
  });
  ruleRows = Object.fromEntries(ruleKeys.map((key) => [key, []]));
  // 文案折行、诊断状态和操作按钮都可能改变吸顶栏高度，焦点滚动需留出相应空间。
  for (const name of ['runtime', 'management']) {
    const bar = document.querySelector('.' + name + '-bar');
    new window.ResizeObserver(() => {
      document.documentElement.style.setProperty('--' + name + '-height', bar.offsetHeight + 'px');
    }).observe(bar);
  }
  for (const e of document.querySelectorAll('[data-icon]')) e.prepend(icon(e.dataset.icon));
  setTab(tab, false);
  render();
  setConnection('connecting');
  hello();
})();
