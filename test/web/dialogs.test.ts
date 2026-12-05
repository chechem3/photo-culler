// @vitest-environment happy-dom
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplyResult, PhotoDto } from '../../src/shared/types';
import ApplyDialog from '../../src/web/components/ApplyDialog.vue';
import HelpDialog from '../../src/web/components/HelpDialog.vue';

const at = '2026-12-04T16:00:00+08:00';
const photos: PhotoDto[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((name, i) => ({
  id: `id${name}`,
  rel: `${name}.jpg`,
  name: `${name}.jpg`,
  size: 1000 + i,
  mtimeMs: 1_700_000_000_000 + i,
  width: 320,
  height: 200,
  orientation: 1,
  takenAt: at,
  timeSource: 'exif',
  exif: {},
}));

const calls: unknown[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };

/** 按请求里的选项生成一份结果：3 张保留、2 张删除（只在要移动时才有）、1 张跳过 */
const outcome = (request: {
  dryRun: boolean;
  keepMode: 'copy' | 'move';
  moveRejects: boolean;
}): ApplyResult => {
  const keeps = ['a', 'b', 'c'].map((name) => ({
    id: `id${name}`,
    action: request.keepMode,
    from: `D:/照片/${name}.jpg`,
    to: `D:/筛选结果/保留/${name}.jpg`,
    skipped: false,
  }));
  const rejects = request.moveRejects
    ? ['d', 'e'].map((name) => ({
        id: `id${name}`,
        action: 'move' as const,
        from: `D:/照片/${name}.jpg`,
        to: `D:/筛选结果/待删除/${name}.jpg`,
        skipped: false,
      }))
    : [];
  const done = !request.dryRun;
  return {
    dryRun: request.dryRun,
    plan: [
      ...keeps,
      ...rejects,
      {
        id: 'idf',
        action: request.keepMode,
        from: 'D:/照片/f.jpg',
        to: 'D:/筛选结果/保留/f.jpg',
        skipped: true,
      },
    ],
    copied: done ? keeps.length : 0,
    moved: done ? Math.max(0, rejects.length - 1) : 0,
    skipped: 1,
    errors:
      done && request.moveRejects
        ? [{ id: 'ide', action: 'move', error: '文件被别的程序占着' }]
        : [],
  };
};

beforeEach(() => {
  calls.length = 0;
  reply = { status: 200, body: {} };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const request = JSON.parse(init?.body as string) as Parameters<typeof outcome>[0];
      calls.push({ method: init?.method, url, request });
      const body = reply.status === 200 ? outcome(request) : reply.body;
      return new Response(JSON.stringify(body), {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const setup = () => mount(ApplyDialog, { props: { photos } });
/** 按文字找按钮。不挑是哪个组件的包装。 */
const button = <T extends VueWrapper>(wrapper: T, text: string): DOMWrapper<Element> =>
  (wrapper.findAll('button') as DOMWrapper<Element>[]).find((item) => item.text() === text)!;

describe('ApplyDialog', () => {
  it('一开始不能执行：必须先预览', () => {
    const wrapper = setup();
    expect(button(wrapper, '执行').attributes('disabled')).toBeDefined();
    expect(calls).toEqual([]);
    expect(wrapper.text()).toContain('工具不会物理删除任何照片');
  });

  it('预览列出将要做的事，不写文件', async () => {
    const wrapper = setup();
    await button(wrapper, '预览（不写入）').trigger('click');
    await flushPromises();
    expect(calls).toEqual([
      {
        method: 'POST',
        url: '/api/apply',
        request: { keepMode: 'copy', moveRejects: true, dryRun: true },
      },
    ]);
    const text = wrapper.text();
    expect(text).toContain('预览（还没有写任何文件）');
    expect(text).toContain('将复制 3 张到「保留」');
    expect(text).toContain('将移动 2 张到「待删除」');
    expect(text).toContain('跳过 1 张');
    expect(wrapper.emitted('applied')).toBeUndefined();
    expect(button(wrapper, '执行').attributes('disabled')).toBeUndefined();
  });

  it('预览的清单里能看到是哪些文件', async () => {
    const wrapper = setup();
    await button(wrapper, '预览（不写入）').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('a.jpg → 保留/');
    expect(wrapper.text()).toContain('e.jpg → 待删除/e.jpg');
  });

  it('选了"移动"之后，保留的和删除的分开数、各说各的去处', async () => {
    const wrapper = setup();
    await wrapper.find('input[value="move"]').setValue(true);
    await button(wrapper, '预览（不写入）').trigger('click');
    await flushPromises();
    const text = wrapper.text();
    expect(text).toContain('将移动 3 张到「保留」');
    expect(text).toContain('将移动 2 张到「待删除」');
    expect(text).toContain('a.jpg → 保留/a.jpg');
    expect(text).not.toContain('将复制');
  });

  it('执行：明确写 dryRun: false，报告结果并通知页面', async () => {
    const wrapper = setup();
    await button(wrapper, '预览（不写入）').trigger('click');
    await flushPromises();
    await button(wrapper, '执行').trigger('click');
    await flushPromises();
    expect((calls[1] as { request: unknown }).request).toEqual({
      keepMode: 'copy',
      moveRejects: true,
      dryRun: false,
    });
    const text = wrapper.text();
    expect(text).toContain('已经整理好了');
    expect(text).toContain('已复制 3 张到「保留」');
    expect(text).toContain('已移动 1 张到「待删除」');
    // 没处理成的说清楚是哪一张、为什么；它不算在"移动了的"里
    expect(text).toContain('e.jpg：文件被别的程序占着');
    expect(text).toContain('移动了的 1 张');
    expect(text).not.toContain('移动了的 2 张');
    expect(wrapper.emitted('applied')).toHaveLength(1);
    // 做完之后不能再执行一次，选项也锁住了
    expect(button(wrapper, '执行').attributes('disabled')).toBeDefined();
    // 选项锁住了（整个表单域一起禁用）
    expect(wrapper.find('fieldset').attributes('disabled')).toBeDefined();
  });

  it('预览之后改了选项，要重新预览才能执行', async () => {
    const wrapper = setup();
    await button(wrapper, '预览（不写入）').trigger('click');
    await flushPromises();
    expect(button(wrapper, '执行').attributes('disabled')).toBeUndefined();

    await wrapper.find('input[value="move"]').setValue(true);
    expect(button(wrapper, '执行').attributes('disabled')).toBeDefined();
    expect(wrapper.text()).not.toContain('将复制');

    await wrapper.find('input[type="checkbox"]').setValue(false);
    await button(wrapper, '预览（不写入）').trigger('click');
    await flushPromises();
    expect((calls.at(-1) as { request: unknown }).request).toEqual({
      keepMode: 'move',
      moveRejects: false,
      dryRun: true,
    });
    const text = wrapper.text();
    expect(text).toContain('将移动 3 张到「保留」');
    // 没勾"移动删除的"，就不该说有照片要去「待删除」
    expect(text).not.toContain('张到「待删除」');
    expect(text).toContain('要移动的 3 张');
  });

  it('接口报错时在窗口里说出来', async () => {
    reply = { status: 500, body: { error: '服务器内部错误' } };
    const wrapper = setup();
    await button(wrapper, '预览（不写入）').trigger('click');
    await flushPromises();
    expect(wrapper.find('.error').text()).toBe('服务器内部错误');
    expect(button(wrapper, '执行').attributes('disabled')).toBeDefined();
  });

  it('点"关闭"或者窗口外面就关上', async () => {
    const wrapper = setup();
    await button(wrapper, '关闭').trigger('click');
    await wrapper.find('.overlay').trigger('click');
    expect(wrapper.emitted('close')).toEqual([[], []]);
  });
});

describe('HelpDialog', () => {
  it('列出全部快捷键', () => {
    const wrapper = mount(HelpDialog);
    const text = wrapper.text();
    for (const keys of ['← →', 'Enter / Esc', 'Shift+P', 'Shift+X', 'O / Shift+O', '?']) {
      expect(text).toContain(keys);
    }
    expect(text).toContain('方向键不翻图');
  });

  it('点"知道了"、窗口外面或者按 Esc 都能关上', async () => {
    const wrapper = mount(HelpDialog);
    await button(wrapper, '知道了').trigger('click');
    await wrapper.find('.overlay').trigger('click');
    await wrapper.find('.overlay').trigger('keydown', { key: 'Escape' });
    expect(wrapper.emitted('close')).toEqual([[], [], []]);
  });
});
