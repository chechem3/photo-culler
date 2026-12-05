import { describe, expect, it } from 'vitest';
import {
  WHEEL_SENSITIVITY,
  maxZoomFor,
  pickSource,
  useZoomView,
} from '../../src/web/composables/useZoom';

describe('useZoomView', () => {
  it('一开始是适应窗口', () => {
    const { view } = useZoomView();
    expect(view).toEqual({ zoom: 1, tx: 0, ty: 0 });
  });

  it('以某一点为中心放大时，那个点在屏幕上的位置不动', () => {
    const { view, zoomTo } = useZoomView();
    zoomTo(2, { x: 100, y: 50 });
    expect(view).toEqual({ zoom: 2, tx: -100, ty: -50 });
    // 这个点放大前后对应的图片位置：(100 + 100) / 2 = 100 / 1
    zoomTo(3, { x: 100, y: 50 });
    expect(view.zoom).toBe(3);
    expect(view.tx).toBe(100 - (100 - -100) * 1.5);
    expect((100 - view.tx) / view.zoom).toBe(100);
  });

  it('不超过最大倍数，也不小于适应窗口；回到适应窗口时位置归零', () => {
    const { view, zoomTo } = useZoomView();
    zoomTo(10, undefined, 4);
    expect(view.zoom).toBe(4);
    zoomTo(2, { x: 300, y: 0 });
    expect(view.tx).toBe(300 - (300 - 0) * 0.5);
    zoomTo(0.2);
    expect(view).toEqual({ zoom: 1, tx: 0, ty: 0 });
  });

  it('适应窗口时不能拖动；放大后可以', () => {
    const { view, zoomTo, panBy } = useZoomView();
    panBy(50, 50);
    expect(view.tx).toBe(0);
    zoomTo(2);
    panBy(50, 50);
    expect(view).toMatchObject({ tx: 50, ty: 50 });
  });

  it('图片不会被拖出屏幕：至少留一条边在屏幕里', () => {
    const { view, zoomTo, panBy, clamp } = useZoomView();
    const content = { width: 800, height: 600 };
    const viewport = { width: 1000, height: 800 };
    zoomTo(2);
    panBy(9999, -9999);
    clamp(content, viewport);
    // 图片 1600×1200，屏幕 1000×800，至少留 80 像素
    expect(view.tx).toBe((1600 + 1000) / 2 - 80);
    expect(view.ty).toBe(-((1200 + 800) / 2 - 80));
    panBy(-9999, 9999);
    clamp(content, viewport);
    expect(view.tx).toBe(-((1600 + 1000) / 2 - 80));
    expect(view.ty).toBe((1200 + 800) / 2 - 80);
  });

  it('reset 回到适应窗口', () => {
    const { view, zoomTo, reset } = useZoomView();
    zoomTo(3);
    reset();
    expect(view).toEqual({ zoom: 1, tx: 0, ty: 0 });
  });
});

describe('pickSource', () => {
  it('屏幕上要显示多少像素，就取够用的那一级图', () => {
    expect(pickSource(800, true)).toBe(1600);
    expect(pickSource(1600, true)).toBe(1600);
    expect(pickSource(1601, true)).toBe(3200);
    expect(pickSource(3200, false)).toBe(3200);
  });

  it('电脑上超过 3200 就加载原图；手机上到 3200 为止', () => {
    expect(pickSource(5000, true)).toBe('original');
    expect(pickSource(5000, false)).toBe(3200);
  });
});

describe('maxZoomFor', () => {
  it('电脑上至少能放到 400%，并且一定放得到 100%', () => {
    expect(maxZoomFor({ fitLongEdge: 1000, originalLongEdge: 1600, allowOriginal: true })).toBe(4);
    expect(
      maxZoomFor({ fitLongEdge: 1000, originalLongEdge: 6240, allowOriginal: true }),
    ).toBeCloseTo(6.24);
  });

  it('手机上以 3200 像素为限，最多 400%', () => {
    expect(
      maxZoomFor({ fitLongEdge: 844, originalLongEdge: 6240, allowOriginal: false }),
    ).toBeCloseTo(3200 / 844);
    expect(maxZoomFor({ fitLongEdge: 400, originalLongEdge: 6240, allowOriginal: false })).toBe(4);
  });
});

describe('灵敏度', () => {
  it('滚轮一格大约放大或缩小两成', () => {
    expect(Math.exp(-100 * WHEEL_SENSITIVITY)).toBeCloseTo(0.82, 1);
    expect(Math.exp(100 * WHEEL_SENSITIVITY)).toBeCloseTo(1.22, 1);
  });
});
