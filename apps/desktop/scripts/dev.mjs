import { execFileSync, spawn } from 'node:child_process';
import { access, chmod, readFile } from 'node:fs/promises';
import { constants as fsConstants, createWriteStream } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { createServer } from 'vite';
import { devGitWorkbench } from './devGitWorkbench.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const desktop = resolve(root, 'apps/desktop');
const mode = process.env.ASTRA_DEV_MODE || 'development';
if (!['development', 'test'].includes(mode)) {
  throw new Error('开发入口仅支持 development/test；正式应用继续使用原有构建发布入口。');
}
// 仅开发入口读取配置，系统环境变量优先；不改变构建与发布的环境加载规则。
const configured = {};
for (const name of ['.env', `.env.${mode}`]) {
  try {
    Object.assign(configured, parseEnv(await readFile(resolve(root, name), 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const env = { ...configured, ...process.env };
delete env.ASTRA_RELEASE_BUILD;
delete env.ASTRA_PACKAGE_VARIANT;
// Electron 开发宿主必须进入桌面模式，不继承调用方的 Node 子进程开关。
delete env.ELECTRON_RUN_AS_NODE;
if (mode === 'development') {
  // 开发服务退出后，分离启动的 Electron 仍可能存活。只匹配本工作树的桌面主进程。
  if (process.platform === 'darwin') {
    const command = `${createRequire(import.meta.url)('electron')} ${desktop}`;
    const processes = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
    const running = processes
      .split('\n')
      .map((line) => /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line))
      .find((entry) => entry?.[3] === command);
    if (running) {
      if (running[2] === '1') {
        console.error(`Astra 开发进程（PID ${running[1]}）已与启动器分离。若页面无法加载，请在窗口中选择重新启动，或退出开发版后再运行 pnpm dev。`);
        process.exit(1);
      }
      console.log(`Astra 开发版已在运行（PID ${running[1]}），请使用现有窗口。`);
      process.exit(0);
    }
  }
  // 同一工作树共用 Electron 单实例锁，避免按任务传入不同目录绕过锁。
  env.ASTRA_USER_DATA_DIR = resolve(root, '.tmp/astra-development-data');
} else {
  env.ASTRA_USER_DATA_DIR ||= resolve(root, '.tmp/electron-test-data');
}
// Swift 原生辅助程序的模块缓存放在项目临时目录，避免受外部缓存目录权限影响。
env.CLANG_MODULE_CACHE_PATH ||= resolve(root, '.tmp/clang-module-cache');

async function ensureNodePtySpawnHelperExecutable() {
  if (process.platform !== 'darwin') return;
  const helperPath = resolve(root, 'packages/ai-runtime/node_modules/node-pty/prebuilds', `darwin-${process.arch}`, 'spawn-helper');
  try {
    await access(helperPath, fsConstants.X_OK);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    // node-pty 的预编译辅助程序必须可执行；部分依赖缓存会丢失 tarball 中的执行位。
    await chmod(helperPath, 0o755);
  }
}

let child;
let server;
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  // 只终止本次启动的进程组，不匹配或终止已安装的 Astra。
  if (child?.pid) {
    try {
      if (process.platform === 'win32') {
        // 只停止本入口仍持有的活跃开发进程树，不按程序名称查找其他 Astra。
        if (child.exitCode === null && child.signalCode === null) {
          await new Promise((resolveStop, rejectStop) => {
            const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            killer.once('error', rejectStop);
            killer.once('exit', resolveStop);
          });
        }
      } else process.kill(-child.pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') console.error(error);
    }
  }
  await server?.close();
  process.exitCode = code;
}
process.on('SIGINT', () => void stop(130));
process.on('SIGTERM', () => void stop(143));

function run(command, args, environment, logPath) {
  return new Promise((resolveExit, reject) => {
    child = spawn(command, args, { cwd: root, env: environment, stdio: logPath ? ['inherit', 'pipe', 'pipe'] : 'inherit', detached: process.platform !== 'win32', windowsHide: true });
    // Windows 日志模式复用同一个开发进程，不创建 shell/tee 进程链。
    const log = logPath ? createWriteStream(logPath) : null;
    if (log) {
      log.once('error', reject);
      child.stdout.on('data', (chunk) => {
        process.stdout.write(chunk);
        log.write(chunk);
      });
      child.stderr.on('data', (chunk) => {
        process.stderr.write(chunk);
        log.write(chunk);
      });
    }
    child.once('error', reject);
    child.once('exit', (code) => {
      log?.end();
      resolveExit(code ?? 1);
    });
  });
}

try {
  await ensureNodePtySpawnHelperExecutable();
  // 只准备工作区依赖和运行产物，Renderer 由下面的 Vite 开发服务提供。
  // Windows 直接执行当前 pnpm 的 JS 入口，避免 .cmd 与参数的二次解析。
  const pnpmEntry = process.env.npm_execpath;
  if (process.platform === 'win32' && (!pnpmEntry || !/\.(?:c?js|mjs)$/u.test(pnpmEntry))) throw new Error('Windows 开发入口请使用 pnpm dev。');
  const prepareStartedAt = performance.now();
  const code = await run(process.platform === 'win32' ? process.execPath : 'pnpm', process.platform === 'win32' ? [pnpmEntry, 'run', 'build:dev'] : ['run', 'build:dev'], env);
  if (code !== 0 || stopping) {
    await stop(code);
  } else {
    console.log(`Astra 开发运行产物已就绪（${((performance.now() - prepareStartedAt) / 1000).toFixed(2)} 秒）`);
    server = await createServer({
      root: desktop,
      mode,
      envDir: root,
      plugins: [
        ...(process.env.ASTRA_DEV_GIT_PLUGIN ? [await devGitWorkbench(process.env.ASTRA_DEV_GIT_PLUGIN)] : []),
        {
          name: 'astra-dev-refresh-csp',
          // React Refresh 注入内联前导脚本；仅开发服务放行，生产 HTML 保持严格策略。
          transformIndexHtml: {
            order: 'post',
            handler: (html) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"),
          },
        },
      ],
      server: { host: '127.0.0.1', port: 0, open: false },
    });
    await server.listen();
    const url = server.resolvedUrls.local[0];
    console.log(`Astra 开发模式：${url}（前端热更新；主进程/preload 修改后重启 pnpm dev）`);
    // 两个平台共用 Vite 与数据根，仅桌面宿主启动命令使用系统能力。
    const launchMode = process.argv[2] || 'run';
    if (!['run', '--debug', 'debug', '--logs', 'logs', '--telemetry', 'telemetry'].includes(launchMode)) throw new Error('未知开发启动模式。');
    const windows = process.platform === 'win32';
    const electronPath = windows ? createRequire(import.meta.url)('electron') : null;
    // 正常开发模式的重启交给持有 Vite 的父进程，等旧 Electron 退出再拉起下一代。
    const managed = mode === 'development' && launchMode === 'run';
    const launchEnv = {
      ...env,
      ASTRA_DEV_SERVER_READY: '1',
      ASTRA_DEV_SERVER_URL: url,
      ASTRA_DESKTOP_DIR: desktop,
      ASTRA_PROJECT_ROOT: root,
      ASTRA_DEV_LAUNCHER_PID: managed ? String(process.pid) : undefined,
      ASTRA_DEV_LAUNCHER_NODE: managed ? process.execPath : undefined,
    };
    let exitCode;
    do {
      exitCode = await run(
        windows ? electronPath : 'bash',
        windows ? [...(['debug', '--debug'].includes(launchMode) ? ['--inspect=9229'] : []), desktop] : ['script/build_and_run.sh', launchMode],
        launchEnv,
        windows && ['--logs', 'logs', '--telemetry', 'telemetry'].includes(launchMode) ? resolve(root, '.tmp/astra-development.log') : undefined,
      );
      if (!managed || stopping || exitCode !== 75) break;
      console.log('Astra 开发版正在重新启动，保留当前页面服务。');
    } while (!stopping);
    await stop(exitCode);
  }
} catch (error) {
  console.error(error);
  await stop(1);
}
