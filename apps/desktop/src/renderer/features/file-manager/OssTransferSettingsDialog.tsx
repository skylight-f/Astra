import { useState, useRef, useEffect } from 'react';
import { defaultOssTransferSettings, ossTransferLimits, type OssTransferSettings, type FileManagerRequest, type FileManagerResponse } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
const settingFields = [
  ['uploadConcurrency', '同时上传', 'Concurrent uploads'],
  ['downloadConcurrency', '同时下载', 'Concurrent downloads'],
  ['downloadPartConcurrency', '单对象下载分片并发', 'Parallel download ranges'],
  ['partSizeMiB', '分片大小 (MiB)', 'Part size (MiB)'],
  ['objectsPerPage', '每页对象数', 'Objects per page'],
  ['requestTimeoutSeconds', '请求超时（秒）', 'Request timeout (seconds)'],
] as const;

type Props = { zh: boolean; request: (input: FileManagerRequest) => Promise<FileManagerResponse>; onClose: () => void; onSaved: () => void };
function values(result: FileManagerResponse) {
  if (!result || Array.isArray(result) || !('kind' in result) || result.kind !== 'oss-transfer-settings') throw Error('settings unavailable');
  const settings = { ...defaultOssTransferSettings };
  for (const [key] of settingFields) settings[key] = result[key];
  return settings;
}
export function OssTransferSettingsDialog({ zh, request, onClose, onSaved }: Props) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [initial, setInitial] = useState<OssTransferSettings | null>(null);
  const [draft, setDraft] = useState<OssTransferSettings>({ ...defaultOssTransferSettings });
  const [reading, setReading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const active = useRef(false);
  useEffect(() => {
    let stale = false;
    const read = async () => {
      if (stale) return;
      try {
        const current = values(await request({ action: 'oss-transfer-settings' }));
        if (!stale) {
          setInitial(current);
          setDraft(current);
          setError('');
        }
      } catch {
        if (!stale) setError(zh ? '无法读取传输设置，请重试。' : 'Unable to read settings. Please retry.');
      } finally {
        if (!stale) setReading(false);
      }
    };
    queueMicrotask(() => void read());
    return () => {
      stale = true;
    };
  }, [request, revision, zh]);
  const valid = (key: keyof OssTransferSettings) => {
    const [min, max] = ossTransferLimits[key];
    return Number.isInteger(draft[key]) && draft[key] >= min && draft[key] <= max;
  };
  const changed = !!initial && settingFields.some(([key]) => draft[key] !== initial[key]);
  const allowed = changed && !reading && !error && settingFields.every(([key]) => valid(key));
  async function submit() {
    if (!allowed || active.current) return;
    active.current = true;
    setBusy(true);
    try {
      const saved = values(await request({ action: 'save-oss-transfer-settings', settings: draft }));
      if (settingFields.some(([key]) => saved[key] !== draft[key])) throw Error('settings mismatch');
      onSaved();
      onClose();
    } catch {
      setError(t('保存结果未确认，请重新读取并核对设置。', 'Save unconfirmed. Reload and check settings.'));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return (
    <FormDialog
      zh={zh}
      className="oss-management-dialog"
      title={t('OSS 传输设置', 'OSS transfer settings')}
      busy={busy}
      submitDisabled={!allowed}
      submitLabel={t('保存设置', 'Save settings')}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        return submit();
      }}
      footerLeading={
        initial && (
          <Button disabled={busy || reading || !!error} onClick={() => setDraft({ ...defaultOssTransferSettings })}>
            {t('恢复默认值', 'Restore defaults')}
          </Button>
        )
      }
    >
      <section className="oss-action-form">
        {error && (
          <div role="alert" className="file-manager-error">
            {error}{' '}
            <Button
              size="compact"
              disabled={reading}
              onClick={() => {
                setReading(true);
                setRevision((x) => x + 1);
              }}
            >
              {t('重新读取', 'Reload')}
            </Button>
          </div>
        )}
        {reading ? (
          <small role="status">{t('正在读取设置…', 'Loading settings…')}</small>
        ) : (
          initial && (
            <>
              <div className="oss-settings-grid">
                {settingFields.map(([key, cn, en]) => {
                  const [min, max] = ossTransferLimits[key];
                  return (
                    <label key={key}>
                      {t(cn, en)}
                      <input
                        type="number"
                        required
                        step={1}
                        min={min}
                        max={max}
                        value={Number.isFinite(draft[key]) ? draft[key] : ''}
                        aria-invalid={!valid(key)}
                        onChange={(event) => setDraft({ ...draft, [key]: event.currentTarget.valueAsNumber })}
                      />
                      <small className={!valid(key) ? 'file-manager-error' : undefined}>
                        {min}–{max} · {t('默认', 'Default')} {defaultOssTransferSettings[key]}
                      </small>
                    </label>
                  );
                })}
              </div>
              <div className="oss-settings-note">
                <strong>{t('最多同时运行 10 个任务', 'Up to 10 active transfers')}</strong>
                <span>
                  {t('下载分片并发全局最多 32，单任务当前上限为 ', 'Global limit of 32 download ranges. Per-task limit is ')}
                  {valid('downloadPartConcurrency') ? Math.min(32, draft.downloadPartConcurrency) : '—'}
                </span>
                <span>{t('设置对所有 OSS 连接的后续请求生效。已有断点继续使用原分片配置。', 'Applies to future requests across OSS connections. Existing checkpoints retain their part settings.')}</span>
              </div>
            </>
          )
        )}
      </section>
    </FormDialog>
  );
}
