import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/server/config';
import { startServer, type RunningServer } from '../src/server/server';
import { namespace, pathsFor } from '../src/server/storage';
import { lanAddress, makeJpeg, readUntil, wallClock } from './fixtures';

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

/** 等照片列表出来（索引在后台进行），返回列表 */
async function untilPhotos(server: RunningServer): Promise<{ id: string; rel: string }[]> {
  let list: { id: string; rel: string }[] = [];
  for (let i = 0; i < 200 && list.length === 0; i++) {
    list = (await (await fetch(`${server.url}api/photos`)).json()) as typeof list;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return list;
}

describe('startServer', () => {
  it('只监听 127.0.0.1，端口可以随机分配，并给出实际地址', async () => {
    const server = await start();
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(server.port).toBeGreaterThan(0);
    const res = await fetch(`${server.url}api/health`);
    expect(res.status).toBe(200);
    // 从本机地址来的，认得出是电脑本机
    expect(await res.json()).toMatchObject({ ok: true, isHost: true, lan: { enabled: false } });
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

  it('标记一变，就连着推送的其它页面也能立刻收到', async () => {
    writeFileSync(
      path.join(tmp, 'photos', 'a.jpg'),
      await makeJpeg({ width: 320, height: 200, takenAt: wallClock(0), offset: '+08:00' }),
    );
    const server = await start();
    const list = await untilPhotos(server);
    const open = async () => (await fetch(`${server.url}api/events`)).body!.getReader();
    const mine = await open();
    const other = await open();
    await readUntil(mine, 'event: hello');
    await readUntil(other, 'event: hello');

    const posted = await fetch(`${server.url}api/marks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [list[0]!.id], mark: 'keep', by: '我的电脑' }),
    });
    expect(posted.status).toBe(200);
    const started = Date.now();
    const text = await readUntil(other, 'event: marks');
    expect(text).toContain(list[0]!.id);
    expect(Date.now() - started).toBeLessThan(1000);
    await mine.cancel();
    await other.cancel();
  });

  it('家人一起筛：开启后手机能通过局域网地址进来，要先输口令', async () => {
    const ip = lanAddress();
    if (!ip) {
      console.warn('本机没有局域网地址，这条用例的后半部分没有跑');
    }
    writeFileSync(
      path.join(tmp, 'photos', 'a.jpg'),
      await makeJpeg({ width: 320, height: 200, takenAt: wallClock(0), offset: '+08:00' }),
    );
    const server = await start();
    await untilPhotos(server);
    const json = { 'content-type': 'application/json' };
    // 本机没有局域网地址时，只能用本机地址把前半段跑完
    const base = `http://${ip ?? '127.0.0.1'}:${server.port}`;
    // 模拟手机：通过局域网地址访问
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { ...json, ...headers },
        body: JSON.stringify(body),
      });

    // 默认关闭
    expect(await (await fetch(`${server.url}api/lan`)).json()).toMatchObject({ enabled: false });
    const on = await fetch(`${server.url}api/lan`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ enabled: true }),
    });
    const status = (await on.json()) as { enabled: boolean; pin: string; addresses: unknown[] };
    expect(status.enabled).toBe(true);
    expect(status.pin).toMatch(/^\d{6}$/);
    if (!ip) {
      return;
    }
    expect(status.addresses).toContainEqual({ ip, url: `${base}/` });

    // 手机的进入方式：页面不用登录就能打开，接口要先登录
    expect((await fetch(`${base}/`)).status).toBe(200);
    expect((await fetch(`${base}/api/photos`)).status).toBe(401);
    // 输对口令就拿到 Cookie
    const login = await post('/api/lan/login', { pin: status.pin });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    expect(await (await fetch(`${base}/api/photos`, { headers: { cookie } })).json()).toHaveLength(
      1,
    );
    // 登录了也只能浏览和标记
    expect((await post('/api/apply', { dryRun: false }, { cookie })).status).toBe(403);
    // 口令不对返回 401；同一地址连错 5 次后被拒绝（这时口令对了也不行）
    const other = status.pin === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      expect((await post('/api/lan/login', { pin: other })).status).toBe(401);
    }
    expect((await post('/api/lan/login', { pin: status.pin })).status).toBe(429);
    // 已经登录的那台不受影响
    expect((await fetch(`${base}/api/photos`, { headers: { cookie } })).status).toBe(200);

    // 关闭后，这个地址就连不上了
    const off = await fetch(`${server.url}api/lan`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ enabled: false }),
    });
    expect(await off.json()).toMatchObject({ enabled: false, addresses: [] });
    await expect(fetch(`${base}api/health`)).rejects.toThrow();
    // 本机照常能用
    expect((await fetch(`${server.url}api/health`)).status).toBe(200);
  });

  it('用 lan: true 启动时，一开始就开着局域网模式', async () => {
    const server = await start({ lan: true });
    const status = (await (await fetch(`${server.url}api/lan`)).json()) as {
      enabled: boolean;
      pin: string;
      addresses: { ip: string }[];
    };
    expect(status.enabled).toBe(true);
    expect(status.pin).toMatch(/^\d{6}$/);
    const ip = lanAddress();
    if (ip) {
      expect(status.addresses.map((address) => address.ip)).toContain(ip);
      // 手机的进入方式也记在返回的状态里
      expect(server.lan()).toMatchObject({ enabled: true });
    }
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
      expect(await res.text()).toContain('<title>照片筛选器</title>');
    } finally {
      process.chdir(before);
    }
  });
});
