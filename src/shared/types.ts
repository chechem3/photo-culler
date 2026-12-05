/**
 * 前后端共用的数据类型。接口返回的形状以这里为准。
 */

/** 标记：保留或删除 */
export type Mark = 'keep' | 'reject';

export interface MarkEntry {
  mark: Mark;
  /** 哪台设备标的 */
  by: string;
  /** 标记时间，ISO 8601 */
  at: string;
}

export type Marks = Record<string, MarkEntry>;

export type MarkFilter = 'all' | 'unmarked' | 'keep' | 'reject';

export interface ExifInfo {
  /** 快门，单位秒 */
  exposureTime?: number;
  /** 光圈值 */
  fNumber?: number;
  iso?: number;
}

export type TimeSource = 'exif' | 'mtime';

/** 接口返回给页面的一条照片记录。 */
export interface PhotoDto {
  id: string;
  /** 相对照片目录的路径，统一用 / */
  rel: string;
  name: string;
  size: number;
  mtimeMs: number;
  /** 文件里存储的像素尺寸，没按方向转正 */
  width: number;
  height: number;
  /** EXIF 方向标记，1 为正常，5 到 8 需要旋转 */
  orientation: number;
  /** 拍摄时间，带时区的 ISO 8601 */
  takenAt: string;
  timeSource: TimeSource;
  exif: ExifInfo;
}

/** 一段连续的拍摄（相邻两张间隔不超过会话间隔） */
export interface Session {
  start: string;
  end: string;
  count: number;
}

export interface Progress {
  total: number;
  /** 已算完特征的照片数 */
  indexed: number;
  thumbs: number;
  previews: number;
  failed: number;
  done: boolean;
}

export type ThresholdPreset = 'strict' | 'normal' | 'loose';

export interface LanAddress {
  ip: string;
  url: string;
}

export interface LanStatus {
  enabled: boolean;
  /** 口令只返回给电脑端 */
  pin?: string;
  addresses: LanAddress[];
  online: number;
}

export interface Health {
  ok: true;
  namespace: string;
  isHost: boolean;
  lan: { enabled: boolean };
  /** 当前打开的工程；一个都没打开时是 null */
  project: { id: string; name: string } | null;
}

/** 一个工程：一个照片文件夹，加上它的筛选结果放在哪。名字跟着文件夹走，不能单独改。 */
export interface Project {
  /** 新建时随机生成，和路径无关 */
  id: string;
  name: string;
  photoRoot: string;
  outputDir: string;
  /** 新建的时刻，ISO 8601 */
  createdAt: string;
  /** 上次打开（切换到）的时刻，ISO 8601 */
  lastOpenedAt: string;
}

/** 列表接口里的一条工程：Project 加上每次读列表时当场算出来的几样 */
export interface ProjectSummary extends Project {
  /** 照片文件夹现在找不找得到 */
  missing: boolean;
  /** 照片张数；还没有索引时是 null */
  total: number | null;
  keep: number;
  reject: number;
}

export interface ProjectList {
  /** 当前打开的工程 id；一个都没打开时是 null */
  active: string | null;
  projects: ProjectSummary[];
}

export type KeepMode = 'copy' | 'move';

export interface ApplyRequest {
  keepMode: KeepMode;
  moveRejects: boolean;
  dryRun: boolean;
}

export interface ApplyItem {
  id: string;
  action: KeepMode;
  from: string;
  to: string;
  /** 目标位置已经有一样的文件，这次不用再做 */
  skipped: boolean;
}

export interface ApplyError {
  id: string;
  action: KeepMode;
  error: string;
}

export interface ApplyResult {
  dryRun: boolean;
  /** 预览时是将要做的操作；执行时是做成了的操作 */
  plan: ApplyItem[];
  copied: number;
  moved: number;
  skipped: number;
  errors: ApplyError[];
}

/** 服务端推送的事件 */
export type ServerEvent =
  | { type: 'marks'; data: { ids: string[] } }
  | { type: 'progress'; data: Progress }
  | { type: 'lan'; data: { enabled: boolean; online: number } }
  | { type: 'project'; data: { id: string; name: string } };
