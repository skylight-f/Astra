/* global document, window, URL */
'use strict';

// iframe 只与 Astra 宿主交换白名单消息，不直接访问网络或系统。
(() => {
  const protocol = 'astra-network-v1';
  const methods = new Set([
    'getState',
    'getVpnStatus',
    'loadSubscription',
    'refreshSubscription',
    'renameSubscription',
    'deleteSubscription',
    'loadExample',
    'selectNode',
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
  const ruleKeys = ['enterpriseDomains', 'enterpriseCidrs', 'publicDomains'];
  const $ = (id) => document.getElementById(id);
  const copy = {
    'zh-CN': {
      title: '网络',
      subtitle: '企业网络由系统管理；外网代理仅在本机受控范围内运行。',
      refresh: '刷新状态',
      vpnTitle: '企业 VPN',
      vpnSubtitle: '由 IT 或系统应用配置，插件仅读取状态。',
      vpnLimit: '不连接或断开 VPN、不修改路由；Cisco Secure Client 等企业客户端由 IT 管理，不读取凭据或控制连接。',
      proxyTitle: '外网本机代理',
      proxySubtitle: '只运行固定回环地址上的代理服务，不修改系统代理。',
      selectedNode: '所选节点',
      activeNode: '实际在用',
      listenPort: '计划监听端口',
      start: '启动代理',
      stop: '停止',
      apply: '应用切换',
      diagnose: '诊断',
      localEndpoint: '实际本机监听',
      portHelp: '仅供明确配置代理的应用使用；监听成功不代表外网可达。',
      subscriptionsTitle: '订阅',
      subscriptionsHelp: '订阅地址不回显。刷新失败保留上次成功导入的数据。',
      subscriptionName: '订阅名称（可选）',
      subscriptionLabel: 'HTTPS 订阅地址',
      subscriptionHelp: '提交后清空地址输入；宿主按其安全存储策略管理，不在页面记录。',
      importTitle: '导入订阅',
      import: '导入',
      fillDemoSubscription: '填入演示订阅地址',
      example: '加载离线演示节点',
      demoSubscriptionHelp: '仅离线样例验证，不使用真实订阅；导入的外部演示节点不代表可连接。',
      nodesTitle: '节点',
      nodesHelp: '选择节点只更改待应用配置。代理运行时，只有明确点击「应用切换」才切换实际节点。',
      filterSubscription: '订阅来源',
      searchNodes: '搜索节点',
      allSubscriptions: '全部订阅',
      otherNodes: '其他 / 演示节点',
      testTitle: 'HTTPS 连接检查',
      testHelp: '仅对明确选定的已应用公网域名，通过当前实际代理发送一次 HTTPS HEAD；不跟随跳转、不读取正文。这不是测速，也不自动探测。',
      testDemo: '演示模式不访问外网，可使用本机诊断。',
      testInactive: '启动代理并应用配置后，才可检查连接。',
      testNoDomains: '当前没有明确放行且可检查的已应用公网域名。',
      testChoose: '请选择要检查的公网域名',
      testRun: '检查 HTTPS 连接',
      testReceived: '已收到 HTTPS 响应',
      testHttpError: '目标返回错误状态，不代表业务访问成功。',
      testTime: '本次请求耗时',
      testFailed: 'HTTPS 检查未取得响应',
      portTitle: '本机监听设置',
      portSettingsHelp: '仅使用 127.0.0.1，保存端口后需停止并重新启动；不会修改系统代理。',
      savePort: '保存端口',
      rulesTitle: '分流规则',
      rulesHelp: '企业地址优先拒绝，IT VPN 由系统管理；只有明确匹配的公网域名可以使用此代理，其他请求默认拒绝。',
      enterpriseDomains: '企业域名',
      enterpriseCidrs: '企业网段',
      publicDomains: '公网域名',
      reject: '拒绝',
      proxy: '允许经代理',
      addRule: '添加规则',
      removeRule: '移除',
      defaultRule: '默认未匹配的请求',
      saveRules: '保存规则',
      resetRules: '撤销未保存修改',
      explainTitle: '规则命中说明',
      explainHelp: '按已保存规则在本机解释域名或 IP，不执行 DNS 或网络请求；不是连通性测试。',
      explain: '查看命中',
      scopeTitle: '使用范围',
      scopeText: '仅本机回环代理，不提供系统全局开关。订阅与规则由宿主管理，所见持久状态以宿主恢复结果为准。遵守企业安全政策。',
      connecting: '正在连接 Astra 宿主…',
      disconnected: '未连接 Astra 宿主，请在 Astra 内打开并刷新。',
      readyDemo: '演示模式 · 离线样例，不使用真实订阅',
      waiting: '待查询',
      waitingHost: '等待宿主返回状态。',
      stateUnverified: '状态未确认',
      managed: '系统管理',
      unavailable: '状态不可用',
      vpnReadFailed: '暂时无法读取企业 VPN 状态。',
      idle: '未启动',
      ready: '已就绪',
      starting: '启动中',
      running: '运行中',
      stopping: '停止中',
      error: '运行异常',
      noNodes: '暂无节点',
      noSubscriptions: '暂无订阅。可导入 HTTPS 地址，或加载离线演示。',
      operationBusy: '正在处理，请稍候…',
      badUrl: '请输入有效的 HTTPS 订阅地址。',
      badPort: '请输入 1024–65535 的整数端口。',
      operationFailed: '操作未完成，请刷新状态后重试。',
      timeout: '宿主响应超时，请刷新状态。',
      loaded: '已提交订阅导入，结果见订阅列表。',
      exampleLoaded: '已加载演示节点。',
      nodeChanged: '节点选择已保存；实际使用状态见上方。',
      rulesSaved: '规则已保存；运行中生效需明确应用。',
      portSaved: '监听端口已保存；实际监听状态见上方。',
      startSent: '已请求启动，实际状态以宿主为准。',
      stopSent: '已请求停止，实际状态以宿主为准。',
      applySent: '已请求应用切换，实际状态以宿主为准。',
      diagnoseOk: '本机诊断完成。',
      diagnoseFailed: '诊断发现问题。',
      pending: '配置已保存，尚未应用到运行中的代理。',
      portPending: '计划端口与实际监听不同。请停止后重新启动以应用端口。',
      activeUnchanged: '切换未完成；宿主确认原节点仍在运行。',
      unknownNode: '节点详情未读取',
      notRunning: '未运行',
      selected: '已选',
      active: '在用',
      select: '选择',
      refreshSubscription: '刷新订阅',
      rename: '重命名',
      remove: '移除',
      confirm: '确认',
      cancel: '取消',
      renameTitle: '重命名订阅',
      removeTitle: '确认移除订阅',
      removeHint: '移除此订阅及其待用节点。若原节点正在运行，将继续使用现有配置，直到明确应用其他配置或停止代理。',
      renameHint: '只修改名称，不重新读取订阅 URL。',
      nameRequired: '请输入订阅名称。',
      refreshed: '已请求刷新，具体结果见列表。',
      renamed: '订阅名称已保存。',
      removed: '订阅已移除。',
      lastRefresh: '上次成功刷新',
      never: '尚无成功刷新',
      imported: '已导入',
      skipped: '已跳过',
      duplicates: '已去重',
      subscriptionFailed: '刷新失败，保留旧数据',
      savedRules: '已保存规则',
      activeRules: '实际应用规则',
      unsavedRules: '有未保存修改',
      noRules: '暂无规则',
      requiredRule: '请输入域名或 CIDR。',
      explainMissing: '请输入域名或 IP。',
      explainResult: '命中解释',
      reasonEnterpriseDomain: '企业域名优先拒绝',
      reasonEnterpriseCidr: '企业网段优先拒绝',
      reasonNonPublic: '非公网目的地拒绝',
      reasonPublicDomain: '命中明确公网域名',
      reasonDefaultReject: '未命中允许规则，默认拒绝',
      dnsNotResolved: '未进行 DNS 查询，仅按输入名称和 no-resolve 规则判断；实际企业 IP 或 split DNS 路径未知。',
      matchingRule: '命中规则',
      ruleValue: '域名或网段',
      ariaSettings: '网络配置',
      demoNodeWarning: '该演示节点不代表真实连接。',
    },
    'en-US': {
      title: 'Network',
      subtitle: 'Enterprise networking is system-managed; the external proxy runs locally within its configured scope.',
      refresh: 'Refresh status',
      vpnTitle: 'Enterprise VPN',
      vpnSubtitle: 'Configured by IT or system apps. Status is read-only.',
      vpnLimit: 'Does not connect or disconnect VPN or change routes. IT manages clients such as Cisco Secure Client; no credential access or connection control.',
      proxyTitle: 'Local external proxy',
      proxySubtitle: 'Local loopback proxy only; no system proxy changes.',
      selectedNode: 'Selected node',
      activeNode: 'Actually active',
      listenPort: 'Configured port',
      start: 'Start proxy',
      stop: 'Stop',
      apply: 'Apply changes',
      diagnose: 'Diagnose',
      localEndpoint: 'Actual local listener',
      portHelp: 'For explicitly configured apps only. A listening port is not proof of internet reachability.',
      subscriptionsTitle: 'Subscriptions',
      subscriptionsHelp: 'URLs are never displayed. A failed refresh preserves previously imported data.',
      subscriptionName: 'Subscription name (optional)',
      subscriptionLabel: 'HTTPS subscription URL',
      subscriptionHelp: 'The URL input is cleared on submit and never stored on this page. The host manages it according to its storage policy.',
      importTitle: 'Import subscription',
      import: 'Import',
      fillDemoSubscription: 'Fill demo subscription URL',
      example: 'Load offline example nodes',
      demoSubscriptionHelp: 'Offline fixtures only; no real subscriptions. Imported demo nodes are not evidence of connectivity.',
      nodesTitle: 'Nodes',
      nodesHelp: 'Selection changes pending configuration. While running, explicitly apply changes to switch the active node.',
      filterSubscription: 'Subscription source',
      searchNodes: 'Search nodes',
      allSubscriptions: 'All subscriptions',
      otherNodes: 'Other / demo nodes',
      testTitle: 'HTTPS connection check',
      testHelp: 'Only for an explicitly selected, applied public domain. Send one HTTPS HEAD via the actual active proxy, without redirects or response body. Not a speed test; never runs automatically.',
      testDemo: 'Demo mode does not access the internet. Use local diagnostics.',
      testInactive: 'Start the proxy and apply configuration before checking a connection.',
      testNoDomains: 'No explicitly allowed, testable public domain in the applied rules.',
      testChoose: 'Choose a public domain to check',
      testRun: 'Check HTTPS connection',
      testReceived: 'Received HTTPS response',
      testHttpError: 'The target returned an error status; this is not application success.',
      testTime: 'This request took',
      testFailed: 'HTTPS check did not receive a response',
      portTitle: 'Local listener settings',
      portSettingsHelp: 'Loopback 127.0.0.1 only. A changed port requires stop and start; no system proxy changes.',
      savePort: 'Save port',
      rulesTitle: 'Routing rules',
      rulesHelp: 'Enterprise addresses are rejected first; IT VPN stays system-managed. Only explicitly matched public domains may use this proxy. Other requests are denied by default.',
      enterpriseDomains: 'Enterprise domains',
      enterpriseCidrs: 'Enterprise ranges',
      publicDomains: 'Public domains',
      reject: 'Reject',
      proxy: 'Allow via proxy',
      addRule: 'Add rule',
      removeRule: 'Remove',
      defaultRule: 'Unmatched requests',
      saveRules: 'Save rules',
      resetRules: 'Discard unsaved changes',
      explainTitle: 'Explain rule match',
      explainHelp: 'Explain a domain or IP against saved rules locally, without DNS or network requests. This is not a connectivity test.',
      explain: 'Explain match',
      scopeTitle: 'Scope',
      scopeText: 'Loopback proxy only; no system-wide controls. The host manages subscriptions and rules; restored host state is authoritative. Follow enterprise security policies.',
      connecting: 'Connecting to Astra host…',
      disconnected: 'Not connected. Open the plugin within Astra and refresh.',
      readyDemo: 'Demo mode · Offline fixtures, no real subscriptions',
      waiting: 'Not checked',
      waitingHost: 'Waiting for host status.',
      stateUnverified: 'Status unconfirmed',
      managed: 'System managed',
      unavailable: 'Status unavailable',
      vpnReadFailed: 'Enterprise VPN status is temporarily unavailable.',
      idle: 'Stopped',
      ready: 'Ready',
      starting: 'Starting',
      running: 'Running',
      stopping: 'Stopping',
      error: 'Error',
      noNodes: 'No nodes',
      noSubscriptions: 'No subscriptions. Import an HTTPS URL or load an offline example.',
      operationBusy: 'Working…',
      badUrl: 'Enter a valid HTTPS subscription URL.',
      badPort: 'Enter an integer port from 1024–65535.',
      operationFailed: 'Action could not be completed. Refresh and retry.',
      timeout: 'Host response timed out. Refresh status.',
      loaded: 'Subscription import requested. Check the subscription list.',
      exampleLoaded: 'Example nodes loaded.',
      nodeChanged: 'Node selection saved. See actual active state above.',
      rulesSaved: 'Rules saved. Apply explicitly while running.',
      portSaved: 'Listener port saved. Check actual listener above.',
      startSent: 'Start requested; actual status is authoritative.',
      stopSent: 'Stop requested; actual status is authoritative.',
      applySent: 'Apply requested; actual status is authoritative.',
      diagnoseOk: 'Local diagnosis complete.',
      diagnoseFailed: 'Diagnostics found a problem.',
      pending: 'Configuration saved but not yet applied to the running proxy.',
      portPending: 'The configured port differs from the actual listener. Stop and start to apply it.',
      activeUnchanged: 'Switch incomplete; the host confirms the original node remains active.',
      unknownNode: 'Node details unavailable',
      notRunning: 'Not running',
      selected: 'Selected',
      active: 'Active',
      select: 'Select',
      refreshSubscription: 'Refresh',
      rename: 'Rename',
      remove: 'Remove',
      confirm: 'Confirm',
      cancel: 'Cancel',
      renameTitle: 'Rename subscription',
      removeTitle: 'Remove subscription?',
      removeHint: 'Remove this subscription and its desired nodes. An already-running configuration remains active until you explicitly apply another one or stop.',
      renameHint: 'Changes the label only; does not fetch or reveal the URL.',
      nameRequired: 'Enter a subscription name.',
      refreshed: 'Refresh requested. Check the list for the result.',
      renamed: 'Subscription name saved.',
      removed: 'Subscription removed.',
      lastRefresh: 'Last successful refresh',
      never: 'Never refreshed successfully',
      imported: 'Imported',
      skipped: 'Skipped',
      duplicates: 'Duplicates',
      subscriptionFailed: 'Refresh failed; previous data retained',
      savedRules: 'Saved rules',
      activeRules: 'Actually applied rules',
      unsavedRules: 'Unsaved changes',
      noRules: 'No rules',
      requiredRule: 'Enter a domain or CIDR.',
      explainMissing: 'Enter a domain or IP.',
      explainResult: 'Match explanation',
      reasonEnterpriseDomain: 'Enterprise domain denied first',
      reasonEnterpriseCidr: 'Enterprise range denied first',
      reasonNonPublic: 'Non-public destination denied',
      reasonPublicDomain: 'Explicit public domain matched',
      reasonDefaultReject: 'No allow match; rejected by default',
      dnsNotResolved: 'No DNS lookup: only the input name and no-resolve rules were evaluated. Actual enterprise IPs or split DNS paths are unknown.',
      matchingRule: 'Matched rule',
      ruleValue: 'Domain or network range',
      ariaSettings: 'Network configuration',
      demoNodeWarning: 'This demo node is not evidence of a live connection.',
    },
  };
  let language = 'zh-CN',
    ready = false,
    demo = false,
    state = null,
    stateVerified = false,
    stateReadVersion = 0,
    vpn = null,
    vpnFailed = false,
    busy = false,
    rulesDirty = false,
    ruleSnapshot = null,
    ruleRows = {},
    portDirty = false,
    tab = 'subscriptions',
    subscriptionEdit = null,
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
  function hostError(error) {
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
        ['loadSubscription', 'refreshSubscription', 'apply'].includes(action) ? 60000 : 30000,
      );
      waiting.set(id, { resolve, reject, timeout });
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
    $('connection').textContent = t(key);
    $('connection').dataset.tone = key === 'disconnected' ? 'warning' : 'neutral';
    $('connection').hidden = key === 'ready' && !demo;
  }
  function setNotice(id, message, tone = 'neutral') {
    const e = $(id);
    e.textContent = safeText(message);
    e.dataset.tone = tone;
    e.hidden = !e.textContent;
  }
  function setBadge(id, label, tone = 'neutral') {
    const e = $(id);
    e.textContent = label;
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
  function parseState(value) {
    if (!isRecord(value) || !phases.has(value.phase) || !Array.isArray(value.nodes) || !validRules(value.rules)) throw new Error(t('operationFailed'));
    const nodes = new Map();
    for (const node of value.nodes) {
      if (isRecord(node) && typeof node.id === 'string' && node.id && typeof node.name === 'string' && typeof node.type === 'string' && !nodes.has(node.id))
        nodes.set(node.id, { id: node.id, name: safeText(node.name, 200), type: safeText(node.type, 50), subscriptionId: typeof node.subscriptionId === 'string' ? node.subscriptionId : null });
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
          error: safeText(sub.error),
        });
    }
    return {
      phase: value.phase,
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
  function renderSubscriptions() {
    const list = $('subscription-list');
    list.replaceChildren();
    const subscriptions = state?.subscriptions ?? [];
    if (!subscriptions.length) {
      list.append(element('p', t('noSubscriptions'), 'hint'));
      return;
    }
    for (const sub of subscriptions) {
      const row = element('article', undefined, 'record-row');
      const copy = element('div', undefined, 'record-copy');
      copy.append(element('strong', sub.label || t('subscriptionName')));
      copy.append(element('small', `${t('lastRefresh')}：${dateText(sub.lastRefreshedAt)}`));
      copy.append(element('small', `${t('imported')} ${sub.imported ?? '—'} · ${t('skipped')} ${sub.skipped ?? '—'} · ${t('duplicates')} ${sub.duplicates ?? '—'}`));
      if (sub.error) {
        const p = element('p', `${t('subscriptionFailed')} · ${sub.error}`, 'inline-error');
        copy.append(p);
      }
      row.append(copy);
      const actions = element('div', undefined, 'row-actions');
      actions.append(
        button(t('refreshSubscription'), () => void run('refreshSubscription', { id: sub.id }, 'refreshed'), !v2Editable() || (demo && sub.id === 'demo')),
        button(t('rename'), () => openSubscriptionEdit(sub, 'rename'), !v2Editable()),
        button(t('remove'), () => openSubscriptionEdit(sub, 'remove'), !v2Editable(), 'danger'),
      );
      row.append(actions);
      list.append(row);
    }
  }
  function openSubscriptionEdit(sub, kind) {
    subscriptionEdit = { id: sub.id, kind };
    $('subscription-edit').hidden = false;
    $('subscription-edit-title').textContent = `${t(kind === 'rename' ? 'renameTitle' : 'removeTitle')} · ${sub.label}`;
    $('rename-label').hidden = kind !== 'rename';
    $('rename-subscription').hidden = kind !== 'rename';
    $('rename-subscription').value = kind === 'rename' ? sub.label : '';
    $('subscription-edit-hint').textContent = t(kind === 'rename' ? 'renameHint' : 'removeHint');
    $('confirm-subscription-edit').className = kind === 'remove' ? 'danger' : 'primary';
    if (kind === 'rename') $('rename-subscription').focus();
    else $('confirm-subscription-edit').focus();
  }
  function closeSubscriptionEdit() {
    subscriptionEdit = null;
    $('subscription-edit').hidden = true;
    $('rename-subscription').value = '';
  }
  function renderNodes() {
    const filterField = $('subscription-filter');
    const options = [['', t('allSubscriptions')], ...(state?.subscriptions ?? []).map((sub) => [sub.id, sub.label])];
    if ((state?.nodes ?? []).some((n) => !n.subscriptionId)) options.push(['other', t('otherNodes')]);
    if (!options.some(([id]) => id === filter)) filter = '';
    filterField.replaceChildren(
      ...options.map(([id, label]) => {
        const option = element('option', label);
        option.value = id;
        return option;
      }),
    );
    filterField.value = filter;
    const list = $('node-list');
    list.replaceChildren();
    const query = $('node-search').value.trim().toLocaleLowerCase();
    const matches = (state?.nodes ?? []).filter((n) => (!filter || (filter === 'other' ? !n.subscriptionId : n.subscriptionId === filter)) && (!query || `${n.name} ${n.type}`.toLocaleLowerCase().includes(query)));
    if (!matches.length) {
      list.append(element('p', t('noNodes'), 'hint'));
      return;
    }
    const groups = new Map();
    for (const node of matches) {
      const group = node.subscriptionId ?? 'other';
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(node);
    }
    for (const [id, nodes] of groups) {
      const section = element('section', undefined, 'node-group');
      section.append(element('h4', `${state?.subscriptions.find((sub) => sub.id === id)?.label || t('otherNodes')} · ${nodes.length}`));
      for (const node of nodes) {
        const selected = node.id === state.selectedNodeId;
        const active = stateVerified && state.phase === 'running' && node.id === state.activeNodeId;
        const row = element('article', undefined, 'record-row node-row');
        const description = element('div', undefined, 'record-copy');
        description.append(element('strong', node.name || t('unknownNode')), element('small', node.type));
        const badges = element('div', undefined, 'row-actions');
        if (active) {
          const badge = element('span', t('active'), 'badge');
          badge.dataset.tone = 'success';
          badges.append(badge);
        }
        if (selected) {
          const badge = element('span', t('selected'), 'badge');
          badge.dataset.tone = 'active';
          badges.append(badge);
        }
        badges.append(button(t('select'), () => void run('selectNode', { id: node.id }, 'nodeChanged'), !unlocked() || selected));
        row.append(description, badges);
        section.append(row);
      }
      list.append(section);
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
    rulesDirty = ruleKeys.some((key) => rulesInput()[key] !== splitRules(ruleSnapshot?.[key] ?? '').join('\n')) || ruleKeys.some((key) => (ruleRows[key] ?? []).some((value) => !value.trim()));
    updateControls();
    renderRuleStatus();
  }
  function syncRules(rules) {
    ruleSnapshot = rules;
    if (!rulesDirty) {
      ruleRows = Object.fromEntries(ruleKeys.map((key) => [key, splitRules(rules[key])]));
      renderRuleRows();
    }
  }
  function renderRuleRows() {
    const root = $('rule-list');
    root.replaceChildren();
    for (const key of ruleKeys) {
      const group = element('section', undefined, 'rule-group');
      const header = element('header');
      header.append(element('strong', t(key)));
      const badge = element('span', t(key === 'publicDomains' ? 'proxy' : 'reject'), 'badge');
      badge.dataset.tone = key === 'publicDomains' ? 'active' : 'warning';
      header.append(
        badge,
        button(
          t('addRule'),
          () => {
            ruleRows[key].push('');
            rulesDirty = true;
            renderRuleRows();
            updateControls();
            renderRuleStatus();
            [...root.querySelectorAll(`[data-rule-key="${key}"] input`)].at(-1)?.focus();
          },
          !v2Editable(),
          'rule-add',
        ),
      );
      group.append(header);
      if (!(ruleRows[key] ?? []).length) group.append(element('p', t('noRules'), 'hint'));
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
        row.append(
          field,
          button(
            t('removeRule'),
            () => {
              ruleRows[key].splice(index, 1);
              updateRuleDirty();
              renderRuleRows();
            },
            !v2Editable(),
            'rule-remove',
          ),
        );
        group.append(row);
      }
      root.append(group);
    }
  }
  function renderRuleStatus() {
    const saved = stateVerified && state ? ruleKeys.reduce((sum, key) => sum + splitRules(state.rules[key]).length, 0) : '—';
    const actual = stateVerified && state?.phase === 'running' ? state.activeRules : null;
    const active = actual ? ruleKeys.reduce((sum, key) => sum + splitRules(actual[key]).length, 0) : '—';
    $('active-rules-preview').hidden = !actual;
    const list = $('active-rules-list');
    list.replaceChildren();
    if (actual)
      for (const key of ruleKeys) {
        const row = element('div');
        row.append(element('strong', t(key)), element('p', splitRules(actual[key]).join(' · ') || t('noRules'), 'hint'));
        list.append(row);
      }
    setNotice('rules-status', `${t('savedRules')} ${saved} · ${t('activeRules')} ${active}${rulesDirty ? ` · ${t('unsavedRules')}` : ''}`, rulesDirty ? 'warning' : 'neutral');
  }
  let testContext = '';
  let testTarget = '';
  function allowedTestDomains() {
    if (demo || !stateVerified || state?.phase !== 'running' || !state.activeNodeId || !state.activeNode || !state.activeRules || state.port === null) return [];
    const enterprise = splitRules(state.activeRules.enterpriseDomains);
    return [...new Set(splitRules(state.activeRules.publicDomains).map((value) => value.replace(/^\*?\./u, '').toLowerCase()))].filter((host) => {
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
    select.replaceChildren();
    const placeholder = element('option', t('testChoose'));
    placeholder.value = '';
    select.append(placeholder);
    for (const domain of domains) {
      const option = element('option', domain);
      option.value = domain;
      select.append(option);
    }
    select.value = testTarget;
    select.setAttribute('aria-label', t('testChoose'));
    $('test-controls').hidden = !domains.length;
    $('test-unavailable').hidden = Boolean(domains.length);
    $('test-unavailable').textContent = t(demo ? 'testDemo' : !stateVerified || state?.phase !== 'running' || !state?.activeNodeId || !state.activeNode ? 'testInactive' : 'testNoDomains');
    select.disabled = !unlocked() || !domains.length;
    $('test-connection').disabled = !unlocked() || !testTarget || !domains.includes(testTarget);
  }
  function updateControls() {
    const phase = state?.phase,
      editable = unlocked(),
      v2 = v2Editable();
    for (const id of ['subscription', 'subscription-label', 'import', 'example', 'fill-demo-subscription']) $(id).disabled = !editable;
    $('start').disabled = !editable || !['ready', 'error'].includes(phase) || !state?.selectedNodeId || (demo && state.selectedNodeId !== 'demo-loopback');
    $('stop').disabled = !ready || busy || !['running', 'starting', 'error'].includes(phase);
    $('apply').disabled = !v2 || phase !== 'running' || !state.configurationPending || state.listenPort !== state.port || !state.selectedNodeId || (demo && state.selectedNodeId !== 'demo-loopback');
    $('diagnose').disabled = !ready || busy;
    $('refresh').disabled = busy;
    $('listen-port').disabled = !v2;
    $('save-port').disabled = !v2 || !portDirty;
    $('save-rules').disabled = !v2 || !rulesDirty;
    $('reset-rules').disabled = !v2 || !rulesDirty;
    $('explain').disabled = !v2 || !$('explain-target').value.trim();
    $('explain-target').disabled = !v2;
    $('confirm-subscription-edit').disabled = !v2;
    $('cancel-subscription-edit').disabled = busy;
    $('rename-subscription').disabled = !v2;
    for (const e of $('rule-list').querySelectorAll('input,button')) e.disabled = !v2;
    $('test-target').disabled = !editable || !allowedTestDomains().length;
    $('test-connection').disabled = !editable || !testTarget || !allowedTestDomains().includes(testTarget);
  }
  function render() {
    document.documentElement.lang = language;
    document.querySelectorAll('[data-i18n]').forEach((e) => {
      e.textContent = t(e.dataset.i18n);
    });
    for (const e of document.querySelectorAll('nav.tabs,[aria-label="Network configuration"]')) e.setAttribute('aria-label', t('ariaSettings'));
    $('explain-target').setAttribute('aria-label', t('explainTitle'));
    $('demo-subscription').hidden = !demo;
    if (!ready) {
      setBadge('proxy-status', t('waiting'));
      setBadge('vpn-status', t('waiting'));
      $('vpn-message').textContent = t('waitingHost');
    } else if (vpn) {
      setBadge('vpn-status', t(vpn.status), vpn.status === 'managed' ? 'success' : 'neutral');
      $('vpn-message').textContent = safeText(vpn.message) || t(vpn.status);
    } else {
      setBadge('vpn-status', t(vpnFailed ? 'unavailable' : 'waiting'));
      $('vpn-message').textContent = t(vpnFailed ? 'vpnReadFailed' : 'waitingHost');
    }
    const phase = state?.phase;
    if (phase) setBadge('proxy-status', t(phase), phase === 'running' ? 'success' : phase === 'error' ? 'error' : ['starting', 'stopping'].includes(phase) ? 'active' : 'neutral');
    if (ready && !stateVerified) setBadge('proxy-status', t('stateUnverified'), 'warning');
    $('selected-node-label').textContent = stateVerified ? nodeLabel(state?.selectedNodeId) : '—';
    $('active-node-label').textContent = stateVerified ? (phase === 'running' ? state.activeNode?.name || nodeLabel(state.activeNodeId) : t('notRunning')) : '—';
    $('configured-port-label').textContent = stateVerified && state?.listenPort ? String(state.listenPort) : '—';
    const showPort = stateVerified && phase === 'running' && state.port !== null;
    $('port-details').hidden = !showPort;
    $('http-address').textContent = showPort ? `http://127.0.0.1:${state.port}` : '';
    $('socks-address').textContent = showPort ? `socks5://127.0.0.1:${state.port}` : '';
    setNotice(
      'pending-state',
      stateVerified && phase === 'running' && state.configurationPending
        ? t(state.listenPort !== state.port ? 'portPending' : 'pending')
        : demo && stateVerified && state?.selectedNodeId && state.selectedNodeId !== 'demo-loopback'
          ? t('demoNodeWarning')
          : '',
      'warning',
    );
    setNotice('runtime-error', stateVerified ? state?.error : '', 'error');
    if (!portDirty) $('listen-port').value = stateVerified && state?.listenPort ? String(state.listenPort) : '';
    renderSubscriptions();
    renderNodes();
    renderConnectionTest();
    if (!rulesDirty && state) renderRuleRows();
    renderRuleStatus();
    updateControls();
  }
  function setTab(value) {
    tab = value;
    document.querySelectorAll('[data-tab]').forEach((b) => {
      if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    for (const id of ['subscriptions', 'nodes', 'rules']) $(`${id}-panel`).hidden = id !== tab;
  }
  function scheduleTransition() {
    window.clearTimeout(transitionTimer);
    if (state && ['starting', 'stopping'].includes(state.phase) && !busy) transitionTimer = window.setTimeout(() => void refreshState(false), 1100);
  }
  async function refreshState(showError = true) {
    const revision = ++stateReadVersion;
    try {
      const current = parseState(await request('getState'));
      if (revision !== stateReadVersion) return;
      state = current;
      stateVerified = true;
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
  async function refreshVpn() {
    try {
      const value = await request('getVpnStatus');
      if (!isRecord(value) || !['managed', 'unavailable'].includes(value.status) || typeof value.message !== 'string') throw new Error(t('vpnReadFailed'));
      vpn = value;
      vpnFailed = false;
    } catch {
      vpn = null;
      vpnFailed = true;
    }
    render();
  }
  async function run(action, input, successKey) {
    if (!ready || busy) return false;
    busy = true;
    stateReadVersion++;
    window.clearTimeout(transitionTimer);
    const previousActive = state?.activeNodeId;
    if (['start', 'stop', 'apply'].includes(action)) {
      setNotice('test-result', '');
      testTarget = '';
    }
    if (action === 'testConnection') setNotice('test-result', t('operationBusy'));
    render();
    setNotice('operation', t('operationBusy'));
    try {
      const value = await request(action, input);
      if (action === 'setRules') rulesDirty = false;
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
      setNotice('operation', successKey ? t(successKey) : '', 'success');
      await refreshState();
      return true;
    } catch (error) {
      await refreshState(false);
      if (action === 'testConnection' && allowedTestDomains().includes(input.target)) setNotice('test-result', `${t('testFailed')} · ${error.message}`, 'error');
      setNotice('operation', `${error.message}${action === 'apply' && previousActive && stateVerified && state.phase === 'running' && state.activeNodeId === previousActive ? ` · ${t('activeUnchanged')}` : ''}`, 'error');
      return false;
    } finally {
      busy = false;
      render();
      scheduleTransition();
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
      if (first) void Promise.all([refreshState(), refreshVpn()]);
      return;
    }
    if (message.type !== 'response' || !Number.isSafeInteger(message.id) || message.id < 1 || typeof message.ok !== 'boolean') return;
    const pending = waiting.get(message.id);
    if (!pending) return;
    waiting.delete(message.id);
    window.clearTimeout(pending.timeout);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(hostError(message.error));
  });
  $('refresh').addEventListener('click', () => {
    if (!ready) {
      setConnection('connecting');
      hello();
      return;
    }
    void Promise.all([refreshState(), refreshVpn()]);
  });
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  function submitSubscription() {
    if ($('import').disabled) return;
    const field = $('subscription');
    const url = field.value.trim();
    let valid = false;
    try {
      const parsed = new URL(url);
      valid = parsed.protocol === 'https:' && Boolean(parsed.hostname);
    } catch {
      /* 不访问网络 */
    }
    if (!valid) {
      setNotice('operation', t('badUrl'), 'warning');
      return;
    }
    field.value = '';
    const label = $('subscription-label').value.trim();
    $('subscription-label').value = '';
    void run('loadSubscription', { url, ...(label ? { label } : {}) }, 'loaded');
  }
  $('import').addEventListener('click', submitSubscription);
  $('subscription').addEventListener('keydown', (event) => {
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
  $('cancel-subscription-edit').addEventListener('click', closeSubscriptionEdit);
  $('confirm-subscription-edit').addEventListener('click', async () => {
    if (!subscriptionEdit || $('confirm-subscription-edit').disabled) return;
    const { id, kind } = subscriptionEdit;
    const label = $('rename-subscription').value.trim();
    if (kind === 'rename' && !label) {
      setNotice('operation', t('nameRequired'), 'warning');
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
  $('listen-port').addEventListener('input', () => {
    portDirty = Number($('listen-port').value) !== state?.listenPort;
    updateControls();
  });
  $('save-port').addEventListener('click', () => {
    if ($('save-port').disabled) return;
    const port = Number($('listen-port').value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setNotice('operation', t('badPort'), 'warning');
      return;
    }
    void run('setPort', { port }, 'portSaved');
  });
  $('save-rules').addEventListener('click', () => {
    if ($('save-rules').disabled) return;
    if (ruleKeys.some((key) => ruleRows[key].some((value) => !value.trim() || /[\r\n]/u.test(value)))) {
      setNotice('operation', t('requiredRule'), 'warning');
      return;
    }
    void run('setRules', rulesInput(), 'rulesSaved');
  });
  $('reset-rules').addEventListener('click', () => {
    rulesDirty = false;
    if (ruleSnapshot) syncRules(ruleSnapshot);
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
  for (const action of ['start', 'stop', 'apply', 'diagnose'])
    $(action).addEventListener('click', () => {
      if (!$(action).disabled) void run(action, undefined, action === 'diagnose' ? '' : `${action}Sent`);
    });
  window.addEventListener('pagehide', () => {
    window.clearTimeout(transitionTimer);
    window.clearTimeout(helloTimer);
    for (const pending of waiting.values()) window.clearTimeout(pending.timeout);
    waiting.clear();
    $('subscription').value = '';
  });
  ruleRows = Object.fromEntries(ruleKeys.map((key) => [key, []]));
  renderRuleRows();
  setTab(tab);
  render();
  setConnection('connecting');
  hello();
})();
