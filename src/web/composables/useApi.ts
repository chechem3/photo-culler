import type {
  ApplyRequest,
  ApplyResult,
  Health,
  LanStatus,
  Mark,
  Marks,
  PhotoDto,
  Progress,
  ProjectList,
  Session,
} from '../../shared/types';

/** 接口报的错：status 是 HTTP 状态码（连不上时是 0），message 是给用户看的话。 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface SimilarItem {
  id: string;
  /** 相似度，-1 到 1 */
  score: number;
}

export interface Api {
  health(): Promise<Health>;
  progress(): Promise<Progress>;
  /** 按拍摄时间排好的照片 */
  photos(): Promise<PhotoDto[]>;
  sessions(): Promise<Session[]>;
  /** 相似分组，只含两张及以上的 */
  groups(threshold: number): Promise<string[][]>;
  /** 不限时间的相似照片，同组的除外 */
  similar(id: string, threshold: number, limit?: number): Promise<SimilarItem[]>;
  marks(): Promise<Marks>;
  /** mark 为 null 是取消标记。返回存下来之后的全部标记 */
  setMarks(ids: string[], mark: Mark | null, by: string): Promise<Marks>;
  lan(): Promise<LanStatus>;
  setLan(enabled: boolean): Promise<LanStatus>;
  /** 换一个口令。换完之后已经登录的手机要重新登录 */
  newLanPin(): Promise<LanStatus>;
  /** 手机输入口令 */
  login(pin: string): Promise<void>;
  /** 整理照片。不传 dryRun: false 就只是预览 */
  apply(request: Partial<ApplyRequest>): Promise<ApplyResult>;
  /** 用系统看图软件打开原图（只有电脑能用） */
  open(id: string): Promise<void>;
  /** 在资源管理器里定位到原图（只有电脑能用） */
  reveal(id: string): Promise<void>;
  /** 重新扫描照片目录 */
  rescan(): Promise<Progress>;
  /** 工程列表：哪个工程当前打开着，每个工程的张数和标记数 */
  projects(): Promise<ProjectList>;
  /** 新建工程并切过去。outputDir 不给就按"时间戳 文件夹名 筛选结果"的规则生成 */
  createProject(photoRoot: string, outputDir?: string): Promise<ProjectList>;
  /** 切换到这个工程。成功后服务器会推送 project 事件 */
  openProject(id: string): Promise<ProjectList>;
  /** 从列表里移除这个工程。不删任何文件 */
  forgetProject(id: string): Promise<ProjectList>;
  /** 调出系统的"选择文件夹"窗口。取消了 path 是 null；这个系统上做不了时带 unsupported */
  pickFolder(): Promise<{ path: string | null; unsupported?: boolean }>;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError(0, '连不上服务。工具可能已经关掉了，请重新启动。');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: string } | undefined;
    throw new ApiError(response.status, body?.error ?? `请求失败（${response.status}）`);
  }
  // 成功时可能没有内容（比如 204），这时返回 undefined
  const text = await response.text();
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

/** POST 请求的参数；给了 body 就按 JSON 发 */
const post = (body?: unknown): RequestInit => ({
  method: 'POST',
  headers: body === undefined ? undefined : { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

/** 页面和接口打交道都从这里走。 */
export function useApi(): Api {
  return {
    health: () => request('/api/health'),
    progress: () => request('/api/progress'),
    photos: () => request('/api/photos'),
    sessions: () => request('/api/sessions'),
    groups: (threshold) => request(`/api/groups?threshold=${threshold}`),
    similar: (id, threshold, limit = 8) =>
      request(`/api/photos/${id}/similar?threshold=${threshold}&limit=${limit}`),
    marks: () => request<{ marks: Marks }>('/api/marks').then((body) => body.marks),
    setMarks: (ids, mark, by) =>
      request<{ marks: Marks }>('/api/marks', post({ ids, mark, by })).then((body) => body.marks),
    lan: () => request('/api/lan'),
    setLan: (enabled) => request('/api/lan', post({ enabled })),
    newLanPin: () => request('/api/lan', post({ newPin: true })),
    login: async (pin) => {
      await request('/api/lan/login', post({ pin }));
    },
    apply: (body) => request('/api/apply', post(body)),
    open: async (id) => {
      await request(`/api/open/${id}`, post());
    },
    reveal: async (id) => {
      await request(`/api/reveal/${id}`, post());
    },
    rescan: () => request('/api/rescan', post()),
    projects: () => request('/api/projects'),
    createProject: (photoRoot, outputDir) =>
      request(
        '/api/projects',
        post(outputDir === undefined ? { photoRoot } : { photoRoot, outputDir }),
      ),
    openProject: (id) => request(`/api/projects/${id}/open`, post()),
    forgetProject: (id) => request(`/api/projects/${id}/forget`, post()),
    pickFolder: () => request('/api/pick-folder', post()),
  };
}

type Versioned = Pick<PhotoDto, 'id' | 'mtimeMs'>;

/**
 * 图片的地址。带上照片的修改时间当版本号：照片没换过，浏览器就可以一直用自己的缓存，
 * 换了之后地址跟着变，不会看到旧图。
 */
export const thumbUrl = (photo: Versioned) => `/img/thumb/${photo.id}?v=${photo.mtimeMs}`;
export const previewUrl = (photo: Versioned, size: 1600 | 3200) =>
  `/img/preview/${photo.id}?size=${size}&v=${photo.mtimeMs}`;
export const originalUrl = (photo: Versioned) => `/img/original/${photo.id}?v=${photo.mtimeMs}`;
