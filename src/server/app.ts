import { createReadStream, existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Hono, type Context } from 'hono';
import { setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  DEFAULT_THRESHOLD_NAME,
  GROUP_THRESHOLDS,
  PIN_DIGITS,
  type PreviewSize,
} from '../shared/constants';
import type { Health, Marks, PhotoDto, Progress, ProjectList } from '../shared/types';
import type { Mark } from '../shared/types';
import { COOKIE_NAME, remoteAddress, type Auth } from './auth';
import type { Events } from './events';
import { groups, similar, splitSessions, type GroupPhoto } from './grouping';
import type { IndexedPhoto, Indexer } from './indexer';
import type { Lan } from './lan';
import type { Opener } from './opener';
import { ProjectError, ProjectNotFoundError, type Projects } from './projects';
import { WorkspaceBusyError, type ApplyState, type Workspace } from './workspace';

export interface AppDeps {
  /** 打包后的页面目录（绝对路径） */
  staticDir: string;
  /** 当前打开的工程。照片相关的接口每次请求都从这里取；一个都没打开时返回空 */
  workspace: Workspace;
  /** 工程列表：新建、切换、移除 */
  projects: Projects;
  /** 调系统程序：看图软件、资源管理器、选择文件夹的窗口 */
  opener: Opener;
  /** 这次请求是不是来自电脑本机。手机（局域网）来的只能浏览和标记 */
  isHost: (c: Context) => boolean;
  lan: Lan;
  auth: Auth;
  events: Events;
  /** 整理照片前后各记一笔：整理的时候不让切换工程 */
  applyState: ApplyState;
  /** 只给测试用：加一个必然出错的接口，验证出错时的返回 */
  debugError?: boolean;
}

/** 默认的页面目录：项目根下的 dist，按本文件的位置算，不看当前工作目录。 */
export function defaultStaticDir(): string {
  return path.resolve(fileURLToPath(new URL('../../dist/', import.meta.url)));
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

/** 照片 id 的样子：相对路径 SHA-1 的前 16 位 */
const ID_PATTERN = /^[0-9a-f]{16}$/;

/** 没有打开的工程时，进度接口回答"没在处理" */
const IDLE: Progress = { total: 0, indexed: 0, thumbs: 0, previews: 0, failed: 0, done: true };

/** 读页面目录里的一个文件。路径跑到目录外面、或者文件不存在时返回 undefined。 */
async function serveFile(root: string, urlPath: string): Promise<Response | undefined> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  const file = path.resolve(root, `.${decoded}`);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!file.startsWith(prefix)) {
    return undefined;
  }
  let data: Buffer;
  try {
    data = await readFile(file);
  } catch {
    return undefined;
  }
  // 文件名里带哈希的资源内容不会变，可以让浏览器长期缓存
  const immutable = file.startsWith(path.join(root, 'assets') + path.sep);
  return new Response(new Uint8Array(data), {
    headers: [
      ['Content-Type', MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'],
      ['Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache'],
    ],
  });
}

/** 查询字符串里的数字：只认普通的整数或小数写法，再用后面的规则检查范围。 */
function numberParam(name: string, rule: z.ZodNumber) {
  return z
    .string({ error: `${name} 要是数字` })
    .regex(/^-?\d+(\.\d+)?$/, { error: `${name} 要是数字` })
    .transform(Number)
    .pipe(z.number({ error: `${name} 要是数字` }))
    .pipe(rule);
}

const groupsQuery = z.object({
  threshold: numberParam(
    'threshold',
    z
      .number()
      .min(-1, { error: 'threshold 不能小于 -1' })
      .max(1, { error: 'threshold 不能大于 1' }),
  ).optional(),
});

const similarQuery = groupsQuery.extend({
  limit: numberParam(
    'limit',
    z
      .number()
      .int({ error: 'limit 要是整数' })
      .min(1, { error: 'limit 不能小于 1' })
      .max(100, { error: 'limit 不能大于 100' }),
  ).optional(),
});

const previewQuery = z.object({
  size: z
    .enum(['1600', '3200'], { error: 'size 只能是 1600 或 3200' })
    .transform((value) => Number(value) as PreviewSize)
    .optional(),
});

/** 一次最多标这么多张，免得一个请求写出一个过大的文件 */
const MAX_MARK_BATCH = 1000;
const MAX_DEVICE_NAME = 40;

const marksBody = z.object({
  ids: z
    .array(z.string().regex(ID_PATTERN, { error: 'ids 里应该是照片的 id' }))
    .min(1, { error: '至少要标一张照片' })
    .max(MAX_MARK_BATCH, { error: `一次最多标 ${MAX_MARK_BATCH} 张` }),
  mark: z.enum(['keep', 'reject'], { error: 'mark 只能是 keep、reject 或 null' }).nullable(),
  by: z
    .string()
    .trim()
    .min(1, { error: 'by（设备名）不能为空' })
    .max(MAX_DEVICE_NAME, { error: `by（设备名）最多 ${MAX_DEVICE_NAME} 个字` }),
});

const applyBody = z.object({
  keepMode: z.enum(['copy', 'move'], { error: 'keepMode 只能是 copy 或 move' }).default('copy'),
  moveRejects: z.boolean({ error: 'moveRejects 要是 true 或 false' }).default(true),
  // 不传就只是预览。要真的写盘，必须明确写 dryRun: false
  dryRun: z.boolean({ error: 'dryRun 要是 true 或 false' }).default(true),
});

const projectBody = z.object({
  photoRoot: z.string().trim().min(1, { error: 'photoRoot（照片文件夹）不能为空' }),
  // 不给就按"时间戳 文件夹名 筛选结果"的规则生成
  outputDir: z.string().trim().min(1, { error: 'outputDir（筛选结果文件夹）不能为空' }).optional(),
});

const lanBody = z
  .object({
    enabled: z.boolean({ error: 'enabled 要是 true 或 false' }).optional(),
    newPin: z.literal(true, { error: 'newPin 只能是 true' }).optional(),
  })
  .refine((body) => Number(body.enabled !== undefined) + Number(body.newPin !== undefined) === 1, {
    error: '要么传 enabled，要么传 newPin: true',
    path: ['body'],
  });

const loginBody = z.object({
  pin: z
    .string({ error: `口令是 ${PIN_DIGITS} 位数字` })
    .regex(new RegExp(`^\\d{${PIN_DIGITS}}$`), { error: `口令是 ${PIN_DIGITS} 位数字` }),
});

/** 参数校验没通过：400，并说明是哪个参数 */
function badRequest(c: Context, error: { issues: { message: string }[] }): Response {
  return c.json({ error: '参数不合法', issues: error.issues.map((issue) => issue.message) }, 400);
}

/** 给 zValidator 用的回调：参数没通过校验就返回 400 */
function invalid(
  result: { success: true } | { success: false; error: { issues: { message: string }[] } },
  c: Context,
): Response | undefined {
  return result.success ? undefined : badRequest(c, result.error);
}

/** 不复制内存的 Uint8Array 视图。Response 的类型要求底层是 ArrayBuffer（读文件得到的都是）。 */
function bytesView(data: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as Uint8Array<ArrayBuffer>;
}

/** 响应头的缓存策略：地址里带了版本号（照片的修改时间），内容就不会再变，可以让浏览器长期缓存。 */
function cacheControl(c: Context): string {
  return c.req.query('v') !== undefined ? 'private, max-age=31536000, immutable' : 'no-cache';
}

function countMarked(marks: Marks, mark: Mark): number {
  let count = 0;
  for (const entry of Object.values(marks)) {
    if (entry.mark === mark) {
      count++;
    }
  }
  return count;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const indexFile = path.join(deps.staticDir, 'index.html');

  /** 当前打开的工程；一个都没打开时是 null，照片相关的接口按计划返回空 */
  const cur = () => deps.workspace.current();

  /** 接口给页面的照片信息，不带相似度特征（那是分组时才用的内部数据） */
  const toDto = (photo: IndexedPhoto): PhotoDto => {
    const { id, rel, name, size, mtimeMs, width, height, orientation, takenAt, timeSource, exif } =
      photo;
    return { id, rel, name, size, mtimeMs, width, height, orientation, takenAt, timeSource, exif };
  };

  /** 分组的输入：算出特征的照片，特征从 base64 还原成字节 */
  const forGrouping = (indexer: Indexer): GroupPhoto[] => {
    const result: GroupPhoto[] = [];
    for (const photo of indexer.listPhotos()) {
      if (photo.feature) {
        result.push({
          id: photo.id,
          takenAt: photo.takenAt,
          feature: Buffer.from(photo.feature, 'base64'),
        });
      }
    }
    return result;
  };

  // 只有电脑能做的操作：手机界面上没有入口，接口也直接拒绝
  const hostOnly = createMiddleware(async (c, next) => {
    if (!deps.isHost(c)) {
      return c.json({ error: '只能在电脑上做这个操作' }, 403);
    }
    await next();
  });

  /** 原图的绝对路径：id 不认识，或者文件已经不在了，都返回 undefined */
  const originalFile = async (indexer: Indexer, id: string): Promise<string | undefined> => {
    const file = ID_PATTERN.test(id) ? indexer.originalPath(id) : undefined;
    return file && (await stat(file).catch(() => undefined))?.isFile() ? file : undefined;
  };

  const hasPhoto = (indexer: Indexer, id: string) =>
    ID_PATTERN.test(id) && indexer.listPhotos().some((photo) => photo.id === id);
  const noSuchPhoto = (c: Context) => c.json({ error: '没有这张照片' }, 404);

  app.get('/api/health', (c) => {
    const open = cur();
    return c.json<Health>({
      ok: true,
      namespace: open?.namespace ?? '',
      isHost: deps.isHost(c),
      lan: { enabled: deps.lan.enabled() },
      project: open ? { id: open.project.id, name: open.project.name } : null,
    });
  });

  // 手机进来的请求必须先登录。页面文件、健康检查和登录接口不用
  const OPEN_API = new Set(['/api/health', '/api/lan/login']);
  app.use('*', async (c, next) => {
    const { pathname } = new URL(c.req.url);
    const guarded =
      (pathname.startsWith('/api/') || pathname.startsWith('/img/')) && !OPEN_API.has(pathname);
    if (guarded && !deps.isHost(c) && !deps.auth.authorized(c)) {
      return c.json({ error: '请先输入口令' }, 401);
    }
    await next();
  });

  // ---- 家人一起筛 ----

  app.get('/api/lan', (c) => {
    const { pin, ...rest } = deps.lan.status();
    // 口令只在电脑上显示
    return c.json(deps.isHost(c) ? { ...rest, pin } : rest);
  });

  app.post('/api/lan', hostOnly, zValidator('json', lanBody, invalid), async (c) => {
    const { enabled, newPin } = c.req.valid('json');
    if (newPin) {
      await deps.lan.newPin();
      // 换了口令，已经登录的手机要重新登录
      deps.auth.dropSessions();
    } else if (enabled) {
      await deps.lan.enable();
    } else {
      await deps.lan.disable();
    }
    return c.json(deps.lan.status());
  });

  app.post('/api/lan/login', zValidator('json', loginBody, invalid), (c) => {
    // 电脑本机不需要登录
    if (deps.isHost(c)) {
      return c.json({ ok: true });
    }
    const result = deps.auth.login(c.req.valid('json').pin, remoteAddress(c));
    if (result === 'blocked') {
      return c.json({ error: '口令输错太多次，请 5 分钟后再试' }, 429);
    }
    if (result === 'wrong') {
      return c.json({ error: '口令不对' }, 401);
    }
    setCookie(c, COOKIE_NAME, deps.auth.startSession(), {
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
    });
    return c.json({ ok: true });
  });

  // ---- 服务端推送 ----

  app.get('/api/events', (c) => deps.events.handler(c));

  if (deps.debugError) {
    app.get('/api/__boom', () => {
      throw new Error('boom');
    });
  }

  // ---- 工程 ----

  /** 工程列表。当前打开的工程用活数据：它的索引器和标记在内存里，可能比磁盘上的新 */
  const projectList = async (): Promise<ProjectList> => {
    const list = await deps.projects.list();
    const open = cur();
    if (!open) {
      return list;
    }
    const marks = open.marks.all();
    return {
      ...list,
      projects: list.projects.map((item) =>
        item.id === open.project.id
          ? {
              ...item,
              missing: false,
              total: open.indexer.listPhotos().length,
              keep: countMarked(marks, 'keep'),
              reject: countMarked(marks, 'reject'),
            }
          : item,
      ),
    };
  };

  /** 工程换了：告诉所有页面（电脑和手机）整页刷新 */
  const announce = (id: string | null): void => {
    const open = id === null ? undefined : cur();
    if (open && open.project.id === id) {
      deps.events.broadcast('project', { id, name: open.project.name });
    }
  };

  app.get('/api/projects', async (c) => c.json(await projectList()));

  app.post('/api/projects', hostOnly, zValidator('json', projectBody, invalid), async (c) => {
    const { photoRoot, outputDir } = c.req.valid('json');
    const list = await deps.projects.create(photoRoot, outputDir);
    announce(list.active);
    return c.json(await projectList());
  });

  app.post('/api/projects/:id/open', hostOnly, async (c) => {
    const before = deps.projects.active()?.id;
    const list = await deps.projects.open(c.req.param('id'));
    // 它本来就是当前工程：什么都不发生，也就不惊动页面
    if (list.active !== before) {
      announce(list.active);
    }
    return c.json(await projectList());
  });

  app.post('/api/projects/:id/forget', hostOnly, async (c) => {
    await deps.projects.forget(c.req.param('id'));
    return c.json(await projectList());
  });

  app.post('/api/pick-folder', hostOnly, async (c) => {
    try {
      return c.json({ path: (await deps.opener.pickFolder()) ?? null });
    } catch (error) {
      // 这个系统上做不了，或者窗口没能调出来：页面上只留"自己填路径"这一条路
      console.error(`没能调出选择文件夹的窗口：${(error as Error).message}`);
      return c.json({ path: null, unsupported: true });
    }
  });

  // ---- 照片数据（都属于当前打开的工程） ----

  app.get('/api/progress', (c) => c.json(cur()?.indexer.progress() ?? IDLE));

  app.get('/api/photos', (c) => c.json(cur()?.indexer.listPhotos().map(toDto) ?? []));

  app.get('/api/sessions', (c) => {
    const photos = cur()?.indexer.listPhotos();
    return c.json(photos ? splitSessions(photos) : []);
  });

  app.get('/api/groups', zValidator('query', groupsQuery, invalid), (c) => {
    const open = cur();
    if (!open) {
      return c.json([]);
    }
    const { threshold = GROUP_THRESHOLDS[DEFAULT_THRESHOLD_NAME] } = c.req.valid('query');
    return c.json(groups(forGrouping(open.indexer), threshold));
  });

  app.get('/api/photos/:id/similar', zValidator('query', similarQuery, invalid), (c) => {
    const open = cur();
    const id = c.req.param('id');
    if (!open || !hasPhoto(open.indexer, id)) {
      return noSuchPhoto(c);
    }
    const { threshold = GROUP_THRESHOLDS[DEFAULT_THRESHOLD_NAME], limit = 8 } =
      c.req.valid('query');
    return c.json(similar(id, forGrouping(open.indexer), threshold, limit));
  });

  app.get('/api/marks', (c) => c.json({ marks: cur()?.marks.all() ?? {} }));

  app.post('/api/marks', zValidator('json', marksBody, invalid), async (c) => {
    const open = cur();
    const { ids, mark, by } = c.req.valid('json');
    if (!open || !ids.every((id) => hasPhoto(open.indexer, id))) {
      return noSuchPhoto(c);
    }
    const changed = await open.marks.set(ids, mark, by);
    // 立刻告诉所有在线的设备（发起的这一台也走推送，省得它自己猜）
    if (changed.length > 0) {
      deps.events.broadcast('marks', { ids: changed });
    }
    return c.json({ marks: open.marks.all() });
  });

  app.post('/api/apply', hostOnly, zValidator('json', applyBody, invalid), async (c) => {
    const open = cur();
    if (!open) {
      return c.json({ error: '没有打开的工程' }, 400);
    }
    // 整理期间不让切换工程：记上一笔，切完（或出错）再记掉
    deps.applyState.begin();
    try {
      const result = await open.apply.run(c.req.valid('json'));
      if (!result.dryRun && result.moved > 0) {
        // 有照片挪走了，索引要跟上，页面上才不会继续显示它们
        await open.indexer.rescan().catch((error: Error) => {
          console.error(`整理照片之后重新扫描出错：${error.message}`);
        });
      }
      return c.json(result);
    } finally {
      deps.applyState.end();
    }
  });

  app.post('/api/open/:id', hostOnly, async (c) => {
    const open = cur();
    const file = open ? await originalFile(open.indexer, c.req.param('id')) : undefined;
    if (!file) {
      return noSuchPhoto(c);
    }
    await deps.opener.openImage(file);
    return c.body(null, 204);
  });

  app.post('/api/reveal/:id', hostOnly, async (c) => {
    const open = cur();
    const file = open ? await originalFile(open.indexer, c.req.param('id')) : undefined;
    if (!file) {
      return noSuchPhoto(c);
    }
    await deps.opener.reveal(file);
    return c.body(null, 204);
  });

  app.post('/api/rescan', hostOnly, async (c) => {
    const open = cur();
    if (!open) {
      return c.json(IDLE);
    }
    await open.indexer.rescan();
    return c.json(open.indexer.progress());
  });

  // ---- 图片 ----

  app.get('/img/thumb/:id', async (c) => {
    const data = await cur()?.indexer.thumb(c.req.param('id'));
    return data
      ? new Response(bytesView(data), {
          headers: {
            'Content-Type': 'image/jpeg',
            'Content-Length': String(data.byteLength),
            'Cache-Control': cacheControl(c),
          },
        })
      : noSuchPhoto(c);
  });

  app.get('/img/preview/:id', zValidator('query', previewQuery, invalid), async (c) => {
    const { size = 1600 } = c.req.valid('query');
    const data = await cur()?.indexer.preview(c.req.param('id'), size);
    return data
      ? new Response(bytesView(data), {
          headers: {
            'Content-Type': 'image/jpeg',
            'Content-Length': String(data.byteLength),
            'Cache-Control': cacheControl(c),
          },
        })
      : noSuchPhoto(c);
  });

  app.get('/img/original/:id', async (c) => {
    const open = cur();
    const file = open ? await originalFile(open.indexer, c.req.param('id')) : undefined;
    const info = file ? await stat(file).catch(() => undefined) : undefined;
    if (!file || !info) {
      return noSuchPhoto(c);
    }
    // 原图有十几 MB，边读边发，不整个读进内存
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Length': String(info.size),
        'Cache-Control': cacheControl(c),
      },
    });
  });

  // 其余路径：先当静态文件找，找不到再回退到页面（单页应用）
  app.all('*', async (c) => {
    const { pathname } = new URL(c.req.url);
    const isGet = c.req.method === 'GET' || c.req.method === 'HEAD';
    if (!isGet || pathname.startsWith('/api/') || pathname.startsWith('/img/')) {
      return c.json({ error: '没有这个接口' }, 404);
    }
    if (!existsSync(indexFile)) {
      return c.text('还没有构建页面。先运行 npm run build（直接 npm start 也会自动构建）。', 503);
    }
    const file = await serveFile(deps.staticDir, pathname);
    if (file) {
      return file;
    }
    if (path.extname(pathname)) {
      return c.body(null, 404);
    }
    return (await serveFile(deps.staticDir, '/index.html')) ?? c.body(null, 404);
  });

  app.notFound((c) => c.json({ error: '没有这个接口' }, 404));

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return error.getResponse();
    }
    // 工程的规则没满足：400；没有这个工程：404。都带上原因
    if (error instanceof ProjectNotFoundError) {
      return c.json({ error: error.message }, 404);
    }
    if (error instanceof ProjectError || error instanceof WorkspaceBusyError) {
      return c.json({ error: error.message }, 400);
    }
    console.error(`处理 ${c.req.method} ${c.req.path} 时出错：`, error);
    return c.json({ error: '服务器内部错误' }, 500);
  });

  return app;
}
