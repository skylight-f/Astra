import { NetworkRuntimeError, type NetworkCoreLauncher, type NetworkCoreLease } from './supervisor.js';

interface PrivateChannel {
  postMessage(value: unknown): void;
}

const operationTimeout = 12_000;

/** 受验签 worker 只可提交固定配置和本代租约号，不能取得控制任意进程或文件的能力。 */
export function createNetworkCoreLeaseChannel(channel: PrivateChannel): { launch: NetworkCoreLauncher; receive(value: Record<string, unknown>): boolean } {
  let serial = 0;
  const requests = new Map<number, (value: Record<string, unknown> | undefined) => void>();
  const leases = new Map<number, (confirmed: boolean) => void>();

  function send(action: 'start' | 'stop', id: number, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const finish = (value: Record<string, unknown> | undefined) => {
        requests.delete(id);
        clearTimeout(timer);
        if (value?.ok === true) resolve(value);
        else reject(new NetworkRuntimeError(action === 'start' ? '未能确认核心启动。' : '未能确认核心停止。'));
      };
      const timer = setTimeout(finish, operationTimeout);
      requests.set(id, finish);
      try {
        channel.postMessage({ type: 'core-control', action, id, ...payload });
      } catch {
        finish(undefined);
      }
    });
  }

  return {
    launch(directory, config): NetworkCoreLease {
      const lease = ++serial;
      let settled = false;
      let finish!: (confirmed: boolean) => void;
      const exited = new Promise<boolean>((resolve) => {
        finish = resolve;
      });
      const confirmed = (value: boolean) => {
        if (settled) return;
        settled = true;
        leases.delete(lease);
        finish(value);
      };
      leases.set(lease, confirmed);
      const ready = send('start', lease, { directory, config }).then(({ pid }) => {
        if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) throw new NetworkRuntimeError('网络核心未返回有效启动回执。');
        return pid;
      });
      let stopping: Promise<void> | undefined;
      return {
        ready,
        exited,
        stop() {
          if (!stopping) {
            stopping = send('stop', ++serial, { lease })
              .then(() => confirmed(true))
              .catch((error: unknown) => {
                stopping = undefined;
                throw error;
              });
          }
          return stopping;
        },
      };
    },
    receive(value) {
      if (value.type === 'core-result') {
        if (typeof value.id === 'number') requests.get(value.id)?.(value);
        return true;
      }
      if (value.type === 'core-exit') {
        if (typeof value.lease === 'number' && typeof value.confirmed === 'boolean') leases.get(value.lease)?.(value.confirmed);
        return true;
      }
      return false;
    },
  };
}
