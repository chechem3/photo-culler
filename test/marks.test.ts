import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMarks } from '../src/server/marks';
import { pathsFor } from '../src/server/storage';

let state: string;
let file: string;

beforeEach(() => {
  state = mkdtempSync(path.join(tmpdir(), 'pc-marks-'));
  file = pathsFor(state, 'ns123').marksFile;
});

afterEach(() => {
  rmSync(state, { recursive: true, force: true });
});

const open = () => createMarks({ stateDir: state, namespace: 'ns123' });

describe('标记的读写', () => {
  it('一开始没有标记', () => {
    expect(open().all()).toEqual({});
  });

  it('记下标记、哪台设备、什么时候，存进 marks/<名字空间>.json', async () => {
    const marks = open();
    const before = Date.now();
    expect(await marks.set(['a1', 'a2'], 'keep', '我的电脑')).toEqual(['a1', 'a2']);

    const all = marks.all();
    expect(Object.keys(all).sort()).toEqual(['a1', 'a2']);
    expect(all.a1).toEqual({ mark: 'keep', by: '我的电脑', at: expect.any(String) });
    expect(Date.parse(all.a1!.at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(all.a1!.at)).toBeLessThanOrEqual(Date.now());
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, marks: all });
  });

  it('同一张照片以最后一次操作为准', async () => {
    const marks = open();
    await marks.set(['a1'], 'keep', '电脑');
    await marks.set(['a1'], 'reject', '爸爸的手机');
    expect(marks.all().a1).toMatchObject({ mark: 'reject', by: '爸爸的手机' });
  });

  it('取消标记后条目就没了；本来就没标记的，取消不算改动', async () => {
    const marks = open();
    await marks.set(['a1'], 'keep', '电脑');
    expect(await marks.set(['a1', 'a2'], null, '电脑')).toEqual(['a1']);
    expect(marks.all()).toEqual({});
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, marks: {} });
  });

  it('下次打开还能读回来，和缓存互不相干', async () => {
    await open().set(['a1'], 'reject', '电脑');
    expect(open().all()).toEqual({ a1: { mark: 'reject', by: '电脑', at: expect.any(String) } });
    // 标记不碰缓存目录
    expect(existsSync(path.join(state, 'cache'))).toBe(false);
  });

  it('all() 给出的是副本，改它不影响内部', async () => {
    const marks = open();
    await marks.set(['a1'], 'keep', '电脑');
    delete marks.all().a1;
    expect(marks.all().a1).toBeDefined();
  });
});

describe('写盘', () => {
  it('连着写几次不会互相覆盖', async () => {
    const marks = open();
    await Promise.all([
      marks.set(['a'], 'keep', '电脑'),
      marks.set(['b'], 'reject', '电脑'),
      marks.set(['c'], 'keep', '手机'),
    ]);
    expect(Object.keys(marks.all()).sort()).toEqual(['a', 'b', 'c']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, marks: marks.all() });
  });

  it('写完不留临时文件', async () => {
    const marks = open();
    await marks.set(['a'], 'keep', '电脑');
    await marks.set(['b'], 'keep', '电脑');
    expect(readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
  });

  it('flush 等到还没写完的标记都落了盘（切换工程前要用）', async () => {
    const marks = open();
    void marks.set(['a'], 'keep', '电脑'); // 不等它写完
    void marks.set(['b'], 'reject', '手机');
    await marks.flush();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, marks: marks.all() });
    // 没有要写的，或者写失败过，也能照常等完
    await marks.flush();
  });
});

describe('文件出问题时', () => {
  it('内容不是 JSON 就报错并指出文件在哪，不悄悄清空', () => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{"version": 1, "marks": {');
    expect(() => open()).toThrow(/不是合法的 JSON/);
    expect(() => open()).toThrow(file);
    // 文件原样保留
    expect(readFileSync(file, 'utf8')).toBe('{"version": 1, "marks": {');
  });

  it('内容不像标记文件也报错', () => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '[1, 2, 3]');
    expect(() => open()).toThrow(/不像标记文件/);
  });

  it('手改坏的单条标记忽略掉并记日志，其余照常读出', () => {
    const good = { mark: 'keep', by: '电脑', at: '2026-12-05T00:00:00.000Z' };
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        marks: {
          good,
          wrongValue: { ...good, mark: 'delete' },
          noName: { mark: 'keep' },
          junk: 'x',
        },
      }),
    );
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(open().all()).toEqual({ good });
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
    }
  });
});
