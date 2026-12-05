import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { rename } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isInside,
  namespace,
  normalizeAbsPath,
  pathsFor,
  photoId,
  readJson,
  readJsonStrict,
  writeJsonAtomic,
  writeFileAtomic,
} from '../src/server/storage';

// 把 rename 换成可以人为弄坏的版本，默认行为不变
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pc-storage-'));
  vi.mocked(rename).mockReset();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('照片 id', () => {
  it('是相对路径的 SHA-1 前 16 位', () => {
    const rel = 'DCIM/117_FUJI/DSCF7001.JPG';
    const expected = createHash('sha1').update(rel).digest('hex').slice(0, 16);
    expect(photoId(rel)).toBe(expected);
    expect(photoId(rel)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('和路径分隔符的写法无关', () => {
    expect(photoId('DCIM\\117_FUJI\\DSCF7001.JPG')).toBe(photoId('DCIM/117_FUJI/DSCF7001.JPG'));
    expect(photoId('./DCIM/a.JPG')).toBe(photoId('DCIM/a.JPG'));
  });

  it('路径变了 id 就变', () => {
    expect(photoId('a/DSCF7001.JPG')).not.toBe(photoId('b/DSCF7001.JPG'));
  });
});

describe('名字空间', () => {
  it('是照片目录绝对路径的 SHA-1 前 12 位', () => {
    const root = path.resolve(dir, 'photos');
    const expected = createHash('sha1').update(normalizeAbsPath(root)).digest('hex').slice(0, 12);
    expect(namespace(root)).toBe(expected);
    expect(namespace(root)).toMatch(/^[0-9a-f]{12}$/);
  });

  it('同一个目录写法不同，名字空间相同；不同目录不同', () => {
    const root = path.resolve(dir, 'photos');
    expect(namespace(path.join(root, 'x', '..'))).toBe(namespace(root));
    expect(namespace(root + path.sep)).toBe(namespace(root));
    if (process.platform === 'win32') {
      expect(namespace(root.toUpperCase())).toBe(namespace(root));
    }
    expect(namespace(path.join(root, 'other'))).not.toBe(namespace(root));
  });
});

describe('状态目录的布局', () => {
  it('缓存按名字空间分目录，标记文件名带名字空间，口令文件不分', () => {
    const p = pathsFor(path.join(dir, 'state'), 'abc123');
    expect(p.cacheDir).toBe(path.join(dir, 'state', 'cache', 'abc123'));
    expect(p.thumbsDir).toBe(path.join(p.cacheDir, 'thumbs'));
    expect(p.previewsDir).toBe(path.join(p.cacheDir, 'previews'));
    expect(p.indexFile).toBe(path.join(p.cacheDir, 'index.json'));
    expect(p.marksFile).toBe(path.join(dir, 'state', 'marks', 'abc123.json'));
    expect(p.lanFile).toBe(path.join(dir, 'state', 'lan.json'));
  });
});

describe('原子写', () => {
  it('写入 JSON 并能读回，不留临时文件', async () => {
    const file = path.join(dir, 'nested', 'data.json');
    await writeJsonAtomic(file, { a: 1, b: '二' });
    expect(readJson(file)).toEqual({ a: 1, b: '二' });
    expect(readdirSync(path.dirname(file))).toEqual(['data.json']);
  });

  it('覆盖旧内容', async () => {
    const file = path.join(dir, 'data.json');
    await writeJsonAtomic(file, { v: 1 });
    await writeJsonAtomic(file, { v: 2 });
    expect(readJson(file)).toEqual({ v: 2 });
  });

  it('写入二进制文件', async () => {
    const file = path.join(dir, 'img', 'x.jpg');
    const data = new Uint8Array([0xff, 0xd8, 0xff, 0x00]);
    await writeFileAtomic(file, data);
    expect([...readFileSync(file)]).toEqual([...data]);
    expect(readdirSync(path.dirname(file))).toEqual(['x.jpg']);
  });

  it('目标位置被同名文件夹占着时写入失败，不留临时文件，也不动别的东西', async () => {
    mkdirSync(path.join(dir, 'x.json'));
    await expect(writeFileAtomic(path.join(dir, 'x.json'), new Uint8Array([1]))).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['x.json']);
  });

  it('父目录不存在时会自动建出来', async () => {
    const file = path.join(dir, 'a', 'b', 'x.json');
    await writeFileAtomic(file, new Uint8Array([1]));
    expect(readFileSync(file)).toEqual(Buffer.from([1]));
  });

  it('文件不存在时 readJson 返回 undefined', () => {
    expect(readJson(path.join(dir, 'nope.json'))).toBeUndefined();
  });

  it('内容不是 JSON 时 readJson 返回 undefined，readJsonStrict 抛错', () => {
    const file = path.join(dir, 'bad.json');
    writeFileSync(file, '{ 不是 json');
    expect(readJson(file)).toBeUndefined();
    expect(() => readJsonStrict(file)).toThrow(/不是合法的 JSON/);
  });
});

describe('改名顶替被占用时', () => {
  const busy = (code: string) =>
    Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
  const data = () => new TextEncoder().encode('{"a":1}');

  it('文件被别的程序短暂占着（Windows 上杀毒软件常这样）就稍等再试', async () => {
    vi.mocked(rename).mockRejectedValueOnce(busy('EPERM')).mockRejectedValueOnce(busy('EBUSY'));
    const file = path.join(dir, 'a.json');
    await writeFileAtomic(file, data());
    expect(vi.mocked(rename)).toHaveBeenCalledTimes(3);
    expect(readFileSync(file, 'utf8')).toBe('{"a":1}');
    expect(readdirSync(dir)).toEqual(['a.json']);
  });

  it('一直被占着才放弃：报错，不留临时文件', async () => {
    vi.mocked(rename).mockRejectedValue(busy('EPERM'));
    await expect(writeFileAtomic(path.join(dir, 'a.json'), data())).rejects.toThrow(/EPERM/);
    // 1 次加上 6 次重试
    expect(vi.mocked(rename)).toHaveBeenCalledTimes(7);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('别的错误不重试，直接报出来', async () => {
    vi.mocked(rename).mockRejectedValueOnce(busy('ENOENT'));
    await expect(writeFileAtomic(path.join(dir, 'a.json'), data())).rejects.toThrow(/ENOENT/);
    expect(vi.mocked(rename)).toHaveBeenCalledTimes(1);
  });

  it('目标位置是个文件夹时不重试', async () => {
    mkdirSync(path.join(dir, 'a.json'));
    await expect(writeFileAtomic(path.join(dir, 'a.json'), data())).rejects.toThrow();
    expect(vi.mocked(rename)).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toEqual(['a.json']);
  });
});

describe('isInside', () => {
  it('子目录算在里面，兄弟目录和本身不算', () => {
    const parent = path.join(dir, 'photos');
    expect(isInside(parent, path.join(parent, 'a', 'b'))).toBe(true);
    expect(isInside(parent, path.join(parent, 'a', '..', 'a'))).toBe(true);
    expect(isInside(parent, parent)).toBe(false);
    expect(isInside(parent, path.join(dir, 'photos2'))).toBe(false);
    expect(isInside(parent, dir)).toBe(false);
  });
});
