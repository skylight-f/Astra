import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button.js';

/** 密码只从当前表单读取，不进入工作区偏好或持久化命令。 */
export function SettingsTransferDialog({ zh, mode, busy, cancel, submit }: { zh: boolean; mode: 'export' | 'import'; busy: boolean; cancel: () => void; submit: (password?: string) => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const exporting = mode === 'export';
  async function transfer(password?: string) {
    setError('');
    try {
      await submit(password);
    } catch {
      if (exporting) setError(zh ? '无法导出，请检查配置大小和凭据库权限。' : 'Export failed. Check the configuration size and credential store permissions.');
      else setError(zh ? '无法导入，请核对密码、文件及凭据库权限。' : 'Import failed. Check the password, file and credential store permissions.');
    }
  }
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="settings-transfer-dialog"
      aria-labelledby="transfer-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) cancel();
      }}
    >
      <form
        autoComplete="off"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const fields = new FormData(event.currentTarget);
          const password = String(fields.get('password') ?? '');
          if (password.trim().length < 8) {
            setError(zh ? '密码至少需要 8 个字符。' : 'Use at least 8 characters.');
            return;
          }
          if (exporting && password !== fields.get('confirm')) {
            setError(zh ? '两次输入的密码不一致。' : 'Passwords do not match.');
            return;
          }
          event.currentTarget.reset();
          await transfer(password);
        }}
      >
        <strong id="transfer-title">{exporting ? (zh ? '导出配置' : 'Export settings') : zh ? '解锁并导入配置' : 'Unlock and import'}</strong>
        <p>
          {exporting
            ? zh
              ? '加密文件包含已保存的供应商和实例凭据。请妥善保管密码，忘记后无法找回。'
              : 'Encrypted files include provider and integration credentials. Forgotten passwords cannot be recovered.'
            : zh
              ? '请输入导出时设置的密码。仅为新增连接和实例恢复凭据，已有配置会保留。'
              : 'Enter the export password. Credentials are restored for new connections and integrations only.'}
        </p>
        <label>
          {zh ? '文件密码' : 'File password'}
          <input type="password" name="password" required minLength={8} maxLength={1024} autoComplete="off" disabled={busy} placeholder={zh ? '至少 8 个字符' : 'At least 8 characters'} />
        </label>
        {exporting && (
          <label>
            {zh ? '确认密码' : 'Confirm password'}
            <input type="password" name="confirm" required maxLength={1024} autoComplete="off" disabled={busy} />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <Button type="button" disabled={busy} onClick={cancel}>
            {zh ? '取消' : 'Cancel'}
          </Button>
          <Button variant="primary" busy={busy} type="submit">
            {exporting ? (zh ? '加密导出' : 'Export encrypted') : zh ? '解锁并导入' : 'Unlock and import'}
          </Button>
        </footer>
        {exporting && (
          <div>
            <p>{zh ? '不携带凭据时，自动化指令仍以明文保存。' : 'Without credentials, automation prompts are saved in plain text.'}</p>
            <Button type="button" disabled={busy} onClick={() => transfer()}>
              {zh ? '不含凭据导出' : 'Export without credentials'}
            </Button>
          </div>
        )}
      </form>
    </dialog>
  );
}
