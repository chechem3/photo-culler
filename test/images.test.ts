import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { feature16, makePreview, makeThumb, readMeta } from '../src/server/images';
import { makeCorruptFile, makeJpeg } from './fixtures';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pc-images-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function put(name: string, data: Buffer): Promise<string> {
  const file = path.join(dir, name);
  writeFileSync(file, data);
  return file;
}

async function sizeOf(data: Buffer): Promise<{ width: number; height: number }> {
  const meta = await sharp(data).metadata();
  return { width: meta.width, height: meta.height };
}

describe('readMeta', () => {
  it('读拍摄时间（带时区）、方向、尺寸和曝光参数', async () => {
    const file = await put(
      'a.jpg',
      await makeJpeg({ takenAt: '2026:12:04 02:08:35', offset: '+08:00' }),
    );
    const meta = await readMeta(file, 0);
    expect(meta.takenAt).toBe('2026-12-04T02:08:35+08:00');
    expect(meta.timeSource).toBe('exif');
    expect(meta.orientation).toBe(1);
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(800);
    expect(meta.exif).toEqual({ exposureTime: 1 / 60, fNumber: 2, iso: 640 });
  });

  it('没有时区时按本地时间理解', async () => {
    const file = await put('a.jpg', await makeJpeg({ takenAt: '2026:12:04 02:08:35' }));
    const meta = await readMeta(file, 0);
    expect(meta.takenAt).toBe(new Date(2026, 11, 4, 2, 8, 35).toISOString());
    expect(meta.timeSource).toBe('exif');
  });

  it('没有拍摄信息时退回文件修改时间', async () => {
    const file = await put('plain.jpg', await makeJpeg());
    const mtime = Date.UTC(2026, 11, 5, 8, 30, 0);
    const meta = await readMeta(file, mtime);
    expect(meta.takenAt).toBe('2026-12-05T08:30:00.000Z');
    expect(meta.timeSource).toBe('mtime');
    expect(meta.orientation).toBe(1);
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(800);
    expect(meta.exif).toEqual({});
  });

  it('方向标记为 8 的照片读出方向 8，尺寸仍是文件里存的那个', async () => {
    const file = await put('portrait.jpg', await makeJpeg({ orientation: 8 }));
    const meta = await readMeta(file, 0);
    expect(meta.orientation).toBe(8);
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(800);
  });

  it('文件不是图片时报错', async () => {
    const file = await put('bad.jpg', makeCorruptFile());
    await expect(readMeta(file, 0)).rejects.toThrow();
  });
});

describe('feature16', () => {
  it('是 16×16 共 256 字节', async () => {
    const file = await put('a.jpg', await makeJpeg({ pattern: 'grid' }));
    const feature = await feature16(file);
    expect(feature).toHaveLength(256);
  });

  it('纯灰的图每个格子都接近灰', async () => {
    const file = await put('gray.jpg', await makeJpeg({ color: '#808080' }));
    const feature = await feature16(file);
    expect(Math.min(...feature)).toBeGreaterThanOrEqual(126);
    expect(Math.max(...feature)).toBeLessThanOrEqual(130);
  });

  it('同一画面不同大小的图，特征基本相同', async () => {
    // 不同尺寸下每格覆盖的画面不完全一样，格线附近会有几级差异，所以只要求"基本相同"
    const small = await feature16(
      await put('s.jpg', await makeJpeg({ width: 600, height: 400, pattern: 'grid' })),
    );
    const large = await feature16(
      await put('l.jpg', await makeJpeg({ width: 2400, height: 1600, pattern: 'grid' })),
    );
    let maxDiff = 0;
    for (let i = 0; i < 256; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(small[i]! - large[i]!));
    }
    expect(maxDiff).toBeLessThanOrEqual(15);
  });

  it('竖拍的照片先转正再算', async () => {
    const landscape = await feature16(await put('l.jpg', await makeJpeg({ pattern: 'grid' })));
    const rotated = await feature16(
      await put('r.jpg', await makeJpeg({ pattern: 'grid', orientation: 8 })),
    );
    expect(rotated).toHaveLength(256);
    expect([...rotated]).not.toEqual([...landscape]);
  });
});

describe('makeThumb', () => {
  it('长边缩到 480，保持比例', async () => {
    const file = await put('a.jpg', await makeJpeg({ width: 1920, height: 1280 }));
    expect(await sizeOf(await makeThumb(file))).toEqual({ width: 480, height: 320 });
  });

  it('小图不被放大', async () => {
    const file = await put('small.jpg', await makeJpeg({ width: 120, height: 80 }));
    expect(await sizeOf(await makeThumb(file))).toEqual({ width: 120, height: 80 });
  });

  it('竖拍的照片转正', async () => {
    const file = await put(
      'portrait.jpg',
      await makeJpeg({ width: 1920, height: 1280, orientation: 8 }),
    );
    expect(await sizeOf(await makeThumb(file))).toEqual({ width: 320, height: 480 });
  });
});

describe('makePreview', () => {
  it('两级预览的长边分别是 1600 和 3200，另一边按比例', async () => {
    const file = await put('a.jpg', await makeJpeg({ width: 6240, height: 4160 }));
    const p1600 = await sizeOf(await makePreview(file, 1600));
    expect(p1600.width).toBe(1600);
    expect(Math.abs(p1600.height - 4160 * (1600 / 6240))).toBeLessThan(1);
    const p3200 = await sizeOf(await makePreview(file, 3200));
    expect(p3200.width).toBe(3200);
    expect(Math.abs(p3200.height - 4160 * (3200 / 6240))).toBeLessThan(1);
  });

  it('原图不够大时不放大', async () => {
    const file = await put('a.jpg', await makeJpeg({ width: 1000, height: 667 }));
    expect(await sizeOf(await makePreview(file, 3200))).toEqual({ width: 1000, height: 667 });
    expect(await sizeOf(await makePreview(file, 1600))).toEqual({ width: 1000, height: 667 });
  });
});
