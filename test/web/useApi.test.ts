import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/web/composables/useApi';
import { originalUrl, previewUrl, thumbUrl, useApi } from '../../src/web/composables/useApi';
import type { Health, Marks } from '../../src/shared/types';

/** 给下一条用例准备接口的返回 */
function reply(
  status: number,
  body: unknown,
  calls: { method: string; url: string; body?: string }[] = [],
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? 'GET',
        url,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useApi', () => {
  it('各接口的路径、方法和参数', async () => {
    const calls: { method: string; url: string; body?: string }[] = [];
    reply(200, { ok: true }, calls);
    const api = useApi();
    await api.health();
    await api.photos();
    await api.sessions();
    await api.progress();
    await api.groups(0.72);
    await api.similar('abc', 0.85, 4);
    await api.marks();
    await api.setMarks(['a', 'b'], 'keep', '我的电脑');
    await api.lan();
    await api.setLan(true);
    await api.newLanPin();
    await api.login('123456');
    await api.apply({ dryRun: false });
    await api.open('a');
    await api.reveal('a');
    await api.rescan();
    await api.projects();
    await api.createProject('D:/照片/2027', 'D:/照片/结果');
    await api.createProject('D:/照片/2028');
    await api.openProject('abc123');
    await api.forgetProject('abc123');
    await api.pickFolder();

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/health',
      'GET /api/photos',
      'GET /api/sessions',
      'GET /api/progress',
      'GET /api/groups?threshold=0.72',
      'GET /api/photos/abc/similar?threshold=0.85&limit=4',
      'GET /api/marks',
      'POST /api/marks',
      'GET /api/lan',
      'POST /api/lan',
      'POST /api/lan',
      'POST /api/lan/login',
      'POST /api/apply',
      'POST /api/open/a',
      'POST /api/reveal/a',
      'POST /api/rescan',
      'GET /api/projects',
      'POST /api/projects',
      'POST /api/projects',
      'POST /api/projects/abc123/open',
      'POST /api/projects/abc123/forget',
      'POST /api/pick-folder',
    ]);
    // 看请求体：同一路径可能有 GET 和 POST 两种调用，只看 POST 的
    const bodies = (url: string) =>
      calls
        .filter((call) => call.method === 'POST' && call.url === url)
        .map((call) => JSON.parse(call.body!));
    expect(bodies('/api/marks')).toEqual([{ ids: ['a', 'b'], mark: 'keep', by: '我的电脑' }]);
    // 先开局域网模式，再换口令
    expect(bodies('/api/lan')).toEqual([{ enabled: true }, { newPin: true }]);
    expect(bodies('/api/lan/login')).toEqual([{ pin: '123456' }]);
    expect(bodies('/api/apply')).toEqual([{ dryRun: false }]);
    // 新建工程：改了筛选结果的位置才带上它
    expect(bodies('/api/projects')).toEqual([
      { photoRoot: 'D:/照片/2027', outputDir: 'D:/照片/结果' },
      { photoRoot: 'D:/照片/2028' },
    ]);
  });

  it('把接口返回的数据交出来', async () => {
    const health: Health = {
      ok: true,
      namespace: 'abc',
      isHost: true,
      lan: { enabled: false },
      project: null,
    };
    reply(200, health);
    expect(await useApi().health()).toEqual(health);
  });

  it('401 说明要先输口令，403 原样带出服务端的话', async () => {
    reply(401, { error: '请先输入口令' });
    await expect(useApi().photos()).rejects.toMatchObject({ status: 401, message: '请先输入口令' });
    reply(403, { error: '只能在电脑上做这个操作' });
    await expect(useApi().apply({})).rejects.toMatchObject({
      status: 403,
      message: '只能在电脑上做这个操作',
    });
  });

  it('别的错误带上服务端给的话；没有话就报状态码', async () => {
    reply(400, { error: '参数不合法' });
    await expect(useApi().groups(Number.NaN)).rejects.toMatchObject({
      status: 400,
      message: '参数不合法',
    });
    reply(500, {});
    await expect(useApi().photos()).rejects.toMatchObject({
      status: 500,
      message: '请求失败（500）',
    });
  });

  it('连不上服务时说人话', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const error = (await useApi()
      .photos()
      .catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(error.message).toMatch(/连不上服务/);
  });

  it('返回的标记可以直接用', async () => {
    const marks: Marks = { a: { mark: 'keep', by: '电脑', at: '2026-12-05T00:00:00.000Z' } };
    reply(200, { marks });
    expect(await useApi().setMarks(['a'], 'keep', '电脑')).toEqual(marks);
  });
});

describe('图片地址', () => {
  const photo = { id: 'abc123', mtimeMs: 1700000000000 };

  it('带上照片的修改时间当版本号，照片没换过浏览器就一直用缓存', () => {
    expect(thumbUrl(photo)).toBe('/img/thumb/abc123?v=1700000000000');
    expect(previewUrl(photo, 1600)).toBe('/img/preview/abc123?size=1600&v=1700000000000');
    expect(previewUrl(photo, 3200)).toBe('/img/preview/abc123?size=3200&v=1700000000000');
    expect(originalUrl(photo)).toBe('/img/original/abc123?v=1700000000000');
  });
});
