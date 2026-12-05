import type { Stats } from 'node:fs';
import { copyFile, mkdir, rename, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import type {
  ApplyError,
  ApplyItem,
  ApplyRequest,
  ApplyResult,
  KeepMode,
  Marks,
} from '../shared/types';
import type { IndexedPhoto, Indexer } from './indexer';
import type { MarkStore } from './marks';
import { writeFileAtomic } from './storage';

export interface ApplyDeps {
  indexer: Indexer;
  marks: MarkStore;
  photoRoot: string;
  outputDir: string;
}

export interface Apply {
  /** 按标记整理照片。没给的参数取默认值，其中 dryRun 默认是 true：只算不写。 */
  run(request?: Partial<ApplyRequest>): Promise<ApplyResult>;
}

const KEEP_DIR = '保留';
const REJECT_DIR = '待删除';
const CSV_NAME = '筛选清单.csv';

/** 默认：保留的复制过去，删除的移过去，不写盘。 */
const DEFAULTS: ApplyRequest = { keepMode: 'copy', moveRejects: true, dryRun: true };

/** 目标文件名：默认用原文件名；重名的加父目录名作前缀，还重名就再往上加，最后用 id 区分。 */
export function targetNames(photos: readonly IndexedPhoto[]): Map<string, string> {
  let names = new Map(photos.map((photo) => [photo.id, photo.name] as const));
  for (let level = 0; ; level++) {
    // Windows 不分大小写，所以按小写比
    const groups = new Map<string, IndexedPhoto[]>();
    for (const photo of photos) {
      const key = names.get(photo.id)!.toLowerCase();
      groups.set(key, [...(groups.get(key) ?? []), photo]);
    }
    const clashes = [...groups.values()].filter((group) => group.length > 1);
    if (clashes.length === 0) {
      return names;
    }
    const next = new Map(names);
    let progressed = false;
    for (const group of clashes) {
      for (const photo of group) {
        const parent = photo.rel.split('/').slice(0, -1).reverse()[level];
        if (parent !== undefined) {
          next.set(photo.id, `${parent}_${names.get(photo.id)}`);
          progressed = true;
        }
      }
    }
    if (progressed) {
      names = next;
      continue;
    }
    // 目录名都用完了还重名：前面加 id
    for (const group of clashes) {
      for (const photo of group) {
        next.set(photo.id, `${photo.id}_${names.get(photo.id)}`);
      }
    }
    return next;
  }
}

/** 两个路径在不在同一个磁盘上。Windows 的盘符不分大小写。 */
export function sameDisk(a: string, b: string): boolean {
  const root = (file: string) => {
    const value = path.parse(file).root;
    return process.platform === 'win32' ? value.toLowerCase() : value;
  };
  return root(a) === root(b);
}

/** CSV 的一格：有逗号、引号或换行就加引号，引号写两遍 */
function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** 清单内容：表头 file,takenAt,mark,by，UTF-8 带 BOM，Excel 直接打开不乱码 */
function csvText(rows: readonly (readonly string[])[]): string {
  return `\uFEFF${['file,takenAt,mark,by', ...rows.map((row) => row.map(csvCell).join(','))].join('\r\n')}\r\n`;
}

/** 一张一张地复制或移动。某一张出问题记下来，不影响其它照片。 */
async function runAll(
  todo: readonly { item: ApplyItem; source: Stats }[],
  result: ApplyResult,
  errors: ApplyError[],
): Promise<void> {
  for (const { item, source } of todo) {
    try {
      if (item.action === 'copy') {
        await copyFile(item.from, item.to);
        // 复制不带修改时间，这里照原文件补上
        await utimes(item.to, source.atime, source.mtime);
        result.copied++;
      } else {
        await rename(item.from, item.to);
        result.moved++;
      }
    } catch (error) {
      errors.push({ id: item.id, action: item.action, error: (error as Error).message });
    }
  }
}

/**
 * 应用筛选：把"保留"的照片放进 筛选结果/保留/（默认复制，也可以移动），
 * 把"删除"的照片移到 筛选结果/待删除/，再导出一份清单。
 * 工具没有任何物理删除动作。移动只在同一个磁盘内做（就是改名），随时可以移回。
 */
export function createApply(deps: ApplyDeps): Apply {
  return {
    async run(request = {}) {
      const { keepMode, moveRejects, dryRun } = { ...DEFAULTS, ...request };
      const marks: Marks = deps.marks.all();
      const photos = deps.indexer.listPhotos().filter((photo) => marks[photo.id]);
      const names = targetNames(photos);
      const plan: ApplyItem[] = [];
      const errors: ApplyError[] = [];
      const todo: { item: ApplyItem; source: Stats }[] = [];

      for (const photo of photos) {
        const mark = marks[photo.id]!.mark;
        const action: KeepMode = mark === 'keep' ? keepMode : 'move';
        if (mark === 'reject' && !moveRejects) {
          continue;
        }
        const item: ApplyItem = {
          id: photo.id,
          action,
          from:
            deps.indexer.originalPath(photo.id) ??
            path.join(deps.photoRoot, ...photo.rel.split('/')),
          to: path.join(
            deps.outputDir,
            mark === 'keep' ? KEEP_DIR : REJECT_DIR,
            names.get(photo.id)!,
          ),
          skipped: false,
        };
        const source = await stat(item.from).catch(() => undefined);
        const target = await stat(item.to).catch(() => undefined);
        if (!source) {
          // 原文件不在了：已经在目标位置就算上次做过，否则记一笔
          if (target) {
            plan.push({ ...item, skipped: true });
          } else {
            errors.push({ id: item.id, action, error: '原文件找不到了' });
          }
        } else if (target && target.size === source.size) {
          plan.push({ ...item, skipped: true });
        } else if (target && action === 'move') {
          errors.push({
            id: item.id,
            action,
            error: '目标位置已经有一个同名但内容不同的文件，没有覆盖',
          });
        } else if (action === 'move' && !sameDisk(item.from, item.to)) {
          errors.push({
            id: item.id,
            action,
            error:
              '照片目录和筛选结果不在同一个磁盘上，没法移动。可以改成复制，或者把筛选结果放到同一个磁盘。',
          });
        } else {
          plan.push(item);
          todo.push({ item, source });
        }
      }

      const result: ApplyResult = {
        dryRun,
        plan,
        copied: 0,
        moved: 0,
        skipped: plan.filter((item) => item.skipped).length,
        errors,
      };
      if (dryRun) {
        return result;
      }

      await mkdir(path.join(deps.outputDir, KEEP_DIR), { recursive: true });
      await mkdir(path.join(deps.outputDir, REJECT_DIR), { recursive: true });
      const moves = todo.some(({ item }) => item.action === 'move');
      if (moves) {
        // 照片正被后台读取（生成缩略图等）的时候 Windows 不让改名：先让后台停下来
        await deps.indexer.pause();
      }
      try {
        await runAll(todo, result, errors);
      } finally {
        if (moves) {
          deps.indexer.resume();
        }
      }

      // 清单列出每张标过的照片：没动的"删除"也在里面
      const rows = photos.map((photo) => {
        const entry = marks[photo.id]!;
        return [photo.rel, photo.takenAt, entry.mark, entry.by];
      });
      await writeFileAtomic(
        path.join(deps.outputDir, CSV_NAME),
        new TextEncoder().encode(csvText(rows)),
      );
      return result;
    },
  };
}
