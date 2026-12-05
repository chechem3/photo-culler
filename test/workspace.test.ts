import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, Progress } from '../src/shared/types';
import { namespace, pathsFor } from '../src/server/storage';
import { createWorkspace, WorkspaceBusyError, type Workspace } from '../src/server/workspace';
import { makeJpeg, settled, wallClock } from './fixtures';

let tmp: string;
let stateDir: string;
let applying: boolean;
const opened: Workspace[] = [];

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'pc-workspace-'));
  stateDir = path.join(tmp, 'state');
  applying = false;
});

afterEach(async () => {
  for (const workspace of opened.splice(0)) {
    await workspace.close();
  }
  rmSync(tmp, { recursive: true, force: true });
});

/** 造一个照片文件夹（count 张照片）和它的工程记录 */
async function makeProject(name: string, count = 2): Promise<Project> {
  const photoRoot = path.join(tmp, name);
  mkdirSync(photoRoot, { recursive: true });
  const jpeg = await makeJpeg({ width: 320, height: 200, takenAt: wallClock(0), offset: '+08:00' });
  for (let i = 0; i < count; i++) {
    writeFileSync(path.join(photoRoot, `${i}.jpg`), jpeg);
  }
  return {
    id: name
      .split('')
      .map((ch) => ch.charCodeAt(0).toString(16))
      .join('')
      .padEnd(12, '0')
      .slice(0, 12),
    name,
    photoRoot,
    outputDir: path.join(tmp, `${name} 筛选结果`),
    createdAt: '2026-12-05T12:00:00.000Z',
    lastOpenedAt: '2026-12-05T12:00:00.000Z',
  };
}

function makeWorkspace() {
  const events = { broadcast: vi.fn<(type: 'progress', data: Progress) => void>() };
  const workspace = createWorkspace({ stateDir, events, applyRunning: () => applying });
  opened.push(workspace);
  return { workspace, events };
}

describe('workspace', () => {
  it('一开始什么都没打开，也不在整理照片', () => {
    const { workspace } = makeWorkspace();
    expect(workspace.current()).toBeNull();
    expect(workspace.busy()).toBe(false);
  });

  it('打开一个工程：建好索引器、标记、整理三样并开始扫描，进度往外报', async () => {
    const a = await makeProject('a', 3);
    const { workspace, events } = makeWorkspace();
    await workspace.open(a);
    const cur = workspace.current()!;
    expect(cur.project).toEqual(a);
    expect(cur.namespace).toBe(namespace(a.photoRoot));
    await settled(cur.indexer);
    expect(cur.indexer.listPhotos().map((photo) => photo.rel)).toEqual(['0.jpg', '1.jpg', '2.jpg']);
    expect(cur.marks.all()).toEqual({});
    expect(typeof cur.apply.run).toBe('function');
    expect(events.broadcast).toHaveBeenCalledWith(
      'progress',
      expect.objectContaining({ total: 3, done: true }),
    );
  });

  it('切换工程：旧的收起来（索引器关掉、标记等写完盘），新的建起来，标记各是各的', async () => {
    const a = await makeProject('a');
    const b = await makeProject('b');
    const { workspace } = makeWorkspace();
    await workspace.open(a);
    const first = workspace.current()!;
    await settled(first.indexer);
    const kept = first.indexer.listPhotos()[0]!.id;
    await first.marks.set([kept], 'keep', '我的电脑');
    const closed = vi.spyOn(first.indexer, 'close');
    const flushed = vi.spyOn(first.marks, 'flush');

    await workspace.open(b);
    expect(closed).toHaveBeenCalledOnce();
    expect(flushed).toHaveBeenCalledOnce();
    const second = workspace.current()!;
    expect(second.project).toEqual(b);
    expect(second.indexer).not.toBe(first.indexer);
    await settled(second.indexer);
    expect(second.marks.all()).toEqual({});

    // 切回去：a 的标记还在
    await workspace.open(a);
    const back = workspace.current()!;
    await settled(back.indexer);
    expect(back.marks.all()[kept]).toMatchObject({ mark: 'keep', by: '我的电脑' });
  });

  it('切换排队：连着切三次，按先后各做一次，最后停在最后一个', async () => {
    const a = await makeProject('a', 6);
    const b = await makeProject('b', 2);
    const c = await makeProject('c', 1);
    const { workspace } = makeWorkspace();
    const done: string[] = [];
    await Promise.all([
      workspace.open(a).then(() => done.push('a')),
      workspace.open(b).then(() => done.push('b')),
      workspace.open(c).then(() => done.push('c')),
    ]);
    expect(done).toEqual(['a', 'b', 'c']);
    const cur = workspace.current()!;
    expect(cur.project).toEqual(c);
    await settled(cur.indexer);
    expect(cur.indexer.listPhotos()).toHaveLength(1);
  });

  it('正在整理照片的时候不让切，当前工程不变', async () => {
    const a = await makeProject('a');
    const b = await makeProject('b');
    const { workspace } = makeWorkspace();
    await workspace.open(a);
    const first = workspace.current()!;
    applying = true;
    expect(workspace.busy()).toBe(true);
    await expect(workspace.open(b)).rejects.toBeInstanceOf(WorkspaceBusyError);
    expect(workspace.current()).toBe(first);
    applying = false;
    expect(workspace.busy()).toBe(false);
  });

  it('新工程建不起来（标记文件坏了）：报错，旧的原样留着还能用', async () => {
    const a = await makeProject('a');
    const b = await makeProject('b');
    const file = pathsFor(stateDir, namespace(b.photoRoot)).marksFile;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{"version": 1, "marks": {');
    const { workspace } = makeWorkspace();
    await workspace.open(a);
    const first = workspace.current()!;
    await settled(first.indexer);
    const closed = vi.spyOn(first.indexer, 'close');

    await expect(workspace.open(b)).rejects.toThrow(file);
    expect(closed).not.toHaveBeenCalled();
    expect(workspace.current()).toBe(first);
    expect(first.indexer.listPhotos()).toHaveLength(2);
  });

  it('close：收起当前工程，之后什么都没打开', async () => {
    const a = await makeProject('a');
    const { workspace } = makeWorkspace();
    await workspace.open(a);
    const closed = vi.spyOn(workspace.current()!.indexer, 'close');
    await workspace.close();
    expect(closed).toHaveBeenCalledOnce();
    expect(workspace.current()).toBeNull();
  });
});
