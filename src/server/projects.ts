import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import {
  PROJECT_ID_LENGTH,
  PROJECT_RESULT_SUFFIX,
  PROJECTS_FILE,
  PROJECTS_VERSION,
} from '../shared/constants';
import type { Project, ProjectList, ProjectSummary } from '../shared/types';
import type { Config } from './config';
import {
  isInside,
  namespace,
  normalizeAbsPath,
  pathsFor,
  readJson,
  readJsonStrict,
  writeJsonAtomic,
} from './storage';

/** 参数不合法，或者现在做不了：接口层把它转成 400，带上这条说明 */
export class ProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectError';
  }
}

/** 没有这个工程：接口层把它转成 404 */
export class ProjectNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectNotFoundError';
  }
}

export interface ProjectsOptions {
  stateDir: string;
  /** 测试时固定时间用；时间戳和各个时刻都从它来 */
  now?: () => Date;
  /**
   * "打开这个工程"时真正要做的事（切换 workspace）。在改动列表之前调用：
   * 它拒绝了（正在整理照片、标记文件坏了），列表和当前工程都原样不动。
   */
  activate?: (project: Project) => Promise<void>;
}

export interface Projects {
  /** 列表。missing、张数、标记数都是当场算的：当前打开的工程由接口层用活数据盖掉 */
  list(): Promise<ProjectList>;
  /** 新建并切换过去。规则不满足时抛 ProjectError */
  create(photoRoot: string, outputDir?: string): Promise<ProjectList>;
  /**
   * 切换过去。没有这个工程抛 ProjectNotFoundError，文件夹找不到抛 ProjectError。
   * 它已经是当前工程时什么都不做。
   */
  open(id: string): Promise<ProjectList>;
  /** 从列表移除。不删任何文件：照片、标记、筛选结果、缓存都原样留着 */
  forget(id: string): Promise<ProjectList>;
  /** 启动时决定打开哪个工程：--root 优先，然后是第一次运行的迁移、上次的那个 */
  startup(config: Config): Promise<void>;
  /** 当前打开的工程；一个都没打开时是 null */
  active(): Project | null;
}

/** projects.json 的形状 */
interface ProjectsFile {
  version: number;
  activeId: string | null;
  projects: Project[];
}

const randomId = (): string =>
  randomBytes(Math.ceil(PROJECT_ID_LENGTH / 2))
    .toString('hex')
    .slice(0, PROJECT_ID_LENGTH);

/** 本地时间的"年年年年月月日日-时时分分" */
function timestamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}` +
    `-${two(date.getHours())}${two(date.getMinutes())}`
  );
}

/**
 * 工程列表的读写和规则。规则部分不依赖别的模块，也不碰全局状态，可以单独测试。
 * 打开工程之后真正把索引、标记、整理收起来的事归 workspace 管。
 */
export function createProjects(options: ProjectsOptions): Projects {
  const stateDir = path.resolve(options.stateDir);
  const now = options.now ?? (() => new Date());
  const file = path.join(stateDir, PROJECTS_FILE);
  const activate = options.activate ?? (async () => undefined);
  let records: Project[] = [];
  // projects.json 里记的"上次用的"；打开过但都找不到时它还在，文件夹回来就能再打开
  let storedActiveId: string | null = null;
  // 现在真的打开着的那个；列表接口的 active 用它
  let openedId: string | null = null;

  const load = (): boolean => {
    const raw = readJsonStrict(file) as Partial<ProjectsFile> | undefined;
    if (raw === undefined) {
      return false;
    }
    if (
      typeof raw !== 'object' ||
      raw.version !== PROJECTS_VERSION ||
      !Array.isArray(raw.projects)
    ) {
      throw new Error(
        `${file} 的内容不像工程列表（应该形如 {"version": 1, "activeId": ..., "projects": [...]}）。` +
          '请手动修复，或者把它移走后再启动。',
      );
    }
    records = (raw.projects ?? []).filter(
      (item): item is Project =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Project).id === 'string' &&
        typeof (item as Project).photoRoot === 'string',
    );
    storedActiveId = typeof raw.activeId === 'string' ? raw.activeId : null;
    return true;
  };

  const save = (): Promise<void> =>
    writeJsonAtomic(file, {
      version: PROJECTS_VERSION,
      activeId: storedActiveId,
      projects: records,
    });

  const folderExists = async (dir: string): Promise<boolean> =>
    (await stat(dir).catch(() => undefined))?.isDirectory() === true;

  const sameFolder = (a: string, b: string): boolean => normalizeAbsPath(a) === normalizeAbsPath(b);
  const byId = (id: string): Project | undefined => records.find((record) => record.id === id);

  /** 默认的筛选结果位置：照片文件夹旁边，`<时间戳> <文件夹名> 筛选结果`，重名加 -2、-3 */
  const defaultOutput = (photoRoot: string, at: Date): string => {
    const resolved = path.resolve(photoRoot);
    const base = path.join(
      path.dirname(resolved),
      `${timestamp(at)} ${path.basename(resolved)} ${PROJECT_RESULT_SUFFIX}`,
    );
    let candidate = base;
    for (let n = 2; existsSync(candidate); n++) {
      candidate = `${base}-${n}`;
    }
    return candidate;
  };

  /** 别的工程的张数和标记数：直接读它自己的索引和标记文件，读不到就当还没有 */
  const diskSummary = async (record: Project): Promise<ProjectSummary> => {
    if (!(await folderExists(record.photoRoot))) {
      return { ...record, missing: true, total: null, keep: 0, reject: 0 };
    }
    const paths = pathsFor(stateDir, namespace(record.photoRoot));
    const index = readJson(paths.indexFile) as { photos?: unknown[] } | undefined;
    const marks = readJson(paths.marksFile) as
      { marks?: Record<string, { mark?: string }> } | undefined;
    let keep = 0;
    let reject = 0;
    for (const entry of Object.values(marks?.marks ?? {})) {
      if (entry?.mark === 'keep') {
        keep++;
      } else if (entry?.mark === 'reject') {
        reject++;
      }
    }
    return {
      ...record,
      missing: false,
      total: Array.isArray(index?.photos) ? index.photos.length : null,
      keep,
      reject,
    };
  };

  const list = async (): Promise<ProjectList> => ({
    active: openedId,
    projects: await Promise.all(records.map(diskSummary)),
  });

  /** 记下"现在打开的是它"，写盘 */
  const markOpened = async (record: Project): Promise<void> => {
    storedActiveId = record.id;
    openedId = record.id;
    record.lastOpenedAt = now().toISOString();
    await save();
  };

  const create = async (photoRoot: string, outputDir?: string): Promise<ProjectList> => {
    const root = path.resolve(photoRoot);
    if (!(await folderExists(root))) {
      throw new ProjectError(`文件夹不存在或不是文件夹：${root}`);
    }
    const existing = records.find((record) => sameFolder(record.photoRoot, root));
    if (existing) {
      throw new ProjectError(`这个文件夹已经是工程了：${existing.name}`);
    }
    if (isInside(root, stateDir) || normalizeAbsPath(root) === normalizeAbsPath(stateDir)) {
      throw new ProjectError(`状态目录不能在照片文件夹里面：${stateDir}`);
    }
    // 时间戳和记录时刻用同一个"现在"
    const at = now();
    let out: string;
    if (outputDir !== undefined) {
      out = path.resolve(outputDir);
      if (isInside(root, out) || normalizeAbsPath(root) === normalizeAbsPath(out)) {
        throw new ProjectError(`筛选结果文件夹不能在照片文件夹里面（原图只读）：${out}`);
      }
    } else {
      out = defaultOutput(root, at);
    }
    const createdAt = at.toISOString();
    const record: Project = {
      id: randomId(),
      name: path.basename(root),
      photoRoot: root,
      outputDir: out,
      createdAt,
      lastOpenedAt: createdAt,
    };
    // 先打开它；打不开（比如这个文件夹以前的标记文件坏了）就不加进列表
    await activate(record);
    records.push(record);
    await markOpened(record);
    return list();
  };

  const open = async (id: string): Promise<ProjectList> => {
    const record = byId(id);
    if (!record) {
      throw new ProjectNotFoundError(`没有这个工程：${id}`);
    }
    if (!(await folderExists(record.photoRoot))) {
      throw new ProjectError(`找不到文件夹：${record.photoRoot}`);
    }
    if (id !== openedId) {
      await activate(record);
      await markOpened(record);
    }
    return list();
  };

  const forget = async (id: string): Promise<ProjectList> => {
    if (!byId(id)) {
      throw new ProjectNotFoundError(`没有这个工程：${id}`);
    }
    if (records.length <= 1) {
      throw new ProjectError('列表里至少要留一个工程');
    }
    if (id === openedId) {
      throw new ProjectError('当前打开的工程不能移除，先切到别的工程');
    }
    records = records.filter((record) => record.id !== id);
    await save();
    return list();
  };

  const startup = async (config: Config): Promise<void> => {
    const hasList = load();
    if (config.cliRoot !== undefined) {
      const found = records.find((record) => sameFolder(record.photoRoot, config.cliRoot!));
      // 列表里没有就新建一个；随 --root 新建时 --out 一起记进去，没给就按时间戳规则
      await (found ? open(found.id) : create(config.cliRoot, config.cliOut));
      return;
    }
    if (!hasList) {
      // 第一次运行：配置里的照片目录变成第一个工程，筛选结果沿用配置，不套时间戳规则
      const at = now().toISOString();
      const record: Project = {
        id: randomId(),
        name: path.basename(config.photoRoot),
        photoRoot: path.resolve(config.photoRoot),
        outputDir: path.resolve(config.outputDir),
        createdAt: at,
        lastOpenedAt: at,
      };
      await activate(record);
      records.push(record);
      await markOpened(record);
      return;
    }
    // 上次用的优先，然后按列表顺序找第一个找得到的；都找不到就空着
    const order = [...new Set([storedActiveId, ...records.map((record) => record.id)])].filter(
      (id): id is string => id !== null,
    );
    for (const id of order) {
      const record = byId(id);
      if (record && (await folderExists(record.photoRoot))) {
        await open(id);
        return;
      }
    }
    openedId = null;
  };

  return {
    list,
    create,
    open,
    forget,
    startup,
    active: () => (openedId === null ? null : (byId(openedId) ?? null)),
  };
}
