/** 订阅下载和解析只可向工作进程外传递此处的固定原因，不传回原始地址、响应或网络错误。 */
export type SubscriptionFailure =
  | 'ADDRESS'
  | 'DESTINATION'
  | 'DNS'
  | 'NETWORK'
  | 'TLS'
  | 'TIMEOUT'
  | 'AUTH'
  | 'REDIRECT'
  | 'RATE_LIMIT'
  | 'NOT_FOUND'
  | 'SERVER'
  | 'HTTP'
  | 'WEBPAGE'
  | 'EMPTY'
  | 'TOO_LARGE'
  | 'FORMAT'
  | 'UNSUPPORTED'
  | 'REFERENCES'
  | 'ENCODING'
  | 'CANCELLED';

export class NetworkSubscriptionError extends Error {
  constructor(readonly reason: SubscriptionFailure) {
    super(`ASTRA_SUB_${reason}`);
  }
}

export function subscriptionFailure(reason: SubscriptionFailure): never {
  throw new NetworkSubscriptionError(reason);
}

const stableSubscriptionCodes: Record<SubscriptionFailure, string> = {
  ADDRESS: '01',
  DESTINATION: '02',
  DNS: '03',
  NETWORK: '04',
  TLS: '05',
  TIMEOUT: '06',
  AUTH: '07',
  REDIRECT: '08',
  RATE_LIMIT: '09',
  NOT_FOUND: '10',
  SERVER: '11',
  HTTP: '12',
  WEBPAGE: '13',
  EMPTY: '14',
  TOO_LARGE: '15',
  FORMAT: '16',
  UNSUPPORTED: '17',
  REFERENCES: '18',
  ENCODING: '19',
  CANCELLED: '20',
};

/** 仅固定中文前缀和编号，兼容 0.1.146 已发布宿主的安全消息桥。新插件不要求重发宿主。 */
export function subscriptionWireMessage(reason: SubscriptionFailure): string {
  return `订阅错误代码：${stableSubscriptionCodes[reason]}`;
}
