/**
 * 计划里定下的常量。改这里的任何一项都是改计划，要先回 gsw-plan。
 */

/** 缩略图长边和 JPEG 质量 */
export const THUMB_LONG_EDGE = 480;
export const THUMB_QUALITY = 82;

/** 预览图长边（索引时生成 1600，3200 第一次用到时生成）和 JPEG 质量 */
export const PREVIEW_SIZES = [1600, 3200] as const;
export type PreviewSize = (typeof PREVIEW_SIZES)[number];
export const PREVIEW_QUALITY = 85;

/** 相似度特征：转正后解码到长边不超过这个值，灰度，再面积平均成 16×16 */
export const FEATURE_DECODE_LONG_EDGE = 640;
export const FEATURE_SIDE = 16;

/** 相邻两张间隔超过它就另起一段会话 */
export const SESSION_GAP_MINUTES = 20;

/** 相似分组：候选对的时间窗口、组内时间跨度上限 */
export const GROUP_WINDOW_SECONDS = 60;
export const GROUP_MAX_SPAN_SECONDS = 300;

/** 三档分组阈值，默认用标准 */
export const GROUP_THRESHOLDS: Record<string, number> = {
  strict: 0.92,
  normal: 0.85,
  loose: 0.72,
};
export const DEFAULT_THRESHOLD_NAME = 'normal';

/** 网格里缩略图的显示宽度 */
export const THUMB_WIDTH_DEFAULT = 200;
export const THUMB_WIDTH_MIN = 120;
export const THUMB_WIDTH_MAX = 320;

/** 后台队列的并发数 */
export const QUEUE_CONCURRENCY = 4;

/** 局域网口令和输错限速 */
export const PIN_DIGITS = 6;
export const PIN_MAX_ATTEMPTS = 5;
export const PIN_WINDOW_MS = 60_000;
export const PIN_BLOCK_MS = 5 * 60_000;

/** 默认端口 */
export const DEFAULT_PORT = 8787;

/** 照片 id 和名字空间的长度（十六进制位数） */
export const ID_LENGTH = 16;
export const NAMESPACE_LENGTH = 12;

/** 工程列表存在状态目录的这个文件里，版本号写进文件 */
export const PROJECTS_FILE = 'projects.json';
export const PROJECTS_VERSION = 1;

/** 工程 id 的长度（十六进制位数），和路径无关 */
export const PROJECT_ID_LENGTH = 12;

/** 筛选结果文件夹名字的固定后缀：`<时间戳> <文件夹名> 筛选结果` */
export const PROJECT_RESULT_SUFFIX = '筛选结果';
