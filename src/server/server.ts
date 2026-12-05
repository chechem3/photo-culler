import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import { createApply } from './apply';
import { createApp, defaultStaticDir } from './app';
import { isHost } from './auth';
import type { Config } from './config';
import { createIndexer } from './indexer';
import { createMarks } from './marks';
import { opener } from './opener';
import { namespace } from './storage';

export interface ServerOptions {
  config: Config;
  /** 打包后的页面目录，默认是项目根下的 dist */
  staticDir?: string;
}

export interface RunningServer {
  url: string;
  port: number;
  namespace: string;
  close(): Promise<void>;
}

type FetchFn = (request: Request) => Response | Promise<Response>;

function describeListenError(error: NodeJS.ErrnoException, hostname: string, port: number): Error {
  if (error.code === 'EADDRINUSE') {
    return new Error(
      `端口 ${port} 已被占用。可能有另一个出游照片筛选器在运行，或者换一个端口：--port ${port + 1}`,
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
 */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { config } = options;
  const ns = namespace(config.photoRoot);
  const indexer = createIndexer({
    photoRoot: config.photoRoot,
    excludedDirs: [config.outputDir, config.stateDir],
    stateDir: config.stateDir,
    namespace: ns,
  });
  const marks = createMarks({ stateDir: config.stateDir, namespace: ns });
  const app = createApp({
    namespace: ns,
    staticDir: options.staticDir ?? defaultStaticDir(),
    indexer,
    marks,
    apply: createApply({
      indexer,
      marks,
      photoRoot: config.photoRoot,
      outputDir: config.outputDir,
    }),
    opener,
    isHost,
  });
  const fetchFn: FetchFn = (request) => app.fetch(request);
  const main = await listen(fetchFn, '127.0.0.1', config.port);
  const servers: ServerType[] = [main.server];

  // 先把服务开起来再扫描照片：页面一打开就能用，索引和缩略图在后台补齐
  void indexer.scan().catch((error: Error) => {
    console.error(`扫描照片目录出错：${error.message}`);
  });

  return {
    url: `http://127.0.0.1:${main.port}/`,
    port: main.port,
    namespace: ns,
    async close() {
      for (const server of servers.splice(0)) {
        await closeServer(server);
      }
      await indexer.close();
    },
  };
}
