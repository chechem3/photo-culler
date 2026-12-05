import type { Project, Progress } from '../shared/types';
import { type Apply, createApply } from './apply';
import { createIndexer, type Indexer } from './indexer';
import { createMarks, type MarkStore } from './marks';
import { namespace } from './storage';

/** 正在整理照片，现在不能切换工程。接口层把它转成 400。 */
export class WorkspaceBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceBusyError';
  }
}

/** 当前打开的工程，连同它自己的索引器、标记、整理 */
export interface OpenProject {
  project: Project;
  /** 缓存、标记文件、界面偏好用的名字空间：照片目录绝对路径的哈希 */
  namespace: string;
  indexer: Indexer;
  marks: MarkStore;
  apply: Apply;
}

export interface WorkspaceOptions {
  stateDir: string;
  /** 索引进度往外报 */
  events: { broadcast(type: 'progress', data: Progress): void };
  /** 这一刻是不是正在整理照片（"应用筛选"在写盘）。是的话不让切换工程 */
  applyRunning: () => boolean;
}

export interface Workspace {
  /** 当前打开的工程；一个都没打开时是 null */
  current(): OpenProject | null;
  /**
   * 切换到这个工程：收起旧的，建新的并开始扫描。切换排队，一次只切一个；
   * 正在整理照片时拒绝（抛 WorkspaceBusyError）。
   * 新的建不出来时（比如标记文件坏了）旧的原样留着。
   */
  open(project: Project): Promise<void>;
  /** 收起当前工程（服务要退出时） */
  close(): Promise<void>;
  /** 这一刻是不是正在整理照片 */
  busy(): boolean;
}

/** 整理照片的记账：接口层每次整理前后各记一笔，workspace 问它现在能不能切换工程。 */
export interface ApplyState {
  begin(): void;
  end(): void;
  running(): boolean;
}

export function createApplyState(): ApplyState {
  let count = 0;
  return {
    begin(): void {
      count++;
    },
    end(): void {
      count--;
    },
    running: (): boolean => count > 0,
  };
}

export function createWorkspace(options: WorkspaceOptions): Workspace {
  const stateDir = options.stateDir;
  let current: OpenProject | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  const build = (project: Project): OpenProject => {
    const ns = namespace(project.photoRoot);
    const indexer = createIndexer({
      photoRoot: project.photoRoot,
      excludedDirs: [project.outputDir, stateDir],
      stateDir,
      namespace: ns,
      onProgress: (progress) => options.events.broadcast('progress', progress),
    });
    const marks = createMarks({ stateDir, namespace: ns });
    const apply = createApply({
      indexer,
      marks,
      photoRoot: project.photoRoot,
      outputDir: project.outputDir,
    });
    return { project, namespace: ns, indexer, marks, apply };
  };

  /** 一次只做一个：排在前面的做完（或失败）再做这个 */
  const oneAtATime = <T>(task: () => Promise<T>): Promise<T> => {
    const run = chain.then(task);
    chain = run.catch(() => undefined);
    return run;
  };

  /** 收起一个工程：后台处理停下并保存索引，标记都落盘 */
  const shut = (open: OpenProject | null): Promise<unknown> =>
    Promise.all([open?.indexer.close(), open?.marks.flush()]);

  return {
    current: () => current,

    open: (project) =>
      oneAtATime(async () => {
        if (options.applyRunning()) {
          throw new WorkspaceBusyError('正在整理照片，等它做完再切换工程');
        }
        // 先把新的建出来：建不出来时旧的原样留着
        const next = build(project);
        const old = current;
        // 从这一刻起，请求看到的是"没有打开的工程"，不会再碰旧的那一套
        current = null;
        await shut(old);
        current = next;
        // 先把工程切过去再扫描照片：页面一刷新就能用，索引和缩略图在后台补齐
        void next.indexer.scan().catch((error: Error) => {
          console.error(`扫描照片目录出错：${error.message}`);
        });
      }),

    close: () =>
      oneAtATime(async () => {
        const old = current;
        current = null;
        await shut(old);
      }),

    busy: options.applyRunning,
  };
}
