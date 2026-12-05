import { customRef, reactive, ref, watch, type Ref } from 'vue';
import { THUMB_WIDTH_DEFAULT, THUMB_WIDTH_MAX, THUMB_WIDTH_MIN } from '../../shared/constants';
import type { MarkFilter, ThresholdPreset } from '../../shared/types';

/** 这台设备自己的界面偏好。只存在这台设备的浏览器里，别的设备不受影响。 */
export interface Preferences {
  /** 只看哪一种：全部 / 未标记 / 保留 / 删除 */
  filter: MarkFilter;
  /** 分组的灵敏度 */
  threshold: ThresholdPreset;
  /** 网格里缩略图的显示宽度（像素） */
  thumbWidth: number;
  /** 标记之后自动跳到下一张 */
  autoNext: boolean;
  /** 这台设备的名字，会记在它标的每一张照片上 */
  deviceName: string;
}

export const prefsKey = (namespace: string) => `photo-culler:prefs:${namespace}`;

const FILTERS: readonly MarkFilter[] = ['all', 'unmarked', 'keep', 'reject'];
const THRESHOLDS: readonly ThresholdPreset[] = ['strict', 'normal', 'loose'];

const clampWidth = (value: number) => Math.min(THUMB_WIDTH_MAX, Math.max(THUMB_WIDTH_MIN, value));

function guessDeviceName(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /Mobile|Android|iPhone|iPad/i.test(ua) ? '我的手机' : '我的电脑';
}

export function defaultPreferences(): Preferences {
  return {
    filter: 'all',
    threshold: 'normal',
    thumbWidth: THUMB_WIDTH_DEFAULT,
    autoNext: true,
    deviceName: guessDeviceName(),
  };
}

function oneOf<T>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

/** 数值一赋值就限制在可调范围内 */
function clamped(initial: number): Ref<number> {
  return customRef<number>((track, trigger) => ({
    get() {
      track();
      return initial;
    },
    set(value: number) {
      const next = clampWidth(value);
      if (next !== initial) {
        initial = next;
        trigger();
      }
    },
  }));
}

export function usePreferences(namespace: string): Preferences {
  const prefs: Preferences = reactive({
    ...defaultPreferences(),
    thumbWidth: clamped(THUMB_WIDTH_DEFAULT),
  });
  try {
    const stored = JSON.parse(localStorage.getItem(prefsKey(namespace)) ?? 'null') as Record<
      string,
      unknown
    > | null;
    if (typeof stored === 'object' && stored !== null) {
      prefs.filter = oneOf(stored.filter, FILTERS, prefs.filter);
      prefs.threshold = oneOf(stored.threshold, THRESHOLDS, prefs.threshold);
      if (typeof stored.thumbWidth === 'number' && Number.isFinite(stored.thumbWidth)) {
        prefs.thumbWidth = stored.thumbWidth;
      }
      if (typeof stored.autoNext === 'boolean') {
        prefs.autoNext = stored.autoNext;
      }
      if (typeof stored.deviceName === 'string' && stored.deviceName.trim() !== '') {
        prefs.deviceName = stored.deviceName;
      }
    }
  } catch {
    // 存的内容坏了就从头开始
  }

  const save = () => localStorage.setItem(prefsKey(namespace), JSON.stringify({ ...prefs }));
  watch(() => ({ ...prefs }), save, { deep: true });
  return prefs;
}

/** 这个设备的屏幕符不符合某个条件（比如"很窄"或"是触屏"）。浏览器不支持时当作不符合。 */
export function useMedia(query: string): Ref<boolean> {
  const matched = ref(false);
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mql = window.matchMedia(query);
    matched.value = mql.matches;
    mql.addEventListener('change', (event) => {
      matched.value = event.matches;
    });
  }
  return matched;
}
