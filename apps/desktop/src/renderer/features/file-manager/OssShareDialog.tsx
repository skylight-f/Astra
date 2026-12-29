import { useEffect, useRef, useState } from 'react';
import type { FileManagerEntry, FileManagerRequest, FileManagerResponse, FileManagerSource, OssManagementResponse } from '@astra/shared';
import QRCode from 'qrcode';
import { QrCodeIcon } from '@phosphor-icons/react/dist/csr/QrCode';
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
  function change(value: string) {
    setSeconds(value);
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
        setCopied(true);
        setError('');
      } catch {
        setError(t('无法写入剪贴板，请手动复制选中的地址。', 'Copy the selected URL manually.'));
        linkInput.current?.select();
      }
      return;
    }
    if (!enabled || !window.confirm(t('持有链接的任何人都可以在有效期内下载此文件。确认生成？', 'Anyone with the URL can download this file before it expires. Generate it?'))) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await request({ action: 'oss-manage', sourceId: source.id, expectedBrowseScope: source.browseScope, operation: { kind: 'share', entry, expiresSeconds: duration } });
      if (response && !Array.isArray(response) && 'kind' in response) {
        if (response.kind === 'browse-failure') {
          setError(browseFailureText(response.code, zh));
          return;
        }
        if (response.kind === 'share' && response.url.startsWith('https://') && Date.parse(response.expiresAt) > Date.now()) {
          setResult(response);
          return;
        }
      }
      throw Error('unconfirmed');
    } catch {
      setError(t('未能生成链接，请检查对象、凭据有效期和读取权限。', 'Could not generate a URL. Check the object, credential lifetime and read permissions.'));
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
          {t('请只发给可信的人。隐藏链接、调整有效期或关闭窗口不会撤销已生成的链接。', 'Share only with trusted recipients. Hiding the URL, editing the duration or closing this window does not revoke existing links.')}
        </p>
        {source.endpointMode === 'internal' && <small>{t('此地址仅适用于可访问 OSS 内网的环境。', 'This URL requires access to the OSS internal network.')}</small>}
      </section>
    </FormDialog>
  );
}
