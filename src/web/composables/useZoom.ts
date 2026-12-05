import { reactive } from 'vue';
import { PREVIEW_SIZES } from '../../shared/constants';

/** 滚轮往下滚 100（一格）时，缩放倍数乘以 e^(-100 × 这个值) ≈ 0.82 */
export const WHEEL_SENSITIVITY = 0.002;
export type ImageSource = (typeof PREVIEW_SIZES)[number] | 'original';

/**
 * 屏幕上要把照片显示成多少像素（长边），就取够用的那一级图：
 * 先用 1600 的预览，不够换 3200 的，再不够才加载原图（手机上不加载原图）。
 */
export function pickSource(neededLongEdge: number, allowOriginal: boolean): ImageSource {
  if (neededLongEdge <= 1600) {
    return 1600;
  }
  if (neededLongEdge <= 3200 || !allowOriginal) {
    return 3200;
  }
  return 'original';
}

/**
 * 最多能放大到几倍（相对"适应窗口"）。
 * 电脑上至少 400%，而且一定放得到 100%（原图的一个像素占屏幕的一个像素）；
 * 手机上不加载原图，以 3200 像素为限。
 */
export function maxZoomFor(options: {
  fitLongEdge: number;
  originalLongEdge: number;
  allowOriginal: boolean;
}): number {
  if (!options.allowOriginal) {
    return Math.min(4, 3200 / options.fitLongEdge);
  }
  return Math.max(4, options.originalLongEdge / options.fitLongEdge);
}

export interface ViewState {
  /** 相对"适应窗口"的倍数，1 是刚好放得下 */
  zoom: number;
  /** 相对屏幕中心的偏移（像素） */
  tx: number;
  ty: number;
}

/** 大图的缩放和平移。坐标都以屏幕中心为原点。 */
export function useZoomView() {
  const view = reactive<ViewState>({ zoom: 1, tx: 0, ty: 0 });

  /** 回到适应窗口 */
  function reset(): void {
    view.zoom = 1;
    view.tx = 0;
    view.ty = 0;
  }

  /** 缩放成 next 倍。(origin.x, origin.y) 这个屏幕上的点缩放前后不动，默认是屏幕中心。 */
  function zoomTo(next: number, origin: { x: number; y: number } = { x: 0, y: 0 }, max = 4): void {
    const target = Math.min(max, Math.max(1, next));
    if (target === view.zoom) {
      return;
    }
    const ratio = target / view.zoom;
    view.tx = origin.x - (origin.x - view.tx) * ratio;
    view.ty = origin.y - (origin.y - view.ty) * ratio;
    view.zoom = target;
    if (target === 1) {
      view.tx = 0;
      view.ty = 0;
    }
  }

  /** 拖动。适应窗口时没什么可拖的。 */
  function panBy(dx: number, dy: number): void {
    if (view.zoom <= 1) {
      return;
    }
    view.tx += dx;
    view.ty += dy;
  }

  /** 图片别被拖出屏幕：content 是适应窗口时的显示尺寸，keep 是至少留在屏幕里的那一条边。 */
  function clamp(
    content: { width: number; height: number },
    viewport: { width: number; height: number },
    keep = 80,
  ): void {
    const width = content.width * view.zoom;
    const height = content.height * view.zoom;
    const limitX = Math.max(0, (width + viewport.width) / 2 - keep);
    const limitY = Math.max(0, (height + viewport.height) / 2 - keep);
    view.tx = Math.min(limitX, Math.max(-limitX, view.tx));
    view.ty = Math.min(limitY, Math.max(-limitY, view.ty));
  }

  return { view, reset, zoomTo, panBy, clamp };
}
