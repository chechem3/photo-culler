import {
  GROUP_MAX_SPAN_SECONDS,
  GROUP_WINDOW_SECONDS,
  SESSION_GAP_MINUTES,
} from '../shared/constants';
import type { Session } from '../shared/types';

/** 带相对路径的照片，用来在同一时刻按路径排序 */
export interface TimedPhoto {
  id: string;
  rel: string;
  takenAt: string;
}

/** 参与分组的照片。没有特征的照片不参与。 */
export interface GroupPhoto {
  id: string;
  takenAt: string;
  feature?: Uint8Array;
}

export interface SimilarItem {
  id: string;
  score: number;
}

function timeOf(takenAt: string): number {
  return Date.parse(takenAt);
}

/** 按拍摄时间从早到晚排；同一时刻按相对路径；没有拍摄时间的排在最后。 */
export function sortByTime<T extends TimedPhoto>(photos: readonly T[]): T[] {
  return [...photos].sort((a, b) => {
    const ta = timeOf(a.takenAt);
    const tb = timeOf(b.takenAt);
    const aInvalid = Number.isNaN(ta);
    const bInvalid = Number.isNaN(tb);
    if (aInvalid !== bInvalid) {
      return aInvalid ? 1 : -1;
    }
    if (!aInvalid && ta !== tb) {
      return ta - tb;
    }
    return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0;
  });
}

/** 把按时间排好的照片切成几段会话：相邻两张间隔超过 20 分钟就另起一段。 */
export function splitSessions<T extends { takenAt: string }>(photos: readonly T[]): Session[] {
  const sessions: Session[] = [];
  const gap = SESSION_GAP_MINUTES * 60_000;
  let lastTime = Number.NaN;
  for (const photo of photos) {
    const time = timeOf(photo.takenAt);
    const startsNew =
      sessions.length === 0 ||
      Number.isNaN(time) ||
      Number.isNaN(lastTime) ||
      time - lastTime > gap;
    if (startsNew) {
      sessions.push({ start: photo.takenAt, end: photo.takenAt, count: 1 });
    } else {
      const current = sessions[sessions.length - 1] as Session;
      current.end = photo.takenAt;
      current.count += 1;
    }
    lastTime = time;
  }
  return sessions;
}

/** 归一化互相关：完全一样是 1，明暗相反是 -1，无关是 0。对整体变亮变暗不敏感。 */
export function ncc(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) {
    return 0;
  }
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < a.length; i++) {
    meanA += a[i]!;
    meanB += b[i]!;
  }
  meanA /= a.length;
  meanB /= b.length;
  let cross = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i]! - meanA;
    const db = b[i]! - meanB;
    cross += da * db;
    varA += da * da;
    varB += db * db;
  }
  if (varA === 0 || varB === 0) {
    return 0;
  }
  return cross / Math.sqrt(varA * varB);
}

interface Indexed {
  id: string;
  time: number;
  feature: Uint8Array;
}

/**
 * 相似分组：拍摄时间相差不超过 60 秒的任意两张，相似度达到阈值就连起来，
 * 连在一起的是一个组；组内时间跨度超过 300 秒时按时间顺序切开，剩下不足两张的不算组。
 * 返回的组之间按第一张的时间排，组内按时间排。
 */
export function groups(photos: readonly GroupPhoto[], threshold: number): string[][] {
  const items: Indexed[] = [];
  for (const photo of photos) {
    const time = timeOf(photo.takenAt);
    if (photo.feature && !Number.isNaN(time)) {
      items.push({ id: photo.id, time, feature: photo.feature });
    }
  }
  items.sort((a, b) => a.time - b.time);

  const parent = items.map((_, index) => index);
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) {
      root = parent[root] as number;
    }
    while (parent[x] !== root) {
      const next = parent[x] as number;
      parent[x] = root;
      x = next;
    }
    return root;
  };

  const window = GROUP_WINDOW_SECONDS * 1000;
  for (let i = 0; i < items.length; i++) {
    const a = items[i] as Indexed;
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j] as Indexed;
      if (b.time - a.time > window) {
        break;
      }
      if (ncc(a.feature, b.feature) >= threshold) {
        const ra = find(i);
        const rb = find(j);
        if (ra !== rb) {
          parent[ra] = rb;
        }
      }
    }
  }

  const members = new Map<number, number[]>();
  items.forEach((_, index) => {
    const root = find(index);
    const list = members.get(root);
    if (list) {
      list.push(index);
    } else {
      members.set(root, [index]);
    }
  });

  const maxSpan = GROUP_MAX_SPAN_SECONDS * 1000;
  const result: { first: number; ids: string[] }[] = [];
  for (const indexes of members.values()) {
    let current: number[] = [];
    const flush = () => {
      if (current.length >= 2) {
        result.push({
          first: (items[current[0] as number] as Indexed).time,
          ids: current.map((i) => (items[i] as Indexed).id),
        });
      }
      current = [];
    };
    for (const index of indexes) {
      const start = (items[current[0] as number] as Indexed | undefined)?.time;
      if (
        current.length > 0 &&
        start !== undefined &&
        (items[index] as Indexed).time - start > maxSpan
      ) {
        flush();
      }
      current.push(index);
    }
    flush();
  }
  result.sort((a, b) => a.first - b.first);
  return result.map((group) => group.ids);
}

/**
 * 相似照片：不限时间，找出和这张足够像的，按相似度从高到低。
 * 同一组里的不算，它们已经并排显示了。
 */
export function similar(
  id: string,
  photos: readonly GroupPhoto[],
  threshold: number,
  limit: number,
): SimilarItem[] {
  const me = photos.find((photo) => photo.id === id);
  if (!me?.feature) {
    return [];
  }
  const ownGroup = new Set(groups(photos, threshold).find((group) => group.includes(id)) ?? []);
  const result: SimilarItem[] = [];
  for (const photo of photos) {
    if (photo.id === id || !photo.feature || ownGroup.has(photo.id)) {
      continue;
    }
    const score = ncc(me.feature, photo.feature);
    if (score >= threshold) {
      result.push({ id: photo.id, score });
    }
  }
  result.sort((a, b) => b.score - a.score);
  return result.slice(0, Math.max(0, limit));
}
