// @vitest-environment happy-dom
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  defaultPreferences,
  prefsKey,
  useMedia,
  usePreferences,
} from '../../src/web/composables/usePreferences';
import { THUMB_WIDTH_MAX, THUMB_WIDTH_MIN } from '../../src/shared/constants';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe('usePreferences', () => {
  it('一开始是默认值', () => {
    const prefs = usePreferences('ns1');
    expect(prefs).toEqual(defaultPreferences());
    expect(prefs.filter).toBe('all');
    expect(prefs.threshold).toBe('normal');
    expect(prefs.autoNext).toBe(true);
  });

  it('改动会存进这台设备的浏览器，键名里带名字空间', async () => {
    const prefs = usePreferences('ns1');
    prefs.filter = 'keep';
    prefs.thumbWidth = 280;
    await nextTick();
    expect(localStorage.getItem(prefsKey('ns1'))).toBe(
      JSON.stringify({ ...defaultPreferences(), filter: 'keep', thumbWidth: 280 }),
    );
  });

  it('下次打开读回上次的设置', () => {
    const saved = {
      ...defaultPreferences(),
      filter: 'reject',
      threshold: 'loose',
      thumbWidth: 140,
      autoNext: false,
      deviceName: '爸爸的手机',
    };
    localStorage.setItem(prefsKey('ns2'), JSON.stringify(saved));
    expect(usePreferences('ns2')).toEqual(saved);
  });

  it('换个照片目录（名字空间）互不影响', () => {
    localStorage.setItem(
      prefsKey('nsA'),
      JSON.stringify({ ...defaultPreferences(), filter: 'keep' }),
    );
    expect(usePreferences('nsA').filter).toBe('keep');
    expect(usePreferences('nsB').filter).toBe('all');
  });

  it('存过的值不合理时退回默认，不会把界面弄坏', () => {
    localStorage.setItem(
      prefsKey('ns3'),
      JSON.stringify({ filter: 'delete', threshold: 3, thumbWidth: 99999, autoNext: 'yes' }),
    );
    const prefs = usePreferences('ns3');
    expect(prefs.filter).toBe('all');
    expect(prefs.threshold).toBe('normal');
    expect(prefs.thumbWidth).toBe(THUMB_WIDTH_MAX);
    expect(prefs.autoNext).toBe(defaultPreferences().autoNext);
    expect(prefs.deviceName).toBe(defaultPreferences().deviceName);
  });

  it('缩略图宽度限制在可调范围内', () => {
    const prefs = usePreferences('ns4');
    prefs.thumbWidth = 10;
    expect(prefs.thumbWidth).toBe(THUMB_WIDTH_MIN);
    prefs.thumbWidth = 5000;
    expect(prefs.thumbWidth).toBe(THUMB_WIDTH_MAX);
  });

  it('存的内容根本不是 JSON 时当没有', () => {
    localStorage.setItem(prefsKey('ns5'), '不是 JSON');
    expect(usePreferences('ns5')).toEqual(defaultPreferences());
  });
});

describe('useMedia', () => {
  it('浏览器不支持 matchMedia 时当作不匹配', () => {
    expect(useMedia('(max-width: 760px)').value).toBe(false);
  });

  it('支持时跟着媒体查询走', async () => {
    const listeners = new Set<() => void>();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: query === '(pointer: coarse)',
        media: query,
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: () => undefined,
      }),
    });
    const narrow = useMedia('(max-width: 760px)');
    const coarse = useMedia('(pointer: coarse)');
    expect(narrow.value).toBe(false);
    expect(coarse.value).toBe(true);
    expect(listeners.size).toBe(2);
  });
});
