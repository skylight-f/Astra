import { useEffect, useId, useState } from 'react';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import type { AstraBrowserPagePanel } from '@astra/shared';
import { Button } from '../ui/Button.js';
import { copyText } from '../ui/clipboard.js';
import { ModalPortal } from '../ui/ModalPortal.js';

/** 只在本机生成二维码，包含会话参数的页面地址不离开应用。 */
function PageCode({ url, zh }: { url: string; zh: boolean }) {
  const [image, setImage] = useState<string>();
  useEffect(() => {
    let active = true;
    void import('qrcode')
      .then(({ default: QRCode }) => QRCode.toDataURL(url, { width: 640, margin: 4, errorCorrectionLevel: 'M' }))
      .then((data) => {
        if (active) setImage(data);
      })
      .catch(() => {
        if (active) setImage('');
      });
    return () => {
      active = false;
    };
  }, [url]);

  return (
    <>
      {image ? <img src={image} alt={zh ? '页面二维码' : 'Page QR code'} /> : null}
      {image === '' ? <span role="alert">{zh ? '无法生成二维码，请复制页面链接。' : 'QR code unavailable. Copy the page link instead.'}</span> : null}
      <small dir="auto">{url}</small>
    </>
  );
}

export function BrowserPageDialog({ panel, zh, onClose }: { panel: AstraBrowserPagePanel; zh: boolean; onClose(): void }) {
  const id = useId();
  const [feedback, setFeedback] = useState('');
  const [fontSize, setFontSize] = useState(18);
  const t = (cn: string, en: string) => (zh ? cn : en);
  const qr = panel.kind === 'qr';
  const reader = panel.kind === 'reader';
  const value = qr ? panel.url : panel.text;
  const title = qr ? t('页面二维码', 'Page QR code') : reader ? t('阅读模式', 'Reading mode') : t('网页图片说明', 'Page image descriptions');
  return (
    <ModalPortal role="dialog" aria-labelledby={id} onDismiss={onClose}>
      <section className="astra-form-dialog astra-solid-form-surface browser-page-dialog" data-modal-surface="dialog" data-kind={panel.kind}>
        <header>
          <h2 id={id}>{title}</h2>
          <Button className="astra-form-dialog-close" aria-label={t('关闭', 'Close')} onClick={onClose}>
            <XIcon aria-hidden="true" />
          </Button>
        </header>
        <div className="astra-form-fields" tabIndex={0}>
          {qr ? (
            <PageCode url={panel.url} zh={zh} />
          ) : (
            <article dir="auto" style={{ fontSize }}>
              {panel.title && <h3>{panel.title}</h3>}
              {panel.text || (reader ? t('这个页面没有可提取的正文。', 'No readable text found on this page.') : t('这个页面没有提供图片说明。', 'This page has no image descriptions.'))}
            </article>
          )}
        </div>
        <footer>
          {reader && (
            <div className="browser-reader-size">
              <Button aria-label={t('减小字号', 'Smaller text')} disabled={fontSize <= 14} onClick={() => setFontSize((size) => size - 2)}>
                A−
              </Button>
              <Button aria-label={t('增大字号', 'Larger text')} disabled={fontSize >= 30} onClick={() => setFontSize((size) => size + 2)}>
                A+
              </Button>
            </div>
          )}
          <span className="astra-form-footer-hint" role="status">
            {feedback}
          </span>
          <Button
            disabled={!value}
            onClick={async () => {
              const copied = await copyText(value);
              setFeedback(copied ? t('已复制', 'Copied') : t('复制失败', 'Copy failed'));
            }}
          >
            {qr ? t('复制链接', 'Copy link') : t('复制文本', 'Copy text')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t('完成', 'Done')}
          </Button>
        </footer>
      </section>
    </ModalPortal>
  );
}
