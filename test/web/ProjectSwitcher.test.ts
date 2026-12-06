// @vitest-environment happy-dom
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectList, ProjectSummary } from '../../src/shared/types';
import ProjectSwitcher from '../../src/web/components/ProjectSwitcher.vue';

const summary = (over: Partial<ProjectSummary>): ProjectSummary => ({
  id: 'p1',
  name: '辰山植物园',
  photoRoot: 'D:\\照片\\辰山植物园',
  outputDir: 'D:\\照片\\20261205-2035 辰山植物园 筛选结果',
  createdAt: '',
  lastOpenedAt: '',
  missing: false,
  total: null,
  keep: 0,
  reject: 0,
  ...over,
});

const list: ProjectList = {
  active: 'a',
  projects: [
    summary({ id: 'a', name: '辰山植物园', total: 624, keep: 12, reject: 30 }),
    summary({ id: 'b', name: '2027 元旦', photoRoot: 'D:\\照片\\2027 元旦', total: 318 }),
    summary({
      id: 'c',
      name: '2026 国庆',
      photoRoot: 'E:\\照片\\国庆',
      missing: true,
    }),
    summary({ id: 'd', name: '没打开过', photoRoot: 'D:\\照片\\没打开过' }),
  ],
};

let wrapper: VueWrapper | undefined;

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.restoreAllMocks();
});

type Props = { list: ProjectList; open?: boolean; canManage?: boolean };
const setup = (props: Partial<Props> = {}) =>
  mount(ProjectSwitcher, { props: { list, ...props } as Props, attachTo: document.body });

const button = (text: string): DOMWrapper<Element> =>
  (wrapper!.findAll('button') as DOMWrapper<Element>[]).find((item) => item.text().includes(text))!;
const rows = () => wrapper!.findAll('li.project');

describe('ProjectSwitcher', () => {
  it('按钮上是当前工程的名字；点开是工程列表，每一行有名字、张数和标记数', async () => {
    wrapper = setup();
    expect(wrapper.find('button.trigger').text()).toContain('辰山植物园');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);

    await wrapper.find('button.trigger').trigger('click');
    const panel = wrapper.find('[role="dialog"]');
    expect(panel.attributes('aria-label')).toBe('工程');
    expect(panel.text()).toContain('工程');
    expect(rows()).toHaveLength(4);
    // 光标放上去能看到文件夹在哪
    expect(rows()[0]!.attributes('title')).toBe('D:\\照片\\辰山植物园');
    expect(rows()[0]!.text()).toContain('624 张 · 保留 12 · 未标记 582');
    expect(rows()[0]!.find('.dot').text()).toBe('●');
    expect(rows()[1]!.text()).toContain('318 张 · 还没标过');
    // 不是当前工程的行也留着 ● 的位置（空着），名字才不会被挤进去
    expect(rows()[1]!.find('.dot').text()).toBe('');
    expect(rows()[1]!.find('.name').text()).toBe('2027 元旦');
    expect(rows()[2]!.text()).toContain('找不到文件夹：E:\\照片\\国庆');
    expect(rows()[2]!.classes()).toContain('missing');
    // 从没打开过、还没有索引的工程
    expect(rows()[3]!.text()).toContain('还没打开过');
  });

  it('没有打开的工程时，按钮上写"工程"，可以一开始就把列表展开', () => {
    wrapper = setup({ list: { active: null, projects: list.projects }, open: true });
    expect(wrapper.find('button.trigger').text()).toContain('工程');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    expect(wrapper.findAll('.dot').map((dot) => dot.text())).toEqual(['', '', '', '']);
  });

  it('点另一行：发出切换；点当前这一行不切换', async () => {
    wrapper = setup({ open: true });
    const picks = wrapper.findAll('button.pick');
    await picks[1]!.trigger('click');
    expect(wrapper.emitted('switch')).toEqual([['b']]);
    // 当前工程这一行点不动
    expect(picks[0]!.attributes('disabled')).toBeDefined();
    await picks[0]!.trigger('click');
    expect(wrapper.emitted('switch')).toEqual([['b']]);
  });

  it('找不到文件夹的工程：点了不切换，面板里给一句说明', async () => {
    wrapper = setup({ open: true });
    await wrapper.findAll('button.pick')[2]!.trigger('click');
    expect(wrapper.emitted('switch')).toBeUndefined();
    expect(wrapper.find('[role="dialog"]').text()).toContain('找不到文件夹，切不过去');
  });

  it('从列表移除：先问一句，确认了才发出移除', async () => {
    wrapper = setup({ open: true });
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    await button('从列表移除').trigger('click');
    expect(confirm).toHaveBeenCalledWith('只是不再显示，照片和标记都不会删。移除吗？');
    expect(wrapper.emitted('forget')).toEqual([['b']]);
  });

  it('问的那一下点了取消：什么都不做', async () => {
    wrapper = setup({ open: true });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => false),
    );
    await button('从列表移除').trigger('click');
    expect(wrapper.emitted('forget')).toBeUndefined();
  });

  it('只有不是当前工程的那些行才有"从列表移除"', () => {
    wrapper = setup({ open: true });
    expect(rows()[0]!.text()).not.toContain('从列表移除');
    expect(rows()[1]!.text()).toContain('从列表移除');
    expect(wrapper.findAll('button.remove')).toHaveLength(3);
  });

  it('不让管理的时候（手机）没有"从列表移除"，也没有"新建工程…"', () => {
    wrapper = setup({ open: true, canManage: false });
    expect(wrapper.findAll('button.remove')).toHaveLength(0);
    expect(wrapper.text()).not.toContain('新建工程');
  });

  it('新建工程…：收起列表，发出新建', async () => {
    wrapper = setup({ open: true });
    await button('新建工程…').trigger('click');
    expect(wrapper.emitted('create')).toHaveLength(1);
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });

  it('点外面或者按 Esc 收起列表', async () => {
    wrapper = setup();
    await wrapper.find('button.trigger').trigger('click');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    // 点自己里面的不算
    await wrapper.find('[role="dialog"]').trigger('click');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);

    document.body.click();
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);

    await wrapper.find('button.trigger').trigger('click');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });
});
