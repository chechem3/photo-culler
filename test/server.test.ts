import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/server/config';
import { startServer, type RunningServer } from '../src/server/server';
import { namespace, pathsFor } from '../src/server/storage';
import { makeJpeg, wallClock } from './fixtures';

let tmp: string;
let dist: string;
const running: RunningServer[] = [];

beforeAll(() => {
  // "不依赖当前工作目录"那条用例走默认的页面目录，所以先确保页面已经构建出来
  const index = path.resolve(import.meta.dirname, '..', 'dist', 'index.html');
  if (!existsSync(index)) {
    execFileSync(
      process.execPath,
      [path.resolve(import.meta.dirname, '..', 'node_modules/vite/bin/vite.js'), 'build'],
      { stdio: 'ignore' },
    );
  }
});

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'pc-server-'));
  mkdirSync(path.join(tmp, 'photos'));
  dist = path.join(tmp, 'dist');
  mkdirSync(dist);
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>pc-server</title>');
});

afterEach(async () => {
  for (const server of running.splice(0)) {
    await server.close();
  }
  rmSync(tmp, { recursive: true, force: true });
});

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    baseDir: tmp,
    photoRoot: path.join(tmp, 'photos'),
    outputDir: path.join(tmp, 'out'),
    stateDir: path.join(tmp, 'state'),
    port: 0,
    openBrowser: false,
    lan: false,
    ...overrides,
  };
}

async function start(overrides: Partial<Config> = {}) {
  const server = await startServer({ config: makeConfig(overrides), staticDir: dist });
  running.push(server);
  return server;
}

describe('startServer', () => {
  it('只监听 127.0.0.1，端口可以随机分配，并给出实际地址', async () => {
    const server = await start();
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(server.port).toBeGreaterThan(0);
    const res = await fetch(`${server.url}api/health`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('提供页面', async () => {
    const server = await start();
    const res = await fetch(server.url);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>pc-server</title>');
  });

  it('名字空间跟着照片目录走', async () => {
    const server = await start();
    const health = (await (await fetch(`${server.url}api/health`)).json()) as { namespace: string };
    expect(health.namespace).toBe(namespace(path.join(tmp, 'photos')));
  });

  it('关闭后端口释放', async () => {
    const server = await start();
    const { url } = server;
    await server.close();
    running.pop();
    await expect(fetch(`${url}api/health`)).rejects.toThrow();
  });

  it('端口被占用时报错并说明原因', async () => {
    const first = await start();
    await expect(start({ port: first.port })).rejects.toThrow(/被占用/);
  });

  it('启动后在后台扫描照片目录，照片接口和图片接口可用', async () => {
    const jpeg = await makeJpeg({
      width: 320,
      height: 200,
      takenAt: wallClock(0),
      offset: '+08:00',
    });
    writeFileSync(path.join(tmp, 'photos', 'a.jpg'), jpeg);
    const server = await start();

    // 扫描要一小会儿：等到照片列表出来为止
    let list: { id: string; rel: string }[] = [];
    for (let i = 0; i < 200 && list.length === 0; i++) {
      list = (await (await fetch(`${server.url}api/photos`)).json()) as typeof list;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(list.map((photo) => photo.rel)).toEqual(['a.jpg']);

    const thumb = await fetch(`${server.url}img/thumb/${list[0]!.id}`);
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get('content-type')).toBe('image/jpeg');
    expect(Number(thumb.headers.get('content-length'))).toBeGreaterThan(0);

    const original = await fetch(`${server.url}img/original/${list[0]!.id}`);
    expect(original.headers.get('content-length')).toBe(String(jpeg.length));
    expect(Buffer.from(await original.arrayBuffer()).equals(jpeg)).toBe(true);
  });

  it('输出目录和状态目录即使放进照片目录里，也不会被当成照片', async () => {
    const jpeg = await makeJpeg({
      width: 320,
      height: 200,
      takenAt: wallClock(0),
      offset: '+08:00',
    });
    writeFileSync(path.join(tmp, 'photos', 'a.jpg'), jpeg);
    mkdirSync(path.join(tmp, 'photos', 'out'));
    writeFileSync(path.join(tmp, 'photos', 'out', 'x.jpg'), jpeg);
    const server = await start({
      outputDir: path.join(tmp, 'photos', 'out'),
      stateDir: path.join(tmp, 'photos', 'state'),
    });

    let list: { rel: string }[] = [];
    for (let i = 0; i < 200 && list.length === 0; i++) {
      list = (await (await fetch(`${server.url}api/photos`)).json()) as typeof list;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(list.map((photo) => photo.rel)).toEqual(['a.jpg']);
  });

  it('标记文件坏了就拒绝启动，并指出文件在哪，不悄悄清空', async () => {
    const file = pathsFor(path.join(tmp, 'state'), namespace(path.join(tmp, 'photos'))).marksFile;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{"version": 1, "marks": {');
    await expect(start()).rejects.toThrow(file);
    // 文件原样保留，等这个人自己处理
    expect(readFileSync(file, 'utf8')).toBe('{"version": 1, "marks": {');
  });

  it('标记存盘之后，重启服务还在', async () => {
    writeFileSync(
      path.join(tmp, 'photos', 'a.jpg'),
      await makeJpeg({ width: 320, height: 200, takenAt: wallClock(0), offset: '+08:00' }),
    );
    const first = await start();
    let list: { id: string }[] = [];
    for (let i = 0; i < 200 && list.length === 0; i++) {
      list = (await (await fetch(`${first.url}api/photos`)).json()) as typeof list;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const posted = await fetch(`${first.url}api/marks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [list[0]!.id], mark: 'keep', by: '我的电脑' }),
    });
    expect(posted.status).toBe(200);
    await first.close();
    running.pop();

    const second = await start();
    const { marks } = (await (await fetch(`${second.url}api/marks`)).json()) as {
      marks: Record<string, unknown>;
    };
    expect(marks[list[0]!.id]).toEqual({ mark: 'keep', by: '我的电脑', at: expect.any(String) });
  });

  it('不依赖当前工作目录', async () => {
    const before = process.cwd();
    process.chdir(tmp);
    try {
      // 不传页面目录，用默认的那个：它按代码文件的位置定位
      const server = await startServer({ config: makeConfig() });
      running.push(server);
      const res = await fetch(server.url);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('出游照片筛选器');
    } finally {
      process.chdir(before);
    }
  });
});
