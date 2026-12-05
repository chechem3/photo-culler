import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApplyItem, ApplyRequest } from '../src/shared/types';
import { createApply } from '../src/server/apply';
import { createIndexer, type Indexer } from '../src/server/indexer';
import { createMarks, type MarkStore } from '../src/server/marks';
import { photoId } from '../src/server/storage';
import { makeJpeg, wallClock } from './fixtures';

let root: string;
let out: string;
let indexer: Indexer;
let marks: MarkStore;

const KEEP = () => path.join(out, '保留');
const REJECT = () => path.join(out, '待删除');
const CSV = () => path.join(out, '筛选清单.csv');
const ID = (rel: string) => photoId(rel);

/** 路径统一写成 a/b 的样子，Windows 的反斜杠也算斜杠 */
const slash = (value: string) => value.replace(/\\/g, '/');
const names = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const mtime = (file: string) => Math.round(statSync(file).mtimeMs);

/** 整个照片目录里的文件数：用来确认没有任何文件被物理删除 */
const countFiles = (dir: string): number =>
  readdirSync(dir, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).length;

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'pc-apply-'));
  out = path.join(root, '..', `${path.basename(root)}-out`);
  const state = path.join(root, '..', `${path.basename(root)}-state`);
  const put = async (rel: string, seconds: number) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      await makeJpeg({ width: 320, height: 200, takenAt: wallClock(seconds), offset: '+08:00' }),
    );
  };
  await put('a.jpg', 0);
  await put('b.jpg', 10);
  await put('sub/a.jpg', 20);
  await put('d.jpg', 30);
  await put('e.jpg', 40);
  await put('x.jpg', 50);

  indexer = createIndexer({
    photoRoot: root,
    excludedDirs: [],
    stateDir: state,
    namespace: 'ns123',
  });
  await indexer.scan();
  marks = createMarks({ stateDir: state, namespace: 'ns123' });
  await marks.set([ID('a.jpg'), ID('b.jpg'), ID('sub/a.jpg')], 'keep', '我的电脑');
  await marks.set([ID('d.jpg'), ID('e.jpg')], 'reject', '爸爸的手机');
});

afterEach(async () => {
  await indexer.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

const apply = (request: Partial<ApplyRequest> = {}) =>
  createApply({ indexer, marks, photoRoot: root, outputDir: out }).run(request);

const summarize = (plan: ApplyItem[]) =>
  plan.map(
    (item) =>
      `${item.skipped ? '跳过' : item.action} ${slash(path.relative(root, item.from))} → ${slash(path.relative(out, item.to))}`,
  );

describe('预览', () => {
  it('默认只是预览：列出要做的操作，一个文件都不写', async () => {
    const before = countFiles(root);
    const result = await apply();
    expect(result.dryRun).toBe(true);
    expect(summarize(result.plan)).toEqual([
      'copy a.jpg → 保留/a.jpg',
      'copy b.jpg → 保留/b.jpg',
      'copy sub/a.jpg → 保留/sub_a.jpg',
      'move d.jpg → 待删除/d.jpg',
      'move e.jpg → 待删除/e.jpg',
    ]);
    expect(result).toMatchObject({ copied: 0, moved: 0, skipped: 0, errors: [] });
    expect(existsSync(out)).toBe(false);
    expect(countFiles(root)).toBe(before);
  });

  it('没标过的照片不动', async () => {
    const result = await apply();
    expect(result.plan.some((item) => item.id === ID('x.jpg'))).toBe(false);
  });

  it('moveRejects 为 false 时不移动"删除"的照片', async () => {
    const result = await apply({ moveRejects: false });
    expect(result.plan.map((item) => item.id)).toEqual([ID('a.jpg'), ID('b.jpg'), ID('sub/a.jpg')]);
  });
});

describe('执行', () => {
  it('默认把保留的复制过去、把删除的移过去，再导出清单', async () => {
    const result = await apply({ dryRun: false });
    expect(result.dryRun).toBe(false);
    expect(result).toMatchObject({ copied: 3, moved: 2, skipped: 0, errors: [] });

    // 保留：复制，原位置还在，大小和修改时间不变
    expect(names(KEEP())).toEqual(['a.jpg', 'b.jpg', 'sub_a.jpg']);
    for (const [from, to] of [
      ['a.jpg', 'a.jpg'],
      ['b.jpg', 'b.jpg'],
      ['sub/a.jpg', 'sub_a.jpg'],
    ]) {
      const source = statSync(path.join(root, from!));
      const target = statSync(path.join(KEEP(), to!));
      expect(existsSync(path.join(root, from!))).toBe(true);
      expect(target.size).toBe(source.size);
      expect(mtime(path.join(KEEP(), to!))).toBe(mtime(path.join(root, from!)));
    }
    // 待删除：移动，原位置不在了
    expect(names(REJECT())).toEqual(['d.jpg', 'e.jpg']);
    expect(existsSync(path.join(root, 'd.jpg'))).toBe(false);
    expect(existsSync(path.join(root, 'e.jpg'))).toBe(false);
    // 没标过的照片不动
    expect(existsSync(path.join(root, 'x.jpg'))).toBe(true);
    // 没有任何文件被物理删除：6 张照片都在（原位置 4 张，保留/ 3 份副本，待删除/ 2 张），外加一份清单
    expect(countFiles(root) + countFiles(out)).toBe(6 + 3 + 1);
  });

  it('清单是 UTF-8 带 BOM 的 CSV，每张标过的照片一行', async () => {
    await apply({ dryRun: false });
    const text = readFileSync(CSV(), 'utf8');
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text.replace(/^\uFEFF/, '').split('\r\n')).toEqual([
      'file,takenAt,mark,by',
      'a.jpg,2026-12-04T16:00:00+08:00,keep,我的电脑',
      'b.jpg,2026-12-04T16:00:10+08:00,keep,我的电脑',
      'sub/a.jpg,2026-12-04T16:00:20+08:00,keep,我的电脑',
      'd.jpg,2026-12-04T16:00:30+08:00,reject,爸爸的手机',
      'e.jpg,2026-12-04T16:00:40+08:00,reject,爸爸的手机',
      '',
    ]);
  });

  it('再执行一次：目标位置已经有同样的文件，全部跳过', async () => {
    await apply({ dryRun: false });
    const first = names(KEEP());
    const again = await apply({ dryRun: false });
    expect(again).toMatchObject({ copied: 0, moved: 0, skipped: 5, errors: [] });
    expect(again.plan.every((item) => item.skipped)).toBe(true);
    expect(names(KEEP())).toEqual(first);
  });

  it('保留的照片也可以改成移动', async () => {
    const result = await apply({ dryRun: false, keepMode: 'move' });
    expect(result).toMatchObject({ copied: 0, moved: 5, skipped: 0, errors: [] });
    expect(names(KEEP())).toEqual(['a.jpg', 'b.jpg', 'sub_a.jpg']);
    expect(existsSync(path.join(root, 'a.jpg'))).toBe(false);
    expect(existsSync(path.join(root, 'sub', 'a.jpg'))).toBe(false);
    expect(existsSync(path.join(root, 'x.jpg'))).toBe(true);
  });

  it('后台还在处理照片的时候也能移动：先让后台停下来', async () => {
    // 大一点的图，让后台处理慢一些，应用筛选时一定还在进行中
    for (let i = 0; i < 12; i++) {
      writeFileSync(
        path.join(root, `big${i}.jpg`),
        await makeJpeg({
          width: 2400,
          height: 1600,
          takenAt: wallClock(100 + i),
          offset: '+08:00',
        }),
      );
    }
    await indexer.scan();
    await marks.set(
      Array.from({ length: 12 }, (_, i) => ID(`big${i}.jpg`)),
      'reject',
      '我的电脑',
    );
    const result = await apply({ dryRun: false });
    // 这 12 张，加上准备时标的 d、e
    expect(result).toMatchObject({ moved: 14, errors: [] });
    expect(names(REJECT())).toHaveLength(14);
  });

  it('整理照片不改标记', async () => {
    const before = JSON.stringify(marks.all());
    await apply({ dryRun: false });
    expect(JSON.stringify(marks.all())).toBe(before);
  });

  it('某一张出问题不影响其它照片，问题记在 errors 里', async () => {
    // 索引之后有人删掉了 b.jpg（后台还在读它，Windows 不让删，所以先让后台停下）
    await indexer.pause();
    rmSync(path.join(root, 'b.jpg'));
    const result = await apply({ dryRun: false });
    expect(result).toMatchObject({
      copied: 2,
      moved: 2,
      errors: [{ id: ID('b.jpg'), action: 'copy', error: '原文件找不到了' }],
    });
    expect(names(KEEP())).toEqual(['a.jpg', 'sub_a.jpg']);
    expect(names(REJECT())).toEqual(['d.jpg', 'e.jpg']);
  });

  it('待删除里已有同名但内容不同的文件时不覆盖，记为错误', async () => {
    mkdirSync(REJECT(), { recursive: true });
    writeFileSync(path.join(REJECT(), 'd.jpg'), '别的文件');
    const result = await apply({ dryRun: false });
    expect(result.moved).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ id: ID('d.jpg'), action: 'move' });
    expect(readFileSync(path.join(REJECT(), 'd.jpg'), 'utf8')).toBe('别的文件');
    expect(existsSync(path.join(root, 'd.jpg'))).toBe(true);
  });
});

describe('重名', () => {
  it('同名照片用父目录名区分，再深一层也分得开', async () => {
    mkdirSync(path.join(root, 'p', 'q'), { recursive: true });
    mkdirSync(path.join(root, 'r', 'q'), { recursive: true });
    for (const rel of ['p/q/a.jpg', 'r/q/a.jpg']) {
      writeFileSync(
        path.join(root, rel),
        await makeJpeg({ width: 320, height: 200, takenAt: wallClock(60), offset: '+08:00' }),
      );
    }
    await indexer.rescan();
    await marks.set(
      [ID('p/q/a.jpg'), ID('r/q/a.jpg'), ID('a.jpg'), ID('sub/a.jpg')],
      'keep',
      '我的电脑',
    );
    const result = await apply({ dryRun: false });
    expect(result.errors).toEqual([]);
    expect(names(KEEP())).toEqual(['a.jpg', 'b.jpg', 'p_q_a.jpg', 'r_q_a.jpg', 'sub_a.jpg']);
  });
});
