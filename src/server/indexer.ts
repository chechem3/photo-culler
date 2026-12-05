import { mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { PREVIEW_SIZES, type PreviewSize, QUEUE_CONCURRENCY } from '../shared/constants';
import type { PhotoDto, Progress } from '../shared/types';
import { type PhotoMeta, feature16, makePreview, makeThumb, readMeta } from './images';
import { sortByTime } from './grouping';
import {
  isInside,
  normalizeRel,
  pathsFor,
  photoId,
  readJson,
  writeJsonAtomic,
  writeFileAtomic,
} from './storage';

export interface IndexerOptions {
  /** 照片目录，绝对路径 */
  photoRoot: string;
  /** 不扫描的目录（输出目录、状态目录），绝对路径 */
  excludedDirs: string[];
  stateDir: string;
  namespace: string;
  /** 进度有变化时调用，用来广播给页面 */
  onProgress?: (progress: Progress) => void;
}

/** 索引里的照片：接口给页面的字段，加上相似度特征（256 字节的 base64）。 */
export interface IndexedPhoto extends PhotoDto {
  feature?: string;
}

type TaskKind = 'feature' | 'thumb' | 'preview1600' | 'preview3200';

interface Task {
  kind: TaskKind;
  id: string;
  /** 0 是页面正在等的；1、2、3 是后台的特征、缩略图、预览图 */
  priority: number;
  seq: number;
  done: () => void;
}

interface Entry {
  photo: IndexedPhoto;
  /** 解码后的特征，分组时直接用 */
  feature?: Buffer;
  abs: string;
  /** 这次运行里哪几步处理失败过，不再重试 */
  failed: Set<TaskKind>;
  /** 这个对象对应的文件已经变了（被 put 换掉），正在处理它的任务要作废 */
  stale: boolean;
}

/** 索引文件的形状 */
interface IndexFile {
  version: number;
  photos: IndexedPhoto[];
}

const INDEX_VERSION = 1;
const KIND_NAME: Record<TaskKind, string> = {
  feature: '特征',
  thumb: '缩略图',
  preview1600: '预览图',
  preview3200: '预览图',
};

async function mapLimit<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        await fn(items[index] as T);
      }
    }),
  );
}

/**
 * 索引器：扫描照片目录，维护索引和派生图（特征、缩略图、预览图）。
 * 后台按"特征 → 缩略图 → 预览图"的顺序处理；页面正在请求的图片插到最前面。
 */
export function createIndexer(options: IndexerOptions): Indexer {
  const photoRoot = path.resolve(options.photoRoot);
  const excluded = options.excludedDirs.map((dir) => path.resolve(dir));
  const paths = pathsFor(options.stateDir, options.namespace);
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Task>();
  const running = new Map<string, Promise<void>>();
  // 做到一半发现文件换过了的任务，做完后按这个优先级重做一次
  const rerun = new Map<string, number>();
  // 缓存目录里现成的文件名，每次扫描时从磁盘读一次
  let thumbFiles = new Set<string>();
  let previewFiles = new Set<string>();
  let sortedCache: Entry[] | undefined;
  let scanned = false;
  let closing = false;
  // 暂停时不开新任务：整理照片要移动文件，文件被读着的时候 Windows 不让改名。
  // 可以嵌套：暂停几次就要恢复几次
  let pauseDepth = 0;
  const drainWaiters: (() => void)[] = [];
  let ignored = 0;
  let seq = 0;
  let scanChain: Promise<unknown> = Promise.resolve();
  let saveChain: Promise<void> = Promise.resolve();
  let saveTimer: NodeJS.Timeout | undefined;
  // 改动计数，和上次成功保存时的计数：两者相等就不用写盘
  let changes = 0;
  let savedAt = 0;
  let lastEmit = 0;

  const thumbName = (id: string) => `${id}.jpg`;
  const previewName = (id: string, size: PreviewSize) => `${id}-${size}.jpg`;
  const taskKey = (kind: TaskKind, id: string) => `${kind}:${id}`;
  const log = (message: string) => console.error(`[索引] ${message}`);

  function sorted(): Entry[] {
    if (!sortedCache) {
      const keyed = [...entries.values()].map((entry) => ({
        entry,
        id: entry.photo.id,
        rel: entry.photo.rel,
        takenAt: entry.photo.takenAt,
      }));
      sortedCache = sortByTime(keyed).map((item) => item.entry);
    }
    return sortedCache;
  }

  function progress(): Progress {
    let indexed = 0;
    let thumbs = 0;
    let previews = 0;
    let failed = 0;
    for (const entry of entries.values()) {
      const { id } = entry.photo;
      if (entry.feature) {
        indexed++;
      }
      if (thumbFiles.has(thumbName(id))) {
        thumbs++;
      }
      if (previewFiles.has(previewName(id, 1600))) {
        previews++;
      }
      if (entry.failed.size > 0) {
        failed++;
      }
    }
    return {
      total: entries.size,
      indexed,
      thumbs,
      previews,
      failed,
      done: scanned && pending.size === 0 && running.size === 0,
    };
  }

  function emitProgress(force = false): void {
    const now = Date.now();
    if (!force && now - lastEmit < 150) {
      return;
    }
    lastEmit = now;
    options.onProgress?.(progress());
  }

  /** 存索引。几次调用排成一队，不会同时写同一个文件；不会失败（失败只记日志）。 */
  function save(): Promise<void> {
    const run = saveChain
      .then(async () => {
        if (savedAt === changes) {
          return;
        }
        const snapshot = changes;
        const file: IndexFile = { version: INDEX_VERSION, photos: sorted().map((e) => e.photo) };
        await writeJsonAtomic(paths.indexFile, file);
        savedAt = snapshot;
      })
      .catch((error: Error) => log(`索引没保存成功：${error.message}`));
    saveChain = run;
    return run;
  }

  /** 处理完一个任务后隔一小会儿再存索引，别每张照片都写一次盘 */
  function scheduleSave(): void {
    changes++;
    if (saveTimer) {
      return;
    }
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void save();
    }, 1000);
    saveTimer.unref();
  }

  function put(photo: IndexedPhoto): void {
    // 换掉旧记录前先标记：正在处理旧文件的任务做完后不能采用结果，要重做
    const old = entries.get(photo.id);
    if (old) {
      old.stale = true;
    }
    entries.set(photo.id, {
      photo,
      feature: photo.feature ? Buffer.from(photo.feature, 'base64') : undefined,
      abs: path.join(photoRoot, ...photo.rel.split('/')),
      failed: new Set(),
      stale: false,
    });
    sortedCache = undefined;
  }

  /** 排上一个任务。返回的 Promise 在这个任务做完时结束（已经在排队或在做就跟着它）。 */
  function ensure(kind: TaskKind, id: string, priority: number): Promise<void> {
    const entry = entries.get(id);
    if (!entry || closing || entry.failed.has(kind)) {
      return Promise.resolve();
    }
    const key = taskKey(kind, id);
    const inFlight = running.get(key);
    if (inFlight) {
      return inFlight;
    }
    const queued = pending.get(key);
    if (queued) {
      queued.priority = Math.min(queued.priority, priority);
      return new Promise<void>((resolve) => {
        const earlier = queued.done;
        queued.done = () => {
          earlier();
          resolve();
        };
      });
    }
    let notify = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      notify = resolve;
    });
    pending.set(key, { kind, id, priority, seq: seq++, done: notify });
    pump();
    return promise;
  }

  /** 挑下一个要做的任务：优先级小的先做，同级别先来先做 */
  function takeNext(): Task | undefined {
    let best: Task | undefined;
    let bestKey = '';
    for (const [key, task] of pending) {
      const better =
        !best ||
        task.priority < best.priority ||
        (task.priority === best.priority && task.seq < best.seq);
      if (better) {
        best = task;
        bestKey = key;
      }
    }
    if (best) {
      pending.delete(bestKey);
    }
    return best;
  }

  function pump(): void {
    while (pauseDepth === 0 && running.size < QUEUE_CONCURRENCY) {
      const task = takeNext();
      if (!task) {
        return;
      }
      const key = taskKey(task.kind, task.id);
      const job = runTask(task)
        .catch((error: Error) => log(`任务出错：${error.message}`))
        .finally(() => {
          running.delete(key);
          if (running.size === 0) {
            for (const wake of drainWaiters.splice(0)) {
              wake();
            }
          }
          // 做的时候文件被换过了：给新的那份重做一次
          const again = rerun.get(key);
          if (again !== undefined) {
            rerun.delete(key);
            void ensure(task.kind, task.id, again);
          }
          if (pending.size === 0 && running.size === 0) {
            // 队列跑空了：把索引落盘，并把"已完成"告诉页面
            void save();
            emitProgress(true);
          } else {
            emitProgress();
          }
          pump();
        })
        .catch((error: Error) => log(`任务收尾出错：${error.message}`));
      running.set(key, job);
    }
  }

  /** 一步做完后检查：这期间文件是不是被换过了 */
  function staleAfter(entry: Entry, task: Task): boolean {
    if (!entry.stale) {
      return false;
    }
    rerun.set(taskKey(task.kind, task.id), task.priority);
    return true;
  }

  async function runTask(task: Task): Promise<void> {
    const entry = entries.get(task.id);
    try {
      if (!entry || closing) {
        return;
      }
      const { id } = entry.photo;
      if (task.kind === 'feature') {
        const feature = await feature16(entry.abs);
        if (staleAfter(entry, task)) {
          return;
        }
        entry.feature = feature;
        entry.photo.feature = feature.toString('base64');
        // 特征有了，这张的缩略图和预览图就可以排进后台了
        void ensure('thumb', id, 2);
        void ensure('preview1600', id, 3);
      } else if (task.kind === 'thumb') {
        const data = await makeThumb(entry.abs);
        if (staleAfter(entry, task)) {
          return;
        }
        await mkdir(paths.thumbsDir, { recursive: true });
        await writeFileAtomic(path.join(paths.thumbsDir, thumbName(id)), data);
        thumbFiles.add(thumbName(id));
      } else {
        const size: PreviewSize = task.kind === 'preview1600' ? 1600 : 3200;
        const data = await makePreview(entry.abs, size);
        if (staleAfter(entry, task)) {
          return;
        }
        await mkdir(paths.previewsDir, { recursive: true });
        await writeFileAtomic(path.join(paths.previewsDir, previewName(id, size)), data);
        previewFiles.add(previewName(id, size));
      }
    } catch (error) {
      entry?.failed.add(task.kind);
      log(
        `${entry?.photo.rel ?? task.id} 的${KIND_NAME[task.kind]}没生成出来：${(error as Error).message}`,
      );
    } finally {
      scheduleSave();
      task.done();
    }
  }

  /** 把后台该做的都排上队：先特征，再缩略图，最后 1600 预览。磁盘上已有的不重做。 */
  function enqueueBackground(): void {
    const list = [...entries.values()];
    for (const entry of list) {
      if (!entry.feature) {
        void ensure('feature', entry.photo.id, 1);
      }
    }
    for (const entry of list) {
      if (entry.feature && !thumbFiles.has(thumbName(entry.photo.id))) {
        void ensure('thumb', entry.photo.id, 2);
      }
    }
    for (const entry of list) {
      if (entry.feature && !previewFiles.has(previewName(entry.photo.id, 1600))) {
        void ensure('preview1600', entry.photo.id, 3);
      }
    }
  }

  async function loadIndex(): Promise<void> {
    const file = readJson(paths.indexFile) as IndexFile | undefined;
    if (file?.version !== INDEX_VERSION || !Array.isArray(file.photos)) {
      return;
    }
    for (const photo of file.photos) {
      if (typeof photo?.id === 'string' && typeof photo.rel === 'string') {
        put(photo);
      }
    }
  }

  async function readCacheDirs(): Promise<void> {
    thumbFiles = new Set(await readdir(paths.thumbsDir).catch(() => []));
    previewFiles = new Set(await readdir(paths.previewsDir).catch(() => []));
  }

  async function removeCacheFiles(id: string): Promise<void> {
    const files = [
      path.join(paths.thumbsDir, thumbName(id)),
      ...PREVIEW_SIZES.map((size) => path.join(paths.previewsDir, previewName(id, size))),
    ];
    for (const file of files) {
      await unlink(file).catch(() => undefined);
    }
  }

  /** 对照磁盘更新索引：新增、变更、消失 */
  async function reconcile(): Promise<void> {
    await readCacheDirs();
    const found = await readdir(photoRoot, { recursive: true, withFileTypes: true });
    const files: string[] = [];
    ignored = 0;
    for (const item of found) {
      if (!item.isFile()) {
        continue;
      }
      const abs = path.join(item.parentPath, item.name);
      if (excluded.some((dir) => isInside(dir, abs) || dir === abs)) {
        continue;
      }
      if (/\.jpe?g$/i.test(item.name)) {
        files.push(abs);
      } else {
        ignored++;
      }
    }

    const seen = new Set<string>();
    let changed = false;
    await mapLimit(files, 32, async (abs) => {
      const rel = normalizeRel(path.relative(photoRoot, abs));
      const id = photoId(rel);
      seen.add(id);
      const info = await stat(abs);
      const existing = entries.get(id);
      if (
        existing &&
        existing.photo.size === info.size &&
        existing.photo.mtimeMs === info.mtimeMs
      ) {
        return;
      }
      // 新照片，或者文件变过：重新读拍摄信息，派生图也要重做
      let meta: PhotoMeta;
      try {
        meta = await readMeta(abs, info.mtimeMs);
      } catch (error) {
        log(`${rel} 读不出拍摄信息：${(error as Error).message}`);
        meta = {
          width: 0,
          height: 0,
          orientation: 1,
          takenAt: new Date(info.mtimeMs).toISOString(),
          timeSource: 'mtime',
          exif: {},
        };
      }
      put({ id, rel, name: path.basename(rel), size: info.size, mtimeMs: info.mtimeMs, ...meta });
      if (existing) {
        // 文件变过：旧的派生图不能再用
        thumbFiles.delete(thumbName(id));
        for (const size of PREVIEW_SIZES) {
          previewFiles.delete(previewName(id, size));
        }
        await removeCacheFiles(id);
      }
      changed = true;
    });

    const vanished = [...entries.keys()].filter((id) => !seen.has(id));
    for (const id of vanished) {
      entries.delete(id);
      thumbFiles.delete(thumbName(id));
      for (const size of PREVIEW_SIZES) {
        previewFiles.delete(previewName(id, size));
      }
      await removeCacheFiles(id);
      changed = true;
    }
    if (vanished.length > 0) {
      sortedCache = undefined;
    }
    if (changed) {
      changes++;
      await save();
    }
  }

  async function scan(): Promise<void> {
    const run = scanChain.then(async () => {
      if (!scanned) {
        await loadIndex();
      }
      await reconcile();
      scanned = true;
      enqueueBackground();
      emitProgress(true);
    });
    scanChain = run.catch(() => undefined);
    await run;
  }

  return {
    scan,
    rescan: scan,

    listPhotos(): IndexedPhoto[] {
      return sorted().map((entry) => entry.photo);
    },

    progress,

    ignoredCount(): number {
      return ignored;
    },

    async thumb(id) {
      if (!entries.has(id)) {
        return undefined;
      }
      const name = thumbName(id);
      if (!thumbFiles.has(name)) {
        await ensure('thumb', id, 0);
      }
      return thumbFiles.has(name) ? readFile(path.join(paths.thumbsDir, name)) : undefined;
    },

    async preview(id, size) {
      if (!entries.has(id)) {
        return undefined;
      }
      const name = previewName(id, size);
      if (!previewFiles.has(name)) {
        await ensure(size === 1600 ? 'preview1600' : 'preview3200', id, 0);
      }
      return previewFiles.has(name) ? readFile(path.join(paths.previewsDir, name)) : undefined;
    },

    originalPath(id) {
      return entries.get(id)?.abs;
    },

    async pause() {
      pauseDepth++;
      if (pauseDepth > 1 || running.size === 0) {
        return;
      }
      await new Promise<void>((resolve) => {
        drainWaiters.push(resolve);
      });
    },

    resume() {
      if (pauseDepth > 0) {
        pauseDepth--;
      }
      pump();
    },

    async close() {
      closing = true;
      for (const task of pending.values()) {
        task.done();
      }
      pending.clear();
      await Promise.allSettled([...running.values()]);
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      await save();
    },
  };
}

export interface Indexer {
  /** 对照磁盘更新索引，并开始后台处理。第一次调用时先读上次的索引。 */
  scan(): Promise<void>;
  /** 再扫一遍，照片有增减时用 */
  rescan(): Promise<void>;
  /** 按拍摄时间排好的照片 */
  listPhotos(): IndexedPhoto[];
  progress(): Progress;
  /** 扫到但没当照片处理的文件（非 jpg）的数量 */
  ignoredCount(): number;
  /** 缩略图；还没有的话立刻生成。id 不认识或生成失败返回 undefined */
  thumb(id: string): Promise<Buffer | undefined>;
  /** 预览图，长边 1600 或 3200；还没有的话立刻生成 */
  preview(id: string, size: PreviewSize): Promise<Buffer | undefined>;
  /** 原图的绝对路径 */
  originalPath(id: string): string | undefined;
  /** 暂停后台处理：不再开始新任务，等在做的做完再返回 */
  pause(): Promise<void>;
  /** 恢复后台处理 */
  resume(): void;
  /** 停止后台处理并保存索引 */
  close(): Promise<void>;
}
