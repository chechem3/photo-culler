// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Marks, PhotoDto } from '../../src/shared/types';
import Lightbox from '../../src/web/components/Lightbox.vue';
import { originalUrl, previewUrl, thumbUrl } from '../../src/web/composables/useApi';

const at = (minute: number) => `2026-12-04T16:${String(minute).padStart(2, '0')}:00+08:00`;

const photo = (n: number, minute: number): PhotoDto => ({
  id: `id${n}`,
  rel: `DSCF${n}.JPG`,
  name: `DSCF${n}.JPG`,
  size: 13_629_603 + n,
  mtimeMs: 1_700_000_000_000 + n,
  width: 6240,
  height: 4160,
  orientation: 1,
  takenAt: at(minute),
  timeSource: 'exif',
  exif: { exposureTime: 1 / 250, fNumber: 2, iso: 640 },
});

/** 前 3 张是一组；第 4 张不在组里；第 5 张隔了半个多小时 */
const photos = [photo(1, 0), photo(2, 1), photo(3, 2), photo(4, 3), photo(5, 40)];
const GROUP = ['id1', 'id2', 'id3'];

let wrapper: ReturnType<typeof mountLightbox> | undefined;
const calls: string[] = [];

function mountLightbox(overrides: Record<string, unknown> = {}) {
  return mount(Lightbox, {
    attachTo: document.body,
    props: {
      photos,
      index: 1,
      allPhotos: photos,
      groups: [GROUP],
      marks: {},
      threshold: 0.85,
      autoNext: true,
      isHost: true,
      mobile: false,
      ...overrides,
    },
  });
}

function setup(overrides: Record<string, unknown> = {}) {
  wrapper = mountLightbox(overrides);
  return wrapper;
}

async function key(value: string, init: KeyboardEventInit = {}) {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init }),
  );
  await flushPromises();
}

/** 像父组件那样：按完键，照着大图报出来的序号真的翻过去 */
async function keyAndFollow(value: string, init: KeyboardEventInit = {}) {
  const before = (wrapper!.emitted('navigate') ?? []).length;
  await key(value, init);
  const emitted = wrapper!.emitted('navigate') ?? [];
  if (emitted.length > before) {
    await wrapper!.setProps({ index: (emitted.at(-1) as [number])[0] });
  }
}

const element = (selector: string) => wrapper!.find(selector);
const canvas = () => element('.canvas');
const transform = () => canvas().attributes('style') ?? '';
const scale = () => Number(/scale\(([\d.e-]+)\)/.exec(transform())![1]);
const translate = () => /translate\(([^)]+)\)/.exec(transform())![1]!;
const marks = () => (wrapper!.emitted('mark') ?? []) as unknown as [string[], string | null][];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.unstubAllGlobals();
});

describe('Lightbox：显示', () => {
  it('顶上是文件名、拍摄时间、曝光参数、大小和第几张', () => {
    setup();
    expect(element('.info').text()).toContain('DSCF2.JPG');
    expect(element('.info').text()).toContain('16:01');
    expect(element('.info').text()).toContain('f/2 1/250 ISO640');
    expect(element('.info').text()).toContain('13.0 MB');
    expect(element('.index').text()).toBe('2/5');
  });

  it('一开始加载 1600 的预览图', () => {
    setup();
    expect(element('.base').attributes('src')).toBe(previewUrl(photos[1]!, 1600));
    expect(element('.hi').exists()).toBe(false);
  });

  it('这张是谁标的、什么时候标的，能看到；标了什么在文件名旁边有角标', () => {
    const marks: Marks = {
      id2: { mark: 'keep', by: '爸爸的手机', at: '2026-12-05T02:00:00.000Z' },
    };
    setup({ marks });
    expect(element('.note').text()).toContain('爸爸的手机 标为保留');
    expect(element('.info .badge').text()).toBe('✓');
    expect(element('.info .badge').classes()).toContain('keep');
  });

  it('没标记的照片没有角标，也没有说明', () => {
    setup();
    expect(element('.info .badge').exists()).toBe(false);
    expect(element('.note').exists()).toBe(false);
  });
});

describe('Lightbox：缩放和加载哪一级图', () => {
  it('滚轮以鼠标位置为中心放大，往回滚回到适应窗口', async () => {
    setup();
    await element('.stage').trigger('wheel', { deltaY: -100, clientX: 600, clientY: 400 });
    expect(scale()).toBeCloseTo(1.22, 2);
    // 鼠标指着的那一点不动
    expect(translate()).not.toBe('0px, 0px');
    await element('.stage').trigger('wheel', { deltaY: 100, clientX: 600, clientY: 400 });
    expect(canvas().attributes('style')).toContain('translate(0px, 0px) scale(1)');
  });

  it('显示尺寸超过 1600 就换 3200 的预览；电脑上超过 3200 才加载原图', async () => {
    setup();
    // + 两次是 2.25 倍：屏幕上要显示 2304 像素，用 3200 的预览
    await key('+');
    await key('+');
    expect(scale()).toBeCloseTo(2.25, 5);
    expect(element('.hi').attributes('src')).toBe(previewUrl(photos[1]!, 3200));
    // 按 1 是 100%：6240 的原图在 1024 宽的窗口里要放大 6 倍多，加载原图
    await key('1');
    expect(scale()).toBeCloseTo(6240 / 1024, 5);
    expect(element('.hi').attributes('src')).toBe(originalUrl(photos[1]!));
    // 按 0 回到适应窗口，清楚的那一级不用了
    await key('0');
    expect(scale()).toBe(1);
    expect(element('.hi').exists()).toBe(false);
  });

  it('手机上不加载原图，放到 3200 像素为限', async () => {
    setup({ isHost: false });
    await key('1');
    expect(scale()).toBeCloseTo(3200 / 1024, 5);
    expect(element('.hi').attributes('src')).toBe(previewUrl(photos[1]!, 3200));
    // 再按 + 也放不大了
    await key('+');
    expect(scale()).toBeCloseTo(3200 / 1024, 5);
    expect(calls.some((call) => call.includes('/img/original/'))).toBe(false);
  });

  it('电脑上双击直接到 100%，再双击回到适应窗口', async () => {
    setup();
    await element('.stage').trigger('dblclick', { clientX: 600, clientY: 400 });
    expect(scale()).toBeCloseTo(6240 / 1024, 5);
    expect(element('.hi').attributes('src')).toBe(originalUrl(photos[1]!));
    // 鼠标指着的那一点不动
    expect(translate()).not.toBe('0px, 0px');
    await element('.stage').trigger('dblclick');
    expect(scale()).toBe(1);
  });

  it('手机上双击是切到一个放大的档位', async () => {
    setup({ mobile: true });
    await element('.stage').trigger('dblclick');
    expect(scale()).toBe(2.5);
    await element('.stage').trigger('dblclick');
    expect(scale()).toBe(1);
  });

  it('同一组里翻看时保留缩放位置；翻到组外回到适应窗口', async () => {
    const view = setup();
    await key('+');
    expect(scale()).toBeCloseTo(1.5, 5);
    await view.setProps({ index: 2 }); // id3：还在这一组里
    expect(scale()).toBeCloseTo(1.5, 5);
    await view.setProps({ index: 3 }); // id4：组外
    expect(scale()).toBe(1);
  });
});

describe('Lightbox：手机手势', () => {
  it('没放大时横向一划是翻图', async () => {
    setup({ mobile: true });
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 500, clientY: 300 });
    await stage.trigger('pointerup', { pointerId: 1, clientX: 300, clientY: 310 });
    expect(wrapper!.emitted('navigate')).toEqual([[2]]);

    await stage.trigger('pointerdown', { pointerId: 1, clientX: 300, clientY: 300 });
    await stage.trigger('pointerup', { pointerId: 1, clientX: 340, clientY: 300 });
    // 划得太短，不算
    expect(wrapper!.emitted('navigate')).toEqual([[2]]);

    // 往右划是上一张
    await wrapper!.setProps({ index: 2 });
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 300, clientY: 300 });
    await stage.trigger('pointerup', { pointerId: 1, clientX: 450, clientY: 290 });
    expect(wrapper!.emitted('navigate')).toEqual([[2], [1]]);
  });

  it('放大之后单指拖动是平移，不是翻图', async () => {
    setup({ mobile: true });
    await key('+');
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 500, clientY: 300 });
    await stage.trigger('pointermove', { pointerId: 1, clientX: 380, clientY: 260 });
    await stage.trigger('pointerup', { pointerId: 1, clientX: 380, clientY: 260 });
    expect(wrapper!.emitted('navigate')).toBeUndefined();
    expect(translate()).toBe('-120px, -40px');
  });

  // 真机上手指一划，中间会一路产生移动事件。早先的写法是"挪过就不算一划"，测试里按下直接抬起才碰巧通过
  it('手指真的划过去（中间一路有移动事件）也是翻图', async () => {
    setup({ mobile: true });
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 500, clientY: 300 });
    for (const x of [470, 440, 410, 380, 350, 320]) {
      await stage.trigger('pointermove', { pointerId: 1, clientX: x, clientY: 306 });
    }
    await stage.trigger('pointerup', { pointerId: 1, clientX: 300, clientY: 308 });
    expect(wrapper!.emitted('navigate')).toEqual([[2]]);
  });

  it('电脑上用鼠标拖动不翻图', async () => {
    setup();
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 500, clientY: 300 });
    await stage.trigger('pointermove', { pointerId: 1, clientX: 400, clientY: 300 });
    await stage.trigger('pointerup', { pointerId: 1, clientX: 300, clientY: 300 });
    expect(wrapper!.emitted('navigate')).toBeUndefined();
  });

  it('以竖向为主的一划不翻图', async () => {
    setup({ mobile: true });
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 400, clientY: 200 });
    await stage.trigger('pointermove', { pointerId: 1, clientX: 340, clientY: 330 });
    await stage.trigger('pointerup', { pointerId: 1, clientX: 330, clientY: 330 });
    expect(wrapper!.emitted('navigate')).toBeUndefined();
  });

  it('按住停了很久才挪一小段的不算；停了很久但挪得够远也算', async () => {
    vi.useFakeTimers();
    try {
      setup({ mobile: true });
      const stage = element('.stage');
      Object.defineProperty(stage.element, 'clientWidth', { value: 600, configurable: true });
      const start = Date.now();
      await stage.trigger('pointerdown', { pointerId: 1, clientX: 500, clientY: 300 });
      vi.setSystemTime(start + 2000);
      await stage.trigger('pointerup', { pointerId: 1, clientX: 430, clientY: 300 });
      expect(wrapper!.emitted('navigate')).toBeUndefined();

      await stage.trigger('pointerdown', { pointerId: 1, clientX: 500, clientY: 300 });
      vi.setSystemTime(start + 5000);
      await stage.trigger('pointerup', { pointerId: 1, clientX: 120, clientY: 300 });
      expect(wrapper!.emitted('navigate')).toEqual([[2]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('系统打断了手势（比如长按弹出了菜单）：这次不算一划', async () => {
    setup({ mobile: true });
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 500, clientY: 300 });
    await stage.trigger('pointermove', { pointerId: 1, clientX: 400, clientY: 300 });
    await stage.trigger('pointercancel', { pointerId: 1, clientX: 300, clientY: 300 });
    expect(wrapper!.emitted('navigate')).toBeUndefined();
  });

  it('捏合之后差不多回到适应窗口的，就当作回到了：这时单指一划又是翻图', async () => {
    setup({ mobile: true });
    await key('+');
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 400, clientY: 300 });
    await stage.trigger('pointerdown', { pointerId: 2, clientX: 500, clientY: 300 });
    // 两指并拢：1.5 倍捏到 1.02 倍
    await stage.trigger('pointermove', { pointerId: 1, clientX: 400, clientY: 300 });
    await stage.trigger('pointermove', { pointerId: 2, clientX: 468, clientY: 300 });
    expect(scale()).toBeCloseTo(1.02, 5);
    await stage.trigger('pointerup', { pointerId: 1, clientX: 400, clientY: 300 });
    await stage.trigger('pointerup', { pointerId: 2, clientX: 468, clientY: 300 });
    expect(scale()).toBe(1);

    await stage.trigger('pointerdown', { pointerId: 3, clientX: 500, clientY: 300 });
    await stage.trigger('pointermove', { pointerId: 3, clientX: 400, clientY: 300 });
    await stage.trigger('pointerup', { pointerId: 3, clientX: 380, clientY: 300 });
    expect(wrapper!.emitted('navigate')).toEqual([[2]]);
  });

  it('捏合之后还明显放大着的，抬起手指不会自己缩回去', async () => {
    setup({ mobile: true });
    await key('+');
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 400, clientY: 300 });
    await stage.trigger('pointerdown', { pointerId: 2, clientX: 500, clientY: 300 });
    await stage.trigger('pointermove', { pointerId: 2, clientX: 520, clientY: 300 });
    await stage.trigger('pointerup', { pointerId: 1, clientX: 400, clientY: 300 });
    await stage.trigger('pointerup', { pointerId: 2, clientX: 520, clientY: 300 });
    expect(scale()).toBeCloseTo(1.8, 5);
  });

  it('双指捏合：两指间的距离变成几倍，图片就放大几倍', async () => {
    setup({ mobile: true });
    const stage = element('.stage');
    await stage.trigger('pointerdown', { pointerId: 1, clientX: 400, clientY: 300 });
    await stage.trigger('pointerdown', { pointerId: 2, clientX: 500, clientY: 300 });
    await stage.trigger('pointermove', { pointerId: 1, clientX: 350, clientY: 300 });
    await stage.trigger('pointermove', { pointerId: 2, clientX: 550, clientY: 300 });
    expect(scale()).toBeCloseTo(2, 5);
  });
});

describe('Lightbox：键盘', () => {
  it('左右方向键翻图，到头了就停', async () => {
    setup();
    await keyAndFollow('ArrowRight');
    await keyAndFollow('ArrowLeft');
    await keyAndFollow('ArrowLeft');
    // 已经是第一张，再往左不动
    await keyAndFollow('ArrowLeft');
    expect(wrapper!.emitted('navigate')).toEqual([[2], [1], [0]]);
  });

  it('焦点在按钮上时，方向键不翻图', async () => {
    setup();
    (element('.toolbar button').element as HTMLElement).focus();
    await key('ArrowRight');
    expect(wrapper!.emitted('navigate')).toBeUndefined();
    (document.activeElement as HTMLElement).blur();
    await key('ArrowRight');
    expect(wrapper!.emitted('navigate')).toEqual([[2]]);
  });

  it('在输入框里打字不会触发快捷键', async () => {
    setup();
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    await key('p');
    expect(wrapper!.emitted('mark')).toBeUndefined();
    input.remove();
  });

  it('P 保留、X 删除、U 取消；标完自动跳到下一张', async () => {
    setup();
    await keyAndFollow('p');
    await keyAndFollow('x');
    await keyAndFollow('u');
    expect(marks()).toEqual([
      [['id2'], 'keep'],
      [['id3'], 'reject'],
      [['id4'], null],
    ]);
    expect(wrapper!.emitted('navigate')).toEqual([[2], [3], [4]]);
  });

  it('关掉"自动跳下一张"就停在原地', async () => {
    setup({ autoNext: false });
    await key('p');
    expect(marks()).toEqual([[['id2'], 'keep']]);
    expect(wrapper!.emitted('navigate')).toBeUndefined();
  });

  it('Shift+P 只留这张：组里其余的标删除', async () => {
    setup();
    await key('P', { shiftKey: true });
    expect(marks()).toEqual([
      [['id2'], 'keep'],
      [['id1', 'id3'], 'reject'],
    ]);
    expect(wrapper!.emitted('navigate')).toBeUndefined();
  });

  it('Shift+X 整组标删除', async () => {
    setup();
    await key('X', { shiftKey: true });
    expect(marks()).toEqual([[['id1', 'id2', 'id3'], 'reject']]);
  });

  it('不在组里的时候 Shift+P、Shift+X 只管当前这一张', async () => {
    setup({ index: 3 });
    await key('X', { shiftKey: true });
    expect(marks()).toEqual([[['id4'], 'reject']]);
  });

  it('Esc 关闭，? 打开帮助，G 让网格展开或收起当前组', async () => {
    setup();
    await key('Escape');
    await key('?', { shiftKey: true });
    await key('g');
    expect(wrapper!.emitted('close')).toEqual([[]]);
    expect(wrapper!.emitted('help')).toEqual([[]]);
    expect(wrapper!.emitted('toggle-group')).toEqual([['id1,id2,id3']]);
  });

  it('O 用系统看图软件打开，Shift+O 在资源管理器里定位', async () => {
    setup();
    await key('o');
    await key('O', { shiftKey: true });
    expect(calls.filter((call) => call.startsWith('POST'))).toEqual([
      'POST /api/open/id2',
      'POST /api/reveal/id2',
    ]);
  });

  it('手机上没有系统入口，按了也不管用', async () => {
    setup({ isHost: false });
    expect(element('.toolbar').text()).not.toContain('系统看图软件打开');
    expect(element('.toolbar').text()).not.toContain('定位文件');
    await key('o');
    await key('O', { shiftKey: true });
    expect(calls.filter((call) => call.startsWith('POST'))).toEqual([]);
  });
});

describe('Lightbox：胶片条', () => {
  it('同一组的照片横着排开，当前这张高亮，点一张就翻过去', async () => {
    setup();
    const chips = element('.strip').findAll('.chip');
    expect(chips.map((chip) => chip.find('img').attributes('src'))).toEqual([
      thumbUrl(photos[0]!),
      thumbUrl(photos[1]!),
      thumbUrl(photos[2]!),
    ]);
    expect(chips[1]!.classes()).toContain('current');
    await chips[0]!.trigger('click');
    expect(wrapper!.emitted('navigate')).toEqual([[0]]);
  });

  it('不在组里时没有组内胶片条', () => {
    setup({ index: 3 });
    expect(element('.strip').exists()).toBe(false);
  });

  it('相似照片条：点一张就跳过去', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(`GET ${url}`);
        const body = url.includes('/similar') ? JSON.stringify([{ id: 'id5', score: 0.9 }]) : '[]';
        return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    setup();
    await flushPromises();
    expect(calls).toEqual(['GET /api/photos/id2/similar?threshold=0.85&limit=8']);
    const similar = element('.strips').findAll('.strip')[1]!;
    expect(similar.text()).toContain('相似照片（其它时段）');
    await similar.find('.chip').trigger('click');
    expect(wrapper!.emitted('jump')).toEqual([[photos[4]]]);
  });
});

describe('Lightbox：按钮', () => {
  it('电脑上右上角是按钮条；点完按钮焦点不会留在按钮上', async () => {
    setup();
    const buttons = element('.toolbar').findAll('button');
    expect(buttons.map((button) => button.text())).toEqual([
      '保留 P',
      '删除 X',
      '取消标记 U',
      '适应窗口 0',
      '100% 1',
      '系统看图软件打开 O',
      '定位文件 Shift+O',
      '关闭 Esc',
    ]);
    await buttons[0]!.trigger('click');
    expect(marks()).toEqual([[['id2'], 'keep']]);
    expect(document.activeElement).not.toBe(buttons[0]!.element);
  });

  it('手机上底部固定一排按钮：关闭、保留、删除、取消标记', async () => {
    setup({ mobile: true });
    expect(element('.toolbar').exists()).toBe(false);
    const bar = element('.mobile-bar');
    expect(bar.findAll('button').map((button) => button.text())).toEqual([
      '关闭',
      '保留',
      '删除',
      '取消标记',
    ]);
    await bar.findAll('button')[1]!.trigger('click');
    expect(marks()).toEqual([[['id2'], 'keep']]);
    await bar.findAll('button')[0]!.trigger('click');
    expect(wrapper!.emitted('close')).toEqual([[]]);
  });

  // 长按保存下来的是屏幕上显示的那张图，也就是预览图。要原图，就在新标签页里打开原图的文件
  it('手机上底部还有"原图"：在新标签页里打开这张照片的原图文件', () => {
    setup({ mobile: true });
    const link = element('.mobile-bar a');
    expect(link.text()).toBe('原图');
    expect(link.attributes('href')).toBe(originalUrl(photos[1]!));
    expect(link.attributes('target')).toBe('_blank');
    expect(link.attributes('rel')).toBe('noopener');
    // 大图本身照旧只加载预览图
    expect(wrapper!.findAll('img[src*="/img/original/"]')).toHaveLength(0);
  });

  it('放大之后手机上也不把原图加载进大图，"原图"链接一直指着原图文件', async () => {
    setup({ mobile: true, isHost: false });
    await key('1');
    expect(element('.hi').attributes('src')).toBe(previewUrl(photos[1]!, 3200));
    expect(element('.mobile-bar a').attributes('href')).toBe(originalUrl(photos[1]!));
  });

  it('电脑上没有"原图"按钮：已经有 100% 和系统看图软件', () => {
    setup();
    expect(wrapper!.findAll('a').map((link) => link.text())).not.toContain('原图');
  });
});
