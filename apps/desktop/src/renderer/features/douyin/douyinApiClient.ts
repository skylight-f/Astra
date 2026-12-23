import type { DouyinCliCapabilities, DouyinCliListRange, DouyinCliAuthSnapshot, DouyinCliLoginState, DouyinCliResult, DouyinCliStatus, DouyinCliUpdateInfo } from '@astra/shared';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';

export type DouyinVideoRange = DouyinCliListRange;
export type DouyinCoverResult = { ok: true; dataUrl: string } | { ok: false };

export interface DouyinApiClient {
  loadDouyinCapabilities(): Promise<DouyinCliCapabilities>;
  loadDouyinCliStatus(): Promise<DouyinCliStatus>;
  installDouyinCli(): Promise<DouyinCliStatus>;
  cancelDouyinCliInstall(): Promise<DouyinCliStatus>;
  checkDouyinCliUpdate(): Promise<DouyinCliUpdateInfo>;
  updateDouyinCli(): Promise<DouyinCliStatus>;
  loadDouyinAuthStatus(): Promise<DouyinCliAuthSnapshot>;
  beginDouyinLogin(force?: boolean): Promise<DouyinCliLoginState>;
  cancelDouyinLogin(): Promise<DouyinCliLoginState>;
  completeDouyinLogin(): Promise<DouyinCliLoginState>;
  logoutDouyin(): Promise<DouyinCliResult>;
  loadDouyinVideos(range: DouyinVideoRange): Promise<DouyinCliResult>;
  loadDouyinCover(ref: string, signal?: AbortSignal): Promise<DouyinCoverResult>;
  loadDouyinVideoText(videoId: string): Promise<DouyinCliResult>;
  loadDouyinFavorites(range: DouyinVideoRange): Promise<DouyinCliResult>;
}

export function createDouyinApiClient(transport: LocalApiTransport): DouyinApiClient {
  const base = '/api/douyin-cli';
  return {
    loadDouyinCapabilities: () => transport.request(`${base}/capabilities`),
    loadDouyinCliStatus: () => transport.request(`${base}/status`),
    installDouyinCli: () => transport.request(`${base}/install`, jsonRequest('POST', {})),
    cancelDouyinCliInstall: () => transport.request(`${base}/cancel`, jsonRequest('POST', {})),
    checkDouyinCliUpdate: () => transport.request(`${base}/update/check`),
    updateDouyinCli: () => transport.request(`${base}/update`, jsonRequest('POST', {})),
    loadDouyinAuthStatus: () => transport.request(`${base}/auth/status`),
    beginDouyinLogin: (force = false) => transport.request(`${base}/auth/login/begin`, jsonRequest('POST', { force })),
    cancelDouyinLogin: () => transport.request(`${base}/auth/login/cancel`, jsonRequest('POST', {})),
    completeDouyinLogin: () => transport.request(`${base}/auth/login/complete`, jsonRequest('POST', {})),
    logoutDouyin: () => transport.request(`${base}/auth/logout`, jsonRequest('POST', {})),
    loadDouyinVideos: (range) => transport.request(`${base}/videos/list`, jsonRequest('POST', range)),
    loadDouyinCover: (ref, signal) => (/^[a-f0-9]{32}$/u.test(ref) ? transport.request(`${base}/covers/${ref}`, { signal }) : Promise.resolve({ ok: false })),
    loadDouyinVideoText: (videoId) => transport.request(`${base}/videos/text`, jsonRequest('POST', { videoId })),
    loadDouyinFavorites: (range) => transport.request(`${base}/favorites/list`, jsonRequest('POST', range)),
  };
}
