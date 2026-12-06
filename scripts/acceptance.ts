/**
 * 验收脚本（npm run check）：照计划里的验收项，拿真实照片把整个工具过一遍。
 * 对应 photo_culler 的 AC-4 到 AC-15、AC-17、AC-18、AC-20，和 photo_culler_projects 的 AC-P1 到
 * AC-P7、AC-P9；AC-16、AC-19、AC-P8、AC-P10 是人工走查，步骤写在 README 里。
 *
 * 照片目录只读：状态和输出都放在临时目录里，跑完就删，不碰平时的标记和筛选结果。
 * 和计划记录的那批照片绑定的数字（张数、会话、分组的组数）写在前面的常量里；
 * 照片目录换过了，这些数字对不上时就只做通用的检查，并说明原因。
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import { promisify } from 'node:util';
import type {
  ApplyResult,
  LanStatus,
  Marks,
  PhotoDto,
  Progress,
  ProjectList,
  Session,
} from '../src/shared/types';
import { type Config, loadConfig, projectRoot } from '../src/server/config';
import { type RunningServer, startServer } from '../src/server/server';
import { namespace, pathsFor } from '../src/server/storage';
import { lanAddress, makeJpeg, readUntil, wallClock } from '../test/fixtures';

/** 计划里记录的那批照片（2026-12-05）：张数、各会话的张数、像素尺寸 */
const PLAN_COUNT = 624;
const PLAN_SESSIONS = [25, 22, 62, 34, 46, 7, 326, 102];
const PLAN_WIDTH = 6240;
const PLAN_HEIGHT = 4160;

class CheckFailed extends Error {}

class Skipped extends Error {}

function must(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new CheckFailed(message);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const execFileAsync = promisify(execFile);

interface Report {
  id: string;
  title: string;
  status: '通过' | '没通过' | '跳过';
  detail: string;
}
const report: Report[] = [];

/** 跑一项验收。没通过不影响后面的项，最后一起汇总。 */
async function run(id: string, title: string, body: () => Promise<string | void>) {
  try {
    const note = await body();
    report.push({ id, title, status: '通过', detail: note ?? '' });
    console.log(`✔ ${id} ${title}${note ? `—— ${note}` : ''}`);
  } catch (error) {
    if (error instanceof Skipped) {
      report.push({ id, title, status: '跳过', detail: error.message });
      console.log(`－ ${id} ${title}——跳过：${error.message}`);
      return;
    }
    const detail =
      error instanceof CheckFailed
        ? error.message
        : `脚本出错：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
    report.push({ id, title, status: '没通过', detail });
    console.log(`✘ ${id} ${title}——${detail}`);
  }
}

// ---- 小工具 ----

/** 服务地址后面接接口路径。地址带不带结尾的斜杠都行 */
const urlOf = (base: string, route: string) => `${base.replace(/\/+$/, '')}${route}`;

async function post(
  base: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(urlOf(base, route), {
    method: 'POST',
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function getJson<T>(base: string, route: string): Promise<T> {
  const res = await fetch(urlOf(base, route));
  must(res.ok, `GET ${route} 返回 ${res.status}`);
  return (await res.json()) as T;
}

async function timed<T>(action: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await action();
  return { value, ms: performance.now() - started };
}

/** 等照片清单不再是空的，返回清单和用了多少毫秒（从调用起算） */
async function waitPhotos(
  base: string,
  limitMs: number,
): Promise<{ photos: PhotoDto[]; ms: number }> {
  const started = performance.now();
  for (;;) {
    const photos = await getJson<PhotoDto[]>(base, '/api/photos');
    const ms = performance.now() - started;
    if (photos.length > 0) {
      return { photos, ms };
    }
    must(ms < limitMs, `照片清单 ${Math.round(ms)} 毫秒了还是空的`);
    await sleep(20);
  }
}

/** 等后台把照片都处理完 */
async function waitDone(
  base: string,
  limitMs: number,
): Promise<{ progress: Progress; ms: number }> {
  const started = performance.now();
  for (;;) {
    const progress = await getJson<Progress>(base, '/api/progress');
    const ms = performance.now() - started;
    if (progress.done) {
      return { progress, ms };
    }
    must(ms < limitMs, `后台处理 ${(ms / 1000).toFixed(0)} 秒还没做完`);
    await sleep(200);
  }
}

/** 一张图片响应：状态、类型和实际像素 */
async function imageOf(res: Response, what: string): Promise<{ width: number; height: number }> {
  must(res.status === 200, `${what}返回 ${res.status}`);
  must(res.headers.get('content-type')?.startsWith('image/jpeg'), `${what}不是 image/jpeg`);
  const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
  return { width: meta.width ?? 0, height: meta.height ?? 0 };
}

const longEdge = (image: { width: number; height: number }) => Math.max(image.width, image.height);

interface FileFact {
  rel: string;
  size: number;
}

/** 列出一个目录里的全部文件（相对路径、大小） */
async function listFiles(dir: string, prefix = ''): Promise<FileFact[]> {
  const result: FileFact[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      result.push(...(await listFiles(path.join(dir, entry.name), rel)));
    } else if (entry.isFile()) {
      result.push({ rel, size: (await stat(path.join(dir, entry.name))).size });
    }
  }
  return result.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** 目录不存在就当作空的 */
const listIfAny = (dir: string) => (existsSync(dir) ? listFiles(dir) : Promise.resolve([]));
const isJpg = (file: FileFact) => /\.(jpe?g)$/i.test(file.rel);
const totalBytes = (files: FileFact[]) => files.reduce((sum, file) => sum + file.size, 0);

const validMark = (entry: Marks[string] | undefined): boolean =>
  !!entry &&
  (entry.mark === 'keep' || entry.mark === 'reject') &&
  typeof entry.by === 'string' &&
  entry.by !== '' &&
  typeof entry.at === 'string' &&
  !Number.isNaN(Date.parse(entry.at));

/** 分组本身要讲得通：每组的照片都在索引里，一张照片只在一个组里，每组至少两张 */
function checkGroups(groups: string[][]): void {
  const seen = new Set<string>();
  for (const group of groups) {
    must(group.length >= 2, '有一张照片单独成组');
    for (const id of group) {
      must(!seen.has(id), '一张照片出现在两个组里');
      seen.add(id);
    }
  }
}

// ---- 主流程 ----

async function main(): Promise<void> {
  const root = projectRoot();
  const tmp = await mkdtemp(path.join(tmpdir(), 'photo-culler-check-'));
  const servers: RunningServer[] = [];
  const children: ChildProcess[] = [];
  const tsxCli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const entry = path.join(root, 'src', 'server', 'main.ts');

  /** 命令行参数：照片目录默认是项目里的"原始照片"，状态必须明说，绝不落到项目里默认的位置；
   *  输出目录不给就不传 --out（工程的验收里有几项要看"按规则自动生成"） */
  const argsFor = (dirs: { root?: string; state: string; out?: string }) => {
    const args = ['--state', dirs.state];
    if (dirs.out) {
      args.push('--out', dirs.out);
    }
    if (dirs.root) {
      args.unshift('--root', dirs.root);
    }
    return args;
  };

  /** 在这个进程里起一个服务（端口由系统分配） */
  async function launch(dirs: { root?: string; state: string; out?: string }) {
    const config = await loadConfig([...argsFor(dirs), '--port', '0', '--no-open'], {
      baseDir: root,
    });
    const server = await startServer({ config });
    servers.push(server);
    return { config, server };
  }

  /** 另起一个进程跑真正的入口（main.ts），在 outside 这个目录下启动，等它退出 */
  function runEntry(dirs: { root?: string; state: string; out?: string }, outside: string) {
    const child = spawn(
      process.execPath,
      [tsxCli, entry, ...argsFor(dirs), '--port', '0', '--no-open'],
      { cwd: outside, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    children.push(child);
    return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      let out = '';
      let err = '';
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        out += chunk;
      });
      child.stderr?.on('data', (chunk: string) => {
        err += chunk;
      });
      child.on('close', (code) => resolve({ code, out, err }));
    });
  }

  /** 造一个临时照片目录（5 张合成照片）并起服务，标好 3 张保留、2 张删除 */
  async function makeSynthetic(name: string) {
    const dir = path.join(tmp, name);
    const photoDir = path.join(dir, 'photos');
    await mkdir(photoDir, { recursive: true });
    for (const [index, letter] of ['a', 'b', 'c', 'd', 'e'].entries()) {
      await writeFile(
        path.join(photoDir, `${letter}.jpg`),
        await makeJpeg({
          width: 320,
          height: 200,
          pattern: 'checker',
          takenAt: wallClock(index * 5),
          offset: '+08:00',
        }),
      );
    }
    const made = await launch({
      root: photoDir,
      state: path.join(dir, 'state'),
      out: path.join(dir, 'out'),
    });
    const { photos } = await waitPhotos(made.server.url, 10_000);
    must(photos.length === 5, `临时照片目录里的 5 张只认出 ${photos.length} 张`);
    for (const [letters, mark] of [
      [['a', 'b', 'c'], 'keep'],
      [['d', 'e'], 'reject'],
    ] as const) {
      const ids = letters.map(
        (letter) => photos.find((photo) => photo.name === `${letter}.jpg`)!.id,
      );
      must(
        (await post(made.server.url, '/api/marks', { ids, mark, by: '验收脚本' })).ok,
        '标记没存上',
      );
    }
    await waitDone(made.server.url, 60_000);
    return { ...made, photoDir, outDir: made.config.outputDir };
  }

  try {
    // 只要配置，不起服务：拿到照片目录在哪
    const photoRoot = (await loadConfig(['--port', '0', '--no-open'], { baseDir: root })).photoRoot;
    const before = await listFiles(photoRoot);
    const jpgCount = before.filter(isJpg).length;
    console.log(
      `照片目录：${photoRoot}（${jpgCount} 张 JPG，${(totalBytes(before) / 1e9).toFixed(2)} GB）`,
    );

    await run('AC-15', '仓库里没有照片和产物', async () => {
      let listed: string;
      try {
        listed = (await execFileAsync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 1 << 26 }))
          .stdout;
      } catch (error) {
        throw new Skipped(`这里不是 git 仓库：${(error as Error).message}`);
      }
      const files = listed.split('\0').filter(Boolean);
      const bad = files.filter(
        (file) =>
          /\.(jpe?g)$/i.test(file) ||
          /^(原始照片|筛选结果|\.photo-culler|dist|node_modules)\//.test(file),
      );
      must(bad.length === 0, `这些文件不该入库：${bad.slice(0, 10).join('、')}`);
      return `${files.length} 个文件`;
    });

    // ---- 真实照片的服务。计时从启动前开始 ----
    const realDirs = { state: path.join(tmp, 'state-real'), out: path.join(tmp, 'out-real') };
    let current: { config: Config; server: RunningServer } | undefined;
    let photos: PhotoDto[] = [];
    let datasetMatches = false;
    const base = () => current!.server.url;

    await run('AC-4', '清掉缓存后启动', async () => {
      const started = performance.now();
      current = await launch(realDirs);
      await waitPhotos(current.server.url, 3000 - (performance.now() - started));
      const listMs = performance.now() - started;
      const { progress, ms } = await waitDone(current.server.url, 5 * 60_000);
      // 最先出来的那份清单可能只扫到一半；处理完之后再读一份完整的，后面按文件名找照片靠它
      photos = await getJson<PhotoDto[]>(current.server.url, '/api/photos');
      must(
        photos.length === progress.total,
        `清单有 ${photos.length} 张，索引里有 ${progress.total} 张`,
      );
      must(listMs <= 3000, `照片清单 ${Math.round(listMs)} 毫秒才出来（要求不超过 3000 毫秒）`);
      must(
        progress.total === jpgCount,
        `索引到 ${progress.total} 张，照片目录里有 ${jpgCount} 张 JPG`,
      );
      must(progress.failed === 0, `${progress.failed} 张处理失败`);
      return `照片清单 ${Math.round(listMs)} 毫秒出来；全部处理完用了 ${(ms / 1000).toFixed(1)} 秒，共 ${progress.total} 张`;
    });

    await run('AC-5', '照片清单和会话', async () => {
      must(current, '服务没有起来（见 AC-4）');
      const list = await getJson<PhotoDto[]>(base(), '/api/photos');
      const sessions = await getJson<Session[]>(base(), '/api/sessions');
      must(list.length === jpgCount, `清单有 ${list.length} 张，照片目录里有 ${jpgCount} 张 JPG`);
      const times = list.map((photo) => Date.parse(photo.takenAt));
      must(
        times.every((time, index) => index === 0 || time >= times[index - 1]!),
        '清单没有按拍摄时间升序排',
      );
      must(
        sessions.reduce((sum, session) => sum + session.count, 0) === list.length,
        '会话的张数加起来不等于照片数',
      );
      must(
        sessions.every((session) => Date.parse(session.end) >= Date.parse(session.start)),
        '有会话的结束时间早于开始时间',
      );
      const counts = sessions.map((session) => session.count);
      datasetMatches = jpgCount === PLAN_COUNT;
      if (!datasetMatches) {
        return `照片目录里是 ${jpgCount} 张，不是计划记录的那 ${PLAN_COUNT} 张；通用检查通过（${sessions.length} 个会话：${counts.join(' / ')}），尺寸和会话张数没法跟计划比`;
      }
      must(
        list.every((photo) => photo.width === PLAN_WIDTH && photo.height === PLAN_HEIGHT),
        '有的照片不是 6240×4160',
      );
      must(
        counts.join('/') === PLAN_SESSIONS.join('/'),
        `会话张数是 ${counts.join(' / ')}，计划里是 ${PLAN_SESSIONS.join(' / ')}`,
      );
      return `${list.length} 张，都是 6240×4160；${sessions.length} 个会话：${counts.join(' / ')}`;
    });

    const byUpperName = new Map(photos.map((photo) => [photo.name.toUpperCase(), photo]));
    /** 按计划里的文件名找照片；照片目录换过了就退而求其次 */
    const named = (name: string, fallback: () => PhotoDto | undefined) =>
      byUpperName.get(name.toUpperCase()) ?? fallback();
    /** 照片目录还是计划记录的那一批，才比得了和具体文件绑定的数字 */
    const needDataset = () => {
      if (!datasetMatches) {
        throw new Skipped(`照片目录里是 ${jpgCount} 张，不是计划记录的那 ${PLAN_COUNT} 张`);
      }
    };

    await run('AC-6', '缩略图、两级预览图和原图', async () => {
      must(current && photos.length > 0, '服务没有起来（见 AC-4）');
      const picks = [
        named('DSCF7001.JPG', () => photos[0]),
        named('DSCF7094.JPG', () => photos.find((photo) => photo.orientation >= 5) ?? photos[0]),
        named('DSCF7483.JPG', () => photos.at(-1)),
      ].filter((photo): photo is PhotoDto => photo !== undefined);
      let cachedPreviewMs = 0;
      for (const photo of picks) {
        const thumb = await imageOf(
          await fetch(`${base()}img/thumb/${photo.id}`),
          `${photo.name} 的缩略图`,
        );
        must(longEdge(thumb) === 480, `${photo.name} 的缩略图长边是 ${longEdge(thumb)}`);
        const preview = await imageOf(
          await fetch(`${base()}img/preview/${photo.id}?size=1600`),
          `${photo.name} 的 1600 预览图`,
        );
        must(longEdge(preview) === 1600, `${photo.name} 的 1600 预览图长边是 ${longEdge(preview)}`);
        const big = await imageOf(
          await fetch(`${base()}img/preview/${photo.id}?size=3200`),
          `${photo.name} 的 3200 预览图`,
        );
        must(longEdge(big) === 3200, `${photo.name} 的 3200 预览图长边是 ${longEdge(big)}`);
        const cached = await timed(async () => {
          const res = await fetch(`${base()}img/preview/${photo.id}?size=3200`);
          must(res.ok, `${photo.name} 的 3200 预览图第二次请求返回 ${res.status}`);
          await res.arrayBuffer();
        });
        cachedPreviewMs = Math.max(cachedPreviewMs, cached.ms);
        must(
          cached.ms <= 50,
          `${photo.name} 的 3200 预览图第二次请求用了 ${cached.ms.toFixed(1)} 毫秒（要求不超过 50 毫秒）`,
        );
        const original = await fetch(`${base()}img/original/${photo.id}`);
        must(original.status === 200, `${photo.name} 的原图返回 ${original.status}`);
        const size = (await stat(path.join(photoRoot, ...photo.rel.split('/')))).size;
        must(
          Number(original.headers.get('content-length')) === size,
          `${photo.name} 的原图 Content-Length 是 ${original.headers.get('content-length')}，文件是 ${size} 字节`,
        );
        await original.body?.cancel();
      }
      const portrait = picks.find((photo) => photo.orientation >= 5);
      if (portrait) {
        for (const [route, what] of [
          [`img/thumb/${portrait.id}`, '缩略图'],
          [`img/preview/${portrait.id}?size=1600`, '预览图'],
        ]) {
          const image = await imageOf(
            await fetch(`${base()}${route}`),
            `${portrait.name} 的${what}`,
          );
          must(
            image.height > image.width,
            `${portrait.name}（方向 ${portrait.orientation}）的${what}不是竖向的`,
          );
        }
      }
      const cachedThumb = await timed(async () => {
        const res = await fetch(`${base()}img/thumb/${picks[0]!.id}`);
        must(res.ok, '缓存里的缩略图读不出来');
        await res.arrayBuffer();
      });
      must(
        cachedThumb.ms <= 20,
        `缓存命中的缩略图用了 ${cachedThumb.ms.toFixed(1)} 毫秒（要求不超过 20 毫秒）`,
      );
      return `缩略图长边 480，预览图 1600 和 3200，原图大小和文件一致；3200 缓存后 ${cachedPreviewMs.toFixed(1)} 毫秒，缩略图缓存后 ${cachedThumb.ms.toFixed(1)} 毫秒；竖拍的那张是竖向的`;
    });

    await run('AC-7', '相似分组（标准）', async () => {
      must(current, '服务没有起来（见 AC-4）');
      const groups = await getJson<string[][]>(base(), '/api/groups?threshold=0.85');
      checkGroups(groups);
      const inGroups = groups.reduce((sum, group) => sum + group.length, 0);
      needDataset();
      must(
        groups.length >= 65 && groups.length <= 78,
        `0.85 下有 ${groups.length} 组（计划里是 65 到 78）`,
      );
      must(inGroups >= 180 && inGroups <= 205, `0.85 下入组 ${inGroups} 张（计划里是 180 到 205）`);
      const groupOf = (name: string) => {
        const id = named(name, () => undefined)?.id;
        return groups.findIndex((group) => id !== undefined && group.includes(id));
      };
      must(
        groupOf('DSCF7220.JPG') >= 0 && groupOf('DSCF7220.JPG') === groupOf('DSCF7222.JPG'),
        'DSCF7220 和 DSCF7222 没有分到同一组',
      );
      must(
        groupOf('DSCF7120.JPG') >= 0 && groupOf('DSCF7120.JPG') === groupOf('DSCF7123.JPG'),
        'DSCF7120 和 DSCF7123 没有分到同一组',
      );
      const pair = ['DSCF6745.JPG', 'DSCF6746.JPG'].map((name) => groupOf(name)) as [
        number,
        number,
      ];
      const together = pair[0] >= 0 && pair[0] === pair[1];
      must(!together, 'DSCF6745 和 DSCF6746 被分到了同一组');
      const apart = pair.every((index) => index < 0)
        ? '两张都没有入组'
        : `分别在两个不同的组里（${pair.join('、')}）`;
      return `0.85 下 ${groups.length} 组、入组 ${inGroups} 张；DSCF7220 和 DSCF7222 同组，DSCF7120 和 DSCF7123 同组（中间隔两张），DSCF6745 和 DSCF6746 不同组（${apart}）`;
    });

    await run('AC-8', '相似分组（严格和宽松）', async () => {
      must(current, '服务没有起来（见 AC-4）');
      const strict = await getJson<string[][]>(base(), '/api/groups?threshold=0.92');
      const normal = await getJson<string[][]>(base(), '/api/groups?threshold=0.85');
      const loose = await getJson<string[][]>(base(), '/api/groups?threshold=0.72');
      checkGroups(strict);
      checkGroups(loose);
      const inGroups = (groups: string[][]) => groups.reduce((sum, group) => sum + group.length, 0);
      must(
        inGroups(strict) <= inGroups(normal) && inGroups(normal) <= inGroups(loose),
        '越宽松入组的照片应该越多',
      );
      needDataset();
      must(
        strict.length >= 45 && strict.length <= 57,
        `0.92 下有 ${strict.length} 组（计划里是 45 到 57）`,
      );
      must(
        inGroups(strict) >= 110 && inGroups(strict) <= 135,
        `0.92 下入组 ${inGroups(strict)} 张（计划里是 110 到 135）`,
      );
      must(
        loose.length >= 88 && loose.length <= 100,
        `0.72 下有 ${loose.length} 组（计划里是 88 到 100）`,
      );
      must(
        inGroups(loose) >= 280 && inGroups(loose) <= 315,
        `0.72 下入组 ${inGroups(loose)} 张（计划里是 280 到 315）`,
      );
      return `0.92：${strict.length} 组、入组 ${inGroups(strict)} 张；0.72：${loose.length} 组、入组 ${inGroups(loose)} 张`;
    });

    await run('AC-9', '相似照片', async () => {
      must(current && photos.length > 0, '服务没有起来（见 AC-4）');
      const target = named('DSCF7238.JPG', () => photos[0])!;
      const similar = await getJson<{ id: string; score: number }[]>(
        base(),
        `/api/photos/${target.id}/similar?threshold=0.85`,
      );
      must(
        similar.every((item) => item.id !== target.id),
        '相似照片里有它自己',
      );
      needDataset();
      const ids = similar.map((item) => item.id);
      const idOf = (name: string) => named(name, () => undefined)!.id;
      must(ids.includes(idOf('DSCF7283.JPG')), '相似照片里没有 DSCF7283');
      must(ids.includes(idOf('DSCF7466.JPG')), '相似照片里没有 DSCF7466');
      const groups = await getJson<string[][]>(base(), '/api/groups?threshold=0.85');
      const trio = [target.id, idOf('DSCF7283.JPG'), idOf('DSCF7466.JPG')];
      must(
        groups.every((group) => trio.filter((id) => group.includes(id)).length <= 1),
        '这三张里有两张被分到了同一组',
      );
      return `${target.name} 的相似照片里有 DSCF7283 和 DSCF7466，三张两两不同组`;
    });

    // 标记存在临时状态目录里，不碰平时的标记
    await run('AC-10', '标记存得住，重启后还在', async () => {
      must(current && photos.length >= 4, '服务没有起来（见 AC-4）');
      const picked = photos.filter((_, index) => index % 7 === 0).slice(0, 4);
      for (const [ids, mark] of [
        [picked.slice(0, 3).map((photo) => photo.id), 'keep'],
        [picked.slice(3).map((photo) => photo.id), 'reject'],
      ] as const) {
        must((await post(base(), '/api/marks', { ids, mark, by: '验收脚本' })).ok, '标记没存上');
      }
      const saved = (await getJson<{ marks: Marks }>(base(), '/api/marks')).marks;
      must(
        picked.every((photo) => validMark(saved[photo.id])),
        '刚存的标记里缺设备名或时间',
      );
      // 重启：关掉再起一次，状态目录不变
      const old = current;
      servers.splice(servers.indexOf(old.server), 1);
      await old.server.close();
      current = await launch(realDirs);
      await waitPhotos(base(), 10_000);
      // 缓存都在，很快就处理完；同样等扫完再读完整的清单
      await waitDone(base(), 60_000);
      photos = await getJson<PhotoDto[]>(base(), '/api/photos');
      const after = (await getJson<{ marks: Marks }>(base(), '/api/marks')).marks;
      for (const photo of picked) {
        must(
          after[photo.id]?.mark === saved[photo.id]!.mark && validMark(after[photo.id]),
          `${photo.name} 的标记重启后变了`,
        );
      }
      const file = pathsFor(current.config.stateDir, current.server.namespace).marksFile;
      const bytes = await readFile(file);
      const bad = await post(base(), '/api/marks', {
        ids: [picked[0]!.id],
        mark: 'delete',
        by: '验收脚本',
      });
      must(bad.status === 400, `mark: "delete" 返回 ${bad.status}（要求 400）`);
      must((await readFile(file)).equals(bytes), '被拒绝的请求改了标记文件');
      return `${picked.length} 条标记重启后一致，都带设备名和时间；mark: "delete" 被拒绝，标记文件没变`;
    });

    await run('AC-18', '两台设备实时同步', async () => {
      must(current && photos.length > 0, '服务没有起来（见 AC-10）');
      const target = photos.at(-1)!;
      const open = async () => (await fetch(`${base()}api/events`)).body!.getReader();
      const mine = await open();
      const other = await open();
      try {
        await readUntil(mine, 'event: hello');
        await readUntil(other, 'event: hello');
        const started = performance.now();
        must(
          (await post(base(), '/api/marks', { ids: [target.id], mark: 'reject', by: '验收脚本甲' }))
            .ok,
          '标记没存上',
        );
        const text = await readUntil(other, 'event: marks');
        const lag = performance.now() - started;
        must(text.includes(target.id), '另一台没收到这条标记的推送');
        must(lag < 1000, `推送用了 ${Math.round(lag)} 毫秒（要求 1 秒内）`);
        const [a, b] = await Promise.all([
          getJson<{ marks: Marks }>(base(), '/api/marks'),
          getJson<{ marks: Marks }>(base(), '/api/marks'),
        ]);
        must(JSON.stringify(a) === JSON.stringify(b), '两台读到的标记不一致');
        must(
          a.marks[target.id]?.by === '验收脚本甲' && validMark(a.marks[target.id]),
          '这条标记没有带设备名和时间',
        );
        return `另一台 ${Math.round(lag)} 毫秒内收到；两边读到的标记一致`;
      } finally {
        await mine.cancel().catch(() => undefined);
        await other.cancel().catch(() => undefined);
      }
    });

    // ---- 非法输入 ----
    /** lan 给了就是"已经登录的手机"的地址和 Cookie：顺带验证它也不能做只有电脑能做的事 */
    const ac13 = async (lan: { base: string; cookie: string } | undefined) => {
      must(current, '服务没有起来（见 AC-4）');
      const traversal = await fetch(`${base()}img/original/..%2Fpackage.json`);
      must(traversal.status === 404, `..%2Fpackage.json 返回 ${traversal.status}（要求 404）`);
      must(!(await traversal.text()).includes('"name"'), '把 package.json 的内容读出来了');
      for (const route of ['/api/open', '/api/reveal']) {
        const res = await post(base(), `${route}/${'0'.repeat(16)}`);
        must(res.status === 404, `${route}/<不存在的 id> 返回 ${res.status}（要求 404）`);
      }
      const bad = await fetch(`${base()}api/groups?threshold=abc`);
      must(bad.status === 400, `threshold=abc 返回 ${bad.status}（要求 400）`);
      // 输出目录配到照片目录里面：启动就报错退出。用临时照片目录试，不拿真实照片目录冒险
      const sandbox = path.join(tmp, 'sandbox');
      const sandboxPhotos = path.join(sandbox, 'photos');
      await mkdir(sandboxPhotos, { recursive: true });
      const exit = await runEntry(
        {
          root: sandboxPhotos,
          out: path.join(sandboxPhotos, 'inside'),
          state: path.join(sandbox, 'state'),
        },
        tmp,
      );
      must(
        exit.code !== 0 && exit.err.includes('配置有误'),
        `启动没有报配置错误就退出了（退出码 ${exit.code}）`,
      );
      must((await listFiles(sandboxPhotos)).length === 0, '启动失败了却在照片目录里建了东西');
      let phoneNote = '本机没有局域网地址，"登录了的手机也不能执行"这两条没跑';
      if (lan) {
        const outBefore = await listIfAny(current.config.outputDir);
        must(
          (await post(lan.base, '/api/apply', { dryRun: false }, { cookie: lan.cookie })).status ===
            403,
          '登录了的手机能执行应用筛选',
        );
        must(
          (await post(lan.base, '/api/lan', { enabled: false }, { cookie: lan.cookie })).status ===
            403,
          '登录了的手机能关掉家人一起筛',
        );
        must(
          (await getJson<LanStatus>(base(), '/api/lan')).enabled,
          '被拒绝的请求改变了家人一起筛的状态',
        );
        must(
          JSON.stringify(await listIfAny(current.config.outputDir)) === JSON.stringify(outBefore),
          '被拒绝的请求写了文件',
        );
        phoneNote = '登录了的手机执行应用筛选、关家人一起筛也都是 403，没写任何文件';
      }
      return `路径穿越、不存在的 id、非法阈值都是 4xx，输出目录在照片目录里时启动报错；${phoneNote}。（没调起系统程序这一点由单元测试盯着，这里只看状态码）`;
    };

    // ---- 家人一起筛 ----
    // 登录状态只此一次：同一个地址连错 5 次会被拒 5 分钟，没法再登一次。
    // 所以 AC-13 里"登录了的手机也不能执行"借着这里的登录状态，紧接着做。
    let ac13Done = false;
    await run('AC-17', '家人一起筛：局域网模式', async () => {
      must(current, '服务没有起来（见 AC-4）');
      must((await post(base(), '/api/lan', { enabled: true })).ok, '开启家人一起筛失败');
      const status = await getJson<LanStatus>(base(), '/api/lan');
      const pin = status.pin ?? '';
      must(status.enabled && /^\d{6}$/.test(pin), '开启后没拿到口令');
      must(status.addresses.length > 0, '开启后没有地址');
      const ip = lanAddress();
      if (!ip) {
        await run('AC-13', '非法输入都被拒绝', () => ac13(undefined));
        ac13Done = true;
        await post(base(), '/api/lan', { enabled: false });
        throw new Skipped('本机没有局域网地址');
      }
      must(
        status.addresses.some((address) => address.ip === ip),
        `地址里没有本机的局域网地址 ${ip}（有 ${status.addresses.map((address) => address.ip).join('、')}）`,
      );
      const lanBase = `http://${ip}:${current.server.port}`;
      must((await fetch(`${lanBase}/api/photos`)).status === 401, '没登录就能读照片');
      const login = await post(lanBase, '/api/lan/login', { pin });
      must(login.status === 200, `口令对了却返回 ${login.status}`);
      const cookie = login.headers.get('set-cookie')?.split(';')[0];
      must(!!cookie, '登录成功却没给 Cookie');
      must(
        (await fetch(`${lanBase}/api/photos`, { headers: { cookie } })).status === 200,
        '登录之后还是读不了照片',
      );
      const wrong = pin === '000000' ? '111111' : '000000';
      for (let attempt = 1; attempt <= 5; attempt++) {
        const res = await post(lanBase, '/api/lan/login', { pin: wrong });
        must(res.status === 401, `第 ${attempt} 次输错口令返回 ${res.status}（要求 401）`);
      }
      must(
        (await post(lanBase, '/api/lan/login', { pin })).status === 429,
        '连错 5 次之后没有拒绝这个地址',
      );
      await run('AC-13', '非法输入都被拒绝', () => ac13({ base: lanBase, cookie }));
      ac13Done = true;
      const off = await post(base(), '/api/lan', { enabled: false });
      must(
        off.ok && ((await off.json()) as { enabled: boolean }).enabled === false,
        '关闭家人一起筛失败',
      );
      let refused = false;
      try {
        await fetch(`${lanBase}/api/health`);
      } catch {
        refused = true;
      }
      must(refused, '关闭之后那个地址还能连上');
      must((await fetch(`${base()}api/health`)).ok, '关闭之后本机反而连不上了');
      return `通过 ${ip} 访问：未登录 401，输对口令后 200 并拿到 Cookie，连错 5 次后 429，关闭后连不上；本机照常能用`;
    });
    if (!ac13Done) {
      await run('AC-13', '非法输入都被拒绝', () => ac13(undefined));
    }

    // ---- 应用筛选：在临时照片目录上做 ----

    await run('AC-11', '应用筛选：先预览再执行（默认复制保留）', async () => {
      const made = await makeSynthetic('ac11');
      const originalFacts = await listFiles(made.photoDir);
      const preview = await post(made.server.url, '/api/apply', { dryRun: true });
      must(preview.ok, `预览返回 ${preview.status}`);
      const plan = ((await preview.json()) as { plan: { action: string; skipped: boolean }[] })
        .plan;
      const todo = plan.filter((item) => !item.skipped);
      must(
        todo.filter((item) => item.action === 'copy').length === 3 &&
          todo.filter((item) => item.action === 'move').length === 2,
        `预览不是"3 张待复制、2 张待移动"：${todo.map((item) => item.action).join('、')}`,
      );
      must((await listIfAny(made.outDir)).length === 0, '预览写了文件');
      const done = await post(made.server.url, '/api/apply', { dryRun: false });
      must(done.ok, `执行返回 ${done.status}`);
      const keeps = await listFiles(path.join(made.outDir, '保留'));
      const rejects = await listFiles(path.join(made.outDir, '待删除'));
      must(
        keeps
          .map((file) => file.rel)
          .sort()
          .join() === 'a.jpg,b.jpg,c.jpg',
        `保留/ 里是 ${keeps.map((file) => file.rel).join('、')}`,
      );
      must(
        rejects
          .map((file) => file.rel)
          .sort()
          .join() === 'd.jpg,e.jpg',
        `待删除/ 里是 ${rejects.map((file) => file.rel).join('、')}`,
      );
      for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) {
        const from = await stat(path.join(made.photoDir, name));
        const to = await stat(path.join(made.outDir, '保留', name));
        must(
          from.size === to.size && Math.abs(from.mtimeMs - to.mtimeMs) < 2,
          `${name} 复制后大小或修改时间变了`,
        );
      }
      // 标了保留的 3 张还在原位置，大小没变；标了删除的 2 张已经不在了
      must(
        JSON.stringify(await listFiles(made.photoDir)) ===
          JSON.stringify(originalFacts.filter((file) => /^[abc]\.jpg$/.test(file.rel))),
        '执行之后原位置的照片不是"保留的 3 张还在、删除的 2 张不在"',
      );
      const csv = await readFile(path.join(made.outDir, '筛选清单.csv'), 'utf8');
      must(csv.charCodeAt(0) === 0xfeff, '清单没有带 BOM');
      const rows = csv.trim().split(/\r?\n/).length - 1;
      must(rows === 5, `清单有 ${rows} 行数据（要求 5 行）`);
      return `预览是 3 张待复制、2 张待移动，不写盘；执行后 保留/ 3 个、待删除/ 2 个，清单 5 行`;
    });

    await run('AC-12', '应用筛选：改成移动，再移回去', async () => {
      const made = await makeSynthetic('ac12');
      const marksBefore = (await getJson<{ marks: Marks }>(made.server.url, '/api/marks')).marks;
      const done = await post(made.server.url, '/api/apply', { keepMode: 'move', dryRun: false });
      must(done.ok, `执行返回 ${done.status}`);
      const keeps = await listFiles(path.join(made.outDir, '保留'));
      const rejects = await listFiles(path.join(made.outDir, '待删除'));
      const left = await listFiles(made.photoDir);
      must(
        left.length === 0 && keeps.length === 3 && rejects.length === 2,
        `原位置剩 ${left.length} 张，保留/ ${keeps.length} 个，待删除/ ${rejects.length} 个（要求 0、3、2）`,
      );
      must(left.length + keeps.length + rejects.length === 5, '照片总数变了：有文件被物理删除了');
      // 移回原处，再重新扫描
      for (const sub of ['保留', '待删除']) {
        for (const file of await listFiles(path.join(made.outDir, sub))) {
          await rename(path.join(made.outDir, sub, file.rel), path.join(made.photoDir, file.rel));
        }
      }
      must((await post(made.server.url, '/api/rescan')).ok, '重新扫描失败');
      const again = (await getJson<{ marks: Marks }>(made.server.url, '/api/marks')).marks;
      must(JSON.stringify(again) === JSON.stringify(marksBefore), '移回去之后标记变了');
      const list = await getJson<PhotoDto[]>(made.server.url, '/api/photos');
      must(list.length === 5, `重新扫描后只认出 ${list.length} 张`);
      must(
        list.every((photo) => again[photo.id]?.mark === marksBefore[photo.id]?.mark),
        '移回去之后有照片的标记对不上',
      );
      return '3 张保留的进了 保留/，原位置不再有；5 张一张没少；移回并重新扫描后标记和原来一致';
    });

    await run('AC-20', '在项目目录以外启动（端口传 0）', async () => {
      const child = spawn(
        process.execPath,
        [
          tsxCli,
          entry,
          ...argsFor({ state: path.join(tmp, 'state-r8'), out: path.join(tmp, 'out-r8') }),
          '--port',
          '0',
          '--no-open',
        ],
        { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      children.push(child);
      let out = '';
      let err = '';
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        out += chunk;
      });
      child.stderr?.on('data', (chunk: string) => {
        err += chunk;
      });
      const url = await new Promise<string | undefined>((resolve) => {
        const started = performance.now();
        const timer = setInterval(() => {
          const found = out.match(/已启动：(http:\/\/127\.0\.0\.1:\d+\/)/);
          if (found) {
            clearInterval(timer);
            resolve(found[1]);
          } else if (performance.now() - started > 30_000) {
            clearInterval(timer);
            resolve(undefined);
          }
        }, 100);
        child.on('exit', () => {
          clearInterval(timer);
          resolve(undefined);
        });
      });
      must(!!url, `30 秒内没有给出地址。输出：${out.trim()} ${err.trim()}`);
      const page = await fetch(url!);
      must(
        page.status === 200 && (await page.text()).includes('<title>照片筛选器</title>'),
        '页面打不开',
      );
      const health = await fetch(`${url!}api/health`);
      must(health.ok && ((await health.json()) as { ok: boolean }).ok, '健康检查不正常');
      must((await fetch(`${url!}api/photos`)).ok, '照片接口不正常');
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
      return `在 ${tmp} 下启动，实际地址 ${url}，页面和接口都正常`;
    });

    // ---- 工程（计划 photo_culler_projects）。状态目录是空的，照片都是临时目录里的合成照片 ----

    const projectState = path.join(tmp, 'state-projects');
    const projectOut = path.join(tmp, 'out-projects');
    const listProjects = (url: string) => getJson<ProjectList>(url, '/api/projects');
    const byName = (list: ProjectList, name: string) => {
      const found = list.projects.find((project) => project.name === name);
      must(found, `工程列表里没有「${name}」`);
      return found;
    };
    /** 造一个照片文件夹（count 张合成照片），放在临时目录的最上面一层，返回它的绝对路径 */
    async function makeFolder(name: string, count = 2): Promise<string> {
      const dir = path.join(tmp, name);
      await mkdir(dir, { recursive: true });
      const jpeg = await makeJpeg({
        width: 320,
        height: 200,
        takenAt: wallClock(0),
        offset: '+08:00',
      });
      for (let i = 0; i < count; i++) {
        await writeFile(path.join(dir, `${i}.jpg`), jpeg);
      }
      return dir;
    }
    /** 等照片清单凑够 count 张 */
    async function waitCount(url: string, count: number): Promise<PhotoDto[]> {
      for (let i = 0; i < 400; i++) {
        const photos = await getJson<PhotoDto[]>(url, '/api/photos');
        if (photos.length >= count) {
          return photos;
        }
        await sleep(25);
      }
      throw new CheckFailed(`照片清单没有凑够 ${count} 张`);
    }
    /** 工程验收用的那个服务。中途会重启几次，所以放在变量里 */
    let workspace: { server: RunningServer; config: Config } | undefined;

    await run('AC-P1', '第一次运行：配置里的照片目录变成第一个工程', async () => {
      workspace = await launch({ state: projectState, out: projectOut });
      const { url } = workspace.server;
      const list = await listProjects(url);
      must(
        list.projects.length === 1,
        `第一次运行应该正好一个工程，现在是 ${list.projects.length} 个`,
      );
      const only = list.projects[0]!;
      must(only.name === path.basename(photoRoot), `工程的名字是「${only.name}」，应该是文件夹名`);
      must(
        only.outputDir === workspace.config.outputDir,
        `筛选结果的位置是 ${only.outputDir}，应该沿用配置里的`,
      );
      must(list.active === only.id, '它不是当前工程');
      const { project } = await getJson<{ project: unknown }>(url, '/api/health');
      must(
        JSON.stringify(project) === JSON.stringify({ id: only.id, name: only.name }),
        `健康检查里的工程不对：${JSON.stringify(project)}`,
      );
      // 照片、标记、应用筛选照常可用
      const { photos } = await waitPhotos(url, 10_000);
      must(
        (await post(url, '/api/marks', { ids: [photos[0]!.id], mark: 'keep', by: '验收脚本' })).ok,
        '标记没存上',
      );
      const preview = await post(url, '/api/apply', { dryRun: true });
      const plan = ((await preview.json()) as { plan: unknown[] }).plan;
      must(preview.ok && plan.length === 1, `预览应该列出 1 张，返回 ${preview.status}`);
      return `一个工程「${only.name}」，筛选结果沿用配置里的位置；照片、标记、应用筛选照常可用`;
    });

    let folderA: string | undefined;
    let folderB: string | undefined;

    await run('AC-P2', '新建工程并切过去：照片和标记各是各的，筛选结果按规则放在旁边', async () => {
      must(!!workspace, 'AC-P1 没跑成，没有可用的服务');
      const { url } = workspace.server;
      folderA = await makeFolder('proj-A', 3);
      folderB = await makeFolder('proj-B', 2);
      const created = await post(url, '/api/projects', { photoRoot: folderA });
      // 响应体只能读一次：先读出来，再判断
      const afterA = (await created.json()) as ProjectList;
      must(created.ok, `新建工程返回 ${created.status}：${JSON.stringify(afterA)}`);
      const pa = byName(afterA, 'proj-A');
      must(afterA.active === pa.id, '新建以后它不是当前工程');
      must(
        path.dirname(pa.outputDir) === tmp &&
          /^\d{8}-\d{4} proj-A 筛选结果$/.test(path.basename(pa.outputDir)),
        `筛选结果的位置不符合"时间戳 文件夹名 筛选结果"：${pa.outputDir}`,
      );
      must(!existsSync(pa.outputDir), '筛选结果文件夹此刻不该建出来');
      const photosA = await waitCount(url, 3);
      must(
        (await post(url, '/api/marks', { ids: [photosA[0]!.id], mark: 'keep', by: '验收脚本' })).ok,
        'A 的标记没存上',
      );
      const createdB = await post(url, '/api/projects', { photoRoot: folderB });
      must(createdB.ok, `新建工程 B 返回 ${createdB.status}`);
      const pb = byName((await createdB.json()) as ProjectList, 'proj-B');
      must((await listProjects(url)).active === pb.id, 'B 不是当前工程');
      await waitCount(url, 2);
      // 现在是 B 的 2 张（A 有 3 张）
      must(
        (await getJson<PhotoDto[]>(url, '/api/photos')).length === 2,
        '切到 B 以后清单不是 2 张',
      );
      must(
        Object.keys((await getJson<{ marks: Marks }>(url, '/api/marks')).marks).length === 0,
        'B 里看到了 A 的标记',
      );
      const back = await post(url, `/api/projects/${pa.id}/open`);
      must(
        back.ok && ((await back.json()) as ProjectList).active === pa.id,
        `切回 A 返回 ${back.status}`,
      );
      await waitCount(url, 3);
      const marks = (await getJson<{ marks: Marks }>(url, '/api/marks')).marks;
      must(marks[photosA[0]!.id]?.mark === 'keep', '切回 A 之后 A 的标记不在了');
      return `A、B 各有各的照片和标记；A 的筛选结果在 ${pa.outputDir}，还没建出来；切回 A 标记还在`;
    });

    await run('AC-P3', '不让建的几种情况都是 400，列表不变', async () => {
      must(!!workspace && !!folderA && !!folderB, '前面的工程验收没跑成');
      const { url } = workspace.server;
      const folderC = await makeFolder('proj-C', 0);
      await waitDone(url, 60_000);
      const before = await listProjects(url);
      // tmp 里放着状态目录 state-projects
      const cases: [string, unknown][] = [
        ['同一个文件夹再建一次', { photoRoot: folderA }],
        ['文件夹不存在', { photoRoot: path.join(tmp, '不存在的文件夹') }],
        ['筛选结果在照片文件夹里面', { photoRoot: folderC, outputDir: path.join(folderC, '结果') }],
        ['状态目录在照片文件夹里面', { photoRoot: tmp }],
      ];
      const reasons: string[] = [];
      for (const [label, body] of cases) {
        const res = await post(url, '/api/projects', body);
        const { error } = (await res.json()) as { error?: string };
        must(
          res.status === 400 && !!error,
          `${label}：返回 ${res.status}（要求 400），error 是「${error}」`,
        );
        reasons.push(label);
      }
      must(
        JSON.stringify(await listProjects(url)) === JSON.stringify(before),
        '被拒绝之后列表变了',
      );
      must((await listFiles(folderB)).length === 2, 'B 的照片目录被动了');
      return `${reasons.join('、')}：都是 400 并说明原因，列表没变`;
    });

    await run('AC-P4', '切换工程：推送 project 事件；重启后打开最后切换到的', async () => {
      must(!!workspace && !!folderB, '前面的工程验收没跑成');
      const { url } = workspace.server;
      const list = await listProjects(url);
      const pa = byName(list, 'proj-A');
      const pb = byName(list, 'proj-B');
      const other = (await fetch(`${url}api/events`)).body!.getReader();
      await readUntil(other, 'event: hello');
      const started = performance.now();
      const switched = await post(url, `/api/projects/${pb.id}/open`);
      must(switched.ok, `切换返回 ${switched.status}`);
      const text = await readUntil(other, 'event: project');
      must(text.includes(pb.id), `project 事件里没有 B：${text.slice(-200)}`);
      must(performance.now() - started < 1000, 'project 事件超过 1 秒才到');
      await other.cancel();
      await waitCount(url, 2);
      must(
        JSON.stringify((await getJson<{ project: unknown }>(url, '/api/health')).project) ===
          JSON.stringify({ id: pb.id, name: 'proj-B' }),
        '健康检查里的工程不是 B',
      );
      // 重启：打开的应该是最后切换到的 B
      await workspace.server.close();
      workspace = await launch({ state: projectState, out: projectOut });
      const reopened = await listProjects(workspace.server.url);
      must(reopened.active === pb.id, '重启后打开的不是最后切换到的 B');
      must(
        reopened.projects.find((project) => project.id === pa.id)?.keep === 1,
        '重启后列表里 A 的标记数不是 1',
      );
      await waitCount(workspace.server.url, 2);
      return '另一个客户端 1 秒内收到 project 事件；重启后打开的是 B，A 的标记数还在';
    });

    await run(
      'AC-P6',
      '找不到文件夹：标出来、切不过去；重启后打开第一个找得到的，都没有就空着',
      async () => {
        must(!!workspace && !!folderA && !!folderB, '前面的工程验收没跑成');
        const { url } = workspace.server;
        const list = await listProjects(url);
        const pa = byName(list, 'proj-A');
        const pb = byName(list, 'proj-B');
        must(list.active === pb.id, '这一项要从 B 是当前工程开始');
        // A 不是当前工程：把它的文件夹改名
        await rename(folderA, `${folderA}-moved`);
        const missing = await listProjects(url);
        const gone = missing.projects.find((project) => project.id === pa.id);
        must(gone?.missing === true && gone.total === null, 'A 没有标成"找不到文件夹"');
        must(missing.active === pb.id, 'A 找不到影响了当前工程');
        must(
          (await post(url, `/api/projects/${pa.id}/open`)).status === 400,
          '找不到文件夹的工程居然切过去了',
        );
        must((await listProjects(url)).active === pb.id, '切不过去的时候当前工程变了');
        // 当前工程 B 的文件夹也没了：重启后打开列表里第一个找得到的（配置里的照片目录）
        await waitDone(url, 60_000);
        await rename(folderB, `${folderB}-moved`);
        await workspace.server.close();
        workspace = await launch({ state: projectState, out: projectOut });
        const firstFound = byName(missing, path.basename(photoRoot));
        must(
          (await listProjects(workspace.server.url)).active === firstFound.id,
          '重启后打开的不是列表里第一个找得到的工程',
        );

        // 换一个全新的状态目录，让所有工程都找不到：--root 建一个，再建一个并切过去
        const x = await makeFolder('proj-X', 1);
        const y = await makeFolder('proj-Y', 1);
        const alone = await launch({
          root: x,
          state: path.join(tmp, 'state-alone'),
        });
        try {
          must((await post(alone.server.url, '/api/projects', { photoRoot: y })).ok, '新建 Y 失败');
          await waitCount(alone.server.url, 1);
          await waitDone(alone.server.url, 60_000);
          await alone.server.close();
          await rename(y, `${y}-moved`);
          await rename(x, `${x}-moved`);
          const empty = await launch({
            state: path.join(tmp, 'state-alone'),
            out: path.join(tmp, 'out-alone'),
          });
          try {
            const all = await listProjects(empty.server.url);
            must(all.active === null, '都找不到的时候居然打开了工程');
            must(
              all.projects.every((project) => project.missing),
              '有工程没标成"找不到文件夹"',
            );
            must(
              (await getJson<PhotoDto[]>(empty.server.url, '/api/photos')).length === 0,
              '都找不到的时候照片清单不是空的',
            );
            const applied = await post(empty.server.url, '/api/apply', { dryRun: false });
            must(
              applied.status === 400,
              `都找不到的时候应用筛选返回 ${applied.status}（要求 400）`,
            );
          } finally {
            await empty.server.close();
          }
        } finally {
          await alone.server.close().catch(() => undefined);
        }
        return 'A 找不到：标出来、切过去 400、当前工程不变；都找不到以后重启 active 是 null、照片 []、应用筛选 400';
      },
    );

    await run(
      'AC-P5',
      '移除工程：只是不再显示，文件都在；当前工程和最后一个工程移不掉',
      async () => {
        must(!!workspace && !!folderA, '前面的工程验收没跑成');
        const { url } = workspace.server;
        const list = await listProjects(url);
        const pa = byName(list, 'proj-A');
        const pb = byName(list, 'proj-B');
        const configProject = byName(list, path.basename(photoRoot));
        must(
          list.projects.length === 3 && list.active === configProject.id,
          '这一项要从三个工程开始',
        );
        // A 的标记文件和照片（上一项里改过名，叫 proj-A-moved）
        const marksFile = pathsFor(projectState, namespace(pa.photoRoot)).marksFile;
        must(existsSync(marksFile), 'A 应该有标记文件');
        const marksBefore = await readFile(marksFile, 'utf8');
        const movedA = `${folderA}-moved`;
        const photosBefore = JSON.stringify(await listFiles(movedA));
        // 当前打开的工程移不掉（这时列表里还有三个）
        must(
          (await post(url, `/api/projects/${configProject.id}/forget`)).status === 400,
          '当前打开的工程居然能移除',
        );
        // 移除 A（不是当前工程）：照片、标记、筛选结果文件夹都原样留着
        const forgotA = await post(url, `/api/projects/${pa.id}/forget`);
        must(forgotA.ok, `移除 A 返回 ${forgotA.status}`);
        const afterA = (await forgotA.json()) as ProjectList;
        must(!afterA.projects.some((project) => project.id === pa.id), '移除以后 A 还在列表里');
        must(JSON.stringify(await listFiles(movedA)) === photosBefore, 'A 的照片目录变了');
        must((await readFile(marksFile, 'utf8')) === marksBefore, 'A 的标记文件变了');
        must((await listIfAny(pa.outputDir)).length === 0, 'A 的筛选结果文件夹多了东西');
        // B 也找不到文件夹：一样可以移除
        must((await post(url, `/api/projects/${pb.id}/forget`)).status === 200, 'B 移不掉');
        must((await listProjects(url)).projects.length === 1, '移完应该只剩一个工程');
        // 列表里只剩它一个：移不掉
        const last = await post(url, `/api/projects/${configProject.id}/forget`);
        must(
          last.status === 400 && ((await last.json()) as { error: string }).error.includes('至少'),
          `只剩一个工程时移除返回 ${last.status}（要求 400）`,
        );
        return '移除别的工程：列表少一个，它的照片、标记、筛选结果文件夹都没变；当前工程和最后一个工程都是 400';
      },
    );

    await run('AC-P7', '登录了的手机也不能新建、切换、移除工程，也不能选文件夹', async () => {
      const ip = lanAddress();
      if (!ip) {
        throw new Skipped('本机没有局域网地址');
      }
      must(!!workspace, '前面的工程验收没跑成，没有可用的服务');
      const { server } = workspace;
      const on = await post(server.url, '/api/lan', { enabled: true });
      const status = (await on.json()) as LanStatus;
      must(status.enabled && !!status.pin, '没能开启家人一起筛');
      const lanBase = `http://${ip}:${server.port}`;
      const login = await post(lanBase, '/api/lan/login', { pin: status.pin });
      must(login.status === 200, `口令对了却返回 ${login.status}`);
      const cookie = login.headers.get('set-cookie')?.split(';')[0];
      must(!!cookie, '登录成功却没给 Cookie');
      const before = await listProjects(server.url);
      const current = before.projects.find((project) => project.id === before.active)!;
      const cases: [string, unknown][] = [
        ['/api/projects', { photoRoot: path.join(tmp, 'proj-P7') }],
        [`/api/projects/${current.id}/open`, {}],
        [`/api/projects/${current.id}/forget`, {}],
        ['/api/pick-folder', {}],
      ];
      for (const [route, body] of cases) {
        const res = await post(lanBase, route, body, { cookie: cookie! });
        must(res.status === 403, `${route} 从登录了的手机调用返回 ${res.status}（要求 403）`);
      }
      must(
        JSON.stringify(await listProjects(server.url)) === JSON.stringify(before),
        '手机调用之后列表变了',
      );
      must(!existsSync(path.join(tmp, 'proj-P7')), '新建工程被受理了');
      await post(server.url, '/api/lan', { enabled: false });
      return '四个接口都是 403，列表没变；没到调系统窗口那一步';
    });

    await run('AC-P9', '用 --root 启动：打开或新建这个文件夹的工程；--out 的两种用法', async () => {
      const root = await makeFolder('proj-root', 1);
      // 全新的状态目录，没给 --out：新建的工程按时间戳规则
      const first = await launch({ root, state: path.join(tmp, 'state-p9') });
      try {
        const list = await listProjects(first.server.url);
        must(
          list.projects.length === 1 && list.projects[0]!.name === 'proj-root',
          '打开的不是这个文件夹的工程',
        );
        must(
          path.dirname(list.projects[0]!.outputDir) === tmp &&
            /^\d{8}-\d{4} proj-root 筛选结果$/.test(path.basename(list.projects[0]!.outputDir)),
          `筛选结果的位置不符合规则：${list.projects[0]!.outputDir}`,
        );
        must(list.active === list.projects[0]!.id, '它不是当前工程');
        await waitCount(first.server.url, 1);
      } finally {
        await first.server.close();
      }
      // 工程早就有了，再给 --out：不写进列表，但这一次运行里筛选结果放那里
      const elsewhere = path.join(tmp, 'elsewhere');
      const second = await launch({
        root,
        state: path.join(tmp, 'state-p9'),
        out: elsewhere,
      });
      try {
        const list = await listProjects(second.server.url);
        must(list.projects.length === 1, '再给 --root 不该新建工程');
        must(
          path.basename(list.projects[0]!.outputDir).endsWith(' proj-root 筛选结果'),
          '--out 被写进了列表',
        );
        const photos = await waitCount(second.server.url, 1);
        must(
          (
            await post(second.server.url, '/api/marks', {
              ids: [photos[0]!.id],
              mark: 'keep',
              by: '验收脚本',
            })
          ).ok,
          '标记没存上',
        );
        const preview = await post(second.server.url, '/api/apply', { dryRun: true });
        const plan = ((await preview.json()) as ApplyResult).plan;
        must(
          preview.ok && plan.length === 1 && plan[0]!.to.startsWith(elsewhere),
          `这一次运行的筛选结果不在 --out 的位置：${plan[0]?.to}`,
        );
      } finally {
        await second.server.close();
      }
      // 全新的状态目录加 --root 加 --out：随新建的工程一起记进去
      const third = await launch({
        root,
        state: path.join(tmp, 'state-p9b'),
        out: elsewhere,
      });
      try {
        must(
          (await listProjects(third.server.url)).projects[0]!.outputDir === elsewhere,
          '新建工程的筛选结果位置不是 --out 给的',
        );
      } finally {
        await third.server.close();
      }
      return '--root 打开或新建工程的两种情况、--out 的两种用法都对';
    });

    await run('AC-14', '照片目录没被动过', async () => {
      const after = await listFiles(photoRoot);
      must(after.length === before.length, `文件数从 ${before.length} 变成 ${after.length}`);
      must(totalBytes(after) === totalBytes(before), '总字节数变了');
      must(
        after.every(
          (file, index) => file.rel === before[index]?.rel && file.size === before[index]?.size,
        ),
        '照片目录里的文件清单变了',
      );
      return `${after.length} 个文件、${totalBytes(after)} 字节，前后一致`;
    });
  } finally {
    for (const child of children) {
      child.kill();
    }
    for (const server of servers.splice(0)) {
      await server.close().catch(() => undefined);
    }
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
      (error: Error) => {
        console.warn(`临时目录没删掉：${error.message}`);
      },
    );
  }
}

main()
  .then(() => {
    const passed = report.filter((item) => item.status === '通过');
    const failed = report.filter((item) => item.status === '没通过');
    const skipped = report.filter((item) => item.status === '跳过');
    console.log(
      `\n验收结果：${report.length} 项，通过 ${passed.length}，没通过 ${failed.length}，跳过 ${skipped.length}`,
    );
    for (const item of skipped) {
      console.log(`  跳过 ${item.id}：${item.detail}`);
    }
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  })
  .catch((error: Error) => {
    console.error(`验收脚本没能跑完：${error.stack ?? error.message}`);
    process.exitCode = 1;
  });
