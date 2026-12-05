/**
 * 给人看的文字格式。时间一律用相机记下的当地时间（照片里带着时区），
 * 不看这台电脑或手机设的是哪个时区。
 */

/** 2026-12-04T16:22:05+08:00 */
const WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?[+-]\d{2}:\d{2}$/;

const pad = (value: number) => String(value).padStart(2, '0');

function parts(iso: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const matched = WITH_ZONE.exec(iso);
  if (matched) {
    const [year, month, day, hour, minute] = matched.slice(1, 6).map(Number);
    return { year: year!, month: month!, day: day!, hour: hour!, minute: minute! };
  }
  // 没带时区的（比如文件修改时间）：按这台设备的时区显示
  const date = new Date(iso);
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
  };
}

/** 12月4日 */
export function formatDate(iso: string): string {
  const { month, day } = parts(iso);
  return `${month}月${day}日`;
}

/** 16:22 */
export function formatTime(iso: string): string {
  const { hour, minute } = parts(iso);
  return `${pad(hour)}:${pad(minute)}`;
}

/** 会话的标题：12月4日 16:22–18:20 · 326 张 */
export function formatSession(start: string, end: string, count: number): string {
  const head = formatDate(start);
  const span =
    formatDate(end) === head
      ? `${formatTime(start)}–${formatTime(end)}`
      : `${formatTime(start)} – ${formatDate(end)} ${formatTime(end)}`;
  return `${head} ${span} · ${count} 张`;
}

/** 曝光参数：f/2 1/250 ISO640 */
export function formatExif(exif: {
  exposureTime?: number;
  fNumber?: number;
  iso?: number;
}): string {
  const pieces: string[] = [];
  if (typeof exif.fNumber === 'number' && exif.fNumber > 0) {
    pieces.push(`f/${Number(exif.fNumber.toFixed(1))}`);
  }
  if (typeof exif.exposureTime === 'number' && exif.exposureTime > 0) {
    pieces.push(
      exif.exposureTime >= 1
        ? `${Number(exif.exposureTime.toFixed(1))}s`
        : `1/${Math.round(1 / exif.exposureTime)}`,
    );
  }
  if (typeof exif.iso === 'number' && exif.iso > 0) {
    pieces.push(`ISO${exif.iso}`);
  }
  return pieces.join(' ');
}

/** 文件大小：13.0 MB */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
