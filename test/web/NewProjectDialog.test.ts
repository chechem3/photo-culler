// @vitest-environment happy-dom
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectList, ProjectSummary } from '../../src/shared/types';
import NewProjectDialog from '../../src/web/components/NewProjectDialog.vue';

const at = '2026-12-05T12:00:00.000Z';
const existing: ProjectSummary = {
  id: 'a1',
  name: '辰山植物园',
  photoRoot: 'D:\\照片\\辰山植物园',
  outputDir: 'D:\\筛选结果',
  createdAt: at,
  lastOpenedAt: at,
  missing: false,
  total: 1,
  keep: 0,
  reject: 0,
};
const list: ProjectList = { active: 'a1', projects: [existing] };

interface Call {
  method: string;
  url: string;
  body: unknown;
}
const calls: Call[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };
let wrapper: VueWrapper | undefined;

beforeEach(() => {
  calls.length = 0;
  reply = { status: 200, body: {} };
  // 浏览器报上来的是 Windows：才有"选择文件夹…"这个按钮
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? 'GET',
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.unstubAllGlobals();
});

const setup = () => {
  wrapper = mount(NewProjectDialog, { props: { list }, attachTo: document.body });
  return wrapper;
};
/** 按文字找按钮 */
const button = (text: string): DOMWrapper<Element> =>
  (wrapper!.findAll('button') as DOMWrapper<Element>[]).find((item) => item.text() === text)!;
const folderInput = () => wrapper!.find('input[aria-label="照片文件夹"]');
const outputInput = () => wrapper!.find('input[aria-label="筛选结果文件夹"]');
const fill = async (value: string) => {
  await folderInput().setValue(value);
  await flushPromises();
};
const create = async () => {
  await button('创建并打开').trigger('click');
  await flushPromises();
};

describe('NewProjectDialog', () => {
  it('名字跟着文件夹走；筛选结果的位置按规则先显示出来，放在照片文件夹旁边', async () => {
    setup();
    expect(wrapper!.text()).toContain('跟着文件夹走，不用填');
    await fill('D:\\照片\\2027元旦');
    expect(wrapper!.text()).toContain('2027元旦');
    expect(wrapper!.text()).toMatch(/D:\\照片\\\d{8}-\d{4} 2027元旦 筛选结果/);
    // 只是显示，还没跟服务器打交道
    expect(calls).toEqual([]);
  });

  it('创建并打开：把照片文件夹交给服务器；没改筛选结果的位置就不传它；建好了告诉页面', async () => {
    setup();
    await fill('D:\\照片\\2027元旦');
    await create();
    expect(calls).toEqual([
      { method: 'POST', url: '/api/projects', body: { photoRoot: 'D:\\照片\\2027元旦' } },
    ]);
    expect(wrapper!.emitted('created')).toHaveLength(1);
  });

  it('点了"改…"可以换筛选结果的位置，创建时一起交给服务器', async () => {
    setup();
    await fill('D:\\照片\\2027元旦');
    await button('改…').trigger('click');
    expect(outputInput().exists()).toBe(true);
    await outputInput().setValue('E:\\筛选结果\\2027元旦');
    await create();
    expect(calls).toEqual([
      {
        method: 'POST',
        url: '/api/projects',
        body: { photoRoot: 'D:\\照片\\2027元旦', outputDir: 'E:\\筛选结果\\2027元旦' },
      },
    ]);
  });

  it('服务器不让建：原因说在窗口里，不关窗口', async () => {
    setup();
    await fill('D:\\不存在');
    reply = { status: 400, body: { error: '文件夹不存在或不是文件夹：D:\\不存在' } };
    await create();
    expect(wrapper!.find('[role="alert"]').text()).toBe('文件夹不存在或不是文件夹：D:\\不存在');
    expect(wrapper!.emitted('created')).toBeUndefined();
    // 改了路径，上次的那句话就不成立了：当场收掉
    await fill('D:\\照片\\2027元旦');
    expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
  });

  it('这个文件夹已经是工程了：一填进去就当场说出来，不用等到点创建', async () => {
    setup();
    await fill('d:/照片/辰山植物园/');
    expect(wrapper!.text()).toContain('这个文件夹已经是工程了：辰山植物园');
    expect(button('创建并打开').attributes('disabled')).toBeDefined();
    await create();
    expect(calls).toEqual([]);
  });

  it('没填照片文件夹就不能创建', async () => {
    setup();
    expect(button('创建并打开').attributes('disabled')).toBeDefined();
    expect(calls).toEqual([]);
  });

  it('选择文件夹…：选中的路径填进输入框；取消了输入框不变', async () => {
    setup();
    await fill('D:\\原来的');
    reply = { status: 200, body: { path: 'D:\\照片\\国庆' } };
    await button('选择文件夹…').trigger('click');
    await flushPromises();
    expect(calls).toEqual([{ method: 'POST', url: '/api/pick-folder', body: undefined }]);
    expect((folderInput().element as HTMLInputElement).value).toBe('D:\\照片\\国庆');

    reply = { status: 200, body: { path: null } };
    await button('选择文件夹…').trigger('click');
    await flushPromises();
    expect((folderInput().element as HTMLInputElement).value).toBe('D:\\照片\\国庆');
  });

  it('服务器说这个系统上调不出窗口：按钮收起来，请使用者直接填路径', async () => {
    setup();
    expect(button('选择文件夹…')).toBeDefined();
    reply = { status: 200, body: { path: null, unsupported: true } };
    await button('选择文件夹…').trigger('click');
    await flushPromises();
    expect(wrapper!.text()).not.toContain('选择文件夹');
    expect(wrapper!.text()).toContain('直接把路径填进去');
  });

  it('浏览器报上来的不是 Windows：一开始就没有"选择文件夹…"', () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
    setup();
    expect(wrapper!.text()).not.toContain('选择文件夹');
    expect(wrapper!.text()).toContain('直接把路径填进去');
  });

  it('取消、按 Esc、点遮罩：关掉窗口', async () => {
    setup();
    await button('取消').trigger('click');
    expect(wrapper!.emitted('close')).toHaveLength(1);

    wrapper!.unmount();
    setup();
    await wrapper!.find('.overlay').trigger('click');
    expect(wrapper!.emitted('close')).toHaveLength(1);

    wrapper!.unmount();
    setup();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    expect(wrapper!.emitted('close')).toHaveLength(1);
  });
});
