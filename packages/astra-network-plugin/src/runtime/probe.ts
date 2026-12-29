import { request } from 'node:http';
import type { Duplex } from 'node:stream';
import { connect, type TLSSocket } from 'node:tls';
import { performance } from 'node:perf_hooks';
import { NetworkRuntimeError } from './supervisor.js';

export type NetworkReachability = { ok: true; status: number; durationMs: number };

/** 明确获准的已应用公网域名专用。仅经当前回环代理发一条无凭据 HEAD，不跟随跳转或读取正文。 */
export async function probeNetworkConnection(port: number, hostname: string, signal?: AbortSignal, authorization?: string): Promise<NetworkReachability> {
  if (!Number.isInteger(port) || port < 1024 || port > 65_535 || hostname.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(hostname)) {
    throw new NetworkRuntimeError('请输入完整的公网域名。');
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let tunnel: Duplex | undefined;
    let tls: TLSSocket | undefined;
    const start = performance.now();
    const authority = `${hostname}:443`;
    const failure = () => finish(null, '未能通过当前节点完成公网 HTTPS 检查。请核对线路、规则或目标是否可用。');
    const cancelled = () => finish(null, '连接检查已取消。');
    function finish(value: NetworkReachability | null, message?: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancelled);
      tls?.destroy();
      tunnel?.destroy();
      outgoing.destroy();
      if (value) resolve(value);
      else reject(new NetworkRuntimeError(message ?? '连接检查未完成。'));
    }
    const outgoing = request({ host: '127.0.0.1', port, method: 'CONNECT', path: authority, headers: { Host: authority, ...(authorization ? { 'Proxy-Authorization': authorization } : {}) }, agent: false, maxHeaderSize: 4096 });
    const timeout = setTimeout(failure, 8000);
    timeout.unref();
    outgoing.once('error', failure);
    outgoing.once('connect', (response, socket, head) => {
      if (settled) return socket.destroy();
      tunnel = socket;
      tunnel.once('error', failure);
      if (response.statusCode !== 200 || head.length !== 0) return failure();
      tls = connect({ socket, servername: hostname, rejectUnauthorized: true, minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'] });
      tls.once('error', failure);
      tls.once('end', failure);
      tls.once('secureConnect', () => {
        if (settled || !tls?.authorized || (tls.alpnProtocol && tls.alpnProtocol !== 'http/1.1')) return failure();
        tls.write(`HEAD / HTTP/1.1\r\nHost: ${hostname}\r\nConnection: close\r\nUser-Agent: Astra-Network-Connectivity/1.0\r\n\r\n`);
      });
      let line = Buffer.alloc(0);
      tls.on('data', (chunk: Buffer) => {
        if (settled) return;
        const newline = chunk.indexOf(10);
        const head = newline === -1 ? chunk : chunk.subarray(0, newline);
        if (line.length + head.length > 4096) return failure();
        line = Buffer.concat([line, head]);
        if (newline === -1) return;
        const code = /^HTTP\/1\.[01] ([1-5][0-9]{2})(?: |\r?$)/u.exec(line.toString('latin1'))?.[1];
        if (!code || Number(code) < 200) return failure();
        finish({ ok: true, status: Number(code), durationMs: Math.round(performance.now() - start) });
      });
      return undefined;
    });
    if (signal?.aborted) return cancelled();
    signal?.addEventListener('abort', cancelled, { once: true });
    outgoing.end();
  });
}
