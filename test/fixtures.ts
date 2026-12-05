import sharp from 'sharp';
import { networkInterfaces } from 'node:os';
import type { Progress } from '../src/shared/types';
import type { Indexer } from '../src/server/indexer';

export interface JpegOptions {
  width?: number;
  height?: number;
  /** EXIF 方向标记 */
  orientation?: number;
  /** 拍摄时间，EXIF 的写法，例如 2026:12:04 02:08:35 */
  takenAt?: string;
  /** 拍摄时间的时区，例如 +08:00；不给就按本地时间写 */
  offset?: string;
  /** flat 是纯色；grid 是四块明暗不同的格子；stripes 是 8 条竖条纹；checker 是棋盘格。
   *  相似度不看明暗只看图案，所以同为 flat 或同为 grid 的两张照片都算"相似"。 */
  pattern?: 'flat' | 'grid' | 'stripes' | 'checker';
  color?: string;
}

const COLORS = ['#f0f0f0', '#303030', '#a0a0a0', '#606060'];

/** 用 SVG 画出几种图案。它们缩成 16×16 之后彼此差别很大，不会互相判成相似。 */
function patternSvg(pattern: JpegOptions['pattern'], width: number, height: number): string {
  const rect = (x: number, y: number, w: number, h: number, fill: string) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
  let rects = '';
  if (pattern === 'grid') {
    const w = width / 2;
    const h = height / 2;
    rects = COLORS.map((fill, i) => rect((i % 2) * w, Math.floor(i / 2) * h, w, h, fill)).join('');
  } else if (pattern === 'stripes') {
    const w = width / 8;
    rects = Array.from({ length: 8 }, (_, i) =>
      rect(i * w, 0, w, height, i % 2 ? '#ffffff' : '#000000'),
    ).join('');
  } else if (pattern === 'checker') {
    const w = width / 8;
    const h = height / 4;
    rects = Array.from({ length: 32 }, (_, i) => {
      const col = i % 8;
      const row = Math.floor(i / 8);
      return rect(col * w, row * h, w, h, (col + row) % 2 ? '#ffffff' : '#000000');
    }).join('');
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${rects}</svg>`;
}

/** 造一张测试用的 JPEG，可以带 EXIF。 */
export async function makeJpeg(options: JpegOptions = {}): Promise<Buffer> {
  const width = options.width ?? 1200;
  const height = options.height ?? 800;
  const { pattern = 'flat', color = '#336699' } = options;
  const image =
    pattern === 'flat'
      ? sharp({ create: { width, height, channels: 3, background: color } })
      : sharp(Buffer.from(patternSvg(pattern, width, height)));
  let pipeline = image.jpeg({ quality: 92 });
  if (options.orientation !== undefined) {
    pipeline = pipeline.withMetadata({ orientation: options.orientation });
  }
  if (options.takenAt) {
    pipeline = pipeline.withExif({
      IFD0: { Make: 'FUJIFILM', Model: 'X100V' },
      IFD2: {
        DateTimeOriginal: options.takenAt,
        ...(options.offset ? { OffsetTimeOriginal: options.offset } : {}),
        ExposureTime: '1/60',
        FNumber: '2/1',
        ISOSpeedRatings: '640',
        PixelXDimension: String(width),
        PixelYDimension: String(height),
      },
    });
  }
  return pipeline.toBuffer();
}

/** 造一个不是图片的文件内容，用来测试坏文件。 */
export function makeCorruptFile(): Buffer {
  return Buffer.from('this is not a jpeg at all, just some text bytes');
}

/** 测试照片的拍摄时间都按 +08:00 记：第 0 秒是当地 2026-12-04 16:00:00 */
const WALL0 = Date.UTC(2026, 11, 4, 16, 0, 0);
/** 当地时间，ISO 的写法：2026-12-04T16:00:00 */
const isoWall = (seconds: number) => new Date(WALL0 + seconds * 1000).toISOString().slice(0, 19);
/** 写进 EXIF 的写法：2026:12:04 16:00:00 */
export const wallClock = (seconds: number) => isoWall(seconds).replace(/-/g, ':').replace('T', ' ');
/** 接口里看到的写法：2026-12-04T16:00:00+08:00 */
export const expectedTakenAt = (seconds: number) => `${isoWall(seconds)}+08:00`;

/** 等索引器的后台队列跑完，返回最后的进度。 */
export async function settled(indexer: Indexer): Promise<Progress> {
  for (let i = 0; i < 1500; i++) {
    const progress = indexer.progress();
    if (progress.done) {
      return progress;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`后台队列没有跑完：${JSON.stringify(indexer.progress())}`);
}

/** 从服务端推送的流里读到出现指定内容为止，返回读到的全部文字。 */
export async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
): Promise<string> {
  let text = '';
  for (let i = 0; i < 100 && !text.includes(needle); i++) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    text += new TextDecoder().decode(value);
  }
  return text;
}

/** 本机的局域网 IPv4 地址（不是 127.0.0.1 的那种）；没有就返回 undefined */
export function lanAddress(): string | undefined {
  for (const infos of Object.values(networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        return info.address;
      }
    }
  }
  return undefined;
}
