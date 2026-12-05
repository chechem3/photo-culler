import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApplyResult } from '../src/shared/types';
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

describe('工程', () => {
  type Summary = {
    id: string;
    name: string;
    photoRoot: string;
    outputDir: string;
    missing: boolean;
    total: number | null;
    keep: number;
    reject: number;
  };
  type ProjectList = { active: string | null; projects: Summary[] };

  const json = { 'content-type': 'application/json' };
  const get = async <T>(server: RunningServer, route: string): Promise<T> =>
    (await (await fetch(`${server.url}api${route}`)).json()) as T;
  const list = (server: RunningServer) => get<ProjectList>(server, '/projects');
  const post = (server: RunningServer, route: string, body?: unknown) =>
    fetch(`${server.url}api${route}`, {
      method: 'POST',
      headers: body === undefined ? undefined : json,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const stop = async (server: RunningServer) => {
    await server.close();
    running.pop();
  };
  const byName = (projects: ProjectList, name: string): Summary => {
    const found = projects.projects.find((project) => project.name === name);
    expect(found, `列表里应该有「${name}」`).toBeDefined();
    return found!;
  };

  /** 在临时目录里造一个照片文件夹，放 count 张照片 */
  async function makeFolder(name: string, count = 2): Promise<string> {
    const dir = path.join(tmp, name);
    mkdirSync(dir, { recursive: true });
    const jpeg = await makeJpeg({
      width: 320,
      height: 200,
      takenAt: wallClock(0),
      offset: '+08:00',
    });
    for (let i = 0; i < count; i++) {
      writeFileSync(path.join(dir, `${i}.jpg`), jpeg);
    }
    return dir;
  }

  /** 等照片列表凑够 count 张 */
  async function untilCount(server: RunningServer, count: number) {
    let photos: { id: string; rel: string }[] = [];
    for (let i = 0; i < 200 && photos.length < count; i++) {
      photos = await get<typeof photos>(server, '/photos');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(photos).toHaveLength(count);
    return photos;
  }

  /** 等后台处理（特征、缩略图、预览图）做完。Windows 上文件被读着的时候文件夹改不了名 */
  async function untilDone(server: RunningServer): Promise<void> {
    for (let i = 0; i < 800; i++) {
      if ((await get<{ done: boolean }>(server, '/progress')).done) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('后台处理没有做完');
  }

  it('AC-P1 第一次运行：配置里的照片目录变成第一个工程，照片、标记、应用筛选照常可用', async () => {
    writeFileSync(
      path.join(tmp, 'photos', 'a.jpg'),
      await makeJpeg({ width: 320, height: 200, takenAt: wallClock(0), offset: '+08:00' }),
    );
    const server = await start();
    const projects = await list(server);
    expect(projects.projects).toHaveLength(1);
    expect(projects.projects[0]).toMatchObject({
      name: 'photos',
      photoRoot: path.join(tmp, 'photos'),
      outputDir: path.join(tmp, 'out'),
      missing: false,
    });
    expect(projects.active).toBe(projects.projects[0]!.id);
    expect((await get<{ project: unknown }>(server, '/health')).project).toEqual({
      id: projects.active,
      name: 'photos',
    });
    const photos = await untilCount(server, 1);
    const marked = await post(server, '/marks', {
      ids: [photos[0]!.id],
      mark: 'keep',
      by: '我的电脑',
    });
    expect(marked.status).toBe(200);
    const preview = await post(server, '/apply', { dryRun: true });
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as ApplyResult).plan).toHaveLength(1);
    // 列表里的张数和标记数是活数据，和页面顶栏对得上
    expect((await list(server)).projects[0]).toMatchObject({ total: 1, keep: 1, reject: 0 });
  });

  it('AC-P2 新建工程并切过去：照片和标记各是各的；筛选结果按时间戳规则放在旁边，还没建出来', async () => {
    const a = await makeFolder('A', 3);
    const b = await makeFolder('B', 2);
    const server = await start();

    const created = await post(server, '/projects', { photoRoot: a });
    expect(created.status).toBe(200);
    const afterA = (await created.json()) as ProjectList;
    const pa = byName(afterA, 'A');
    expect(afterA.active).toBe(pa.id);
    expect(path.dirname(pa.outputDir)).toBe(tmp);
    expect(path.basename(pa.outputDir)).toMatch(/^\d{8}-\d{4} A 筛选结果$/);
    expect(existsSync(pa.outputDir)).toBe(false);
    const photosA = await untilCount(server, 3);
    expect(
      (await post(server, '/marks', { ids: [photosA[0]!.id], mark: 'keep', by: '我的电脑' }))
        .status,
    ).toBe(200);

    const createdB = await post(server, '/projects', { photoRoot: b });
    expect(((await createdB.json()) as ProjectList).active).toBe(
      byName(await list(server), 'B').id,
    );
    // 现在是 B 的 2 张（A 有 3 张）。照片 id 按目录内的相对路径算，两个工程里同名的照片 id 一样，
    // 所以这里看张数
    await untilCount(server, 2);
    expect(await get(server, '/photos')).toHaveLength(2);
    // B 里看不到 A 的标记
    expect(await get(server, '/marks')).toEqual({ marks: {} });

    // 切回 A：标记还在
    const back = await post(server, `/projects/${pa.id}/open`);
    expect(back.status).toBe(200);
    expect(((await back.json()) as ProjectList).active).toBe(pa.id);
    const marksA = await get<{ marks: Record<string, { mark: string }> }>(server, '/marks');
    expect(marksA.marks[photosA[0]!.id]?.mark).toBe('keep');
  });

  it('AC-P3 不让建的情况都是 400 并说明原因，列表不变', async () => {
    const a = await makeFolder('A');
    const c = await makeFolder('C', 0);
    const server = await start();
    await post(server, '/projects', { photoRoot: a });
    await untilCount(server, 2);
    const before = await list(server);

    const cases: [string, unknown][] = [
      ['同一个文件夹再建一次', { photoRoot: a }],
      ['文件夹不存在', { photoRoot: path.join(tmp, '不存在') }],
      ['筛选结果在照片文件夹里面', { photoRoot: c, outputDir: path.join(c, '结果') }],
      // tmp 里面放着状态目录 state
      ['状态目录在照片文件夹里面', { photoRoot: tmp }],
    ];
    for (const [label, body] of cases) {
      const res = await post(server, '/projects', body);
      expect(res.status, label).toBe(400);
      const { error } = (await res.json()) as { error: string };
      expect(error.length, label).toBeGreaterThan(0);
    }
    expect(await list(server)).toEqual(before);
  });

  it('AC-P4 切换工程：照片和标记跟着换，另一个连着推送的客户端 1 秒内收到 project 事件；重启后打开的是最后切换到的', async () => {
    const a = await makeFolder('A', 1);
    const b = await makeFolder('B', 1);
    const server = await start();
    await post(server, '/projects', { photoRoot: a });
    const photosA = await untilCount(server, 1);
    await post(server, '/marks', { ids: [photosA[0]!.id], mark: 'keep', by: '我的电脑' });
    const both = (await (await post(server, '/projects', { photoRoot: b })).json()) as ProjectList;
    const pa = byName(both, 'A');

    const other = (await fetch(`${server.url}api/events`)).body!.getReader();
    await readUntil(other, 'event: hello');
    const started = Date.now();
    const switched = await post(server, `/projects/${pa.id}/open`);
    expect(switched.status).toBe(200);
    const text = await readUntil(other, 'event: project');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(text).toContain(pa.id);
    await other.cancel();

    const photos = await untilCount(server, 1);
    expect(photos[0]!.id).toBe(photosA[0]!.id);
    expect(await get(server, '/marks')).toMatchObject({
      marks: { [photosA[0]!.id]: { mark: 'keep' } },
    });
    expect(await get<{ project: unknown }>(server, '/health')).toMatchObject({
      project: { id: pa.id, name: 'A' },
    });

    await stop(server);
    const second = await start();
    expect((await list(second)).active).toBe(pa.id);
    expect((await untilCount(second, 1))[0]!.id).toBe(photosA[0]!.id);
  });

  it('AC-P5 移除工程：只是不再显示，照片、标记、筛选结果都原样留着；当前工程和最后一个工程移不掉', async () => {
    const a = await makeFolder('A');
    await makeFolder('B');
    await makeFolder('C');
    const server = await start();
    const names = ['A', 'B', 'C'];
    for (const name of names) {
      await post(server, '/projects', { photoRoot: path.join(tmp, name) });
    }
    const all = await list(server);
    const pa = byName(all, 'A');
    const pc = byName(all, 'C');
    expect(all.active).toBe(pc.id);

    // 给 A 标一张、造一个它的筛选结果文件夹（当作应用筛选建过的）
    await post(server, `/projects/${pa.id}/open`);
    const photosA = await untilCount(server, 2);
    await post(server, '/marks', { ids: [photosA[0]!.id], mark: 'keep', by: '我的电脑' });
    const marksFile = pathsFor(path.join(tmp, 'state'), namespace(pa.photoRoot)).marksFile;
    const marksBefore = readFileSync(marksFile, 'utf8');
    const keptDir = path.join(pa.outputDir, '保留');
    mkdirSync(keptDir, { recursive: true });
    writeFileSync(path.join(keptDir, '0.jpg'), 'x');
    await post(server, `/projects/${pc.id}/open`);

    // A 不是当前工程：移除
    const forgot = await post(server, `/projects/${pa.id}/forget`);
    expect(forgot.status).toBe(200);
    expect(((await forgot.json()) as ProjectList).projects.map((project) => project.name)).toEqual([
      'photos',
      'B',
      'C',
    ]);
    expect(existsSync(path.join(a, '0.jpg'))).toBe(true);
    expect(existsSync(marksFile)).toBe(true);
    expect(readFileSync(marksFile, 'utf8')).toBe(marksBefore);
    expect(existsSync(path.join(keptDir, '0.jpg'))).toBe(true);

    // 当前打开的工程移不掉
    expect((await post(server, `/projects/${pc.id}/forget`)).status).toBe(400);
    // 移到只剩它一个：再移还是 400
    for (const project of (await list(server)).projects) {
      if (project.id !== pc.id) {
        expect((await post(server, `/projects/${project.id}/forget`)).status).toBe(200);
      }
    }
    expect((await list(server)).projects).toHaveLength(1);
    const last = await post(server, `/projects/${pc.id}/forget`);
    expect(last.status).toBe(400);
    expect(((await last.json()) as { error: string }).error).toContain('至少');
  });

  it('AC-P6 找不到文件夹：别的工程标出来、切不过去；当前工程的文件夹没了，重启后打开第一个找得到的，都没有就空着', async () => {
    const a = await makeFolder('A');
    const b = await makeFolder('B');
    const server = await start();
    await post(server, '/projects', { photoRoot: a });
    await post(server, '/projects', { photoRoot: b });
    const all = await list(server);
    const pa = byName(all, 'A');
    const pb = byName(all, 'B');
    const configProject = byName(all, 'photos');
    expect(all.active).toBe(pb.id);
    await untilDone(server);

    // A 不是当前工程：把它的文件夹改名
    renameSync(a, `${a}-moved`);
    const missing = await list(server);
    expect(missing.projects.find((project) => project.id === pa.id)).toMatchObject({
      missing: true,
      total: null,
    });
    expect(missing.active).toBe(pb.id);
    expect((await post(server, `/projects/${pa.id}/open`)).status).toBe(400);
    expect((await list(server)).active).toBe(pb.id);

    // 当前工程 B 的文件夹也没了：重启后打开列表里第一个找得到的
    await untilDone(server);
    renameSync(b, `${b}-moved`);
    await stop(server);
    const second = await start();
    expect((await list(second)).active).toBe(configProject.id);

    // 都找不到：空着，照片相关的接口都返回空
    renameSync(path.join(tmp, 'photos'), path.join(tmp, 'photos-moved'));
    await stop(second);
    const third = await start();
    const empty = await list(third);
    expect(empty.active).toBeNull();
    expect(empty.projects.every((project) => project.missing)).toBe(true);
    expect(await get(third, '/health')).toMatchObject({ project: null });
    expect(await get(third, '/photos')).toEqual([]);
    expect(await get(third, '/sessions')).toEqual([]);
    expect(await get(third, '/groups?threshold=0.85')).toEqual([]);
    expect(await get(third, '/marks')).toEqual({ marks: {} });
    expect((await fetch(`${third.url}img/thumb/${'0'.repeat(16)}`)).status).toBe(404);
    expect((await post(third, '/apply', { dryRun: false })).status).toBe(400);

    // 文件夹回来了：重启又能打开
    renameSync(`${b}-moved`, b);
    await stop(third);
    const fourth = await start();
    expect((await list(fourth)).active).toBe(pb.id);
    await untilCount(fourth, 2);
  });

  it('AC-P7 登录了的手机也不能新建、切换、移除工程，也不能调出选文件夹的窗口', async () => {
    const ip = lanAddress();
    if (!ip) {
      console.warn('本机没有局域网地址，这条用例没有跑');
      return;
    }
    const a = await makeFolder('A');
    const server = await start();
    const on = await fetch(`${server.url}api/lan`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ enabled: true }),
    });
    const { pin } = (await on.json()) as { pin: string };
    const base = `http://${ip}:${server.port}`;
    const login = await fetch(`${base}/api/lan/login`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ pin }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const before = await list(server);

    const current = before.projects.find((project) => project.id === before.active)!;
    const routes: [string, unknown][] = [
      ['/api/projects', { photoRoot: a }],
      [`/api/projects/${current.id}/open`, {}],
      [`/api/projects/${current.id}/forget`, {}],
      ['/api/pick-folder', {}],
    ];
    for (const [route, body] of routes) {
      const res = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { ...json, cookie },
        body: JSON.stringify(body),
      });
      expect(res.status, route).toBe(403);
      expect(await res.json(), route).toEqual({ error: '只能在电脑上做这个操作' });
    }
    expect(await list(server)).toEqual(before);
  });

  it('AC-P9 用 --root 启动：打开或新建这个文件夹的工程；--out 只对这一次运行生效，随新建的工程一起记进去', async () => {
    const root = await makeFolder('出行', 1);
    const server = await start({ cliRoot: root });
    const first = await list(server);
    expect(first.projects.map((project) => project.name)).toEqual(['出行']);
    expect(first.active).toBe(first.projects[0]!.id);
    expect(path.basename(first.projects[0]!.outputDir)).toMatch(/^\d{8}-\d{4} 出行 筛选结果$/);
    await untilCount(server, 1);
    await stop(server);

    // 工程早就有了：--out 不写进列表，但这一次运行里筛选结果放那里
    const out = path.join(tmp, '别处');
    const second = await start({ cliRoot: root, cliOut: out });
    const again = await list(second);
    expect(again.projects).toHaveLength(1);
    expect(again.projects[0]!.outputDir).toBe(first.projects[0]!.outputDir);
    const photos = await untilCount(second, 1);
    await post(second, '/marks', { ids: [photos[0]!.id], mark: 'keep', by: '我的电脑' });
    const preview = await post(second, '/apply', { dryRun: true });
    expect(((await preview.json()) as ApplyResult).plan[0]!.to.startsWith(out)).toBe(true);
    await stop(second);

    // 全新的状态目录加 --out：随新建的工程一起记进去
    const third = await start({ cliRoot: root, cliOut: out, stateDir: path.join(tmp, 'state2') });
    expect((await list(third)).projects[0]!.outputDir).toBe(out);

    // --out 落在打开的那个工程的照片文件夹里面：拒绝启动。配置那一关只拿配置里的照片目录比，
    // 查不出来（配置里是 photos，这个工程是「出行」），所以得在这里把关
    const inside = path.join(root, '里面');
    await expect(start({ cliOut: inside })).rejects.toThrow(/输出目录不能在照片目录里面/);
    expect(existsSync(inside)).toBe(false);
  });
});
