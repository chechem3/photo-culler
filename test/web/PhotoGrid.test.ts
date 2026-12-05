// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import type { Marks, PhotoDto, Session } from '../../src/shared/types';
import PhotoGrid from '../../src/web/components/PhotoGrid.vue';
import { thumbUrl } from '../../src/web/composables/useApi';

const at = (minute: number) => `2026-12-04T16:${String(minute).padStart(2, '0')}:00+08:00`;

const photo = (n: number, takenAt: string): PhotoDto => ({
  id: `id${n}`,
  rel: `DSCF${n}.JPG`,
  name: `DSCF${n}.JPG`,
  size: 1000 + n,
  mtimeMs: 1_700_000_000_000 + n,
  width: 6240,
  height: 4160,
  orientation: 1,
  takenAt,
  timeSource: 'exif',
  exif: {},
});

/** 4 张连着拍的（其中前 3 张相似），隔 40 分钟后又拍了 2 张 */
const photos = [
  photo(1, at(0)),
  photo(2, at(1)),
  photo(3, at(2)),
  photo(4, at(3)),
  photo(5, at(40)),
  photo(6, at(41)),
];
const sessions: Session[] = [
  { start: at(0), end: at(3), count: 4 },
  { start: at(40), end: at(41), count: 2 },
];
const group = ['id1', 'id2', 'id3'];

function setup(
  overrides: Partial<{
    groups: string[][];
    marks: Marks;
    filter: string;
    focusId: string;
    columns: number;
  }> = {},
) {
  return mount(PhotoGrid, {
    props: {
      photos,
      sessions,
      groups: overrides.groups ?? [],
      marks: overrides.marks ?? {},
      filter: (overrides.filter as 'all') ?? 'all',
      thumbWidth: 200,
      focusId: overrides.focusId,
      columns: overrides.columns,
    },
  });
}

const tileIds = (wrapper: ReturnType<typeof setup>) =>
  wrapper.findAll('img').map((img) => img.attributes('src')!.split('/thumb/')[1]!.split('?')[0]!);

describe('PhotoGrid', () => {
  it('按会话分段，标题是日期、时间段和张数', () => {
    const wrapper = setup();
    expect(wrapper.findAll('.session-title').map((title) => title.text())).toEqual([
      '12月4日 16:00–16:03 · 4 张',
      '12月4日 16:40–16:41 · 2 张',
    ]);
  });

  it('没有组的时候每张照片一个格子；图片懒加载，地址带版本号', () => {
    const wrapper = setup();
    expect(tileIds(wrapper)).toEqual(['id1', 'id2', 'id3', 'id4', 'id5', 'id6']);
    const first = wrapper.find('img');
    expect(first.attributes('src')).toBe(thumbUrl(photos[0]!));
    expect(first.attributes('loading')).toBe('lazy');
    // 按原比例占位，不裁切
    expect(first.attributes('style')).toContain('aspect-ratio: 1.5');
  });

  it('竖着拍的照片按竖的比例占位', async () => {
    const wrapper = setup();
    await wrapper.setProps({ photos: [{ ...photos[0]!, orientation: 8 }], sessions: [] });
    expect(wrapper.find('img').attributes('style')).toContain('aspect-ratio: 0.6666');
  });

  it('一组相似照片只显示封面，带 ×N；组里有标"保留"的就用它当封面', () => {
    const wrapper = setup({
      groups: [group],
      marks: { id2: { mark: 'keep', by: '电脑', at: '' } },
    });
    expect(tileIds(wrapper)).toEqual(['id2', 'id4', 'id5', 'id6']);
    const cover = wrapper.find('.tile');
    expect(cover.find('.group-size').text()).toBe('×3');
    expect(cover.find('.mark').classes()).toContain('keep');
    expect(cover.find('.mark').text()).toBe('✓');
  });

  it('组里没有标"保留"的，用第一张当封面', () => {
    const wrapper = setup({ groups: [group] });
    expect(tileIds(wrapper)[0]).toBe('id1');
    expect(wrapper.find('.tile').find('.mark').exists()).toBe(false);
  });

  it('点封面进入这一组；点单张就是单张', async () => {
    const wrapper = setup({ groups: [group] });
    const tiles = wrapper.findAll('.tile');
    await tiles[0]!.trigger('click');
    await tiles[1]!.trigger('click');
    expect(wrapper.emitted('open')).toEqual([
      [photos[0], [photos[0], photos[1], photos[2]]],
      [photos[3], undefined],
    ]);
  });

  it('封面角上的箭头能在网格里展开、收起成员', async () => {
    const wrapper = setup({
      groups: [group],
      marks: { id2: { mark: 'keep', by: '电脑', at: '' } },
    });
    expect(wrapper.find('.toggle').attributes('aria-label')).toBe('展开这一组的照片');
    await wrapper.find('.toggle').trigger('click');
    expect(tileIds(wrapper)).toEqual(['id1', 'id2', 'id3', 'id4', 'id5', 'id6']);
    // 每个成员各有自己的角标
    expect(wrapper.findAll('.tile')[1]!.find('.mark').text()).toBe('✓');
    // 点开来的成员仍然知道自己在这一组里
    await wrapper.findAll('.tile')[2]!.trigger('click');
    expect(wrapper.emitted('open')![0]).toEqual([photos[2], [photos[0], photos[1], photos[2]]]);

    await wrapper.find('.toggle').trigger('click');
    expect(tileIds(wrapper)).toEqual(['id2', 'id4', 'id5', 'id6']);
  });

  it('筛选时只看某一种标记，组拆开成单张显示', async () => {
    const marks: Marks = {
      id2: { mark: 'keep', by: '电脑', at: '' },
      id5: { mark: 'reject', by: '电脑', at: '' },
    };
    const wrapper = setup({ groups: [group], marks });
    await wrapper.setProps({ filter: 'keep' });
    expect(tileIds(wrapper)).toEqual(['id2']);
    await wrapper.setProps({ filter: 'unmarked' });
    expect(tileIds(wrapper)).toEqual(['id1', 'id3', 'id4', 'id6']);
    await wrapper.setProps({ filter: 'reject' });
    expect(tileIds(wrapper)).toEqual(['id5']);
  });

  it('筛选出来的单张如果属于某个组，角上标着组里有几张', async () => {
    const wrapper = setup({ groups: [group], filter: 'unmarked' });
    const first = wrapper.find('.tile');
    expect(first.find('.group-size').text()).toBe('×3');
    expect(first.find('.toggle').exists()).toBe(false);
  });

  it('筛选后一段里一张都没有时，这段的标题也不显示', async () => {
    const wrapper = setup({ filter: 'keep' });
    expect(wrapper.findAll('.session-title')).toHaveLength(0);
    expect(wrapper.find('.empty').text()).toMatch(/没有/);
  });

  it('一张照片都没有时说明该怎么做', () => {
    const wrapper = mount(PhotoGrid, {
      props: { photos: [], sessions: [], groups: [], marks: {}, filter: 'all', thumbWidth: 200 },
    });
    expect(wrapper.find('.empty').text()).toMatch(/还没有照片/);
  });

  it('正在大图里看的那张有高亮', () => {
    const wrapper = setup({ focusId: 'id5' });
    expect(
      wrapper.findAll('.tile.focus').map((tile) => tile.find('img').attributes('src')),
    ).toEqual([thumbUrl(photos[4]!)]);
  });

  it('按缩略图宽度排；手机上给几列就是几列', async () => {
    const wrapper = setup();
    expect(wrapper.find('.tiles').attributes('style')).toContain(
      'grid-template-columns: repeat(auto-fill, minmax(200px, 1fr))',
    );
    await wrapper.setProps({ thumbWidth: 280, columns: 3 });
    expect(wrapper.find('.tiles').attributes('style')).toContain(
      'grid-template-columns: repeat(3, 1fr)',
    );
  });

  it('会话信息还没到、或者和照片对不上时，先把照片都列出来', () => {
    const wrapper = setup();
    wrapper.unmount();
    const stale = mount(PhotoGrid, {
      props: {
        photos,
        sessions: [{ start: at(0), end: at(3), count: 4 }],
        groups: [],
        marks: {},
        filter: 'all',
        thumbWidth: 200,
      },
    });
    expect(stale.findAll('.session-title')).toHaveLength(0);
    expect(tileIds(stale)).toEqual(['id1', 'id2', 'id3', 'id4', 'id5', 'id6']);
  });
});
