import type { ConversationResource, ConversationResourcePreview } from '@astra/shared';

/** 图片回到虚拟窗口时复用预览地址、解码状态和固有尺寸。 */
export interface CachedConversationImage {
  dataUrl: string;
  width?: number;
  height?: number;
  decoded?: boolean;
}

/** 当前窗口最多保留 32 张、64 MiB 的图片地址，避免长会话无限持有 Base64。 */
const conversationImageCacheLimit = 32;
/** 图片地址按 UTF-16 字符占用估算，单位为字节。 */
const conversationImageCacheByteLimit = 64 * 1024 * 1024;
/** 项目、会话、资源修订隔离图片；待登记附件使用完整受控引用。 */
const conversationImageCache = new Map<string, CachedConversationImage>();
/** 同一图片在多个位置挂载时共用一次正在进行的受控读取。 */
const pendingConversationImages = new Map<string, Promise<CachedConversationImage | null>>();
/** 当前缓存中图片地址的估算字节数。 */
let conversationImageCacheBytes = 0;

/** 资源是否为图片；与预览层判定一致。 */
export function isImageResource(resource: ConversationResource): boolean {
  return resource.kind === 'attachment' ? resource.previewKind === 'image' : resource.kind === 'file' && !resource.externalReference && resource.iconKind === 'image';
}

/** 命中的预览移到最近使用位置，不缓存读取或解码失败。 */
export function cachedConversationImage(key: string): CachedConversationImage | null {
  const image = conversationImageCache.get(key);
  if (!image) return null;
  conversationImageCache.delete(key);
  conversationImageCache.set(key, image);
  return image;
}

/** 超出容量的大图只在当前组件使用，其余预览按最近使用顺序淘汰。 */
export function rememberConversationImage(key: string, image: CachedConversationImage): CachedConversationImage {
  forgetConversationImage(key);
  if (image.dataUrl.length * 2 > conversationImageCacheByteLimit) return image;
  conversationImageCache.set(key, image);
  conversationImageCacheBytes += image.dataUrl.length * 2;
  while (conversationImageCache.size > conversationImageCacheLimit || conversationImageCacheBytes > conversationImageCacheByteLimit) forgetConversationImage(conversationImageCache.keys().next().value!);
  return image;
}

/** 失败和显式重试均移除旧预览，下一次仍经过原授权读取入口。 */
export function forgetConversationImage(key: string): void {
  const previous = conversationImageCache.get(key);
  if (previous) conversationImageCacheBytes -= previous.dataUrl.length * 2;
  conversationImageCache.delete(key);
}

/** 虚拟行卸载不取消共享读取；失败不留缓存，用户可沿用原入口重试。 */
export function loadCachedConversationImage(key: string, load: () => Promise<string | null>): Promise<CachedConversationImage | null> {
  const cached = cachedConversationImage(key);
  if (cached) return Promise.resolve(cached);
  const pending = pendingConversationImages.get(key);
  if (pending) return pending;
  const request = load()
    .then((dataUrl) => (dataUrl ? rememberConversationImage(key, { dataUrl }) : null))
    .finally(() => pendingConversationImages.delete(key));
  pendingConversationImages.set(key, request);
  return request;
}

/** 记录浏览器确认的尺寸，重新挂载第一帧即可保留图片比例。 */
export function decodedConversationImage(key: string, preview: CachedConversationImage, image: HTMLImageElement): CachedConversationImage {
  return rememberConversationImage(key, { ...preview, width: image.naturalWidth, height: image.naturalHeight, decoded: true });
}

/** 预取和缩略图按同一个修订身份共用读取和解码结果。 */
export function conversationResourceImageKey(resource: ConversationResource): string {
  return JSON.stringify(['resource', resource.projectId, resource.conversationId, resource.id, resource.updatedAt]);
}

/** 预先解码受控缩略图，正式组件挂载时可直接取得图片与固有尺寸。 */
export async function preloadConversationImage(resource: ConversationResource, load: () => Promise<ConversationResourcePreview>, signal: AbortSignal): Promise<void> {
  const key = conversationResourceImageKey(resource);
  const preview = await loadCachedConversationImage(key, async () => {
    const result = await load();
    return result.kind === 'image' ? result.dataUrl : null;
  });
  if (!preview || preview.decoded || signal.aborted) return;
  const image = new Image();
  image.src = preview.dataUrl;
  await image.decode();
  if (!signal.aborted) decodedConversationImage(key, preview, image);
}
