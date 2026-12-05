import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Progress } from '../src/shared/types';
import { createIndexer, type Indexer } from '../src/server/indexer';
import { photoId } from '../src/server/storage';
import { makeCorruptFile, makeJpeg } from './fixtures';

let root: string;
let state: string;
let cache: string;
const indexers: Indexer[] = [];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'pc-idx-'));
  state = path.join(root, '..', `${path.basename(root)}-state`);
  cache = path.join(state, 'cache', 'testns');
});

afterEach(async () => {
  for (const indexer of indexers.splice(0)) {
    await indexer.close();
  }
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

/** 拍摄时间都按 +08:00 记：第 0 秒是当地 2026-12-04 16:00:00 */
const WALL0 = Date.UTC(2026, 11, 4, 16, 0, 0);
/** 当地时间，ISO 的写法：2026-12-04T16:00:00 */
const isoWall = (seconds: number) => new Date(WALL0 + seconds * 1000).toISOString().slice(0, 19);
/** EXIF 里的写法：2026:12:04 16:00:00 */
const wallClock = (seconds: number) => isoWall(seconds).replace(/-/g, ':').replace('T', ' ');
/** 接口里看到的写法：2026-12-04T16:00:00+08:00 */
const expectedTakenAt = (seconds: number) => `${isoWall(seconds)}+08:00`;

async function putPhoto(
  rel: string,
  seconds: number,
  options: { width?: number; height?: number } = {},
): Promise<string> {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    await makeJpeg({
      width: options.width ?? 240,
      height: options.height ?? 160,
      takenAt: wallClock(seconds),
      offset: '+08:00',
    }),
  );
  return file;
}

/** 改一张照片的内容。sharp 读过的文件在 Windows 上不能直接覆盖，所以写成临时文件再改名。 */
async function replacePhoto(rel: string, data: Buffer): Promise<string> {
  const file = path.join(root, rel);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
  return file;
}

function create() {
  const indexer = createIndexer({
    photoRoot: root,
    excludedDirs: [],
    stateDir: state,
    namespace: 'testns',
  });
  indexers.push(indexer);
  return indexer;
}

/** 等后台队列跑完 */
async function settled(indexer: Indexer): Promise<Progress> {
  for (let i = 0; i < 1500; i++) {
    const progress = indexer.progress();
    if (progress.done) {
      return progress;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`后台队列没有跑完：${JSON.stringify(indexer.progress())}`);
}

describe('扫描', () => {
  it('递归找出 jpg，按拍摄时间排好，id 是相对路径算出来的', async () => {
    await putPhoto('b.jpg', 60);
    await putPhoto('a.jpg', 0);
    await putPhoto('nested/deep/c.JPG', 30);
    await putPhoto('d.JPEG', 90);
    writeFileSync(path.join(root, 'notes.txt'), 'not a photo');

    const indexer = create();
    await indexer.scan();
    const photos = indexer.listPhotos();

    const byTime = ['a.jpg', 'nested/deep/c.JPG', 'b.jpg', 'd.JPEG'];
    expect(photos.map((p) => p.rel)).toEqual(byTime);
    expect(photos.map((p) => p.id)).toEqual(byTime.map(photoId));
    expect(photos[0]).toMatchObject({
      name: 'a.jpg',
      width: 240,
      height: 160,
      orientation: 1,
      takenAt: expectedTakenAt(0),
      timeSource: 'exif',
      size: statSync(path.join(root, 'a.jpg')).size,
    });
    expect(indexer.ignoredCount()).toBe(1);
  });

  it('排除指定的目录', async () => {
    await putPhoto('photos/a.jpg', 0);
    await putPhoto('筛选结果/keep/a.jpg', 10);
    await putPhoto('.state/cache/a.jpg', 20);

    const indexer = createIndexer({
      photoRoot: root,
      excludedDirs: [path.join(root, '筛选结果'), path.join(root, '.state')],
      stateDir: state,
      namespace: 'testns',
    });
    indexers.push(indexer);
    await indexer.scan();
    expect(indexer.listPhotos().map((p) => p.rel)).toEqual(['photos/a.jpg']);
  });
});

describe('后台处理', () => {
  it('依次算出特征、缩略图和 1600 预览，然后报告完成', async () => {
    await putPhoto('a.jpg', 0);
    await putPhoto('b.jpg', 5);

    const indexer = create();
    await indexer.scan();
    expect(indexer.progress().done).toBe(false);

    const progress = await settled(indexer);
    expect(progress).toMatchObject({
      total: 2,
      indexed: 2,
      thumbs: 2,
      previews: 2,
      failed: 0,
      done: true,
    });

    const id = indexer.listPhotos()[0]!.id;
    expect(existsSync(path.join(cache, 'index.json'))).toBe(true);
    expect(existsSync(path.join(cache, 'thumbs', `${id}.jpg`))).toBe(true);
    expect(existsSync(path.join(cache, 'previews', `${id}-1600.jpg`))).toBe(true);
    expect(existsSync(path.join(cache, 'previews', `${id}-3200.jpg`))).toBe(false);
  });

  it('特征存成 256 字节的 base64', async () => {
    await putPhoto('a.jpg', 0);
    const indexer = create();
    await indexer.scan();
    await settled(indexer);
    const feature = indexer.listPhotos()[0]!.feature!;
    expect(Buffer.from(feature, 'base64')).toHaveLength(256);
  });

  it('坏文件算作失败，不拖住别的照片', async () => {
    await putPhoto('a.jpg', 0);
    writeFileSync(path.join(root, 'broken.jpg'), makeCorruptFile());

    const indexer = create();
    await indexer.scan();
    const photos = indexer.listPhotos();

    const progress = await settled(indexer);
    expect(progress).toMatchObject({ total: 2, failed: 1, done: true });
    expect(await indexer.thumb(photos.find((p) => p.rel === 'broken.jpg')!.id)).toBeUndefined();
    expect(await indexer.thumb(photos.find((p) => p.rel === 'a.jpg')!.id)).toBeDefined();
  });

  it('页面要一张还没生成的缩略图时，它插到后台任务前面先生成', async () => {
    const count = 16;
    for (let i = 0; i < count; i++) {
      await putPhoto(`p${String(i).padStart(2, '0')}.jpg`, i * 5, { width: 1600, height: 1067 });
    }
    const indexer = create();
    await indexer.scan();
    const last = indexer.listPhotos().at(-1)!;

    const thumb = await indexer.thumb(last.id);

    expect(thumb).toBeDefined();
    // 这张缩略图出来的时候特征还没全部算完，说明它没有被排在后台任务后面
    expect(indexer.progress().indexed).toBeLessThan(count);
    await settled(indexer);
  });
});

describe('取图', () => {
  it('缩略图和两级预览都是 JPEG，3200 的第一次用到时才生成', async () => {
    await putPhoto('a.jpg', 0);
    const indexer = create();
    await indexer.scan();
    await settled(indexer);
    const id = indexer.listPhotos()[0]!.id;
    const isJpeg = (data: Buffer) => [...data.subarray(0, 2)];

    expect(isJpeg((await indexer.thumb(id))!)).toEqual([0xff, 0xd8]);
    expect(isJpeg((await indexer.preview(id, 1600))!)).toEqual([0xff, 0xd8]);
    expect(existsSync(path.join(cache, 'previews', `${id}-3200.jpg`))).toBe(false);
    expect(isJpeg((await indexer.preview(id, 3200))!)).toEqual([0xff, 0xd8]);
    expect(existsSync(path.join(cache, 'previews', `${id}-3200.jpg`))).toBe(true);
  });

  it('原图路径指向照片目录里的文件', async () => {
    const file = await putPhoto('a.jpg', 0);
    const indexer = create();
    await indexer.scan();
    expect(indexer.originalPath(indexer.listPhotos()[0]!.id)).toBe(path.resolve(file));
  });

  it('id 不认识时一律返回 undefined', async () => {
    await putPhoto('a.jpg', 0);
    const indexer = create();
    await indexer.scan();
    expect(await indexer.thumb('nope')).toBeUndefined();
    expect(await indexer.preview('nope', 1600)).toBeUndefined();
    expect(indexer.originalPath('nope')).toBeUndefined();
  });

  it('缓存文件被删掉后会重新生成', async () => {
    await putPhoto('a.jpg', 0);
    const indexer = create();
    await indexer.scan();
    await settled(indexer);
    const id = indexer.listPhotos()[0]!.id;
    rmSync(path.join(cache, 'thumbs', `${id}.jpg`));

    await indexer.rescan();
    expect(await indexer.thumb(id)).toBeDefined();
    expect(existsSync(path.join(cache, 'thumbs', `${id}.jpg`))).toBe(true);
  });
});

describe('增量', () => {
  it('新增、修改、删除都能跟上，没动过的照片不重新处理', async () => {
    await putPhoto('a.jpg', 0);
    await putPhoto('b.jpg', 5);
    const indexer = create();
    await indexer.scan();
    await settled(indexer);
    const [a] = indexer.listPhotos();
    const thumbOf = (id: string) => path.join(cache, 'thumbs', `${id}.jpg`);
    const untouchedBefore = statSync(thumbOf(a!.id)).mtimeMs;

    // 新增一张
    await putPhoto('c.jpg', 9);
    // 修改一张：内容和修改时间都变了
    const file = await replacePhoto(
      'b.jpg',
      await makeJpeg({ width: 800, height: 533, takenAt: wallClock(5), offset: '+08:00' }),
    );
    const later = new Date(statSync(file).mtimeMs + 60_000);
    utimesSync(file, later, later);
    const changedId = photoId('b.jpg');
    const changedThumbBefore = statSync(thumbOf(changedId)).mtimeMs;

    await indexer.rescan();
    const progress = await settled(indexer);

    expect(progress).toMatchObject({ total: 3, indexed: 3, done: true });
    expect(indexer.listPhotos().map((p) => p.rel)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    // 没动过的 a：缩略图没重做
    expect(statSync(thumbOf(a!.id)).mtimeMs).toBe(untouchedBefore);
    // 改过的 b：缩略图重做了
    expect(statSync(thumbOf(changedId)).mtimeMs).not.toBe(changedThumbBefore);
    // 新增的 c：缩略图有了
    expect(existsSync(thumbOf(photoId('c.jpg')))).toBe(true);
  });

  it('照片没了就从索引里去掉，缓存也清掉', async () => {
    await putPhoto('a.jpg', 0);
    await putPhoto('b.jpg', 5);
    const indexer = create();
    await indexer.scan();
    await settled(indexer);
    const removedId = indexer.listPhotos()[0]!.id;

    rmSync(path.join(root, 'a.jpg'));
    await indexer.rescan();
    await settled(indexer);

    expect(indexer.listPhotos().map((p) => p.rel)).toEqual(['b.jpg']);
    expect(existsSync(path.join(cache, 'thumbs', `${removedId}.jpg`))).toBe(false);
  });

  it('重启后直接用上次的索引和缓存，不重新处理', async () => {
    await putPhoto('a.jpg', 0);
    await putPhoto('b.jpg', 5);
    const first = create();
    await first.scan();
    await settled(first);
    await first.close();
    indexers.pop();

    const thumbsDir = path.join(cache, 'thumbs');
    const mtimes = () =>
      readdirSync(thumbsDir)
        .sort()
        .map((name) => statSync(path.join(thumbsDir, name)).mtimeMs);
    const before = mtimes();

    const second = create();
    await second.scan();
    // 一启动就有上次的照片和特征
    expect(second.listPhotos().map((p) => p.rel)).toEqual(['a.jpg', 'b.jpg']);
    expect(Buffer.from(second.listPhotos()[0]!.feature!, 'base64')).toHaveLength(256);
    expect(await settled(second)).toMatchObject({ indexed: 2, thumbs: 2, previews: 2, done: true });
    expect(mtimes()).toEqual(before);
  });
});

describe('关闭', () => {
  it('close 之后后台任务停住，等着的请求有结果，索引已保存', async () => {
    for (let i = 0; i < 12; i++) {
      await putPhoto(`p${i}.jpg`, i, { width: 1600, height: 1067 });
    }
    const indexer = create();
    await indexer.scan();
    const waiting = indexer.thumb(indexer.listPhotos()[0]!.id);
    await indexer.close();
    // 等着取图的请求不会卡死
    await waiting;

    const saved = JSON.parse(readFileSync(path.join(cache, 'index.json'), 'utf8')) as {
      version: number;
      photos: unknown[];
    };
    expect(saved.version).toBe(1);
    expect(saved.photos).toHaveLength(12);

    // 关闭之后不再有新的缩略图落盘
    const thumbsDir = path.join(cache, 'thumbs');
    const countThumbs = () => (existsSync(thumbsDir) ? readdirSync(thumbsDir).length : 0);
    const rightAfterClose = countThumbs();
    expect(rightAfterClose).toBeLessThan(12);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(countThumbs()).toBe(rightAfterClose);
  });
});
