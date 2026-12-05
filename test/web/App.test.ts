// @vitest-environment happy-dom
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  LanStatus,
  Mark,
  Marks,
  PhotoDto,
  Progress,
  ProjectList,
  ProjectSummary,
  Session,
} from '../../src/shared/types';
import App from '../../src/web/App.vue';

/** 假的服务端推送连接：记下每种事件挂了哪些处理函数 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  /** 服务器推来一条事件 */
  emit(type: string, data: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent);
    }
  }
}

const NAMESPACE = 'abc123def456';
const PIN = '123456';

const minute = (n: number) => `2026-12-04T16:${String(n).padStart(2, '0')}:00+08:00`;
const photo = (n: number): PhotoDto => ({
  id: `p${n}`,
  rel: `p${n}.jpg`,
  name: `p${n}.jpg`,
  size: 1000 + n,
  mtimeMs: 1_700_000_000_000 + n,
  width: 320,
  height: 200,
  orientation: 1,
  takenAt: minute(n),
  timeSource: 'exif',
  exif: {},
});
/** 三档灵敏度下各自的分组（服务器算好的） */
const GROUPS: Record<string, string[][]> = {
  '0.92': [['p1', 'p2']],
  '0.85': [
    ['p1', 'p2'],
    ['p6', 'p7', 'p8'],
  ],
  '0.72': [
    ['p1', 'p2'],
    ['p3', 'p4'],
    ['p6', 'p7', 'p8'],
  ],
};
const DONE: Progress = { total: 0, indexed: 0, thumbs: 0, previews: 0, failed: 0, done: true };
const AT = '2026-12-05T12:00:00.000Z';
const summary = (over: Partial<ProjectSummary>): ProjectSummary => ({
  id: 'a1',
  name: '辰山植物园',
  photoRoot: 'D:\\照片\\辰山植物园',
  outputDir: 'D:\\筛选结果',
  createdAt: AT,
  lastOpenedAt: AT,
  missing: false,
  total: 12,
  keep: 0,
  reject: 0,
  ...over,
});
const projectOf = (list: ProjectList) =>
  list.projects.find((project) => project.id === list.active) ?? null;

/** 假的服务器：页面请求什么，就按地址应答什么 */
const server = {
  isHost: true,
  loggedIn: true,
  down: false,
  marks: {} as Marks,
  photos: [] as PhotoDto[],
  sessions: [] as Session[],
  progress: DONE,
  lan: { enabled: false, addresses: [], online: 1 } as LanStatus,
  projects: { active: 'a1', projects: [] } as ProjectList,
  /** 不为空时，切换工程的接口用它当原因拒绝 */
  refuseSwitch: '',
};

interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}
const calls: Call[] = [];

let wrapper: VueWrapper | undefined;
let coarse = false;
let narrow = false;
/** 页面问过浏览器的屏幕条件，以及它留下的回调（屏幕变了要通知它） */
const mediaListeners: { query: string; listener: (event: { matches: boolean }) => void }[] = [];
const matchesNow = (query: string) => (query.includes('coarse') ? coarse : narrow);

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  calls.length = 0;
  FakeEventSource.instances = [];
  mediaListeners.length = 0;
  coarse = false;
  narrow = false;
  server.isHost = true;
  server.loggedIn = true;
  server.down = false;
  server.marks = {};
  server.photos = Array.from({ length: 12 }, (_, n) => photo(n));
  server.sessions = [
    { start: minute(0), end: minute(5), count: 6 },
    { start: minute(30), end: minute(40), count: 6 },
  ];
  server.progress = DONE;
  server.lan = { enabled: false, addresses: [], online: 1 };
  server.projects = {
    active: 'a1',
    projects: [
      summary({ id: 'a1', name: '辰山植物园' }),
      summary({ id: 'b1', name: '2027 元旦', photoRoot: 'D:\\照片\\2027 元旦' }),
    ],
  };
  server.refuseSwitch = '';

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      get matches() {
        return matchesNow(query);
      },
      addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
        mediaListeners.push({ query, listener });
      },
      removeEventListener: vi.fn(),
    }),
  });

  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(url, 'http://127.0.0.1');
      const method = init?.method ?? 'GET';
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      calls.push({ method, path: pathname, query: Object.fromEntries(searchParams), body });
      if (server.down) {
        throw new TypeError('Failed to fetch');
      }
      // 没登录的手机：除了健康检查和登录，其它接口都是 401
      if (!server.loggedIn && pathname !== '/api/health' && pathname !== '/api/lan/login') {
        return json(401, { error: '请先输入口令' });
      }
      switch (pathname) {
        case '/api/health':
          return json(200, {
            ok: true,
            namespace: NAMESPACE,
            isHost: server.isHost,
            lan: { enabled: server.lan.enabled },
            project: projectOf(server.projects),
          });
        case '/api/projects': {
          if (method === 'POST') {
            // 新建：加进列表并切过去
            const { photoRoot } = body as { photoRoot: string };
            const created = summary({
              id: 'n1',
              name: photoRoot.split('\\').pop() ?? photoRoot,
              photoRoot,
            });
            server.projects = {
              active: 'n1',
              projects: [...server.projects.projects, created],
            };
          }
          return json(200, server.projects);
        }
        case '/api/pick-folder':
          return json(200, { path: null });
        case '/api/photos':
          return json(200, server.photos);
        case '/api/sessions':
          return json(200, server.sessions);
        case '/api/progress':
          return json(200, server.progress);
        case '/api/marks': {
          if (method === 'POST') {
            const { ids, mark, by } = body as { ids: string[]; mark: Mark | null; by: string };
            const next: Marks = { ...server.marks };
            for (const id of ids) {
              if (mark === null) {
                delete next[id];
              } else {
                next[id] = { mark, by, at: new Date().toISOString() };
              }
            }
            server.marks = next;
          }
          return json(200, { marks: server.marks });
        }
        case '/api/groups':
          return json(200, GROUPS[searchParams.get('threshold') ?? '0.85']);
        case '/api/lan':
          if (method === 'POST') {
            server.lan = { ...server.lan, enabled: body?.enabled === true };
          }
          return json(200, server.lan);
        case '/api/lan/login':
          if (body?.pin !== PIN) {
            return json(401, { error: '口令不对' });
          }
          server.loggedIn = true;
          return json(200, { ok: true });
        case '/api/rescan':
          return json(200, server.progress);
        case '/api/apply': {
          const dryRun = body?.dryRun !== false;
          return json(200, {
            dryRun,
            plan: dryRun
              ? [
                  {
                    id: 'p0',
                    action: 'copy',
                    from: 'D:/照片/p0.jpg',
                    to: 'D:/筛选结果/保留/p0.jpg',
                    skipped: false,
                  },
                ]
              : [],
            copied: dryRun ? 0 : 1,
            moved: 0,
            skipped: 0,
            errors: [],
          });
        }
        default: {
          const opened = /^\/api\/projects\/([^/]+)\/open$/.exec(pathname);
          if (opened) {
            if (server.refuseSwitch) {
              return json(400, { error: server.refuseSwitch });
            }
            server.projects = { ...server.projects, active: opened[1] };
            return json(200, server.projects);
          }
          const forgotten = /^\/api\/projects\/([^/]+)\/forget$/.exec(pathname);
          if (forgotten) {
            const projects = server.projects.projects.filter(
              (project) => project.id !== forgotten[1],
            );
            server.projects = { ...server.projects, projects };
            return json(200, server.projects);
          }
          if (/^\/api\/photos\/[^/]+\/similar$/.test(pathname)) {
            return json(200, []);
          }
          return json(404, { error: '没有这个接口' });
        }
      }
    }),
  );
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const setup = async (): Promise<VueWrapper> => {
  wrapper = mount(App, { attachTo: document.body });
  await flushPromises();
  return wrapper;
};

const key = (k: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k }));
const count = (path: string) => calls.filter((call) => call.path === path).length;
const hasButton = (text: string) =>
  (wrapper!.findAll('button') as DOMWrapper<Element>[]).some((item) => item.text() === text);
const button = (text: string) =>
  (wrapper!.findAll('button') as DOMWrapper<Element>[]).find((item) => item.text() === text)!;
const radio = (name: string, value: string) =>
  wrapper!.find(`input[name="${name}"][value="${value}"]`);
const tiles = () => wrapper!.findAll('.tile');
const lightboxName = () => wrapper!.find('.lightbox .info strong').text();
const filter = (value: string) => radio('filter', value).setValue(true);

describe('App 启动', () => {
  it('电脑上打开：加载照片、会话、分组和标记，显示计数，连上推送', async () => {
    const page = await setup();
    expect(page.findAll('h1').map((heading) => heading.text())).toEqual(['照片筛选器']);
    expect(page.text()).not.toContain('出游');
    expect(page.text()).toContain('保留 0 · 删除 0 · 未标记 12');
    expect(page.findAll('.session-title')).toHaveLength(2);
    // 12 张里有两个组（2 张、3 张）合成封面，所以是 9 个格子
    expect(tiles()).toHaveLength(9);
    expect(page.findAll('.group-size').map((item) => item.text())).toEqual(['×2', '×3']);
    expect(calls.find((call) => call.path === '/api/groups')?.query).toEqual({ threshold: '0.85' });
    expect(FakeEventSource.instances.map((source) => source.url)).toEqual(['/api/events']);
  });

  it('手机第一次进来：先输口令，输对之后才加载', async () => {
    server.isHost = false;
    server.loggedIn = false;
    const page = await setup();
    expect(button('进入').exists()).toBe(true);
    expect(tiles()).toHaveLength(0);
    expect(count('/api/photos')).toBe(1);

    await page.find('input').setValue(PIN);
    await flushPromises();
    expect(tiles()).toHaveLength(9);
    expect(count('/api/photos')).toBe(2);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('扫码进来的地址带着口令：自动登录，并把口令从地址栏里去掉', async () => {
    window.history.replaceState(null, '', '/?pin=123456');
    server.isHost = false;
    server.loggedIn = false;
    await setup();
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/api/lan/login',
      query: {},
      body: { pin: PIN },
    });
    expect(window.location.search).toBe('');
    expect(tiles()).toHaveLength(9);
    expect(hasButton('进入')).toBe(false);
  });

  it('地址里的口令不对：照样去掉口令，请使用者自己输', async () => {
    window.history.replaceState(null, '', '/?pin=000000');
    server.isHost = false;
    server.loggedIn = false;
    await setup();
    expect(window.location.search).toBe('');
    expect(button('进入').exists()).toBe(true);
    expect(tiles()).toHaveLength(0);
  });

  it('连不上服务：说出原因，可以重试', async () => {
    server.down = true;
    const page = await setup();
    expect(page.find('.error').text()).toContain('连不上服务');
    expect(FakeEventSource.instances).toHaveLength(0);

    server.down = false;
    await button('重试').trigger('click');
    await flushPromises();
    expect(tiles()).toHaveLength(9);
  });
});

describe('App 筛选和分组', () => {
  it('计数按标记算；切换筛选只留下对应的照片', async () => {
    server.marks = {
      p0: { mark: 'keep', by: '妈妈', at: minute(1) },
      p1: { mark: 'reject', by: '妈妈', at: minute(2) },
    };
    const page = await setup();
    expect(page.text()).toContain('保留 1 · 删除 1 · 未标记 10');

    await filter('unmarked');
    // 筛选的时候组拆开成单张
    expect(tiles()).toHaveLength(10);
    await filter('keep');
    expect(tiles()).toHaveLength(1);
    expect(tiles()[0]!.attributes('data-id')).toBe('p0');
    await filter('all');
    expect(tiles()).toHaveLength(9);
  });

  it('切换灵敏度：重新取分组，网格上的组跟着变', async () => {
    const page = await setup();
    await radio('threshold', 'loose').setValue(true);
    await flushPromises();
    expect(calls.filter((call) => call.path === '/api/groups').at(-1)!.query).toEqual({
      threshold: '0.72',
    });
    expect(page.findAll('.group-size')).toHaveLength(3);

    await radio('threshold', 'strict').setValue(true);
    await flushPromises();
    expect(page.findAll('.group-size')).toHaveLength(1);
  });
});

describe('App 大图', () => {
  it('点格子打开大图，关掉之后网格停在刚才看的那张上', async () => {
    await setup();
    await tiles()[2]!.trigger('click');
    expect(lightboxName()).toBe('p3.jpg');

    key('Escape');
    await flushPromises();
    expect(wrapper!.find('.lightbox').exists()).toBe(false);
    expect(document.activeElement?.getAttribute('data-id')).toBe('p3');
  });

  it('网格上按回车打开大图：回到上次看的那张，第一次看第一张', async () => {
    await setup();
    key('Enter');
    await flushPromises();
    expect(lightboxName()).toBe('p0.jpg');

    key('ArrowRight');
    await flushPromises();
    expect(lightboxName()).toBe('p1.jpg');
    key('Escape');
    await flushPromises();
    expect(wrapper!.find('.lightbox').exists()).toBe(false);

    (document.activeElement as HTMLElement | null)?.blur();
    key('Enter');
    await flushPromises();
    expect(lightboxName()).toBe('p1.jpg');
  });

  it('在大图里标记：角标和计数马上变，服务器收到这台设备的名字', async () => {
    await setup();
    await wrapper!.find('input[type="text"]').setValue('书房的电脑');
    await tiles()[2]!.trigger('click');
    key('p');
    await flushPromises();
    const sent = calls.find((call) => call.path === '/api/marks' && call.method === 'POST');
    expect(sent?.body).toEqual({ ids: ['p3'], mark: 'keep', by: '书房的电脑' });
    expect(server.marks.p3?.by).toBe('书房的电脑');
    expect(wrapper!.text()).toContain('保留 1 · 删除 0 · 未标记 11');
    // 标记之后自动跳到下一张
    expect(lightboxName()).toBe('p4.jpg');
  });

  it('在"未标记"里标了一张：大图不会被抽走，接着翻下一张', async () => {
    await setup();
    await filter('unmarked');
    await tiles()[2]!.trigger('click');
    key('x');
    await flushPromises();
    expect(wrapper!.find('.lightbox').exists()).toBe(true);
    expect(lightboxName()).toBe('p3.jpg');
    expect(wrapper!.text()).toContain('删除 1 · 未标记 11');

    key('Escape');
    await flushPromises();
    // 关掉大图之后，网格按新的筛选结果显示
    expect(tiles()).toHaveLength(11);
  });

  it('按 ? 打开快捷键帮助', async () => {
    await setup();
    key('?');
    await flushPromises();
    expect(wrapper!.find('.dialog.help').exists()).toBe(true);
    await wrapper!.find('.overlay').trigger('keydown', { key: 'Escape' });
    expect(wrapper!.find('.dialog.help').exists()).toBe(false);
  });
});

describe('App 和别的设备同步', () => {
  it('别的设备改了标记：推送过来，重新读一遍，计数跟着变', async () => {
    await setup();
    expect(count('/api/marks')).toBe(1);
    server.marks = { p5: { mark: 'keep', by: '爸爸', at: minute(3) } };
    FakeEventSource.instances[0]!.emit('marks', { ids: ['p5'] });
    await flushPromises();
    expect(count('/api/marks')).toBe(2);
    expect(wrapper!.text()).toContain('保留 1 · 删除 0 · 未标记 11');
    expect(tiles()[4]!.find('.mark').text()).toBe('✓');
  });

  it('推送进度：后台没处理完时说出来，处理完之后刷新清单', async () => {
    server.progress = { total: 12, indexed: 12, thumbs: 3, previews: 2, failed: 0, done: false };
    await setup();
    expect(wrapper!.text()).toContain('后台还在处理：缩略图 3/12 · 预览图 2/12');

    server.photos = [...server.photos, photo(12)];
    server.sessions = [
      { start: minute(0), end: minute(5), count: 6 },
      { start: minute(30), end: minute(41), count: 7 },
    ];
    server.progress = { ...server.progress, thumbs: 13, previews: 13, done: true };
    FakeEventSource.instances[0]!.emit('progress', server.progress);
    await flushPromises();
    expect(wrapper!.text()).not.toContain('后台还在处理');
    expect(count('/api/photos')).toBe(2);
    expect(tiles()).toHaveLength(10);
  });

  it('后台还在处理的时候，隔一会儿把清单刷新一遍（分组要等特征算完）', async () => {
    server.progress = { total: 12, indexed: 6, thumbs: 3, previews: 2, failed: 0, done: false };
    await setup();
    vi.useFakeTimers();
    FakeEventSource.instances[0]!.emit('progress', { ...server.progress, indexed: 9 });
    await vi.advanceTimersByTimeAsync(0);
    expect(count('/api/photos')).toBe(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(count('/api/photos')).toBe(2);
    expect(count('/api/groups')).toBe(2);
  });

  it('连接断了的时候提醒一句，连上之后去掉', async () => {
    await setup();
    expect(wrapper!.text()).not.toContain('实时连接断了');
    const source = FakeEventSource.instances[0]!;
    source.onopen?.();
    await flushPromises();
    source.onerror?.();
    await flushPromises();
    expect(wrapper!.text()).toContain('实时连接断了，正在重连…');
    source.onopen?.();
    await flushPromises();
    expect(wrapper!.text()).not.toContain('实时连接断了');
  });
});

describe('App 电脑和手机', () => {
  it('电脑上有家人一起筛、应用筛选、重新扫描；手机上没有', async () => {
    await setup();
    expect(hasButton('家人一起筛')).toBe(true);
    expect(hasButton('应用筛选…')).toBe(true);
    expect(hasButton('重新扫描')).toBe(true);
    wrapper!.unmount();
    wrapper = undefined;

    server.isHost = false;
    await setup();
    expect(hasButton('家人一起筛')).toBe(false);
    expect(hasButton('应用筛选…')).toBe(false);
    expect(hasButton('重新扫描')).toBe(false);
    // 手机上的大图也没有系统入口
    await tiles()[0]!.trigger('click');
    expect(wrapper!.text()).not.toContain('系统看图软件打开');
  });

  it('手机：顶栏收进菜单，网格 3 列，没有快捷键帮助', async () => {
    coarse = true;
    server.isHost = false;
    const page = await setup();
    expect(page.find('header.phone').exists()).toBe(true);
    expect(page.findAll('h1').map((heading) => heading.text())).toEqual(['照片筛选器']);
    expect(page.find('.tiles').attributes('style')).toContain('repeat(3, 1fr)');
    expect(page.find('input[name="filter"]').exists()).toBe(false);
    expect(page.findAll('select')).toHaveLength(2);
    // 计数收在菜单里
    expect(page.text()).not.toContain('未标记 12');
    await button('菜单').trigger('click');
    expect(page.text()).toContain('保留 0 · 删除 0 · 未标记 12');
    expect(page.text()).not.toContain('快捷键');
  });

  it('窗口变窄的时候换成手机的排法，变宽再换回来', async () => {
    const page = await setup();
    expect(page.find('header.phone').exists()).toBe(false);
    narrow = true;
    for (const { query, listener } of mediaListeners) {
      listener({ matches: matchesNow(query) });
    }
    await flushPromises();
    expect(page.find('header.phone').exists()).toBe(true);

    narrow = false;
    for (const { query, listener } of mediaListeners) {
      listener({ matches: matchesNow(query) });
    }
    await flushPromises();
    expect(page.find('header.phone').exists()).toBe(false);
  });

  it('手机上用下拉框筛选和换灵敏度', async () => {
    coarse = true;
    await setup();
    await wrapper!.find('select[aria-label="只看哪种照片"]').setValue('keep');
    expect(tiles()).toHaveLength(0);
    expect(wrapper!.text()).toContain('没有标了"保留"的照片');
    await wrapper!.find('select[aria-label="分组灵敏度"]').setValue('loose');
    await flushPromises();
    expect(calls.filter((call) => call.path === '/api/groups').at(-1)!.query).toEqual({
      threshold: '0.72',
    });
  });

  it('重新扫描：请服务器扫一遍，然后把清单刷新', async () => {
    await setup();
    await button('重新扫描').trigger('click');
    await flushPromises();
    expect(calls.find((call) => call.path === '/api/rescan')?.method).toBe('POST');
    expect(count('/api/photos')).toBe(2);
  });

  it('家人一起筛：面板里开了之后，顶栏显示在线几台', async () => {
    const page = await setup();
    expect(page.text()).not.toContain('台在线');
    await button('家人一起筛').trigger('click');
    await button('开启').trigger('click');
    await flushPromises();
    expect(calls.find((call) => call.path === '/api/lan' && call.method === 'POST')?.body).toEqual({
      enabled: true,
    });
    FakeEventSource.instances[0]!.emit('hello', { online: 2 });
    await flushPromises();
    expect(page.text()).toContain('2 台在线');
  });

  it('应用筛选执行之后刷新清单', async () => {
    await setup();
    await button('应用筛选…').trigger('click');
    await button('预览（不写入）').trigger('click');
    await flushPromises();
    await button('执行').trigger('click');
    await flushPromises();
    expect(count('/api/photos')).toBe(2);
  });

  it('界面偏好存在这台设备的浏览器里，下次打开还在', async () => {
    await setup();
    await filter('keep');
    await radio('threshold', 'strict').setValue(true);
    await wrapper!.find('input[type="range"]').setValue('280');
    await flushPromises();
    const stored = JSON.parse(
      localStorage.getItem(`photo-culler:prefs:${NAMESPACE}`) ?? '{}',
    ) as Record<string, unknown>;
    expect(stored).toMatchObject({ filter: 'keep', threshold: 'strict', thumbWidth: 280 });

    wrapper!.unmount();
    wrapper = undefined;
    server.marks = { p0: { mark: 'keep', by: '妈妈', at: minute(1) } };
    await setup();
    expect((radio('filter', 'keep').element as HTMLInputElement).checked).toBe(true);
    expect((radio('threshold', 'strict').element as HTMLInputElement).checked).toBe(true);
    expect(tiles()).toHaveLength(1);
  });

  it('接口报错时在页面底部说出来', async () => {
    await setup();
    await tiles()[0]!.trigger('click');
    key('p');
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    key('p');
    await flushPromises();
    expect(wrapper!.find('.toast').text()).toContain('连不上服务');
  });
});

describe('App 工程', () => {
  const trigger = () => wrapper!.find('button.trigger');
  const openList = async () => {
    await trigger().trigger('click');
  };
  /** 测试环境里 location.reload 本来不存在：装一个假的，看页面有没有整页刷新 */
  const reload = () => {
    const fn = vi.fn();
    Object.defineProperty(window.location, 'reload', { configurable: true, value: fn });
    return fn;
  };

  it('电脑顶栏最左边是工程切换器，上面是当前工程的名字', async () => {
    const page = await setup();
    const first = page.find('header.topbar').element.firstElementChild!;
    expect(first.classList.contains('switcher')).toBe(true);
    expect(trigger().text()).toContain('辰山植物园');
    // 列表平时收着
    expect(page.find('[role="dialog"][aria-label="工程"]').exists()).toBe(false);
  });

  it('切换工程：请服务器切过去，收到 project 事件整页刷新', async () => {
    const refresh = reload();
    const page = await setup();
    await openList();
    await page.findAll('button.pick')[1]!.trigger('click');
    await flushPromises();
    expect(calls.find((call) => call.path === '/api/projects/b1/open')).toBeDefined();
    // 自己这一页也是靠推送知道切好了
    expect(refresh).not.toHaveBeenCalled();
    FakeEventSource.instances[0]!.emit('project', { id: 'b1', name: '2027 元旦' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('服务器不让切（正在整理照片）：把原因说出来，不刷新', async () => {
    server.refuseSwitch = '正在整理照片，等它做完再切换工程';
    const refresh = reload();
    const page = await setup();
    await openList();
    await page.findAll('button.pick')[1]!.trigger('click');
    await flushPromises();
    expect(page.find('.toast').text()).toBe('正在整理照片，等它做完再切换工程');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('没有打开的工程：列表直接展开，一句提示，没有照片', async () => {
    server.projects = {
      active: null,
      projects: [summary({ id: 'c1', name: '2026 国庆', missing: true })],
    };
    const page = await setup();
    expect(page.find('[role="dialog"][aria-label="工程"]').exists()).toBe(true);
    expect(page.text()).toContain('打开一个工程，或者新建一个');
    expect(page.find('.photo-grid').exists()).toBe(false);
    expect(page.text()).toContain('找不到文件夹');
  });

  it('手机：菜单里显示当前工程的名字，没有工程列表', async () => {
    coarse = true;
    server.isHost = false;
    const page = await setup();
    await button('菜单').trigger('click');
    expect(page.text()).toContain('工程：辰山植物园');
    expect(page.find('.switcher').exists()).toBe(false);
  });

  it('电脑上的窗口变窄：菜单里有工程切换器，能切换和新建', async () => {
    coarse = true;
    const page = await setup();
    await button('菜单').trigger('click');
    const switcher = page.find('header.phone .switcher');
    expect(switcher.exists()).toBe(true);
    expect(switcher.find('button.trigger').text()).toContain('辰山植物园');
    // 有切换器就够了，不再另写一行"工程：…"
    expect(page.text()).not.toContain('工程：');
    await switcher.find('button.trigger').trigger('click');
    expect(page.find('[role="dialog"][aria-label="工程"]').text()).toContain('2027 元旦');
    expect(page.text()).toContain('新建工程');
  });

  it('新建工程…：打开窗口；建好了整页刷新', async () => {
    const refresh = reload();
    const page = await setup();
    await openList();
    const create = (page.findAll('button') as DOMWrapper<Element>[]).find(
      (item) => item.text() === '＋ 新建工程…',
    )!;
    await create.trigger('click');
    const dialog = page.find('[role="dialog"][aria-label="新建工程"]');
    expect(dialog.exists()).toBe(true);
    expect(page.find('[role="dialog"][aria-label="工程"]').exists()).toBe(false);

    await dialog.find('input[aria-label="照片文件夹"]').setValue('D:\\照片\\2027元旦');
    await flushPromises();
    const submit = (dialog.findAll('button') as DOMWrapper<Element>[]).find(
      (item) => item.text() === '创建并打开',
    )!;
    await submit.trigger('click');
    await flushPromises();
    expect(
      calls.find((call) => call.path === '/api/projects' && call.method === 'POST')?.body,
    ).toEqual({ photoRoot: 'D:\\照片\\2027元旦' });
    // 建好了就整页刷新，进到新工程
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('从列表移除：确认之后请服务器移除，列表跟着变', async () => {
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    const page = await setup();
    await openList();
    const remove = (page.findAll('button.remove') as DOMWrapper<Element>[]).find(
      (item) => item.text() === '从列表移除',
    )!;
    await remove.trigger('click');
    await flushPromises();
    expect(calls.find((call) => call.path === '/api/projects/b1/forget')).toBeDefined();
    expect(page.findAll('li.project')).toHaveLength(1);
  });

  it('列表里当前工程的张数和标记数用的是页面上的数，和顶栏对得上', async () => {
    const page = await setup();
    // 假服务器给的列表里是"12 张 · 还没标过"；标一张保留以后应该跟着变
    await tiles()[0]!.trigger('click');
    key('p');
    key('Escape');
    await flushPromises();
    await openList();
    const row = page.find('li.project.current');
    expect(row.text()).toContain('12 张 · 保留 1 · 未标记 11');
    expect(page.find('header.topbar .counts').text().replace(/\s+/g, ' ')).toContain(
      '保留 1 · 删除 0 · 未标记 11',
    );
    // 列表是开着的时候又标了一张删除：不用重新读列表，当场跟着变。
    // 刚关掉大图，焦点在网格的那张照片上：回车要留给它自己用，先把焦点移开
    (document.activeElement as HTMLElement | null)?.blur();
    key('Enter');
    await flushPromises();
    key('ArrowRight');
    await flushPromises();
    key('x');
    await flushPromises();
    expect(page.find('li.project.current').text()).toContain('12 张 · 保留 1 · 未标记 10');
  });
});
