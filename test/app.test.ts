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
import { createApply, type Apply } from '../src/server/apply';
import { createApp, defaultStaticDir } from '../src/server/app';
import { createIndexer, type Indexer } from '../src/server/indexer';
import { createMarks, type MarkStore } from '../src/server/marks';
import type { Opener } from '../src/server/opener';
import { pathsFor, photoId } from '../src/server/storage';
import { expectedTakenAt, makeJpeg, settled, wallClock } from './fixtures';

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
  };
};

/** 什么都不做的系统程序调用：单元测试里不真的去开资源管理器 */
const noopOpener = (): Opener => ({
  openImage: async () => undefined,
  reveal: async () => undefined,
  openUrl: async () => undefined,
});

const make = () => createApp({ namespace: 'ns123', staticDir: dist, ...emptyDeps() });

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
      ...emptyDeps(),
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
    const app = createApp({
      namespace: 'ns123',
      staticDir: dist,
      ...emptyDeps(),
      debugError: true,
    });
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
  photoApp = createApp({
    namespace: 'ns123',
    staticDir: path.join(photos, '..', 'no-dist'),
    indexer,
    marks,
    apply: photoApply,
    opener: noopOpener(),
    isHost: () => true,
  });
  await indexer.scan();
  await settled(indexer);
}, 60_000);

afterAll(async () => {
  await indexer?.close();
  rmSync(photos, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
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
  };
  const post = (url: string, body?: unknown) =>
    sysApp.request(url, {
      method: 'POST',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(() => {
    sysApp = createApp({
      namespace: 'ns123',
      staticDir: path.join(photos, '..', 'no-dist'),
      indexer,
      marks,
      apply: photoApply,
      opener,
      isHost: () => host,
    });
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
    const app = createApp({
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
    });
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

  it('来自手机（局域网）时一律 403：不调程序，也不写文件', async () => {
    host = false;
    const cases: [string, unknown][] = [
      [`/api/open/${ID.a}`, undefined],
      [`/api/reveal/${ID.a}`, undefined],
      ['/api/rescan', undefined],
      ['/api/apply', { dryRun: false }],
    ];
    const photoCount = indexer.listPhotos().length;
    for (const [url, body] of cases) {
      const res = await post(url, body);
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
