import { open } from 'node:fs/promises';
import exifReader from 'exifreader';
import sharp from 'sharp';
import {
  FEATURE_DECODE_LONG_EDGE,
  FEATURE_SIDE,
  PREVIEW_QUALITY,
  type PreviewSize,
  THUMB_LONG_EDGE,
  THUMB_QUALITY,
} from '../shared/constants';
import type { ExifInfo, TimeSource } from '../shared/types';

/** EXIF 都在文件开头，读这么多个字节就够了 */
const HEAD_BYTES = 262_144;

export interface PhotoMeta {
  /** 文件里存储的像素尺寸，没按方向转正 */
  width: number;
  height: number;
  /** EXIF 方向标记，1 为正常，5 到 8 需要旋转 */
  orientation: number;
  /** 拍摄时间，ISO 8601 */
  takenAt: string;
  timeSource: TimeSource;
  exif: ExifInfo;
}

type Tags = Record<string, { value?: unknown }>;

/** 取出标签的值：字符串或数字原样返回，列表只取第一项。 */
function single(value: unknown): string | number | undefined {
  if (typeof value === 'string' || typeof value === 'number') {
    return value;
  }
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === 'string' || typeof first === 'number' ? first : undefined;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)[0];
  }
  return undefined;
}

function numberTag(tags: Tags, name: string): number | undefined {
  const value = single(tags[name]?.value);
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 分数形式的标签（如快门 1/60），返回它表示的数值 */
function rationalTag(tags: Tags, name: string): number | undefined {
  const raw = tags[name]?.value;
  if (!Array.isArray(raw) || raw.length !== 2) {
    return numberTag(tags, name);
  }
  const [numerator, denominator] = raw as [number, number];
  if (typeof numerator !== 'number' || typeof denominator !== 'number' || denominator === 0) {
    return undefined;
  }
  return numerator / denominator;
}

async function readHead(file: string): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** 从 "2026:12:04 02:08:35" 这样的 EXIF 时间里算出 ISO 8601 的写法；认不出来返回 undefined */
function takenAtFrom(tags: Tags): string | undefined {
  const raw = single(tags.DateTimeOriginal?.value);
  if (typeof raw !== 'string' || !/^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    return undefined;
  }
  const offset = single(tags.OffsetTimeOriginal?.value) ?? single(tags.OffsetTime?.value);
  const subRaw = single(tags.SubSecTimeOriginal?.value);
  const sub =
    typeof subRaw === 'string' && /^\d{1,9}$/.test(subRaw)
      ? subRaw.padStart(3, '0').slice(0, 3)
      : '';
  const clock = `${raw.slice(0, 10).replace(/:/g, '-')}T${raw.slice(11)}${sub ? `.${sub}` : ''}`;

  if (typeof offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(offset)) {
    // 相机记了时区：原样保留它记下的当地时间，只确认一下能被识别
    return Number.isNaN(Date.parse(`${clock}${offset}`)) ? undefined : `${clock}${offset}`;
  }
  // 没有时区就按这台电脑的本地时间理解
  const [year, month, day, hour, minute, second] = raw.split(/[: ]/).map(Number) as number[];
  const local = new Date(year!, month! - 1, day!, hour!, minute!, second!, sub ? Number(sub) : 0);
  return Number.isNaN(local.getTime()) ? undefined : local.toISOString();
}

/**
 * 读一张照片的拍摄信息。拍摄时间取 EXIF 里的；没有的话退回文件修改时间，
 * 并在 timeSource 里注明。
 */
export async function readMeta(file: string, mtimeMs: number): Promise<PhotoMeta> {
  let width = 0;
  let height = 0;
  let orientation = 1;
  let takenAt: string | undefined;
  let exif: ExifInfo = {};

  try {
    const tags = exifReader.load(await readHead(file)) as Tags;
    width = numberTag(tags, 'PixelXDimension') ?? 0;
    height = numberTag(tags, 'PixelYDimension') ?? 0;
    orientation = numberTag(tags, 'Orientation') ?? 1;
    exif = {
      exposureTime: rationalTag(tags, 'ExposureTime'),
      fNumber: rationalTag(tags, 'FNumber'),
      iso: numberTag(tags, 'ISOSpeedRatings') ?? numberTag(tags, 'PhotographicSensitivity'),
    };
    takenAt = takenAtFrom(tags);
  } catch {
    // 拍摄信息读不出来（文件损坏或没有 EXIF），下面用 sharp 再取一次尺寸
  }

  // EXIF 里没有尺寸（或者压根没有 EXIF）时用 sharp 取；文件不是图片的话这里会报错
  if (width === 0 || height === 0) {
    const meta = await sharp(file).metadata();
    width = meta.width ?? 0;
    height = meta.height ?? 0;
    orientation = meta.orientation ?? 1;
  }

  return {
    width,
    height,
    orientation,
    takenAt: takenAt ?? new Date(mtimeMs).toISOString(),
    timeSource: takenAt !== undefined ? 'exif' : 'mtime',
    exif,
  };
}

/** 面积平均：把 w×h 的灰度图缩成 nx×ny，每格取平均后四舍五入 */
function boxMean(data: Uint8Array, w: number, h: number, nx: number, ny: number): Uint8Array {
  const out = new Uint8Array(nx * ny);
  for (let y = 0; y < ny; y++) {
    const y0 = Math.floor((y * h) / ny);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / ny));
    for (let x = 0; x < nx; x++) {
      const x0 = Math.floor((x * w) / nx);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / nx));
      let sum = 0;
      let count = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          sum += data[yy * w + xx]!;
          count++;
        }
      }
      out[y * nx + x] = Math.round(sum / count);
    }
  }
  return out;
}

/** 相似度特征：转正后解码到长边 ≤ 640px，灰度，面积平均成 16×16，共 256 字节。 */
export async function feature16(file: string): Promise<Buffer> {
  const { data, info } = await sharp(file)
    .rotate()
    .resize({
      width: FEATURE_DECODE_LONG_EDGE,
      height: FEATURE_DECODE_LONG_EDGE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return Buffer.from(boxMean(data, info.width, info.height, FEATURE_SIDE, FEATURE_SIDE));
}

/** 缩略图：按方向转正，长边 480px，小图不放大。 */
export async function makeThumb(file: string): Promise<Buffer> {
  return sharp(file)
    .rotate()
    .resize({
      width: THUMB_LONG_EDGE,
      height: THUMB_LONG_EDGE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: THUMB_QUALITY })
    .toBuffer();
}

/** 预览图：按方向转正，长边 1600 或 3200，小图不放大。 */
export async function makePreview(file: string, size: PreviewSize): Promise<Buffer> {
  return sharp(file)
    .rotate()
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: PREVIEW_QUALITY })
    .toBuffer();
}
