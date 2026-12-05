import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Api } from '../../src/web/composables/useApi';
import { useMarks } from '../../src/web/composables/useMarks';
import type { Marks } from '../../src/shared/types';

const saved: Marks = { a: { mark: 'keep', by: '我的电脑', at: '2026-12-05T01:00:00.000Z' } };

function setup(options: { fail?: boolean; server?: Marks } = {}) {
  const api = {
    marks: vi.fn(async () => saved),
    setMarks: vi.fn(async (): Promise<Marks> => {
      if (options.fail) {
        throw new Error('网络断了');
      }
      return options.server ?? saved;
    }),
  } as unknown as Api;
  return { ...useMarks(api, () => '我的电脑'), api };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useMarks', () => {
  it('load 把全部标记拿回来', async () => {
    const { marks, load } = setup();
    expect(marks.value).toEqual({});
    await load();
    expect(marks.value).toEqual(saved);
    expect(marks.value.a?.mark).toBe('keep');
  });

  it('标记先改界面，再存到服务器；成功后以服务器存的为准', async () => {
    const server: Marks = {
      b: { mark: 'reject', by: '妈妈的手机', at: '2026-12-05T02:00:00.000Z' },
    };
    const { marks, set, markOf, api } = setup({ server });
    await set(['b'], 'reject');
    expect(api.setMarks).toHaveBeenCalledExactlyOnceWith(['b'], 'reject', '我的电脑');
    // 最后显示的是服务器存下来的（时间以服务器为准）
    expect(marks.value).toEqual(server);
    expect(markOf('b')).toBe('reject');
    expect(markOf('nope')).toBeUndefined();
  });

  it('发出去之前界面上就已经标好了（乐观更新）', async () => {
    let finish!: (value: Marks) => void;
    const pending = new Promise<Marks>((resolve) => {
      finish = resolve;
    });
    const api = {
      marks: vi.fn(async () => ({})),
      setMarks: vi.fn(() => pending),
    } as unknown as Api;
    const { marks, set } = useMarks(api, () => '我的电脑');
    const sending = set(['x', 'y'], 'keep');
    expect(marks.value.x).toMatchObject({ mark: 'keep', by: '我的电脑' });
    expect(marks.value.y).toMatchObject({ mark: 'keep' });
    finish({});
    await sending;
    expect(marks.value).toEqual({});
  });

  it('没存上就改回原样，并把错误抛出来', async () => {
    const { marks, load, set } = setup({ fail: true });
    await load();
    await expect(set(['a', 'c'], 'reject')).rejects.toThrow('网络断了');
    // a 改回原来的 keep，c 回到没标记
    expect(marks.value).toEqual(saved);
  });

  it('取消标记：界面上先去掉，存不上再恢复', async () => {
    const { marks, load, set } = setup({ fail: true });
    await load();
    const sending = set(['a'], null);
    expect(marks.value).toEqual({});
    await expect(sending).rejects.toThrow('网络断了');
    expect(marks.value).toEqual(saved);
  });
});
