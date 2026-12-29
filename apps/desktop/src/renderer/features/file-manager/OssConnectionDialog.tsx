import { Fragment, useId, useRef, useState } from 'react';
import type { FileManagerRemoteInput, FileManagerRequest, FileManagerResponse, FileManagerSource, OssEndpointMode } from '@astra/shared';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { LockSimpleIcon } from '@phosphor-icons/react/dist/csr/LockSimple';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { ossConnectionMessages, ossFolderAt } from './fileBrowse.js';

type AuthMode = 'ak' | 'sts' | 'grant';
const networks: OssEndpointMode[] = ['public', 'internal', 'cname'];
type OssInput = Extract<FileManagerRemoteInput, { kind: 'oss' }>;
type Props = {
  source?: FileManagerSource;
  zh: boolean;
  request(input: FileManagerRequest): Promise<FileManagerResponse>;
  onClose(): void;
  onSaved(source: FileManagerSource): void;
};

// 常用地域只提供输入建议，其他地域仍可直接填写。
const regions = [
  ['cn-hangzhou', '杭州', 'Hangzhou'],
  ['cn-shanghai', '上海', 'Shanghai'],
  ['cn-beijing', '北京', 'Beijing'],
  ['cn-shenzhen', '深圳', 'Shenzhen'],
  ['cn-guangzhou', '广州', 'Guangzhou'],
  ['cn-qingdao', '青岛', 'Qingdao'],
  ['cn-chengdu', '成都', 'Chengdu'],
  ['cn-hongkong', '中国香港', 'Hong Kong'],
  ['ap-southeast-1', '新加坡', 'Singapore'],
  ['ap-northeast-1', '东京', 'Tokyo'],
  ['us-west-1', '硅谷', 'Silicon Valley'],
  ['us-east-1', '弗吉尼亚', 'Virginia'],
  ['eu-central-1', '法兰克福', 'Frankfurt'],
];

function initialDraft(source?: FileManagerSource) {
  return {
    name: source?.name ?? '',
    region: source?.bucket ? (source.region ?? '') : '',
    bucket: source?.bucket ?? '',
    prefix: source?.prefix ?? '',
    network: source?.endpointMode ?? 'public',
    cname: source?.endpointMode === 'cname' ? (source.endpoint ?? '') : '',
    payer: source?.requesterPays ?? false,
    ak: { id: '', secret: '' },
    sts: { id: '', secret: '', token: '', expiry: '' },
    grant: '',
  };
}

function customEndpoint(value: string) {
  if (!/^https:\/\/[^/?#\\\s]+\/?$/iu.test(value)) return;
  try {
    const url = new URL(value);
    if (url.port || url.username || url.password || !url.hostname.includes('.') || url.hostname.endsWith('.aliyuncs.com') || /^[0-9.]+$/u.test(url.hostname)) return;
    return url.href;
  } catch {
    return;
  }
}

function regionId(value: string) {
  const id = value.trim();
  return id && !id.startsWith('oss-') ? 'oss-' + id : id;
}

export function OssConnectionDialog({ source, zh, request, onClose, onSaved }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const id = useId();
  const [initial] = useState(() => initialDraft(source));
  const [form, setForm] = useState(initial);
  const [auth, setAuth] = useState<AuthMode>(source?.credentialKind ?? 'ak');
  const [expanded, setExpanded] = useState(Boolean(source));
  const [pending, setPending] = useState<'save' | 'test' | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; ok: boolean } | null>(null);
  const [saveUnknown, setSaveUnknown] = useState(false);
  const submitting = useRef(false);
  const busy = pending !== null;
  const legacy = Boolean(source?.requiresSecureReauthorization);
  const grant = auth === 'grant';
  const temporary = auth === 'sts';
  const keys = temporary ? form.sts : form.ak;
  // 支持把地址栏复制的 OSS 路径放入 Bucket 输入框。保留前缀原始内容，不做 URL 解码。
  const address = !grant && !legacy && form.bucket.startsWith('oss://') ? ossFolderAt(form.bucket, { name: 'OSS' })?.location : null;
  const bucket = address?.container || form.bucket.trim();
  const prefix = address?.container ? address.path : form.prefix;
  const network = form.network;
  const custom = network === 'cname';
  const requiresBucket = network !== 'public' || Boolean(prefix);
  const scoped = !grant && (requiresBucket || Boolean(bucket));
  // 账号入口与 Bucket 地域分开。新增账号由宿主选择入口，编辑旧账号不改变已有入口。
  const region = scoped ? regionId(form.region) : !grant && !source?.bucket ? source?.region : undefined;
  // 公网和内网地址由宿主生成。未改变目标时保留已保存的标准地址，避免改名时误判范围变化。
  const endpoint = custom ? customEndpoint(form.cname.trim()) : !grant && network === initial.network && region === source?.region ? source?.endpoint : undefined;
  const scopeChanged = Boolean(source && !grant && (region !== source.region || bucket !== initial.bucket || prefix !== initial.prefix || network !== initial.network || endpoint !== source.endpoint || form.payer !== initial.payer));
  const canRetain = Boolean(source?.hasCredential && !legacy && !scopeChanged && auth === (source.credentialKind ?? 'ak') && (!temporary || (source.expiresAt && Date.parse(source.expiresAt) > Date.now())));
  const retain = canRetain && !keys.id && !keys.secret && (!temporary || (!form.sts.token && !form.sts.expiry));
  const keyPlaceholder = retain ? t('已保存，留空保留', 'Saved, leave blank to keep') : '';
  const networkLabel = { public: t('公网', 'Public'), internal: t('内网', 'Internal'), cname: t('自定义域名', 'Custom domain') };
  const scopeLabel = grant ? t('使用授权码指定的范围', 'Scope from grant') : bucket ? bucket + (prefix ? '/' + prefix : '') : requiresBucket ? t('需指定 Bucket', 'Bucket required') : t('所有可访问的 Bucket', 'All accessible buckets');
  const summary = [custom && endpoint ? new URL(endpoint).hostname : networkLabel[network], scopeLabel, form.payer && t('请求者付费', 'Requester Pays')].filter(Boolean).join(' · ');

  function change(patch: Partial<typeof form>) {
    setForm((value) => ({ ...value, ...patch }));
    setFeedback(null);
  }
  function close() {
    if (!busy && (JSON.stringify(form) === JSON.stringify(initial) || window.confirm(t('连接配置尚未保存，确认放弃？', 'Discard unsaved connection settings?')))) onClose();
  }

  const regionError = scoped && region && (region.length > 64 || !/^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(region) || region.endsWith('-internal'));
  const bucketError = !grant && bucket && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket);
  const prefixError =
    !grant && prefix && (prefix.startsWith('/') || !prefix.endsWith('/') || /[?*\\\p{Cc}]/u.test(prefix) || prefix.split('/').some((part) => part === '.' || part === '..') || new TextEncoder().encode(prefix).length > 1023);
  const expiry = form.sts.expiry.trim();
  const expiryError = temporary && expiry && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(expiry) || !(Date.parse(expiry) > Date.now()) || new Date(expiry).toISOString().slice(0, 19) !== expiry.slice(0, 19));
  const keyTypeError = !grant && keys.id && keys.id.startsWith('STS.') !== temporary;
  const whitespaceError = !grant && [keys.id, keys.secret, ...(temporary ? [form.sts.token] : [])].some((value) => value.trim() !== value);
  const credentialsReady = retain || Boolean(keys.id && keys.secret && !keyTypeError && !whitespaceError && (!temporary || (form.sts.token && expiry && !expiryError)));
  const optionsInvalid = (custom && !endpoint) || (scoped && (!bucket || bucketError || prefixError || !region || regionError));
  const valid = Boolean(!optionsInvalid && (grant ? form.grant.trim() : credentialsReady));

  // 测试与保存只从当前认证方式取值。切换方式时保留各自的草稿，不把隐藏的凭据或路径交给宿主。
  function buildInput(test: boolean): OssInput {
    const common = {
      id: source?.id,
      kind: 'oss' as const,
      ...(form.name.trim() ? { name: form.name.trim() } : {}),
      endpointMode: network,
      ...(endpoint ? { endpoint } : {}),
      ...(legacy && !test ? { confirmSecureCredentialMigration: true as const } : {}),
      ...(custom || grant ? { confirmEndpoint: true as const } : {}),
      requesterPays: form.payer,
      ...(form.payer ? { acceptRequesterPays: true as const } : {}),
    };
    if (auth === 'grant') return { ...common, authorizationCode: form.grant.trim() };
    return {
      ...common,
      ...(region ? { region } : {}),
      bucket,
      prefix,
      credentialKind: auth,
      ...(retain ? {} : { accessKeyId: keys.id, accessKeySecret: keys.secret }),
      ...(temporary && !retain ? { stsToken: form.sts.token, expiresAt: expiry } : {}),
    };
  }

  async function connect(test: boolean) {
    if (!valid || submitting.current || (!test && saveUnknown)) return;
    const notices: string[] = [];
    if (legacy && !test) notices.push(t('请确认使用新凭据。旧记录会保留在受保护的备份中，旧传输需要手动核对。', 'Confirm replacement credentials. The old record is backed up and previous transfers require manual review.'));
    if (grant || custom) {
      const target = custom ? endpoint : networkLabel[network];
      notices.push(t(`请确认已授权使用「${target}」连接 OSS。`, `Confirm that you trust the OSS connection via ${target}.`) + (grant ? t('授权码中的地址会被忽略。', ' The endpoint in the grant is ignored.') : ''));
    }
    if (form.payer && !source?.requesterPays) notices.push(t('启用请求者付费后，你可能需要承担请求费和流量费。', 'Requester Pays may incur request and traffic charges.'));
    if (test) notices.push(t('将发起一次只读列表请求，可能产生请求费。不会保存凭据。', 'Send one read-only list request. Request charges may apply. Credentials will not be saved.'));
    if (notices.length && !window.confirm([...notices, test ? t('确认测试连接？', 'Test this connection?') : t('确认保存连接？', 'Save this connection?')].join('\n\n'))) return;
    submitting.current = true;
    setPending(test ? 'test' : 'save');
    setFeedback(null);
    try {
      const input = buildInput(test);
      const response = await request(test ? { action: 'test-oss-source', input, confirmed: true } : { action: 'save-source', input });
      if (response && !Array.isArray(response) && 'kind' in response && response.kind === 'oss-connection-diagnostic') {
        const { code, permission } = response;
        if (['region', 'bucket', 'prefix', 'endpoint'].includes(code) || (code === 'access_denied' && permission === 'list-buckets')) setExpanded(true);
        if (!test && response.stage === 'save' && (code === 'save_unknown' || code === 'unknown')) {
          setSaveUnknown(true);
          return;
        }
        let message = (ossConnectionMessages[code] ?? ossConnectionMessages.unknown)[zh ? 0 : 1];
        if (code === 'access_denied' && permission === 'list-buckets') message += t('请检查 ListBuckets 权限，或在更多设置中指定已授权的 Bucket。', ' Check ListBuckets or specify an authorized bucket in More settings.');
        if (code === 'access_denied' && permission === 'list-objects') message += t('请检查指定范围的 ListObjects 权限。', ' Check ListObjects for the selected scope.');
        if (!test && response.stage === 'test') message = t('未保存连接。', 'Connection not saved. ') + message;
        setFeedback({ message, ok: test && code === 'ok' });
        return;
      }
      if (test || !response || Array.isArray(response) || !('hasCredential' in response) || response.kind !== 'oss') throw Error('invalid OSS connection response');
      onSaved(response);
    } catch {
      if (test) setFeedback({ message: t('测试结果未确认，未自动重试。', 'Test result unconfirmed. No automatic retry.'), ok: false });
      else setSaveUnknown(true);
    } finally {
      submitting.current = false;
      setPending(null);
    }
  }

  function field(
    label: string,
    value: string,
    update: (value: string) => void,
    options: {
      secret?: boolean;
      placeholder?: string;
      disabled?: boolean;
      optional?: boolean;
      list?: string;
      limit?: number;
      onBlur?: () => void;
      error?: string;
      type?: 'text' | 'url';
      readOnly?: boolean;
    } = {},
  ) {
    return (
      <label>
        <span>{label}</span>
        <input
          type={options.secret ? 'password' : (options.type ?? 'text')}
          autoComplete={options.secret ? 'new-password' : 'off'}
          spellCheck={false}
          value={value}
          required={!options.optional}
          list={options.list}
          readOnly={options.readOnly}
          disabled={options.disabled}
          placeholder={options.placeholder}
          aria-label={label}
          aria-invalid={options.error ? true : undefined}
          maxLength={options.limit}
          onBlur={options.onBlur}
          onChange={(event) => update(event.target.value)}
        />
        {options.error && <small className="oss-field-error">{options.error}</small>}
      </label>
    );
  }
  const methods: [AuthMode, string][] = [
    ['ak', 'AccessKey'],
    ['sts', t('STS 临时凭证', 'STS credentials')],
    ['grant', t('授权码', 'Grant code')],
  ];
  const warning = saveUnknown ? t('保存结果未确认。请关闭弹窗并刷新来源核对，避免重复创建。', 'Save unconfirmed. Close and refresh sources to check before saving again.') : null;
  return (
    <FormDialog
      zh={zh}
      className="file-manager-profile-dialog oss-connection-dialog"
      title={source ? t('编辑阿里云 OSS', 'Edit Alibaba Cloud OSS') : t('添加阿里云 OSS', 'Add Alibaba Cloud OSS')}
      busy={busy}
      submitBusy={pending === 'save'}
      submitBusyLabel={t('正在验证并保存…', 'Verifying and saving…')}
      submitLabel={t('验证并保存', 'Verify and save')}
      submitDisabled={!valid || saveUnknown || busy}
      footerLeading={
        <Button type="button" disabled={!valid || busy} busy={pending === 'test'} busyLabel={t('正在测试…', 'Testing…')} onClick={() => void connect(true)}>
          {t('测试连接（只读）', 'Test connection (read-only)')}
        </Button>
      }
      footerStatus={
        warning || feedback ? (
          <div className="file-manager-connection-feedback">
            {warning && (
              <p role="alert" className="file-manager-error">
                {warning}
              </p>
            )}
            {feedback && (
              <p role={feedback.ok ? 'status' : 'alert'} className={feedback.ok ? 'file-manager-connection-success' : 'file-manager-error'}>
                {feedback.message}
              </p>
            )}
          </div>
        ) : undefined
      }
      onClose={close}
      onSubmit={() => connect(false)}
    >
      <div className="file-manager-form oss-connection-form">
        <div className="oss-auth-methods" role="radiogroup" aria-label={t('认证方式', 'Authentication method')}>
          {methods.map(([mode, label]) => (
            <label key={mode}>
              <input
                type="radio"
                name={id + '-auth'}
                checked={auth === mode}
                disabled={legacy && mode !== 'grant' && Boolean(source?.credentialKind) && mode !== source?.credentialKind}
                onChange={() => {
                  setAuth(mode);
                  setFeedback(null);
                }}
              />
              {label}
            </label>
          ))}
        </div>
        {legacy && <small>{t('旧连接需要重新授权。请使用相同的访问范围重新填写凭据，旧记录将保留在受保护的备份中。', 'Reauthorize the existing scope. A protected backup of the previous record will be retained.')}</small>}
        <Fragment key={auth}>
          {grant ? (
            <>
              {field(t('临时授权码', 'Temporary grant code'), form.grant, (grant) => change({ grant }), { secret: true, placeholder: t('粘贴授权码', 'Paste a grant code'), limit: 65536 })}
              <small>{t('地域、Bucket 和目录由授权码指定。', 'The grant supplies the region, bucket and folder.')}</small>
            </>
          ) : (
            <>
              {field('AccessKey ID', keys.id, (id) => change(temporary ? { sts: { ...form.sts, id } } : { ak: { ...form.ak, id } }), {
                secret: true,
                placeholder: keyPlaceholder || (temporary ? t('以 STS. 开头', 'Starts with STS.') : t('输入 AccessKey ID', 'Enter AccessKey ID')),
                limit: 256,
                optional: retain,
                error: keyTypeError ? (temporary ? t('临时凭证的 ID 以 STS. 开头。', 'Temporary IDs start with STS.') : t('这是临时密钥，请切换到 STS 临时凭证。', 'Switch to STS credentials for this ID.')) : undefined,
              })}
              {field('AccessKey Secret', keys.secret, (secret) => change(temporary ? { sts: { ...form.sts, secret } } : { ak: { ...form.ak, secret } }), {
                secret: true,
                placeholder: keyPlaceholder || t('输入 AccessKey Secret', 'Enter AccessKey Secret'),
                limit: 2048,
                optional: retain,
              })}
              {temporary && (
                <>
                  {field('STS Token', form.sts.token, (token) => change({ sts: { ...form.sts, token } }), { secret: true, placeholder: keyPlaceholder || t('输入安全令牌', 'Enter security token'), limit: 16384, optional: retain })}
                  {field(t('过期时间（UTC）', 'Expires at (UTC)'), form.sts.expiry, (expiry) => change({ sts: { ...form.sts, expiry } }), {
                    placeholder: retain ? source?.expiresAt : 'YYYY-MM-DDTHH:mm:ssZ',
                    limit: 64,
                    optional: retain,
                    error: expiryError ? t('请填写未来的 UTC 时间，格式为 YYYY-MM-DDTHH:mm:ssZ。', 'Use a future UTC time in YYYY-MM-DDTHH:mm:ssZ format.') : undefined,
                  })}
                </>
              )}
              {whitespaceError && <small className="oss-field-error">{t('密钥和令牌首尾不能有空格。', 'Remove leading or trailing spaces from credentials.')}</small>}
              {scopeChanged && !credentialsReady && <small>{t('网络、访问范围或付费设置已更改，请重新填写凭据。', 'Network, scope or billing changed. Enter credentials again.')}</small>}
              {temporary && !legacy && source?.credentialKind === 'sts' && !form.sts.id && !canRetain && !scopeChanged && (
                <small>{t('原 STS 凭证已过期或有效期未知，请填写新凭证。', 'The existing STS credentials have expired or have no verified expiry. Enter new credentials.')}</small>
              )}
            </>
          )}
        </Fragment>
        <div className="oss-connection-options">
          <Button unstyled type="button" className="oss-options-toggle" aria-expanded={expanded} aria-controls={id + '-options'} onClick={() => setExpanded(!expanded)}>
            <span>{t('更多设置', 'More settings')}</span>
            <span title={summary}>{summary}</span>
            <CaretDownIcon size={14} aria-hidden="true" />
          </Button>
          <div id={id + '-options'} className="oss-options-fields" hidden={!expanded}>
            <div className="oss-network-line">
              <div role="radiogroup" aria-label={t('连接网络', 'Network')}>
                {networks.map((mode) => (
                  <label key={mode}>
                    <input type="radio" name={id + '-network'} disabled={legacy} checked={network === mode} onChange={() => change({ network: mode })} />
                    {networkLabel[mode]}
                  </label>
                ))}
              </div>
              <label className="file-manager-checkbox">
                <input type="checkbox" checked={form.payer} disabled={legacy} onChange={(event) => change({ payer: event.target.checked })} />
                {t('请求者付费（可能产生费用）', 'Requester Pays (charges may apply)')}
              </label>
            </div>
            {custom &&
              field(t('自定义域名（HTTPS）', 'Custom domain (HTTPS)'), form.cname, (cname) => change({ cname }), {
                type: 'url',
                placeholder: 'https://oss.example.com',
                limit: 2048,
                readOnly: legacy,
                error: form.cname && !endpoint ? t('请填写完整的 HTTPS 自定义域名，不含路径。', 'Use a full HTTPS custom domain without a path.') : undefined,
              })}
            <div className={grant ? undefined : 'oss-connection-pair'}>
              {field(t('连接名称（可选）', 'Connection name (optional)'), form.name, (name) => change({ name }), { placeholder: source?.name || t('留空自动命名', 'Name automatically'), optional: true, limit: 128 })}
              {!grant &&
                field(requiresBucket ? 'Bucket' : t('Bucket（可选）', 'Bucket (optional)'), form.bucket, (bucket) => change({ bucket }), {
                  placeholder: t('名称或 oss://bucket/目录/', 'Name or oss://bucket/folder/'),
                  onBlur: () => {
                    if (address?.container) change({ bucket, prefix });
                  },
                  optional: !requiresBucket,
                  readOnly: legacy,
                  error: bucketError ? t('请填写有效的 Bucket 名称或 oss://bucket/目录/。', 'Use a valid bucket name or oss://bucket/folder/.') : undefined,
                })}
            </div>
            {scoped && (
              <div className="oss-connection-pair">
                {field(t('Bucket 所在地域', 'Bucket region'), form.region, (region) => change({ region }), {
                  list: id + '-regions',
                  limit: 64,
                  placeholder: t('选择或输入地域 ID', 'Select or enter a region ID'),
                  readOnly: legacy,
                  error: regionError ? t('填写地域 ID，如 oss-cn-hangzhou。', 'Use a region ID such as oss-cn-hangzhou.') : undefined,
                })}
                <datalist id={id + '-regions'}>
                  {regions.map(([code, cn, en]) => (
                    <option key={code} value={'oss-' + code} label={t(cn, en)} />
                  ))}
                </datalist>
                {field(t('目录前缀（可选）', 'Folder prefix (optional)'), prefix, (value) => change({ prefix: value }), {
                  placeholder: bucket ? t('例如 images/', 'e.g. images/') : t('先指定 Bucket', 'Specify a bucket first'),
                  disabled: !bucket && !prefix,
                  readOnly: legacy,
                  optional: true,
                  limit: 1023,
                  error: prefixError ? t('填写以 / 结尾的相对目录，如 images/。', 'Use a relative folder ending in /, e.g. images/.') : undefined,
                })}
              </div>
            )}
          </div>
          {!expanded && optionsInvalid && <small className="oss-field-error">{t('请展开更多设置，检查域名、Bucket 和所在地域。', 'Open More settings and check the domain, bucket and region.')}</small>}
        </div>
        <small className="oss-credentials-note">
          <LockSimpleIcon size={14} aria-hidden="true" />
          {t('只读验证通过后，凭据才会保存在本机。单独测试不会保存。', 'Credentials are saved locally only after read-only verification. Testing alone does not save them.')}
        </small>
      </div>
    </FormDialog>
  );
}
