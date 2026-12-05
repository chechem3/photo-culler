import sharp from 'sharp';

export interface JpegOptions {
  width?: number;
  height?: number;
  /** EXIF 方向标记 */
  orientation?: number;
  /** 拍摄时间，EXIF 的写法，例如 2026:12:04 02:08:35 */
  takenAt?: string;
  /** 拍摄时间的时区，例如 +08:00；不给就按本地时间写 */
  offset?: string;
  /** flat 是纯色，grid 是四块明暗不同的格子 */
  pattern?: 'flat' | 'grid';
  color?: string;
}

const COLORS = ['#f0f0f0', '#303030', '#a0a0a0', '#606060'];

/** 造一张测试用的 JPEG，可以带 EXIF。 */
export async function makeJpeg(options: JpegOptions = {}): Promise<Buffer> {
  const width = options.width ?? 1200;
  const height = options.height ?? 800;
  const { pattern = 'flat', color = '#336699' } = options;
  let image = sharp({
    create: { width, height, channels: 3, background: pattern === 'flat' ? color : '#000000' },
  });
  if (pattern === 'grid') {
    const w = width / 2;
    const h = height / 2;
    const rects = COLORS.map(
      (fill, i) =>
        `<rect x="${(i % 2) * w}" y="${Math.floor(i / 2) * h}" width="${w}" height="${h}" fill="${fill}"/>`,
    ).join('');
    image = sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${rects}</svg>`,
      ),
    );
  }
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
