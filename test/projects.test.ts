import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/server/config';
import { createProjects, ProjectNotFoundError } from '../src/server/projects';
import { namespace, pathsFor } from '../src/server/storage';

let tmp: string;
let stateDir: string;

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'pc-projects-'));
  stateDir = path.join(tmp, 'state');
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    baseDir: tmp,
    photoRoot: path.join(tmp, 'photos'),
    outputDir: path.join(tmp, '筛选结果'),
    stateDir,
    port: 0,
    openBrowser: false,
    lan: false,
    ...overrides,
  };
}

/** 固定的"现在"：本地时间 2026-12-05 20:35 起，每多调一次走一分钟 */
function clock(y = 2026, mo = 12, d = 5, h = 20, mi = 35) {
  let tick = 0;
  return () => new Date(y, mo - 1, d, h, mi + tick++);
}

describe('projects 的规则', () => {
  it('第一次运行：配置里的照片目录变成第一个工程，筛选结果沿用配置，不用时间戳规则', async () => {
    mkdirSync(path.join(tmp, 'photos'));
    const projects = createProjects({ stateDir, now: clock() });
    await projects.startup(makeConfig());
    const list = await projects.list();
    expect(list.projects).toHaveLength(1);
    expect(list.projects[0]).toMatchObject({
      name: 'photos',
      photoRoot: path.join(tmp, 'photos'),
      outputDir: path.join(tmp, '筛选结果'),
      missing: false,
      total: null,
      keep: 0,
      reject: 0,
    });
    expect(list.active).toBe(list.projects[0]!.id);
    expect(projects.active()!.id).toBe(list.projects[0]!.id);
    // projects.json 的形状
    const stored = JSON.parse(readFileSync(path.join(stateDir, 'projects.json'), 'utf8')) as {
      version: number;
      activeId: string;
      projects: Record<string, string>[];
    };
    expect(stored.version).toBe(1);
    expect(stored.activeId).toBe(list.projects[0]!.id);
    expect(Object.keys(stored.projects[0]!).sort()).toEqual(
      ['createdAt', 'id', 'lastOpenedAt', 'name', 'outputDir', 'photoRoot'].sort(),
    );
  });

  it('新建工程：名字取文件夹名，筛选结果按时间戳规则生成在旁边，此刻还不建文件夹', async () => {
    const root = path.join(tmp, '辰山植物园');
    mkdirSync(root);
    const projects = createProjects({ stateDir, now: clock() });
    const list = await projects.create(root);
    expect(list.projects).toHaveLength(1);
    expect(list.projects[0]).toMatchObject({
      name: '辰山植物园',
      photoRoot: root,
      outputDir: path.join(tmp, '20261205-2035 辰山植物园 筛选结果'),
      missing: false,
      total: null,
    });
    expect(existsSync(path.join(tmp, '20261205-2035 辰山植物园 筛选结果'))).toBe(false);
    // 新建完马上就是当前工程
    expect(list.active).toBe(list.projects[0]!.id);
    expect(projects.active()!.id).toBe(list.projects[0]!.id);
    // 时间记的是 now 给的时刻
    expect(new Date(list.projects[0]!.createdAt).toISOString()).toBe(
      new Date(2026, 11, 5, 20, 35).toISOString(),
    );
  });

  it('筛选结果重名时在后面加 -2、-3', async () => {
    const root = path.join(tmp, 'a');
    mkdirSync(root);
    mkdirSync(path.join(tmp, '20261205-2035 a 筛选结果'));
    mkdirSync(path.join(tmp, '20261205-2035 a 筛选结果-2'));
    const projects = createProjects({ stateDir, now: clock() });
    const list = await projects.create(root);
    expect(list.projects[0]!.outputDir).toBe(path.join(tmp, '20261205-2035 a 筛选结果-3'));
  });

  it('同一个文件夹再建一次被拒绝；大小写和斜杠方向不算差别', async () => {
    const root = path.join(tmp, 'photos');
    mkdirSync(root);
    const projects = createProjects({ stateDir, now: clock() });
    await projects.create(root);
    await expect(projects.create(root)).rejects.toThrow(/已经是工程/);
    await expect(
      projects.create(root.replace(/\\/g, '/').replace('photos', 'PHOTOS')),
    ).rejects.toThrow(/已经是工程/);
    const list = await projects.list();
    expect(list.projects).toHaveLength(1);
  });

  it('不让建的情况：文件夹不存在、筛选结果在照片文件夹里面、状态目录在照片文件夹里面', async () => {
    const projects = createProjects({ stateDir, now: clock() });
    await expect(projects.create(path.join(tmp, '不存在'))).rejects.toThrow(/文件夹不存在/);
    const root = path.join(tmp, 'photos');
    mkdirSync(root);
    await expect(projects.create(root, path.join(root, '结果'))).rejects.toThrow(
      /筛选结果.*不能在照片文件夹里面/,
    );
    const inside = createProjects({ stateDir: path.join(root, 'state'), now: clock() });
    await expect(inside.create(root)).rejects.toThrow(/状态目录不能在照片文件夹里面/);
    // 拒绝之后列表没变，正常创建不受影响
    await projects.create(root);
    expect((await projects.list()).projects).toHaveLength(1);
  });

  it('切换工程：active 和 lastOpenedAt 跟着走；没有这个工程报"没有"；找不到文件夹切不过去', async () => {
    const a = path.join(tmp, 'a');
    const b = path.join(tmp, 'b');
    mkdirSync(a);
    mkdirSync(b);
    const projects = createProjects({ stateDir, now: clock() });
    await projects.create(a);
    await projects.create(b);
    const first = await projects.list();
    const [pa, pb] = first.projects;
    // 新建即切换，当前是 b
    expect(first.active).toBe(pb!.id);
    await projects.open(pa!.id);
    const second = await projects.list();
    expect(second.active).toBe(pa!.id);
    // 用切换之后的列表比：pa 的打开时间比 pb 的新
    const after = (id: string) =>
      new Date(second.projects.find((p) => p.id === id)!.lastOpenedAt).getTime();
    expect(after(pa!.id)).toBeGreaterThan(after(pb!.id));
    await expect(projects.open('0123456789ab')).rejects.toBeInstanceOf(ProjectNotFoundError);
    rmSync(b, { recursive: true, force: true });
    await expect(projects.open(pb!.id)).rejects.toThrow(/找不到文件夹/);
    const third = await projects.list();
    // 当前工程不受影响；b 标成找不到文件夹
    expect(third.active).toBe(pa!.id);
    expect(third.projects.find((p) => p.id === pb!.id)).toMatchObject({ missing: true });
  });

  it('移除：只是不再显示，文件原样留着；当前工程和最后一个工程移不掉', async () => {
    const a = path.join(tmp, 'a');
    const b = path.join(tmp, 'b');
    const c = path.join(tmp, 'c');
    mkdirSync(a);
    mkdirSync(b);
    mkdirSync(c);
    const projects = createProjects({ stateDir, now: clock() });
    await projects.create(a);
    await projects.create(b);
    await projects.create(c);
    const withThree = await projects.list();
    const [pa, pb, pc] = withThree.projects;
    // b 有标记文件，移除后要原样留着
    const bPaths = pathsFor(stateDir, namespace(b));
    mkdirSync(path.dirname(bPaths.marksFile), { recursive: true });
    writeFileSync(bPaths.marksFile, JSON.stringify({ version: 1, marks: {} }));
    const afterForget = await projects.forget(pb!.id);
    expect(afterForget.projects.map((p) => p.name)).toEqual(['a', 'c']);
    expect(existsSync(b)).toBe(true);
    expect(existsSync(bPaths.marksFile)).toBe(true);
    // 当前工程（c）移不掉
    await expect(projects.forget(pc!.id)).rejects.toThrow(/当前打开的工程/);
    // 切走以后就能移除
    await projects.open(pa!.id);
    await projects.forget(pc!.id);
    // 只剩一个时移不掉
    await expect(projects.forget(pa!.id)).rejects.toThrow(/至少要留一个工程/);
    expect((await projects.list()).projects).toHaveLength(1);
  });

  it('列表里的张数和标记数：别的工程从它自己的文件里读，没有索引就是 null', async () => {
    const a = path.join(tmp, 'a');
    const b = path.join(tmp, 'b');
    mkdirSync(a);
    mkdirSync(b);
    const projects = createProjects({ stateDir, now: clock() });
    await projects.create(a);
    await projects.create(b);
    // 给 b 造索引和标记：3 张照片，1 张保留、1 张删除
    const bPaths = pathsFor(stateDir, namespace(b));
    mkdirSync(bPaths.cacheDir, { recursive: true });
    writeFileSync(bPaths.indexFile, JSON.stringify({ version: 1, photos: [{}, {}, {}] }));
    mkdirSync(path.dirname(bPaths.marksFile), { recursive: true });
    writeFileSync(
      bPaths.marksFile,
      JSON.stringify({
        version: 1,
        marks: {
          x: { mark: 'keep', by: '测试', at: '2026-12-05T00:00:00.000Z' },
          y: { mark: 'reject', by: '测试', at: '2026-12-05T00:00:00.000Z' },
          z: { mark: 'keep', by: '测试', at: '2026-12-05T00:00:00.000Z' },
        },
      }),
    );
    const list = await projects.list();
    expect(list.projects.find((p) => p.name === 'b')).toMatchObject({
      total: 3,
      keep: 2,
      reject: 1,
    });
    expect(list.projects.find((p) => p.name === 'a')).toMatchObject({
      total: null,
      keep: 0,
      reject: 0,
    });
  });

  it('启动：打开上次用的工程；它找不到就打开第一个找得到的；都找不到就空着', async () => {
    const a = path.join(tmp, 'a');
    const c = path.join(tmp, 'c');
    mkdirSync(a);
    mkdirSync(c);
    const first = createProjects({ stateDir, now: clock() });
    await first.create(a);
    await first.create(c);
    // 模拟重启：新实例读同一个 projects.json，打开的还是 c
    const second = createProjects({ stateDir, now: clock() });
    await second.startup(makeConfig());
    expect(second.active()!.name).toBe('c');
    // c 的文件夹没了 → 打开第一个找得到的（a）
    rmSync(c, { recursive: true, force: true });
    const third = createProjects({ stateDir, now: clock() });
    await third.startup(makeConfig());
    expect(third.active()!.name).toBe('a');
    // 全都找不到 → 空着，谁也不是当前
    rmSync(a, { recursive: true, force: true });
    const fourth = createProjects({ stateDir, now: clock() });
    await fourth.startup(makeConfig());
    expect(fourth.active()).toBeNull();
    expect((await fourth.list()).active).toBeNull();
  });

  it('启动带 --root：打开这个文件夹的工程，没有就新建（筛选结果按时间戳规则）；列表里已有时不新建，--out 不记进去', async () => {
    const root = path.join(tmp, '出行');
    mkdirSync(root);
    const first = createProjects({ stateDir, now: clock() });
    await first.startup(makeConfig({ cliRoot: root }));
    expect(first.active()!.name).toBe('出行');
    expect(first.active()!.outputDir).toBe(path.join(tmp, '20261205-2035 出行 筛选结果'));
    // 重启再给 --root：打开已有的工程，不新建；--out 只对这一次运行生效，不改列表
    const second = createProjects({ stateDir, now: clock() });
    await second.startup(makeConfig({ cliRoot: root, cliOut: path.join(tmp, '别处') }));
    expect((await second.list()).projects).toHaveLength(1);
    expect(second.active()!.outputDir).toBe(path.join(tmp, '20261205-2035 出行 筛选结果'));
    // 全新的状态目录 + --root + --out：随新建的工程一起记进去
    const state2 = path.join(tmp, 'state2');
    const third = createProjects({ stateDir: state2, now: clock() });
    await third.startup(makeConfig({ cliRoot: root, cliOut: path.join(tmp, '别处') }));
    expect(third.active()!.outputDir).toBe(path.join(tmp, '别处'));
  });

  it('打开这一步没成功（比如正在整理照片）：列表、当前工程、projects.json 都不变', async () => {
    const a = path.join(tmp, 'a');
    const b = path.join(tmp, 'b');
    const c = path.join(tmp, 'c');
    for (const dir of [a, b, c]) {
      mkdirSync(dir);
    }
    let refused = false;
    const projects = createProjects({
      stateDir,
      now: clock(),
      activate: async () => {
        if (refused) {
          throw new Error('正在整理照片');
        }
      },
    });
    const file = path.join(stateDir, 'projects.json');
    await projects.create(a);
    const before = readFileSync(file, 'utf8');
    const beforeList = await projects.list();

    refused = true;
    // 新建：打不开就不加进列表
    await expect(projects.create(b)).rejects.toThrow('正在整理照片');
    expect(await projects.list()).toEqual(beforeList);
    expect(readFileSync(file, 'utf8')).toBe(before);

    refused = false;
    await projects.create(c);
    const atC = readFileSync(file, 'utf8');
    refused = true;
    // 切换：切不过去时当前工程不变（还是 c）
    await expect(projects.open(beforeList.projects[0]!.id)).rejects.toThrow('正在整理照片');
    const after = await projects.list();
    expect(after.active).toBe(after.projects.find((project) => project.name === 'c')!.id);
    expect(projects.active()!.name).toBe('c');
    expect(readFileSync(file, 'utf8')).toBe(atC);
  });

  it('切换到当前工程本身：什么都不做，不重新打开一遍', async () => {
    const a = path.join(tmp, 'a');
    const b = path.join(tmp, 'b');
    mkdirSync(a);
    mkdirSync(b);
    const activated: string[] = [];
    const projects = createProjects({
      stateDir,
      now: clock(),
      activate: async (project) => {
        activated.push(project.name);
      },
    });
    await projects.create(a);
    await projects.create(b);
    expect(activated).toEqual(['a', 'b']);
    const before = readFileSync(path.join(stateDir, 'projects.json'), 'utf8');
    const list = await projects.open(projects.active()!.id);
    expect(activated).toEqual(['a', 'b']);
    expect(list.active).toBe(projects.active()!.id);
    expect(readFileSync(path.join(stateDir, 'projects.json'), 'utf8')).toBe(before);
  });
});
