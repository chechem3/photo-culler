import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, defaultStaticDir } from '../src/server/app';

let dist: string;

beforeEach(() => {
  dist = mkdtempSync(path.join(tmpdir(), 'pc-dist-'));
  mkdirSync(path.join(dist, 'assets'));
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>pc-test</title>');
  writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(path.join(dist, 'assets', 'app-abc123.css'), 'body{}');
  writeFileSync(path.join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
});

afterEach(() => {
  rmSync(dist, { recursive: true, force: true });
});

const make = () => createApp({ namespace: 'ns123', staticDir: dist });

describe('健康检查', () => {
  it('返回名字空间、是否电脑端、局域网是否开启', async () => {
    const res = await make().request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      namespace: 'ns123',
      isHost: true,
      lan: { enabled: false },
    });
  });
});

describe('托管打包后的页面', () => {
  it('根路径返回页面，页面本身不缓存', async () => {
    const res = await make().request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toContain('no-cache');
    expect(await res.text()).toContain('pc-test');
  });

  it('带哈希的静态资源长期缓存，类型正确', async () => {
    const js = await make().request('/assets/app-abc123.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect(js.headers.get('cache-control')).toContain('immutable');
    const css = await make().request('/assets/app-abc123.css');
    expect(css.headers.get('content-type')).toContain('text/css');
    const svg = await make().request('/favicon.svg');
    expect(svg.status).toBe(200);
    expect(svg.headers.get('content-type')).toContain('image/svg+xml');
  });

  it('页面里的其它路径回退到页面', async () => {
    const res = await make().request('/some/spa/route');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('pc-test');
  });

  it('不存在的静态文件返回 404', async () => {
    expect((await make().request('/assets/nope.js')).status).toBe(404);
  });

  it('路径穿越拿不到目录外的文件', async () => {
    const app = make();
    expect((await app.request('/..%2F..%2Fpackage.json')).status).toBe(404);
    expect((await app.request('/assets/..%2F..%2Fpackage.json')).status).toBe(404);
    const res = await app.request('/%2e%2e/%2e%2e/package.json');
    expect(res.status).toBe(404);
  });

  it('还没有构建页面时说明该怎么做', async () => {
    const res = await createApp({
      namespace: 'ns123',
      staticDir: path.join(dist, 'missing'),
    }).request('/');
    expect(res.status).toBe(503);
    expect(await res.text()).toMatch(/npm run build/);
  });

  it('默认的页面目录是项目根下的 dist，和当前工作目录无关', () => {
    const expected = path.resolve(import.meta.dirname, '..', 'dist');
    expect(defaultStaticDir()).toBe(expected);
  });
});

describe('接口的兜底', () => {
  it('未知的接口返回 404 的 JSON', async () => {
    const res = await make().request('/api/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: '没有这个接口' });
  });

  it('处理过程出错时返回 500 的 JSON，不把内部细节漏给页面', async () => {
    const app = createApp({ namespace: 'ns123', staticDir: dist, debugError: true });
    const res = await app.request('/api/__boom');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: '服务器内部错误' });
  });
});
