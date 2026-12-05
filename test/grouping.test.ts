import { describe, expect, it } from 'vitest';
import {
  GROUP_MAX_SPAN_SECONDS,
  GROUP_WINDOW_SECONDS,
  SESSION_GAP_MINUTES,
} from '../src/shared/constants';
import {
  type GroupPhoto,
  groups,
  ncc,
  similar,
  sortByTime,
  splitSessions,
} from '../src/server/grouping';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-04T16:00:00+08:00');

const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

/** 一条从暗到亮的斜线（取值在 40 到 200 之间），带一点噪声后彼此仍然高度相似 */
function ramp(noise = 0): Uint8Array {
  return Uint8Array.from({ length: 256 }, (_, i) =>
    Math.min(255, Math.max(0, 40 + (((i * 160) / 256) | 0) + noise * ((i % 3) - 1))),
  );
}

/** 每个格子伪随机，彼此互不相似 */
function noise(seed: number): Uint8Array {
  let x = seed * 2654435761;
  return Uint8Array.from({ length: 256 }, () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    return x % 256;
  });
}

function photo(id: string, time: string, feature: Uint8Array): GroupPhoto {
  return { id, takenAt: time, feature };
}

describe('ncc', () => {
  it('完全相同的信号是 1', () => {
    const a = ramp();
    expect(ncc(a, a)).toBeCloseTo(1, 10);
  });

  it('整体变亮或按比例缩放不影响结果', () => {
    const a = ramp();
    const brighter = Uint8Array.from(a, (v) => v + 20);
    expect(ncc(a, brighter)).toBeCloseTo(1, 10);
  });

  it('明暗相反是 -1，无关的信号接近 0', () => {
    expect(
      ncc(
        ramp(),
        Uint8Array.from(ramp(), (v) => 255 - v),
      ),
    ).toBeCloseTo(-1, 10);
    const score = ncc(noise(1), noise(2));
    expect(Math.abs(score)).toBeLessThan(0.3);
  });

  it('长度不一样，或者其中一方全是同一个值时是 0', () => {
    expect(ncc(ramp(), ramp().slice(0, 100))).toBe(0);
    expect(ncc(new Uint8Array(256).fill(7), ramp())).toBe(0);
  });
});

describe('sortByTime', () => {
  it('按拍摄时间排，同一时刻按相对路径排，没有时间的排在最后', () => {
    const sorted = sortByTime([
      { id: 'c', rel: 'b/c.jpg', takenAt: at(0) },
      { id: 'a', rel: 'z/a.jpg', takenAt: at(0) },
      { id: 'b', rel: 'x/b.jpg', takenAt: at(MINUTE) },
      { id: 'd', rel: 'a/d.jpg', takenAt: '' },
      { id: 'e', rel: 'a/e.jpg', takenAt: '' },
    ]);
    expect(sorted.map((p) => p.id)).toEqual(['c', 'a', 'b', 'd', 'e']);
  });
});

describe('splitSessions', () => {
  const photoAt = (id: string, offsetMs: number) => ({ id, takenAt: at(offsetMs) });

  it('按 20 分钟的间隔分成几段，每段记下起止时间和张数', () => {
    const sessions = splitSessions([
      photoAt('a', 0),
      photoAt('b', 10 * MINUTE),
      photoAt('c', 19 * MINUTE),
      photoAt('d', 40 * MINUTE),
    ]);
    expect(sessions).toEqual([
      { start: at(0), end: at(19 * MINUTE), count: 3 },
      { start: at(40 * MINUTE), end: at(40 * MINUTE), count: 1 },
    ]);
  });

  it('刚好 20 分钟不分段，超过就分开', () => {
    const gap = SESSION_GAP_MINUTES * MINUTE;
    expect(splitSessions([photoAt('a', 0), photoAt('b', gap)])).toHaveLength(1);
    expect(splitSessions([photoAt('a', 0), photoAt('b', gap + 1)])).toHaveLength(2);
  });

  it('空列表返回空', () => {
    expect(splitSessions([])).toEqual([]);
  });
});

describe('groups', () => {
  it('60 秒内很相似的两张归为一组', () => {
    const result = groups([photo('a', at(0), ramp()), photo('b', at(10_000), ramp(1))], 0.85);
    expect(result).toEqual([['a', 'b']]);
  });

  it('刚好 60 秒还算一组，超过就不算，哪怕画面一样', () => {
    const window = GROUP_WINDOW_SECONDS * 1000;
    expect(groups([photo('a', at(0), ramp()), photo('b', at(window), ramp())], 0.85)).toEqual([
      ['a', 'b'],
    ]);
    expect(groups([photo('a', at(0), ramp()), photo('b', at(window + 1), ramp())], 0.85)).toEqual(
      [],
    );
  });

  it('画面不相似的不归组', () => {
    expect(groups([photo('a', at(0), noise(1)), photo('b', at(5000), noise(2))], 0.85)).toEqual([]);
  });

  it('相似度刚好等于阈值时归组，差一点点就不归', () => {
    const a = ramp();
    const b = noise(3);
    const score = ncc(a, b);
    expect(score).toBeLessThan(0.85);
    expect(groups([photo('a', at(0), a), photo('b', at(1000), b)], score)).toEqual([['a', 'b']]);
    expect(groups([photo('a', at(0), a), photo('b', at(1000), b)], score + 1e-9)).toEqual([]);
  });

  it('隔着一张不相似的照片也能归到一起（不限相邻两张）', () => {
    const photos = [
      photo('a', at(0), ramp()),
      photo('x', at(3000), noise(9)),
      photo('a2', at(6000), ramp(1)),
    ];
    expect(groups(photos, 0.85)).toEqual([['a', 'a2']]);
  });

  it('组内时间跨度超过 300 秒时按时间顺序切开，剩下不足两张的不算组', () => {
    const step = 50_000; // 只有相邻的两张够近，整串连起来跨度 350 秒
    const photos = Array.from({ length: 8 }, (_, i) => photo(`p${i}`, at(i * step), ramp(i)));
    const keep = Math.floor((GROUP_MAX_SPAN_SECONDS * 1000) / step) + 1;
    expect(groups(photos, 0.85)).toEqual([photos.slice(0, keep).map((p) => p.id)]);
  });

  it('没有特征或没有拍摄时间的照片不参与分组', () => {
    const photos: GroupPhoto[] = [
      photo('a', at(0), ramp()),
      { id: 'nofeature', takenAt: at(1000), feature: undefined },
      photo('bad', '', ramp()),
      photo('b', at(2000), ramp()),
    ];
    expect(groups(photos, 0.85)).toEqual([['a', 'b']]);
  });

  it('组之间按第一张的时间排，组内按时间排', () => {
    const photos = [
      photo('late1', at(120_000), noise(1)),
      photo('early1', at(0), noise(1)),
      photo('late2', at(130_000), noise(1)),
      photo('early2', at(1000), noise(1)),
    ];
    expect(groups(photos, 0.85)).toEqual([
      ['early1', 'early2'],
      ['late1', 'late2'],
    ]);
  });
});

describe('similar', () => {
  it('不限时间找出相似的，按相似度从高到低', () => {
    const photos = [
      photo('me', at(0), ramp()),
      photo('other', at(1000), noise(1)),
      photo('hour', at(3 * 60 * MINUTE), ramp(2)),
      photo('twin', at(5 * 60 * MINUTE), ramp(1)),
    ];
    const result = similar('me', photos, 0.85, 8);
    expect(result.map((x) => x.id).sort()).toEqual(['hour', 'twin']);
    expect(result[0]!.score).toBeGreaterThanOrEqual(result[1]!.score);
  });

  it('排除同一组里的照片', () => {
    const photos = [
      photo('me', at(0), ramp()),
      photo('sameGroup', at(5000), ramp(1)),
      photo('farTwin', at(60 * MINUTE), ramp(1)),
    ];
    expect(similar('me', photos, 0.85, 8).map((x) => x.id)).toEqual(['farTwin']);
  });

  it('遵守数量上限，达不到阈值的不要', () => {
    const photos = [
      photo('me', at(0), ramp()),
      photo('a', at(60 * MINUTE), ramp(1)),
      photo('b', at(120 * MINUTE), ramp(2)),
      photo('c', at(180 * MINUTE), noise(1)),
    ];
    expect(similar('me', photos, 0.85, 8)).toHaveLength(2);
    expect(similar('me', photos, 0.85, 1)).toHaveLength(1);
  });

  it('找不到这张照片或它没有特征时返回空', () => {
    expect(similar('nope', [photo('me', at(0), ramp())], 0.85, 8)).toEqual([]);
    expect(similar('me', [{ id: 'me', takenAt: at(0), feature: undefined }], 0.85, 8)).toEqual([]);
  });
});
