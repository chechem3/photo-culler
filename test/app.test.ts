import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { Hono } from 'hono';
import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectList } from '../src/shared/types';
import { createApply, type Apply } from '../src/server/apply';
import { createApp, defaultStaticDir, type AppDeps } from '../src/server/app';
import { COOKIE_NAME, createAuth } from '../src/server/auth';
import { createEvents } from '../src/server/events';
import { createLan, type LanOptions } from '../src/server/lan';
import { createIndexer, type Indexer } from '../src/server/indexer';
import { createMarks, type MarkStore } from '../src/server/marks';
import type { Opener } from '../src/server/opener';
import { createProjects } from '../src/server/projects';
import { pathsFor, photoId } from '../src/server/storage';
import { createApplyState, createWorkspace, type Workspace } from '../src/server/workspace';
import { expectedTakenAt, makeJpeg, readUntil, settled, wallClock } from './fixtures';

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

/** 局域网相关的三个依赖（推送、局域网开关、登录）。默认不会真的去监听端口。 */
const netDeps = (
  stateDir: string,
  listen: Pick<LanOptions, 'listenOn' | 'listenOff'> = {
    listenOn: async () => [],
    listenOff: async () => {},
  },
) => {
  const events = createEvents();
  const lan = createLan({ stateDir, ...listen, online: events.clientCount });
  return { events, lan, auth: createAuth({ checkPin: lan.checkPin }) };
};

/** 一套什么都没有的依赖（没有照片、没有标记）：给只关心页面托管的用例用 */
const emptyDeps = () => {
  const stateDir = path.join(dist, 'no-state');
  const photoRoot = path.join(dist, 'no-photos');
  const indexer = createIndexer({ photoRoot, excludedDirs: [], stateDir, namespace: 'ns123' });
  const marks = createMarks({ stateDir, namespace: 'ns123' });
  return {
    indexer,
    marks,
    apply: createApply({ indexer, marks, photoRoot, outputDir: path.join(dist, 'no-out') }),
    opener: noopOpener(),
    isHost: () => true,
    ...netDeps(stateDir),
  };
};

/** 什么都不做的系统程序调用：单元测试里不真的去开资源管理器 */
const noopOpener = (): Opener => ({
  openImage: async () => undefined,
  reveal: async () => undefined,
  openUrl: async () => undefined,
  pickFolder: async () => undefined,
});

const TEST_PROJECT: Project = {
  id: 'abc123def456',
  name: '测试照片',
  photoRoot: path.join('test', 'photos'),
  outputDir: path.join('test', 'out'),
  createdAt: '2026-12-05T12:00:00.000Z',
  lastOpenedAt: '2026-12-05T12:00:00.000Z',
};

type OpenParts = { namespace: string; indexer: Indexer; marks: MarkStore; apply: Apply };
/** 给不碰工程接口的用例放工程列表的地方。有的用例在 beforeEach 之前就要建依赖，所以不跟着 dist 走 */
const SPARE_STATE = mkdtempSync(path.join(tmpdir(), 'pc-spare-state-'));

/**
 * 用例已经自己建好了索引器、标记、整理：把它们装成"这个工程已经打开了"。
 * 只关心照片接口的用例用这个，工程相关的接口另外建依赖。
 */
function opened(
  ports: OpenParts & Omit<AppDeps, 'workspace' | 'projects' | 'applyState'>,
): AppDeps {
  const { namespace, indexer, marks, apply, ...rest } = ports;
  const workspace: Workspace = {
    current: () => ({ project: TEST_PROJECT, namespace, indexer, marks, apply }),
    open: async () => undefined,
    close: async () => undefined,
    busy: () => false,
  };
  return {
    ...rest,
    workspace,
    // 一个空着的工程列表：这些用例不碰工程的接口
    projects: createProjects({ stateDir: SPARE_STATE }),
    applyState: createApplyState(),
  };
}

const make = () => createApp(opened({ namespace: 'ns123', staticDir: dist, ...emptyDeps() }));

describe('健康检查', () => {
  it('返回名字空间、是否电脑端、局域网是否开启', async () => {
    const res = await make().request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      namespace: 'ns123',
      isHost: true,
      lan: { enabled: false },
      project: { id: TEST_PROJECT.id, name: TEST_PROJECT.name },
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
    const res = await createApp(
      opened({
        namespace: 'ns123',
        staticDir: path.join(dist, 'missing'),
        ...emptyDeps(),
      }),
    ).request('/');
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
    const app = createApp(
      opened({
        namespace: 'ns123',
        staticDir: dist,
        ...emptyDeps(),
        debugError: true,
      }),
    );
    const res = await app.request('/api/__boom');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: '服务器内部错误' });
  });
});

// ---- 带真实照片的接口 ----

let photos: string;
let state: string;
let cache: string;
let indexer: Indexer;
let marks: MarkStore;
let out: string;
let photoApply: Apply;
let photoApp: Hono;
let marksFile: string;

/** 这组照片里各个文件的名字和 id */
const ID = {
  a: photoId('a.jpg'),
  b: photoId('b.jpg'),
  c: photoId('c.jpg'),
  e: photoId('nested/e.jpg'),
  d: photoId('d.jpg'),
  f: photoId('f.jpg'),
  p: photoId('p.jpg'),
};

beforeAll(async () => {
  photos = mkdtempSync(path.join(tmpdir(), 'pc-app-photos-'));
  state = path.join(photos, '..', `${path.basename(photos)}-state`);
  cache = path.join(state, 'cache', 'ns123');
  const put = async (
    rel: string,
    options: {
      seconds: number;
      pattern: 'flat' | 'grid' | 'stripes' | 'checker';
      orientation?: number;
    },
  ) => {
    const file = path.join(photos, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      await makeJpeg({
        width: 320,
        height: 200,
        pattern: options.pattern,
        orientation: options.orientation,
        takenAt: wallClock(options.seconds),
        offset: '+08:00',
      }),
    );
  };
  await put('a.jpg', { seconds: 0, pattern: 'grid' });
  await put('b.jpg', { seconds: 10, pattern: 'grid' }); // 和 a 同一幅：一组
  await put('c.jpg', { seconds: 20, pattern: 'checker' });
  await put('nested/e.jpg', { seconds: 30, pattern: 'stripes' });
  await put('d.jpg', { seconds: 3600, pattern: 'grid' }); // 和 a 一样，但隔了 1 小时
  await put('f.jpg', { seconds: 5400, pattern: 'grid' });
  await put('p.jpg', { seconds: 7200, pattern: 'stripes', orientation: 8 }); // 竖着拍的

  indexer = createIndexer({
    photoRoot: photos,
    excludedDirs: [],
    stateDir: state,
    namespace: 'ns123',
  });
  marks = createMarks({ stateDir: state, namespace: 'ns123' });
  marksFile = pathsFor(state, 'ns123').marksFile;
  out = path.join(state, '..', `${path.basename(state)}-out`);
  photoApply = createApply({ indexer, marks, photoRoot: photos, outputDir: out });
  photoApp = createApp(
    opened({
      namespace: 'ns123',
      staticDir: path.join(photos, '..', 'no-dist'),
      indexer,
      marks,
      apply: photoApply,
      opener: noopOpener(),
      isHost: () => true,
      ...netDeps(state),
    }),
  );
  await indexer.scan();
  await settled(indexer);
}, 60_000);

afterAll(async () => {
  await indexer?.close();
  rmSync(photos, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
  rmSync(SPARE_STATE, { recursive: true, force: true });
});

const getJson = async (url: string) => (await photoApp.request(url)).json();
const postJson = (url: string, body: unknown) =>
  photoApp.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('GET /api/progress', () => {
  it('报告每一步的数量，后台做完后 done 为 true', async () => {
    expect(await getJson('/api/progress')).toEqual({
      total: 7,
      indexed: 7,
      thumbs: 7,
      previews: 7,
      failed: 0,
      done: true,
    });
  });
});

describe('GET /api/photos', () => {
  it('按拍摄时间排好，带上页面上要用的信息，不带相似度特征', async () => {
    const list = await getJson('/api/photos');
    expect(list.map((p: { id: string }) => p.id)).toEqual([
      ID.a,
      ID.b,
      ID.c,
      ID.e,
      ID.d,
      ID.f,
      ID.p,
    ]);
    expect(list[0]).toEqual({
      id: ID.a,
      rel: 'a.jpg',
      name: 'a.jpg',
      size: statSync(path.join(photos, 'a.jpg')).size,
      mtimeMs: statSync(path.join(photos, 'a.jpg')).mtimeMs,
      width: 320,
      height: 200,
      orientation: 1,
      takenAt: expectedTakenAt(0),
      timeSource: 'exif',
      exif: { exposureTime: 1 / 60, fNumber: 2, iso: 640 },
    });
    const nested = list.find((p: { rel: string }) => p.rel === 'nested/e.jpg');
    expect(nested.name).toBe('e.jpg');
    expect(list[6]).toMatchObject({ orientation: 8, width: 320, height: 200 });
  });
});

describe('GET /api/sessions', () => {
  it('相邻两张隔超过 20 分钟就另起一段', async () => {
    expect(await getJson('/api/sessions')).toEqual([
      { start: expectedTakenAt(0), end: expectedTakenAt(30), count: 4 },
      { start: expectedTakenAt(3600), end: expectedTakenAt(3600), count: 1 },
      { start: expectedTakenAt(5400), end: expectedTakenAt(5400), count: 1 },
      { start: expectedTakenAt(7200), end: expectedTakenAt(7200), count: 1 },
    ]);
  });
});

describe('GET /api/groups', () => {
  it('默认按 0.85 分组，只返回两张及以上的组', async () => {
    expect(await getJson('/api/groups')).toEqual([[ID.a, ID.b]]);
  });

  it('阈值可以指定', async () => {
    expect(await getJson('/api/groups?threshold=0.92')).toEqual([[ID.a, ID.b]]);
    expect(await getJson('/api/groups?threshold=0.72')).toEqual([[ID.a, ID.b]]);
  });

  it('阈值不是数字、或者超出 -1 到 1 时返回 400', async () => {
    for (const value of ['abc', '1.5', '-2', '']) {
      const res = await photoApp.request(`/api/groups?threshold=${value}`);
      expect(res.status, value).toBe(400);
      expect((await res.json()).error).toBe('参数不合法');
    }
  });
});

describe('GET /api/photos/:id/similar', () => {
  it('给出不限时间的相似照片，同组的除外', async () => {
    const result = (await getJson(`/api/photos/${ID.a}/similar`)) as {
      id: string;
      score: number;
    }[];
    expect(result.map((item) => item.id)).toEqual([ID.d, ID.f]);
    for (const item of result) {
      expect(item.score).toBeCloseTo(1, 5);
    }
  });

  it('遵守数量上限', async () => {
    const result = await getJson(`/api/photos/${ID.a}/similar?limit=1`);
    expect(result).toHaveLength(1);
    for (const value of ['0', '101', 'abc', '1.5', '']) {
      expect((await photoApp.request(`/api/photos/${ID.a}/similar?limit=${value}`)).status).toBe(
        400,
      );
    }
  });

  it('id 不在索引内时返回 404', async () => {
    const res = await photoApp.request(`/api/photos/${photoId('nope.jpg')}/similar`);
    expect(res.status).toBe(404);
  });
});

describe('图片接口', () => {
  const sizeOf = async (res: Response) => {
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    return { width: meta.width, height: meta.height };
  };

  it('缩略图是 JPEG，带版本号时长期缓存，不带时每次向服务器确认', async () => {
    const res = await photoApp.request(`/img/thumb/${ID.a}?v=123`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toContain('immutable');
    const body = Buffer.from(await res.arrayBuffer());
    expect(Number(res.headers.get('content-length'))).toBe(body.length);
    expect([...body.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect(await sizeOf(new Response(body))).toEqual({ width: 320, height: 200 });

    const plain = await photoApp.request(`/img/thumb/${ID.a}`);
    expect(plain.headers.get('cache-control')).toBe('no-cache');
  });

  it('竖着拍的照片（方向 8）缩略图和预览图都是竖向的', async () => {
    const thumb = await photoApp.request(`/img/thumb/${ID.p}`);
    const preview = await photoApp.request(`/img/preview/${ID.p}`);
    expect(await sizeOf(thumb)).toEqual({ width: 200, height: 320 });
    expect(await sizeOf(preview)).toEqual({ width: 200, height: 320 });
  });

  it('预览图默认是 1600 的那一级，也可以要 3200 的', async () => {
    const small = await photoApp.request(`/img/preview/${ID.a}`);
    expect(small.status).toBe(200);
    expect(small.headers.get('content-type')).toBe('image/jpeg');
    expect(existsSync(path.join(cache, 'previews', `${ID.a}-3200.jpg`))).toBe(false);

    const large = await photoApp.request(`/img/preview/${ID.a}?size=3200`);
    expect(large.status).toBe(200);
    expect(existsSync(path.join(cache, 'previews', `${ID.a}-3200.jpg`))).toBe(true);
  });

  it('预览图的尺寸不是 1600 或 3200 时返回 400', async () => {
    for (const value of ['123', 'abc', '1600.0', '']) {
      const res = await photoApp.request(`/img/preview/${ID.a}?size=${value}`);
      expect(res.status, value).toBe(400);
    }
  });

  it('原图原样返回，Content-Length 等于文件大小', async () => {
    const res = await photoApp.request(`/img/original/${ID.e}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    const file = path.join(photos, 'nested', 'e.jpg');
    expect(res.headers.get('content-length')).toBe(String(statSync(file).size));
    expect(Buffer.from(await res.arrayBuffer()).equals(readFileSync(file))).toBe(true);
  });

  it('id 不在索引内时返回 404，不读任何文件', async () => {
    for (const kind of ['thumb', 'preview', 'original']) {
      const res = await photoApp.request(`/img/${kind}/${photoId('nope.jpg')}`);
      expect(res.status, kind).toBe(404);
      expect(await res.json()).toEqual({ error: '没有这张照片' });
    }
  });

  it('路径穿越拿不到照片目录以外的文件', async () => {
    for (const kind of ['thumb', 'preview', 'original']) {
      const res = await photoApp.request(`/img/${kind}/..%2F..%2Fpackage.json`);
      expect(res.status, kind).toBe(404);
    }
    const res = await photoApp.request(`/img/original/${ID.a}/../../package.json`);
    expect(res.status).toBe(404);
  });
});

describe('标记接口', () => {
  /** 标记文件此刻的内容；还没有这个文件就是 undefined */
  const saved = () => (existsSync(marksFile) ? readFileSync(marksFile, 'utf8') : undefined);

  const post = (body: unknown) => postJson('/api/marks', body);

  beforeEach(async () => {
    // 几条用例共用一个标记存储，每条开始前先清空
    await post({ ids: Object.values(ID), mark: null, by: '测试' });
  });

  it('还没标过时是空的', async () => {
    expect(await getJson('/api/marks')).toEqual({ marks: {} });
  });

  it('标了之后能读回来，带着设备名和时间', async () => {
    const before = Date.now();
    const res = await post({ ids: [ID.a, ID.b, ID.c], mark: 'keep', by: '我的电脑' });
    expect(res.status).toBe(200);
    const { marks } = (await res.json()) as {
      marks: Record<string, { mark: string; by: string; at: string }>;
    };
    expect(Object.keys(marks).sort()).toEqual([ID.a, ID.b, ID.c].sort());
    expect(marks[ID.a]).toEqual({ mark: 'keep', by: '我的电脑', at: expect.any(String) });
    expect(Date.parse(marks[ID.a]!.at)).toBeGreaterThanOrEqual(before);

    expect((await getJson('/api/marks')).marks).toEqual(marks);
    // 存在状态目录的 marks 里，和缓存分开放
    expect(marksFile).toBe(path.join(state, 'marks', 'ns123.json'));
    expect(JSON.parse(saved()!)).toEqual({ version: 1, marks });
  });

  it('mark 为 null 是取消标记', async () => {
    await post({ ids: [ID.a, ID.b], mark: 'reject', by: '手机' });
    await post({ ids: [ID.a], mark: null, by: '手机' });
    const { marks } = await getJson('/api/marks');
    expect(Object.keys(marks)).toEqual([ID.b]);
  });

  it('mark 不是 keep 或 reject 时返回 400，标记文件不变', async () => {
    await post({ ids: [ID.a], mark: 'keep', by: '电脑' });
    const before = saved();
    for (const mark of ['delete', '', 'KEEP', 1]) {
      const res = await post({ ids: [ID.b], mark, by: '电脑' });
      expect(res.status, String(mark)).toBe(400);
      expect((await res.json()).error).toBe('参数不合法');
    }
    expect(saved()).toBe(before);
  });

  it('缺字段、没有照片可标、设备名为空时返回 400', async () => {
    const before = saved();
    // 一次最多标 1000 张
    const tooMany = Array.from({ length: 1001 }, (_, i) => i.toString(16).padStart(16, '0'));
    for (const body of [
      { ids: [ID.a], by: '电脑' },
      { mark: 'keep', by: '电脑' },
      { ids: [], mark: 'keep', by: '电脑' },
      { ids: ['not-an-id'], mark: 'keep', by: '电脑' },
      { ids: [ID.a], mark: 'keep', by: '   ' },
      { ids: [ID.a], mark: 'keep' },
      { ids: tooMany, mark: 'keep', by: '电脑' },
    ]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(saved()).toBe(before);
  });

  it('请求体不是 JSON 时返回 400', async () => {
    const res = await photoApp.request('/api/marks', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '不是 JSON',
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('参数不合法');
  });

  it('有照片不在索引内时返回 404，什么都不写', async () => {
    const before = saved();
    const res = await post({ ids: [ID.a, photoId('nope.jpg')], mark: 'keep', by: '电脑' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: '没有这张照片' });
    expect(saved()).toBe(before);
  });
});

describe('应用筛选接口', () => {
  beforeEach(async () => {
    await postJson('/api/marks', { ids: Object.values(ID), mark: null, by: '测试' });
  });

  it('不传参数只是预览，什么都不写', async () => {
    await postJson('/api/marks', { ids: [ID.a], mark: 'keep', by: '电脑' });
    await postJson('/api/marks', { ids: [ID.c], mark: 'reject', by: '电脑' });
    const res = await postJson('/api/apply', {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      dryRun: true,
      copied: 0,
      moved: 0,
      skipped: 0,
      errors: [],
    });
    expect(existsSync(out)).toBe(false);
  });

  it('参数不合法时返回 400', async () => {
    for (const body of [
      { keepMode: 'delete' },
      { dryRun: 'false' },
      { dryRun: 0 },
      { moveRejects: 'no' },
    ]) {
      const res = await postJson('/api/apply', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(existsSync(out)).toBe(false);
  });

  it('明确写 dryRun: false 才真的整理照片', async () => {
    await postJson('/api/marks', { ids: [ID.a, ID.e], mark: 'keep', by: '电脑' });
    const res = await postJson('/api/apply', { dryRun: false, moveRejects: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      dryRun: false,
      copied: 2,
      moved: 0,
      skipped: 0,
      errors: [],
    });
    expect(readdirSync(path.join(out, '保留')).sort()).toEqual(['a.jpg', 'e.jpg']);
    expect(existsSync(path.join(out, '筛选清单.csv'))).toBe(true);
    // 是复制：原位置的照片都还在
    expect(existsSync(path.join(photos, 'a.jpg'))).toBe(true);
    expect(existsSync(path.join(photos, 'nested', 'e.jpg'))).toBe(true);
  });
});

describe('系统入口和重新扫描（只有电脑能用）', () => {
  let host = true;
  let sysApp: Hono;
  const opener = {
    openImage: vi.fn<Opener['openImage']>(),
    reveal: vi.fn<Opener['reveal']>(),
    openUrl: vi.fn<Opener['openUrl']>(),
    pickFolder: vi.fn<Opener['pickFolder']>(),
  };
  const post = (url: string, body?: unknown, headers: Record<string, string> = {}) =>
    sysApp.request(url, {
      method: 'POST',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(() => {
    sysApp = createApp(
      opened({
        namespace: 'ns123',
        staticDir: path.join(photos, '..', 'no-dist'),
        indexer,
        marks,
        apply: photoApply,
        opener,
        isHost: () => host,
        ...netDeps(state),
      }),
    );
  });

  beforeEach(() => {
    host = true;
    opener.openImage.mockReset();
    opener.reveal.mockReset();
  });

  it('用系统看图程序打开原图', async () => {
    const res = await post(`/api/open/${ID.e}`);
    expect(res.status).toBe(204);
    expect(opener.openImage).toHaveBeenCalledExactlyOnceWith(path.join(photos, 'nested', 'e.jpg'));
  });

  it('在资源管理器里定位到原图', async () => {
    const res = await post(`/api/reveal/${ID.a}`);
    expect(res.status).toBe(204);
    expect(opener.reveal).toHaveBeenCalledExactlyOnceWith(path.join(photos, 'a.jpg'));
  });

  it('照片不在索引内时返回 404，不调起任何程序', async () => {
    for (const url of [
      `/api/open/${photoId('nope.jpg')}`,
      `/api/reveal/${photoId('nope.jpg')}`,
      '/api/open/..%2F..%2Fpackage.json',
      '/api/reveal/not-an-id',
    ]) {
      expect((await post(url)).status, url).toBe(404);
    }
    expect(opener.openImage).not.toHaveBeenCalled();
    expect(opener.reveal).not.toHaveBeenCalled();
  });

  it('调不起系统程序时返回 500', async () => {
    opener.openImage.mockRejectedValue(new Error('spawn explorer.exe ENOENT'));
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await post(`/api/open/${ID.a}`);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: '服务器内部错误' });
    } finally {
      warn.mockRestore();
    }
  });

  it('重新扫描后，新放进去的照片出现', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pc-rescan-'));
    const stateDir = `${dir}-state`;
    const put = async (name: string, seconds: number) =>
      writeFileSync(
        path.join(dir, name),
        await makeJpeg({ width: 320, height: 200, takenAt: wallClock(seconds), offset: '+08:00' }),
      );
    await put('a.jpg', 0);
    const ownIndexer = createIndexer({
      photoRoot: dir,
      excludedDirs: [],
      stateDir,
      namespace: 'ns9',
    });
    const ownMarks = createMarks({ stateDir, namespace: 'ns9' });
    const app = createApp(
      opened({
        namespace: 'ns9',
        staticDir: dir,
        indexer: ownIndexer,
        marks: ownMarks,
        apply: createApply({
          indexer: ownIndexer,
          marks: ownMarks,
          photoRoot: dir,
          outputDir: `${dir}-out`,
        }),
        opener: noopOpener(),
        isHost: () => true,
        ...netDeps(stateDir),
      }),
    );
    try {
      await ownIndexer.scan();
      const rels = async () =>
        ((await (await app.request('/api/photos')).json()) as { rel: string }[]).map((p) => p.rel);
      expect(await rels()).toEqual(['a.jpg']);

      await put('b.jpg', 5);
      const res = await app.request('/api/rescan', { method: 'POST' });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ total: 2 });
      expect(await rels()).toEqual(['a.jpg', 'b.jpg']);
    } finally {
      await ownIndexer.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('登录了的手机也只能浏览和标记：电脑才能做的操作一律 403', async () => {
    // 电脑上先打开局域网模式，手机再登录，拿到 Cookie
    host = true;
    const lan = (await (await post('/api/lan', { enabled: true })).json()) as { pin: string };
    host = false;
    const login = await post('/api/lan/login', { pin: lan.pin });
    expect(login.status).toBe(200);
    const cookie = { cookie: login.headers.get('set-cookie')!.split(';')[0]! };
    const cases: [string, unknown][] = [
      [`/api/open/${ID.a}`, undefined],
      [`/api/reveal/${ID.a}`, undefined],
      ['/api/rescan', undefined],
      ['/api/apply', { dryRun: false }],
    ];
    const photoCount = indexer.listPhotos().length;
    for (const [url, body] of cases) {
      const res = await post(url, body, cookie);
      expect(res.status, url).toBe(403);
      expect(await res.json(), url).toEqual({ error: '只能在电脑上做这个操作' });
    }
    expect(opener.openImage).not.toHaveBeenCalled();
    expect(opener.reveal).not.toHaveBeenCalled();
    // 照片一张没少（没有移动），标记也没变
    expect(indexer.listPhotos()).toHaveLength(photoCount);
    expect(existsSync(path.join(photos, 'a.jpg'))).toBe(true);
  });
});

describe('实时同步', () => {
  it('标记一变，连着推送的页面立刻收到是哪些照片变了', async () => {
    const reader = (await photoApp.request('/api/events')).body!.getReader();
    await readUntil(reader, 'event: hello');
    await postJson('/api/marks', { ids: [ID.a], mark: 'keep', by: '电脑' });
    const text = await readUntil(reader, 'event: marks');
    expect(text).toContain('event: marks');
    expect(text).toContain(`data: {"ids":["${ID.a}"]}`);
    await reader.cancel();
  });

  it('取消标记也会通知', async () => {
    const reader = (await photoApp.request('/api/events')).body!.getReader();
    await readUntil(reader, 'event: hello');
    await postJson('/api/marks', { ids: [ID.a], mark: null, by: '电脑' });
    expect(await readUntil(reader, 'event: marks')).toContain(ID.a);
    await reader.cancel();
  });
});

describe('家人一起筛：手机通过局域网进来', () => {
  const JSON_HEADERS = { 'content-type': 'application/json' };

  /**
   * 一套全新的局域网依赖，加上一个能切换"电脑 / 手机"身份的应用。
   * 每条用例各建一套：口令、输错次数、会话都不互相影响。
   */
  const kit = (listen?: Pick<LanOptions, 'listenOn' | 'listenOff'>) => {
    const identity = { host: true };
    const net = netDeps(state, listen);
    const deps = opened({
      namespace: 'ns123',
      staticDir: path.join(photos, '..', 'no-dist'),
      indexer,
      marks,
      apply: photoApply,
      opener: {
        openImage: vi.fn<Opener['openImage']>(),
        reveal: vi.fn<Opener['reveal']>(),
        openUrl: vi.fn<Opener['openUrl']>(),
        pickFolder: vi.fn<Opener['pickFolder']>(),
      },
      isHost: () => identity.host,
      ...net,
    });
    return {
      app: createApp(deps),
      deps,
      lan: net.lan,
      identity,
      asPhone: () => (identity.host = false),
    };
  };

  /** 以手机身份登录，返回状态码和带 Cookie 的请求头里的值 */
  async function loginAsPhone(app: Hono, pin: string) {
    const res = await app.request('/api/lan/login', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ pin }),
    });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }

  it('电脑上打开局域网模式：生成口令、给出地址；关闭后地址清空', async () => {
    const counts = { on: 0, off: 0 };
    const { app } = kit({
      listenOn: async () => {
        counts.on++;
        return [{ ip: '192.168.1.5', url: 'http://192.168.1.5:8787/' }];
      },
      listenOff: async () => {
        counts.off++;
      },
    });
    expect(await (await app.request('/api/lan')).json()).toMatchObject({ enabled: false });

    const res = await app.request('/api/lan', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ enabled: true }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      enabled: true,
      pin: expect.stringMatching(/^\d{6}$/),
      addresses: [{ ip: '192.168.1.5', url: 'http://192.168.1.5:8787/' }],
      online: 0,
    });
    expect(counts.on).toBe(1);
    expect(await (await app.request('/api/health')).json()).toMatchObject({
      isHost: true,
      lan: { enabled: true },
    });
    expect(existsSync(path.join(state, 'lan.json'))).toBe(true);

    const off = await app.request('/api/lan', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ enabled: false }),
    });
    expect(await off.json()).toMatchObject({ enabled: false, addresses: [] });
    expect(counts.off).toBe(1);
  });

  it('没登录的手机：页面和健康检查能用，其余接口一律 401', async () => {
    const { app, deps, asPhone } = kit();
    asPhone();
    const health = await app.request('/api/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ isHost: false });
    // 手机要先看到页面才能输口令
    expect((await createApp({ ...deps, staticDir: dist }).request('/')).status).toBe(200);

    for (const url of [
      '/api/photos',
      '/api/marks',
      '/api/progress',
      '/api/groups',
      `/img/thumb/${ID.a}`,
      '/api/events',
      '/api/lan',
    ]) {
      const res = await app.request(url);
      expect(res.status, url).toBe(401);
      expect(await res.json(), url).toEqual({ error: '请先输入口令' });
    }
  });

  it('手机输对口令后拿到 Cookie，之后可以浏览、看图、标记', async () => {
    const { app, lan, asPhone } = kit();
    await lan.enable();
    asPhone();
    const { status, cookie } = await loginAsPhone(app, lan.status().pin!);
    expect(status).toBe(200);
    expect(cookie).toMatch(new RegExp(`^${COOKIE_NAME}=[0-9a-f]{64}$`));
    const phone = { headers: { cookie: cookie! } };

    expect((await app.request('/api/photos', phone)).status).toBe(200);
    expect((await app.request(`/img/thumb/${ID.a}`, phone)).status).toBe(200);
    const marked = await app.request('/api/marks', {
      method: 'POST',
      headers: { ...phone.headers, ...JSON_HEADERS },
      body: JSON.stringify({ ids: [ID.b], mark: 'reject', by: '妈妈的手机' }),
    });
    expect(marked.status).toBe(200);
    expect(marks.all()[ID.b]).toMatchObject({ mark: 'reject', by: '妈妈的手机' });
  });

  it('Cookie 是 HttpOnly、SameSite=Strict，路径是整站', async () => {
    const { app, lan, asPhone } = kit();
    await lan.enable();
    asPhone();
    const res = await app.request('/api/lan/login', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ pin: lan.status().pin }),
    });
    const header = res.headers.get('set-cookie')!;
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Path=/');
    expect(header).not.toContain('Secure'); // 走的是 http，不是 https
  });

  it('口令不对返回 401；同一地址连错 5 次后被拒绝 5 分钟', async () => {
    const { app, lan, asPhone } = kit();
    await lan.enable();
    const pin = lan.status().pin!;
    const other = pin === '000000' ? '111111' : '000000';
    asPhone();
    const wrong = () =>
      app.request('/api/lan/login', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ pin: other }),
      });
    for (let i = 0; i < 5; i++) {
      const res = await wrong();
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: '口令不对' });
    }
    // 第 6 次起：连口令对了也不行
    expect((await loginAsPhone(app, pin)).status).toBe(429);
    expect((await wrong()).status).toBe(429);
  });

  it('登录了的手机也只能浏览和标记：电脑才能做的操作一律 403', async () => {
    const { app, deps, lan, asPhone } = kit();
    await lan.enable();
    asPhone();
    const { cookie } = await loginAsPhone(app, lan.status().pin!);
    const cases: [string, unknown][] = [
      ['/api/open/' + ID.a, undefined],
      ['/api/reveal/' + ID.a, undefined],
      ['/api/rescan', undefined],
      ['/api/apply', { dryRun: false }],
      ['/api/lan', { enabled: false }],
      ['/api/lan', { newPin: true }],
      // 管理工程、选文件夹，也都只有电脑能做
      ['/api/projects', { photoRoot: 'x:\\照片' }],
      ['/api/projects/abc123def456/open', {}],
      ['/api/projects/abc123def456/forget', {}],
      ['/api/pick-folder', {}],
    ];
    for (const [url, body] of cases) {
      const res = await app.request(url, {
        method: 'POST',
        headers: { cookie: cookie!, ...(body === undefined ? {} : JSON_HEADERS) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(res.status, url).toBe(403);
      expect(await res.json(), url).toEqual({ error: '只能在电脑上做这个操作' });
    }
    // 局域网模式没被关掉，口令也没被换掉；也没有弹出任何窗口
    expect(lan.enabled()).toBe(true);
    expect(deps.opener.pickFolder).not.toHaveBeenCalled();
  });

  it('手机上看不到口令', async () => {
    const { app, lan, asPhone } = kit();
    await lan.enable();
    asPhone();
    const { cookie } = await loginAsPhone(app, lan.status().pin!);
    const res = await app.request('/api/lan', { headers: { cookie: cookie! } });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('pin');
  });

  it('电脑本机不需要登录', async () => {
    const { app } = kit();
    const res = await app.request('/api/lan/login', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ pin: '000000' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('请求体不合法时返回 400', async () => {
    const { app, asPhone } = kit();
    asPhone();
    for (const pin of ['12345', '1234567', 'abcdef', '']) {
      const res = await app.request('/api/lan/login', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ pin }),
      });
      expect(res.status, pin).toBe(400);
    }
    const host = kit();
    for (const body of [
      {},
      { enabled: 'yes' },
      { enabled: true, newPin: true },
      { newPin: false },
    ]) {
      const res = await host.app.request('/api/lan', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('电脑上更换口令后，已经登录的手机要重新登录', async () => {
    const { app, lan, identity, asPhone } = kit();
    await lan.enable();
    const first = lan.status().pin!;
    asPhone();
    const { cookie } = await loginAsPhone(app, first);
    const phone = { headers: { cookie: cookie! } };
    expect((await app.request('/api/photos', phone)).status).toBe(200);

    // 回到电脑上换口令
    identity.host = true;
    const changed = await app.request('/api/lan', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ newPin: true }),
    });
    expect(changed.status).toBe(200);
    const status = await changed.json();
    expect(status.enabled).toBe(true);
    expect(status.pin).toMatch(/^\d{6}$/);
    expect(status.pin).not.toBe(first);

    // 旧 Cookie 失效了，手机要重新登录
    asPhone();
    expect((await app.request('/api/photos', phone)).status).toBe(401);
    const again = await loginAsPhone(app, status.pin);
    expect(again.status).toBe(200);
    expect((await app.request('/api/photos', { headers: { cookie: again.cookie! } })).status).toBe(
      200,
    );
  });
});

describe('工程的接口', () => {
  const JSON_HEADERS = { 'content-type': 'application/json' };
  const post = (app: Hono, url: string, body?: unknown) =>
    app.request(url, {
      method: 'POST',
      headers: body === undefined ? undefined : JSON_HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const clean of cleanups.splice(0)) {
      await clean();
    }
  });

  /** 真的工程列表和 workspace（都在临时目录里）；系统程序调用只记下来 */
  function kit() {
    const root = mkdtempSync(path.join(tmpdir(), 'pc-proj-'));
    const stateDir = path.join(root, 'state');
    const net = netDeps(stateDir);
    const identity = { host: true };
    const state = { applying: false };
    const workspace = createWorkspace({
      stateDir,
      events: net.events,
      applyRunning: () => state.applying,
    });
    const projects = createProjects({ stateDir, activate: (project) => workspace.open(project) });
    const applyState = createApplyState();
    const opener = {
      openImage: vi.fn<Opener['openImage']>(),
      reveal: vi.fn<Opener['reveal']>(),
      openUrl: vi.fn<Opener['openUrl']>(),
      pickFolder: vi.fn<Opener['pickFolder']>(),
    };
    const app = createApp({
      staticDir: path.join(root, 'no-dist'),
      workspace,
      projects,
      opener,
      isHost: () => identity.host,
      ...net,
      applyState,
    });
    cleanups.push(async () => {
      await workspace.close();
      rmSync(root, { recursive: true, force: true });
    });
    return { app, root, state, opener, workspace, projects, events: net.events, applyState };
  }

  it('没有打开的工程：照片、会话、分组、标记返回空，图片 404，应用筛选 400', async () => {
    const { app } = kit();
    expect(await (await app.request('/api/photos')).json()).toEqual([]);
    expect(await (await app.request('/api/sessions')).json()).toEqual([]);
    expect(await (await app.request('/api/groups?threshold=0.85')).json()).toEqual([]);
    expect(await (await app.request('/api/marks')).json()).toEqual({ marks: {} });
    expect((await app.request(`/img/thumb/${'0'.repeat(16)}`)).status).toBe(404);
    const applied = await post(app, '/api/apply', { dryRun: false });
    expect(applied.status).toBe(400);
    expect(((await applied.json()) as { error: string }).error).toContain('没有打开');
    expect(await (await app.request('/api/health')).json()).toMatchObject({
      project: null,
      namespace: '',
    });
  });

  it('新建工程：参数不对 400；建好以后它是当前工程，并且广播 project 事件', async () => {
    const { app, root, events } = kit();
    expect((await post(app, '/api/projects', { photoRoot: 42 })).status).toBe(400);
    expect((await post(app, '/api/projects', { photoRoot: '' })).status).toBe(400);
    expect((await post(app, '/api/projects', {})).status).toBe(400);

    const dir = path.join(root, 'A');
    mkdirSync(dir);
    const broadcast = vi.spyOn(events, 'broadcast');
    const res = await post(app, '/api/projects', { photoRoot: dir });
    expect(res.status).toBe(200);
    const list = (await res.json()) as ProjectList;
    expect(list.projects.map((project) => project.name)).toEqual(['A']);
    expect(list.active).toBe(list.projects[0]!.id);
    expect(broadcast).toHaveBeenCalledWith('project', { id: list.active, name: 'A' });
    expect(await (await app.request('/api/health')).json()).toMatchObject({
      project: { id: list.active, name: 'A' },
    });
  });

  it('列表里当前工程的张数和标记数是活数据，和照片接口对得上', async () => {
    const { app, root, workspace } = kit();
    const dir = path.join(root, 'A');
    mkdirSync(dir);
    const jpeg = await makeJpeg({
      width: 320,
      height: 200,
      takenAt: wallClock(0),
      offset: '+08:00',
    });
    writeFileSync(path.join(dir, 'a.jpg'), jpeg);
    writeFileSync(path.join(dir, 'b.jpg'), jpeg);
    const created = (await (
      await post(app, '/api/projects', { photoRoot: dir })
    ).json()) as ProjectList;
    await settled(workspace.current()!.indexer);
    const photos = (await (await app.request('/api/photos')).json()) as { id: string }[];
    await post(app, '/api/marks', { ids: [photos[0]!.id], mark: 'keep', by: '我的电脑' });

    const list = (await (await app.request('/api/projects')).json()) as ProjectList;
    expect(list.projects.find((project) => project.id === created.active)).toMatchObject({
      total: 2,
      keep: 1,
      reject: 0,
      missing: false,
    });
  });

  it('没有这个工程 404；正在整理照片时不让建也不让切，列表不变；当前工程移不掉', async () => {
    const { app, root, state, projects } = kit();
    const dirA = path.join(root, 'A');
    mkdirSync(dirA);
    await post(app, '/api/projects', { photoRoot: dirA });
    expect((await post(app, '/api/projects/ffffffffffff/open')).status).toBe(404);
    expect((await post(app, '/api/projects/ffffffffffff/forget')).status).toBe(404);

    const dirB = path.join(root, 'B');
    mkdirSync(dirB);
    state.applying = true;
    const refused = await post(app, '/api/projects', { photoRoot: dirB });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain('整理照片');
    expect(
      ((await (await app.request('/api/projects')).json()) as ProjectList).projects,
    ).toHaveLength(1);
    state.applying = false;
    expect((await post(app, '/api/projects', { photoRoot: dirB })).status).toBe(200);

    const current = projects.active()!;
    const kept = await post(app, `/api/projects/${current.id}/forget`);
    expect(kept.status).toBe(400);
    expect(((await kept.json()) as { error: string }).error).toBe(
      '当前打开的工程不能移除，先切到别的工程',
    );
  });

  it('选文件夹：选中的路径原样返回；取消是 null；这个系统做不了就说不支持', async () => {
    const { app, opener } = kit();
    const picked = String.raw`D:\照片\2027元旦`;
    opener.pickFolder.mockResolvedValue(picked);
    expect(await (await post(app, '/api/pick-folder')).json()).toEqual({ path: picked });
    opener.pickFolder.mockResolvedValue(undefined);
    expect(await (await post(app, '/api/pick-folder')).json()).toEqual({ path: null });
    opener.pickFolder.mockRejectedValue(new Error('powershell 坏了'));
    expect(await (await post(app, '/api/pick-folder')).json()).toEqual({
      path: null,
      unsupported: true,
    });
  });
});
