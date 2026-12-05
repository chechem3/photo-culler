import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDate,
  formatExif,
  formatSession,
  formatTime,
} from '../../src/web/format';

describe('formatDate / formatTime', () => {
  it('用相机记下的当地时间，不看这台电脑的时区', () => {
    expect(formatDate('2026-12-04T16:22:05+08:00')).toBe('12月4日');
    expect(formatTime('2026-12-04T16:22:05+08:00')).toBe('16:22');
    expect(formatDate('2026-01-05T23:59:59-05:00')).toBe('1月5日');
    expect(formatTime('2026-01-05T23:59:59-05:00')).toBe('23:59');
  });

  it('没有时区的（文件修改时间）按这台电脑的时区显示', () => {
    const local = new Date(2026, 11, 4, 9, 30);
    expect(formatDate(local.toISOString())).toBe('12月4日');
    expect(formatTime(local.toISOString())).toBe('09:30');
  });
});

describe('formatSession', () => {
  it('同一天：日期加时间段和张数', () => {
    expect(formatSession('2026-12-04T16:22:00+08:00', '2026-12-04T18:20:00+08:00', 326)).toBe(
      '12月4日 16:22–18:20 · 326 张',
    );
  });

  it('跨过午夜：两头都写日期', () => {
    expect(formatSession('2026-12-04T23:50:00+08:00', '2026-12-05T00:10:00+08:00', 8)).toBe(
      '12月4日 23:50 – 12月5日 00:10 · 8 张',
    );
  });
});

describe('formatExif', () => {
  const base = { exposureTime: undefined, fNumber: undefined, iso: undefined };

  it('光圈、快门、ISO 都有', () => {
    expect(formatExif({ exposureTime: 1 / 250, fNumber: 2, iso: 640 })).toBe('f/2 1/250 ISO640');
  });

  it('小数光圈和慢门', () => {
    expect(formatExif({ exposureTime: 2.5, fNumber: 2.8, iso: 160 })).toBe('f/2.8 2.5s ISO160');
    expect(formatExif({ ...base, exposureTime: 1 })).toBe('1s');
  });

  it('缺什么就省掉什么；都没有返回空', () => {
    expect(formatExif(base)).toBe('');
    expect(formatExif({ ...base, iso: 400 })).toBe('ISO400');
    expect(formatExif({ ...base, fNumber: 4 })).toBe('f/4');
  });
});

describe('formatBytes', () => {
  it('用 MB 显示照片大小', () => {
    expect(formatBytes(13_629_603)).toBe('13.0 MB');
    expect(formatBytes(2_048)).toBe('2.0 KB');
    expect(formatBytes(500)).toBe('500 B');
  });
});
