import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Health } from '../shared/types';

export interface AppDeps {
  namespace: string;
  /** 打包后的页面目录（绝对路径） */
  staticDir: string;
  /** 只给测试用：加一个必然出错的接口，验证出错时的返回 */
  debugError?: boolean;
}

/** 默认的页面目录：项目根下的 dist，按本文件的位置算，不看当前工作目录。 */
export function defaultStaticDir(): string {
  return path.resolve(fileURLToPath(new URL('../../dist/', import.meta.url)));
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

/** 读页面目录里的一个文件。路径跑到目录外面、或者文件不存在时返回 undefined。 */
async function serveFile(root: string, urlPath: string): Promise<Response | undefined> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  const file = path.resolve(root, `.${decoded}`);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!file.startsWith(prefix)) {
    return undefined;
  }
  let data: Buffer;
  try {
    data = await readFile(file);
  } catch {
    return undefined;
  }
  // 文件名里带哈希的资源内容不会变，可以让浏览器长期缓存
  const immutable = file.startsWith(path.join(root, 'assets') + path.sep);
  return new Response(new Uint8Array(data), {
    headers: [
      ['Content-Type', MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'],
      ['Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache'],
    ],
  });
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const indexFile = path.join(deps.staticDir, 'index.html');

  app.get('/api/health', (c) =>
    c.json<Health>({ ok: true, namespace: deps.namespace, isHost: true, lan: { enabled: false } }),
  );

  if (deps.debugError) {
    app.get('/api/__boom', () => {
      throw new Error('boom');
    });
  }

  // 其余路径：先当静态文件找，找不到再回退到页面（单页应用）
  app.all('*', async (c) => {
    const { pathname } = new URL(c.req.url);
    const isGet = c.req.method === 'GET' || c.req.method === 'HEAD';
    if (!isGet || pathname.startsWith('/api/') || pathname.startsWith('/img/')) {
      return c.json({ error: '没有这个接口' }, 404);
    }
    if (!existsSync(indexFile)) {
      return c.text('还没有构建页面。先运行 npm run build（直接 npm start 也会自动构建）。', 503);
    }
    const file = await serveFile(deps.staticDir, pathname);
    if (file) {
      return file;
    }
    if (path.extname(pathname)) {
      return c.body(null, 404);
    }
    return (await serveFile(deps.staticDir, '/index.html')) ?? c.body(null, 404);
  });

  app.notFound((c) => c.json({ error: '没有这个接口' }, 404));

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return error.getResponse();
    }
    console.error(`处理 ${c.req.method} ${c.req.path} 时出错：`, error);
    return c.json({ error: '服务器内部错误' }, 500);
  });

  return app;
}
