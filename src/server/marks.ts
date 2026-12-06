import type { Mark, MarkEntry, Marks } from '../shared/types';
import { pathsFor, readJsonStrict, writeJsonAtomic } from './storage';

export interface MarksOptions {
  stateDir: string;
  namespace: string;
}

export interface MarkStore {
  /** 全部标记的副本 */
  all(): Marks;
  /**
   * 给一批照片设标记，mark 为 null 是取消标记。同一张照片以最后一次操作为准。
   * 落盘之后才返回；返回这次动过的照片 id。
   */
  set(ids: string[], mark: Mark | null, by: string): Promise<string[]>;
  /** 等还没写完的都落了盘。收起这个工程之前（切换工程、退出）要用 */
  flush(): Promise<void>;
}

/** 标记文件的形状 */
interface MarksFile {
  version: number;
  marks: Marks;
}

const FILE_VERSION = 1;

function isEntry(value: unknown): value is MarkEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  return (
    (entry.mark === 'keep' || entry.mark === 'reject') &&
    typeof entry.by === 'string' &&
    typeof entry.at === 'string'
  );
}

/**
 * 标记的读写。标记是这个人的劳动成果，独立于缓存存放：清缓存不丢标记，
 * 文件坏了就报错，绝不悄悄清空。
 */
export function createMarks(options: MarksOptions): MarkStore {
  const file = pathsFor(options.stateDir, options.namespace).marksFile;
  const marks: Marks = {};
  // 几次写盘排成一队，后写的不会被先写的盖掉
  let writeChain: Promise<unknown> = Promise.resolve();

  const raw = readJsonStrict(file);
  if (raw !== undefined) {
    const stored = raw as Partial<MarksFile> | null;
    if (typeof stored !== 'object' || typeof stored?.marks !== 'object' || stored.marks === null) {
      throw new Error(
        `${file} 的内容不像标记文件（应该形如 {"version": 1, "marks": {...}}）。请手动修复，或者把它移走后再启动。`,
      );
    }
    for (const [id, entry] of Object.entries(stored.marks)) {
      if (isEntry(entry)) {
        marks[id] = { mark: entry.mark, by: entry.by, at: entry.at };
      } else {
        console.error(`[标记] ${file} 里 ${id} 这一条格式不对，已忽略：${JSON.stringify(entry)}`);
      }
    }
  }

  return {
    all() {
      return { ...marks };
    },

    set(ids, mark, by) {
      const run = writeChain.then(async () => {
        // 轮到这一次时再算新的状态，这样能看到前面几次写进去的
        const at = new Date().toISOString();
        const next: Marks = { ...marks };
        const changed: string[] = [];
        for (const id of new Set(ids)) {
          if (mark === null) {
            if (id in next) {
              delete next[id];
              changed.push(id);
            }
          } else {
            next[id] = { mark, by, at };
            changed.push(id);
          }
        }
        if (changed.length === 0) {
          return changed;
        }
        // 先落盘，成功后再改内存里的：写盘失败时两边保持一致
        await writeJsonAtomic(file, { version: FILE_VERSION, marks: next });
        for (const id of Object.keys(marks)) {
          delete marks[id];
        }
        Object.assign(marks, next);
        return changed;
      });
      writeChain = run.catch(() => undefined);
      return run;
    },

    flush() {
      return writeChain.then(() => undefined);
    },
  };
}
