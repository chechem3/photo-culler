import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { serve, type Http2Bindings, type HttpBindings, type ServerType } from '@hono/node-server';
import type { LanAddress, LanStatus, Project } from '../shared/types';
import { createApp, defaultStaticDir } from './app';
import { createAuth, isHost } from './auth';
import type { Config } from './config';
import { createEvents } from './events';
import { createLan } from './lan';
import { opener } from './opener';
import { createProjects } from './projects';
import { isInside, normalizeAbsPath } from './storage';
import { createApplyState, createWorkspace } from './workspace';

export interface ServerOptions {
  config: Config;
  /** 打包后的页面目录，默认是项目根下的 dist */
  staticDir?: string;
}

export interface RunningServer {
  url: string;
  port: number;
  namespace: string;
  /** 局域网模式（"家人一起筛"）的当前状态 */
  lan(): LanStatus;
  close(): Promise<void>;
}

/** 处理请求的函数：第二个参数是这次连接的信息（来源地址等） */
type FetchFn = (
  request: Request,
  bindings: HttpBindings | Http2Bindings,
) => Response | Promise<Response>;

function describeListenError(error: NodeJS.ErrnoException, hostname: string, port: number): Error {
  if (error.code === 'EADDRINUSE') {
    return new Error(
      `端口 ${port} 已被占用。可能有另一个照片筛选器在运行，或者换一个端口：--port ${port + 1}`,
      { cause: error },
    );
  }
  if (error.code === 'EACCES') {
    return new Error(`没有权限监听 ${hostname}:${port}，换一个大于 1024 的端口试试`, {
      cause: error,
    });
  }
  return new Error(`无法监听 ${hostname}:${port}：${error.message}`, { cause: error });
}

/** 在一个地址上监听，拿到系统实际分配的端口。 */
function listen(
  fetchFn: FetchFn,
  hostname: string,
  port: number,
): Promise<{ server: ServerType; port: number }> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: fetchFn, hostname, port });
    const onError = (error: NodeJS.ErrnoException) => {
      reject(describeListenError(error, hostname, port));
    };
    server.once('error', onError);
    server.once('listening', () => {
      server.off('error', onError);
      const actual = (server.address() as AddressInfo).port;
      resolve({ server, port: actual });
    });
  });
}

function closeServer(server: ServerType): Promise<void> {
  return new Promise((resolve) => {
    (server as import('node:http').Server).closeAllConnections?.();
    server.close(() => resolve());
  });
}

/**
 * 启动服务：组装各模块并监听 127.0.0.1。端口传 0 时由系统随机分配，
 * 实际地址在返回值的 url 里。打包成独立应用时也从这个函数启动。
 * 默认只有本机能访问；打开"家人一起筛"后，才在每个局域网地址上加监听。
 */
/** 两个路径指的是不是同一个地方（Windows 不分大小写） */
const samePlace = (a: string, b: string): boolean => normalizeAbsPath(a) === normalizeAbsPath(b);

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { config } = options;
  const events = createEvents();
  const applyState = createApplyState();
  const workspace = createWorkspace({
    stateDir: config.stateDir,
    events,
    applyRunning: applyState.running,
  });
  // 命令行给了 --out：这一次运行里，启动时打开的那个工程把筛选结果放到这里，不写进列表
  const runOutput = config.cliOut !== undefined ? path.resolve(config.cliOut) : undefined;
  let runOutputFor: string | undefined;
  const projects = createProjects({
    stateDir: config.stateDir,
    activate: async (project: Project) => {
      let target = project;
      if (
        runOutput !== undefined &&
        project.id === (runOutputFor ??= project.id) &&
        project.outputDir !== runOutput
      ) {
        // 配置那一关只拿配置里的照片目录比过；这个工程的文件夹可能是别的，所以这里再比一次
        if (isInside(project.photoRoot, runOutput) || samePlace(project.photoRoot, runOutput)) {
          throw new Error(`输出目录不能在照片目录里面（原图只读）：${runOutput}`);
        }
        target = { ...project, outputDir: runOutput };
      }
      await workspace.open(target);
    },
  });
  // 定好打开哪个工程（第一次运行时把配置里的照片目录变成第一个工程），然后在 workspace 里打开它
  await projects.startup(config);
  // 接口要等应用建好才有；局域网监听只会在这之后才开始
  let fetchFn: FetchFn = () => {
    throw new Error('服务还没有准备好');
  };

  // 局域网模式：在每个局域网地址上各加一个监听，和本机用同一个端口、同一套处理
  let lanPort = 0;
  const lanServers = new Map<string, ServerType>();
  const lan = createLan({
    stateDir: config.stateDir,
    listenOn: async () => {
      const addresses: LanAddress[] = [];
      const seen = new Set<string>();
      for (const [name, infos] of Object.entries(networkInterfaces())) {
        for (const info of infos ?? []) {
          if (info.family !== 'IPv4' || info.internal || seen.has(info.address)) {
            continue;
          }
          seen.add(info.address);
          try {
            const { server } = await listen(fetchFn, info.address, lanPort);
            lanServers.set(info.address, server);
            addresses.push({ ip: info.address, url: `http://${info.address}:${lanPort}/` });
          } catch (error) {
            console.error(
              `局域网地址 ${info.address}（${name}）上没能监听：${(error as Error).message}`,
            );
          }
        }
      }
      return addresses;
    },
    listenOff: async () => {
      for (const [ip, server] of [...lanServers]) {
        lanServers.delete(ip);
        await closeServer(server);
      }
    },
    online: events.clientCount,
    onChange: (enabled) => events.broadcast('lan', { enabled, online: events.clientCount() }),
  });
  // 有设备连上来或者断开，电脑页面上的在线数要跟着变
  events.onCountChange((online) => events.broadcast('lan', { enabled: lan.enabled(), online }));
  const auth = createAuth({ checkPin: lan.checkPin });

  const app = createApp({
    staticDir: options.staticDir ?? defaultStaticDir(),
    workspace,
    projects,
    opener,
    isHost,
    lan,
    auth,
    events,
    applyState,
  });
  // 连接信息（请求来自哪个地址）要一路传下去，isHost 靠它区分电脑本机和手机
  fetchFn = (request, bindings) => app.fetch(request, bindings);
  const main = await listen(fetchFn, '127.0.0.1', config.port);
  lanPort = main.port;
  const servers: ServerType[] = [main.server];

  if (config.lan) {
    // 开不起来也不耽误本机使用，说一声就行
    await lan.enable().catch((error: Error) => {
      console.error(`没能开启局域网模式：${error.message}`);
    });
  }

  return {
    url: `http://127.0.0.1:${main.port}/`,
    port: main.port,
    namespace: workspace.current()?.namespace ?? '',
    lan: () => lan.status(),

    async close() {
      await lan.disable().catch(() => undefined);
      for (const server of servers.splice(0)) {
        await closeServer(server);
      }
      await workspace.close();
    },
  };
}
