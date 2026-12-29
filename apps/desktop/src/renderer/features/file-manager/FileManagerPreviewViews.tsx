import { useEffect, useRef, useState } from 'react';
import type { FileManagerEntry, FileManagerPreview, FileManagerRequest, FileManagerResponse } from '@astra/shared';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { FileIcon } from '@phosphor-icons/react/dist/csr/File';
import { Button } from '../../ui/Button.js';

type Request = (request: FileManagerRequest) => Promise<FileManagerResponse>;
const mediaTypes = new Set(['video/mp4', 'audio/mp4', 'video/webm', 'audio/webm', 'audio/mpeg', 'audio/wav', 'audio/ogg']);
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export function safeImageSource(preview: FileManagerPreview, full = false): string | null {
  if (preview.kind !== 'image' || !imageTypes.has(preview.mime) || preview.base64.length > (full ? 20 : 6) * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(preview.base64)) return null;
  return 'data:' + preview.mime + ';base64,' + preview.base64;
}
function binary(preview: Extract<FileManagerPreview, { kind: 'binary' }>, max: number): Uint8Array<ArrayBuffer> | null {
  if (!(preview.bytes instanceof Uint8Array) || preview.bytes.byteLength <= 0 || preview.bytes.byteLength > max) return null;
  return Uint8Array.from(preview.bytes);
}
function LocalPdf({ preview, zh }: { preview: Extract<FileManagerPreview, { kind: 'binary' }>; zh: boolean }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(1),
    [error, setError] = useState(false),
    [painting, setPainting] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const annotation = useRef(0);
  const stop = useRef<() => void>(() => {});
  useEffect(() => {
    let disposed = false,
      stopped = false,
      task: PDFDocumentLoadingTask | undefined,
      worker: Worker | undefined,
      pdfWorker: PDFWorker | undefined;
    setDoc(null);
    setPage(1);
    setError(false);
    setPainting(true);
    const destroy = () => {
      stopped = true;
      worker?.terminate();
      pdfWorker?.destroy();
      void task?.destroy().catch(() => {});
    };
    stop.current = destroy;
    const timeout = setTimeout(() => {
      if (!disposed) {
        setError(true);
        setPainting(false);
        destroy();
      }
    }, 20_000);
    void (async () => {
      const data = binary(preview, 20 * 1024 * 1024);
      if (!data) throw Error('invalid bytes');
      const [pdf, resources] = await Promise.all([import('pdfjs-dist'), import('./pdfPreviewResources.js')]);
      if (disposed || stopped) return;
      // 强制使用本地模块 worker，不能退回主线程或载入第三方 PDF viewer。
      worker = new Worker(workerUrl, { type: 'module' });
      pdfWorker = pdf.PDFWorker.create({ port: worker });
      annotation.current = pdf.AnnotationMode.DISABLE;
      task = pdf.getDocument({
        data,
        worker: pdfWorker,
        enableXfa: false,
        useWasm: false,
        useWorkerFetch: false,
        BinaryDataFactory: resources.LocalPdfBinaryDataFactory,
        useSystemFonts: false,
        disableFontFace: true,
        stopAtErrors: true,
        disableAutoFetch: true,
        disableStream: true,
        disableRange: true,
        maxImageSize: 16_000_000,
        canvasMaxAreaInBytes: 64 * 1024 * 1024,
        isOffscreenCanvasSupported: false,
        isImageDecoderSupported: false,
      });
      const result = await task.promise;
      if (!Number.isSafeInteger(result.numPages) || result.numPages < 1 || result.numPages > 300) throw Error('page limit');
      if (!disposed && !stopped) {
        clearTimeout(timeout);
        setDoc(result);
      }
    })().catch(() => {
      if (!disposed) {
        setError(true);
        setPainting(false);
        destroy();
      }
    });
    return () => {
      disposed = true;
      clearTimeout(timeout);
      destroy();
    };
  }, [preview]);
  useEffect(() => {
    if (!doc || !canvas.current || error) return;
    const element = canvas.current;
    let disposed = false,
      render: RenderTask | undefined;
    setPainting(true);
    const timer = setTimeout(() => {
      if (!disposed) {
        setError(true);
        setPainting(false);
        render?.cancel();
        stop.current();
      }
    }, 15_000);
    void (async () => {
      const sheet = await doc.getPage(page);
      if (disposed) return;
      const size = sheet.getViewport({ scale: 1 });
      if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0 || size.width > 100_000 || size.height > 100_000) throw Error('page size');
      const viewport = sheet.getViewport({ scale: Math.min(2, 1600 / Math.max(size.width, size.height)) });
      element.width = Math.max(1, Math.ceil(viewport.width));
      element.height = Math.max(1, Math.ceil(viewport.height));
      const ctx = element.getContext('2d');
      if (!ctx) throw Error('canvas unavailable');
      render = sheet.render({ canvas: element, canvasContext: ctx, viewport, annotationMode: annotation.current });
      try {
        await render.promise;
      } finally {
        sheet.cleanup();
      }
      if (!disposed) {
        clearTimeout(timer);
        setPainting(false);
      }
    })().catch(() => {
      if (!disposed) {
        clearTimeout(timer);
        setError(true);
        setPainting(false);
        stop.current();
      }
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      render?.cancel();
    };
  }, [doc, page, error]);
  if (error) return <p role="alert">{zh ? 'PDF 无法本地解析、超出页数/时间限制或需要密码，请下载查看。' : 'PDF could not be parsed locally, exceeds limits, or requires a password. Download to view.'}</p>;
  return (
    <div className="file-manager-document-preview">
      {doc ? (
        <div className="file-manager-preview-pagination">
          <Button size="compact" disabled={painting || page <= 1} onClick={() => setPage((p) => p - 1)}>
            {zh ? '上一页' : 'Previous'}
          </Button>
          <small>
            {page} / {doc.numPages}
          </small>
          <Button size="compact" disabled={painting || page >= doc.numPages} onClick={() => setPage((p) => p + 1)}>
            {zh ? '下一页' : 'Next'}
          </Button>
        </div>
      ) : null}
      {painting ? <p role="status">{zh ? '正在本机渲染 PDF…' : 'Rendering the PDF locally…'}</p> : null}
      <canvas ref={canvas} aria-label={zh ? 'PDF 当前页面' : 'Current PDF page'} />
    </div>
  );
}
function LocalMedia({ preview, zh }: { preview: Extract<FileManagerPreview, { kind: 'binary' }>; zh: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    setError(false);
    const data = binary(preview, 16 * 1024 * 1024);
    if (!data || !mediaTypes.has(preview.mime)) {
      setError(true);
      return;
    }
    const local = URL.createObjectURL(new Blob([data], { type: preview.mime }));
    setUrl(local);
    return () => URL.revokeObjectURL(local);
  }, [preview]);
  if (error) return <p role="alert">{zh ? '本机播放器无法解码，请下载查看。' : 'The local player could not decode this file. Download to view.'}</p>;
  if (!url) return null;
  return (
    <div className="file-manager-media-preview">
      <small>{zh ? '本地文件预览，点击播放器开始播放。' : 'Local preview. Use the player controls to start playback.'}</small>
      {preview.mime.startsWith('video/') ? (
        <video src={url} controls preload="metadata" disableRemotePlayback disablePictureInPicture onError={() => setError(true)} />
      ) : (
        <audio
          src={url}
          controls
          preload="metadata"
          ref={(element) => {
            if (element) element.disableRemotePlayback = true;
          }}
          onError={() => setError(true)}
        />
      )}
    </div>
  );
}
export function FileManagerBinaryPreview({ preview, zh }: { preview: Extract<FileManagerPreview, { kind: 'binary' }>; zh: boolean }) {
  if (preview.mime === 'application/pdf') return <LocalPdf preview={preview} zh={zh} />;
  if (mediaTypes.has(preview.mime)) return <LocalMedia preview={preview} zh={zh} />;
  return <p>{zh ? '不支持此格式的本地预览。' : 'This format is unavailable for local preview.'}</p>;
}
// 单一缩略图队列避免可见列表瞬间发起大量计费请求；主进程另外限制全部预览并发。
let queue = Promise.resolve();
export function FileManagerThumbnail({ request, entry, sourceId, browseScope, enabled }: { request?: Request; entry: FileManagerEntry; sourceId: string; browseScope?: string; enabled: boolean }) {
  const root = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (
      !enabled ||
      !request ||
      !browseScope ||
      !root.current ||
      !entry.canRead ||
      !entry.identity ||
      entry.size === null ||
      entry.size <= 0 ||
      entry.size > 1024 * 1024 ||
      !/\.(png|jpe?g)$/iu.test(entry.name) ||
      !('IntersectionObserver' in window)
    )
      return;
    let disposed = false,
      visible = false,
      failed = false,
      serial = 0,
      activeId: string | null = null;
    const observer = new IntersectionObserver(
      (entries) => {
        const next = entries.some((e) => e.isIntersecting);
        if (next === visible) return;
        visible = next;
        const epoch = ++serial;
        if (!visible) {
          // 离开可视区及时释放解码内容，避免大分页积累数百张图片。
          setSrc(null);
          if (activeId) void request({ action: 'cancel-preview', requestId: activeId }).catch(() => {});
          return;
        }
        if (failed) return;
        queue = queue
          .catch(() => {})
          .then(async () => {
            if (disposed || !visible || epoch !== serial) return;
            const id = crypto.randomUUID();
            activeId = id;
            try {
              const result = await request({ action: 'preview', sourceId, entry, requestId: id, mode: 'thumbnail', expectedBrowseScope: browseScope });
              if (disposed || !visible || epoch !== serial) return;
              const image = result && typeof result === 'object' && !Array.isArray(result) && 'kind' in result && result.kind === 'image' ? safeImageSource(result) : null;
              setSrc(image);
              if (!image) failed = true;
            } catch {
              if (visible && epoch === serial) failed = true;
            } finally {
              if (activeId === id) activeId = null;
            }
          });
      },
      { rootMargin: '0px' },
    );
    observer.observe(root.current);
    return () => {
      disposed = true;
      observer.disconnect();
      if (activeId) void request({ action: 'cancel-preview', requestId: activeId }).catch(() => {});
    };
  }, [request, entry, sourceId, browseScope, enabled]);
  return (
    <span ref={root} className="file-manager-thumbnail">
      {src ? <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setSrc(null)} /> : <FileIcon size={17} aria-hidden="true" />}
    </span>
  );
}
