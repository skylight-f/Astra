import { useEffect, useRef, useState } from 'react';
import type { FileManagerEntry, FileManagerRequest, FileManagerResponse, FileManagerSource, OssManagementResponse } from '@astra/shared';
import QRCode from 'qrcode';
import { QrCodeIcon } from '@phosphor-icons/react/dist/csr/QrCode';
import { AstraSelect } from '../../AstraSelect.js';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { browseFailureText, ossAddress } from './fileBrowse.js';

type Props = { zh: boolean; source: FileManagerSource; entry: FileManagerEntry; request: (input: FileManagerRequest) => Promise<FileManagerResponse>; onClose: () => void };
const durations = [
  [300, '5 分钟', '5 min'],
  [900, '15 分钟', '15 min'],
  [3600, '1 小时', '1 hour'],
  [86400, '1 天', '1 day'],
  [604800, '7 天', '7 days'],
] as const;
type Link = Extract<OssManagementResponse, { kind: 'share' }>;
type Domains = Extract<OssManagementResponse, { kind: 'share-domains' }>;

function ShareCode({ url, zh }: { url: string; zh: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let stale = false;
    // 只在本机画布生成，签名地址不交给外部二维码服务。
    void QRCode.toCanvas(el, url, { width: 512, margin: 4, errorCorrectionLevel: 'M' })
      .then(() => {
        if (!stale) {
          el.style.removeProperty('width');
          el.style.removeProperty('height');
        }
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
      el.getContext('2d')?.clearRect(0, 0, el.width, el.height);
    };
  }, [url]);
  return failed ? (
    <small role="alert">{zh ? '地址过长或无法生成二维码，请复制链接。' : 'QR code unavailable. Copy the URL instead.'}</small>
  ) : (
    <div className="oss-share-code">
      <canvas ref={canvas} role="img" aria-label={zh ? '扫码下载' : 'Scan to download'} />
      <small>{zh ? '扫码下载，二维码与链接同时过期。' : 'Scan to download. The QR code expires with the URL.'}</small>
    </div>
  );
}

export function OssShareDialog({ zh, source, entry, request, onClose }: Props) {
  const t = (a: string, b: string) => (zh ? a : b);
  const credentialEnd = source.expiresAt ? Date.parse(source.expiresAt) : Number.POSITIVE_INFINITY;
  const [now, setNow] = useState(() => Date.now());
  const [seconds, setSeconds] = useState(() => String(Math.min(3600, Math.max(1, Math.floor((credentialEnd - now) / 1000) - 5))));
  const [domains, setDomains] = useState<Domains | null>(null);
  const [domain, setDomain] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<Link | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const linkInput = useRef<HTMLTextAreaElement>(null);
  const active = useRef(false);
  const duration = Number(seconds);
  const invalid = !Number.isInteger(duration) || duration < 1 || duration > 604800;
  const exceeds = !(now + duration * 1000 < credentialEnd);
  const enabled = !busy && !source.requesterPays && !invalid && !exceeds;
  const bucket = entry.location.container;
  const selectedDomain = domain || domains?.defaultDomain;
  const domainLabel = t('访问域名', 'Access domain');
  const defaultLabel = domains ? domains.defaultDomain || t('当前连接域名', 'Current connection') : t('当前连接域名（正在读取其他域名…）', 'Current connection (loading other domains…)');
  useEffect(() => {
    if (source.requesterPays) return;
    let disposed = false;
    async function loadDomains() {
      if (disposed) return;
      try {
        const response = await request({ action: 'oss-manage', sourceId: source.id, expectedBrowseScope: source.browseScope, operation: { kind: 'share-domains', bucket } });
        if (disposed) return;
        if (response && !Array.isArray(response) && 'kind' in response && response.kind === 'share-domains') {
          setDomains(response);
          return;
        }
      } catch {
        // 域名查询失败时保留当前连接的签发能力。
      }
      if (!disposed) setDomains({ kind: 'share-domains', defaultDomain: '', alternatives: [], warning: 'unavailable' });
    }
    queueMicrotask(() => void loadDomains());
    return () => {
      disposed = true;
    };
  }, [bucket, source.id, source.browseScope, source.requesterPays, request, refresh]);
  useEffect(() => {
    if (!result && !Number.isFinite(credentialEnd)) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (result && Date.parse(result.expiresAt) <= time) {
        setResult(null);
        setShowCode(false);
        setCopied(false);
        setError(zh ? '链接已过期，请重新生成。' : 'The URL expired. Generate a new one.');
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [result, credentialEnd, zh]);
  function change(value: string, nextDomain = domain) {
    setSeconds(value);
    setDomain(nextDomain);
    setShowCode(false);
    setResult(null);
    setError('');
    setCopied(false);
    setNow(Date.now());
  }
  async function submit() {
    if (active.current) return;
    if (result) {
      if (Date.parse(result.expiresAt) <= Date.now()) {
        change(seconds);
        setError(t('链接已过期。', 'The URL expired.'));
        return;
      }
      try {
        if (!(await window.astra?.writeClipboardText(result.url))?.written) throw Error('clipboard');
        if (linkInput.current?.value !== result.url) return;
        setCopied(true);
        setError('');
      } catch {
        if (linkInput.current?.value !== result.url) return;
        setError(t('无法写入剪贴板，请手动复制选中的地址。', 'Copy the selected URL manually.'));
        linkInput.current.select();
      }
      return;
    }
    if (!enabled || !window.confirm(t('持有链接的任何人都可以在有效期内下载此文件。确认生成？', 'Anyone with the URL can download this file before it expires. Generate it?'))) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await request({
        action: 'oss-manage',
        sourceId: source.id,
        expectedBrowseScope: source.browseScope,
        operation: { kind: 'share', entry, expiresSeconds: duration, ...(domain ? { domain } : {}) },
      });
      if (response && !Array.isArray(response) && 'kind' in response) {
        if (response.kind === 'browse-failure') {
          setError(browseFailureText(response.code, zh));
          return;
        }
        if (response.kind === 'share' && response.url.startsWith('https://') && (!selectedDomain || new URL(response.url).hostname === selectedDomain) && Date.parse(response.expiresAt) > Date.now()) {
          setResult(response);
          return;
        }
      }
      throw Error('unconfirmed');
    } catch {
      setError(
        domain
          ? t('未能生成链接，请确认所选域名仍绑定到此 Bucket，并检查凭据和读取权限。', 'Could not generate a URL. Check the domain mapping, credentials and read permissions.')
          : t('未能生成链接，请检查对象、凭据有效期和读取权限。', 'Could not generate a URL. Check the object, credential lifetime and read permissions.'),
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return (
    <FormDialog
      zh={zh}
      className="oss-management-dialog"
      title={t('获取地址', 'Get URL')}
      busy={busy}
      submitBusyLabel={t('生成中…', 'Generating…')}
      submitLabel={result ? t('复制链接', 'Copy URL') : t('生成签名链接', 'Generate signed URL')}
      submitDisabled={!result && !enabled}
      onSubmit={(event) => {
        event.preventDefault();
        return submit();
      }}
      onClose={onClose}
    >
      <section className="oss-action-form">
        <div className="oss-batch-route">
          <strong>{entry.name}</strong>
          <small>{ossAddress(entry.location)}</small>
        </div>
        {!source.requesterPays && (
          <div className="oss-share-domain">
            <label>
              <span>{domainLabel}</span>
              <AstraSelect
                size="regular"
                ariaLabel={domainLabel}
                value={domain}
                triggerTitle={selectedDomain}
                searchPlaceholder={t('搜索域名', 'Search domains')}
                disabled={busy || !domains?.alternatives.length}
                options={[{ value: '', label: defaultLabel }, ...(domains?.alternatives ?? []).map((host) => ({ value: host, label: host }))]}
                onChange={(host) => {
                  if (host !== domain) change(seconds, host);
                }}
              />
            </label>
            {domains && !domains.warning && !domains.alternatives.length && <small>{t('此 Bucket 没有其他已启用的域名。', 'This bucket has no other enabled domains.')}</small>}
            {domains?.warning && (
              <div className="oss-controls" role="status">
                <small className="file-manager-muted">
                  {domains.warning === 'access_denied'
                    ? t('缺少 oss:ListCname 权限，仍可使用当前域名。', 'Missing oss:ListCname permission. The current domain is still available.')
                    : t('未能读取绑定域名，仍可使用当前域名。', 'Could not load mapped domains. The current domain is still available.')}
                </small>
                {!result && !domain && (
                  <Button
                    size="compact"
                    onClick={() => {
                      setDomains(null);
                      setRefresh((value) => value + 1);
                    }}
                  >
                    {t('重试', 'Retry')}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
        <div className="oss-controls oss-options" role="group" aria-label={t('常用有效期', 'Common lifetimes')}>
          {durations.map(([value, cn, en]) => (
            <Button size="compact" key={value} disabled={now + value * 1000 >= credentialEnd} aria-pressed={value === duration} onClick={() => change(String(value))}>
              {t(cn, en)}
            </Button>
          ))}
        </div>
        <label>
          {t('有效期（秒）', 'Lifetime in seconds')}
          <input type="number" min={1} max={604800} step={1} aria-invalid={invalid || exceeds} value={seconds} onChange={(event) => change(event.target.value)} />
        </label>
        {source.expiresAt && (
          <small>
            {t('当前凭据到期时间', 'Credential expiry')} · {new Date(credentialEnd).toLocaleString()}
          </small>
        )}
        {!result && (source.requesterPays || invalid || exceeds) ? (
          <small role="alert" className="file-manager-error">
            {source.requesterPays
              ? t('请求者付费连接不支持生成链接。', 'URLs are unavailable for requester-pays connections.')
              : invalid
                ? t('请输入 1 到 604800 之间的整数。', 'Enter a whole number from 1 to 604800.')
                : t('链接必须早于当前凭据到期。', 'Use a lifetime shorter than the remaining credential lifetime.')}
          </small>
        ) : null}
        {result ? (
          <div className="oss-secret">
            <strong>
              {t('到期时间', 'Expires')} · {new Date(result.expiresAt).toLocaleString()}
            </strong>
            <textarea ref={linkInput} readOnly spellCheck={false} autoComplete="off" value={result.url} rows={4} onFocus={(event) => event.currentTarget.select()} aria-label={t('签名链接', 'Signed URL')} />
            <div className="oss-controls">
              <Button size="compact" aria-expanded={showCode} onClick={() => setShowCode((v) => !v)}>
                <QrCodeIcon size={15} aria-hidden="true" />
                {showCode ? t('隐藏二维码', 'Hide QR code') : t('显示二维码', 'Show QR code')}
              </Button>
              <Button size="compact" onClick={() => change(seconds)}>
                {t('隐藏链接', 'Hide URL')}
              </Button>
              {copied && <small role="status">{t('链接已复制', 'URL copied')}</small>}
            </div>
            {showCode && <ShareCode url={result.url} zh={zh} />}
          </div>
        ) : null}
        {error && (
          <div role="alert" className="file-manager-error">
            {error}
          </div>
        )}
        <p className="file-manager-muted">
          {t('请只发给可信的人。切换域名或调整有效期后需重新生成链接，原链接不会被撤销。', 'Share only with trusted recipients. Changing the domain or lifetime requires a new URL and does not revoke the previous one.')}
        </p>
        {source.endpointMode === 'internal' && !domain && <small>{t('此地址仅适用于可访问 OSS 内网的环境。', 'This URL requires access to the OSS internal network.')}</small>}
      </section>
    </FormDialog>
  );
}
