/** 抖音开放 CLI 受管安装进度，阶段名称与共享进度组件一致。 */
export interface DouyinCliInstallProgress {
  stage: 'preparing' | 'downloading' | 'verifying' | 'installing';
  receivedBytes?: number;
  totalBytes?: number | null;
}

/** 抖音开放 CLI 的检测、版本与安装状态。 */
export interface DouyinCliStatus {
  status: 'missing' | 'installing' | 'ready' | 'error';
  /** 当前命令是否为 Astra 受管安装；用户自行安装的命令由 CLI 自己更新。 */
  managed?: boolean;
  version?: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  installation?: DouyinCliInstallProgress;
  message?: string;
}

/** 登录态摘要，只保留界面需要的状态字段，不携带任何凭据。 */
export interface DouyinCliAuthStatus {
  loggedIn: boolean;
  credentialStatus?: string;
  /** 不透明的宿主本次运行账号标识，可用于隔离页面缓存。 */
  accountKey?: string;
  accountLabel?: string;
  /** 兼容旧客户端；新版宿主不再返回原始 OpenID。 */
  openId?: string;
  expiresAt?: string;
  tokenExpired?: boolean;
  missingScopes: string[];
  requiredScopes?: string[];
  requestedScopes?: string[];
  reauthorizationRequired?: boolean;
  reauthorizationReason?: string;
  scopeVerification?: string;
}

/** 登录状态查询结果；CLI 不可用或调用失败时通过 error 说明。 */
export interface DouyinCliAuthSnapshot {
  ok: boolean;
  status?: DouyinCliAuthStatus;
  error?: string;
}

/** 扫码登录流程状态。pending 时二维码以本地 data URL 提供给界面展示。 */
export type DouyinCliLoginState = { status: 'idle' } | { status: 'pending'; qrDataUrl?: string; expiresAt?: string; retryAfterSeconds: number; verificationUrl?: string } | { status: 'succeeded' } | { status: 'error'; message: string };

export interface DouyinCliError {
  code?: string;
  message: string;
  retryable?: boolean;
}

/** 单个 CLI 业务命令的统一返回；data 保留抖音开放接口的原始结构。 */
export interface DouyinCliResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: DouyinCliError;
  logId?: string;
}

/** 版本检查结果。 */
export interface DouyinCliUpdateInfo {
  currentVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  error?: string;
}
/** 作品游标单位为毫秒，收藏游标单位为微秒；字符串保持原始整数精度。 */
export interface DouyinCliListRange {
  count: number;
  minTime?: number | string;
  maxTime?: number | string;
}

/** 官方已核实命令参考与本机实际 CLI 版本分开，不承诺未知版本或授权权限。 */
export interface DouyinCliCapabilities {
  referenceVersion: '1.0.12';
  installedVersion?: string;
  availability: 'verified' | 'unknown' | 'missing';
  commands: { command: string; label: string; kind: 'read' | 'auth' | 'maintenance' }[];
  unavailable: string[];
}
