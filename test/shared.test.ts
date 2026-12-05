import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THRESHOLD_NAME,
  FEATURE_SIDE,
  GROUP_MAX_SPAN_SECONDS,
  GROUP_THRESHOLDS,
  GROUP_WINDOW_SECONDS,
  PIN_BLOCK_MS,
  PIN_DIGITS,
  PIN_MAX_ATTEMPTS,
  PIN_WINDOW_MS,
  PREVIEW_QUALITY,
  PREVIEW_SIZES,
  QUEUE_CONCURRENCY,
  SESSION_GAP_MINUTES,
  THUMB_LONG_EDGE,
  THUMB_QUALITY,
  THUMB_WIDTH_DEFAULT,
  THUMB_WIDTH_MAX,
  THUMB_WIDTH_MIN,
} from '../src/shared/constants';

// 这些数值来自计划，改掉任何一项都等于改计划。
describe('常量和计划一致', () => {
  it('图片尺寸与质量', () => {
    expect(THUMB_LONG_EDGE).toBe(480);
    expect(THUMB_QUALITY).toBe(82);
    expect([...PREVIEW_SIZES]).toEqual([1600, 3200]);
    expect(PREVIEW_QUALITY).toBe(85);
    expect(FEATURE_SIDE).toBe(16);
  });

  it('会话与分组', () => {
    expect(SESSION_GAP_MINUTES).toBe(20);
    expect(GROUP_WINDOW_SECONDS).toBe(60);
    expect(GROUP_MAX_SPAN_SECONDS).toBe(300);
    expect(GROUP_THRESHOLDS).toEqual({ strict: 0.92, normal: 0.85, loose: 0.72 });
    expect(DEFAULT_THRESHOLD_NAME).toBe('normal');
  });

  it('界面与队列', () => {
    expect(THUMB_WIDTH_DEFAULT).toBe(200);
    expect(THUMB_WIDTH_MIN).toBe(120);
    expect(THUMB_WIDTH_MAX).toBe(320);
    expect(QUEUE_CONCURRENCY).toBe(4);
  });

  it('局域网口令', () => {
    expect(PIN_DIGITS).toBe(6);
    expect(PIN_MAX_ATTEMPTS).toBe(5);
    expect(PIN_WINDOW_MS).toBe(60_000);
    expect(PIN_BLOCK_MS).toBe(5 * 60_000);
  });
});
