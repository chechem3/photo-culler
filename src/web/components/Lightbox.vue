<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { Mark, Marks, PhotoDto } from '../../shared/types';
import { type SimilarItem, originalUrl, previewUrl, thumbUrl, useApi } from '../composables/useApi';
import { WHEEL_SENSITIVITY, maxZoomFor, pickSource, useZoomView } from '../composables/useZoom';
import { formatDate, formatBytes, formatExif, formatTime } from '../format';

interface Props {
  /** 可以翻看的照片（已经按筛选条件滤过），按拍摄时间排好 */
  photos: PhotoDto[];
  /** 当前是第几张 */
  index: number;
  /** 全部照片：相似照片可能在筛选掉的里面 */
  allPhotos: PhotoDto[];
  /** 相似分组，只含两张及以上的 */
  groups: string[][];
  marks: Marks;
  /** 现在的分组阈值，找相似照片时用 */
  threshold: number;
  /** 标记之后自动跳到下一张 */
  autoNext: boolean;
  /** 是电脑本机：有系统入口，放大时可以加载原图 */
  isHost: boolean;
  /** 手机（触屏或窄屏）：手势操作，底部一排按钮，不加载原图 */
  mobile: boolean;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'navigate', index: number): void;
  (event: 'mark', ids: string[], mark: Mark | null): void;
  /** 跳到一张不在当前列表里的照片（比如相似照片） */
  (event: 'jump', photo: PhotoDto): void;
  /** 展开或收起网格里的当前组 */
  (event: 'toggle-group', key: string): void;
  (event: 'help'): void;
  (event: 'error', message: string): void;
}>();

const api = useApi();
const photo = computed(() => props.photos[props.index] as PhotoDto);
const entry = computed(() => props.marks[photo.value?.id]);
const exifText = computed(() => formatExif(photo.value.exif));

// ---- 组和相似照片 ----

const groupKeyOf = (id: string | undefined) =>
  id === undefined ? '' : (props.groups.find((members) => members.includes(id))?.join(',') ?? '');
const group = computed(() => {
  const key = groupKeyOf(photo.value?.id);
  if (!key) {
    return [];
  }
  const ids = new Set(key.split(','));
  return props.photos.filter((item) => ids.has(item.id));
});

const similar = ref<SimilarItem[]>([]);
let similarRequest = 0;
watch(
  () => photo.value?.id,
  async (id) => {
    const request = ++similarRequest;
    similar.value = [];
    if (!id) {
      return;
    }
    try {
      const result = await api.similar(id, props.threshold);
      // 期间已经翻到别的照片了，这一次的结果就不要了
      if (request === similarRequest) {
        similar.value = result.filter((item) => item.id !== id);
      }
    } catch {
      // 拿不到就不显示这一条
    }
  },
  { immediate: true },
);
const allById = computed(() => new Map(props.allPhotos.map((item) => [item.id, item] as const)));
const similarPhotos = computed(() =>
  similar.value
    .map((item) => allById.value.get(item.id))
    .filter((item): item is PhotoDto => item !== undefined),
);

// ---- 缩放 ----

const { view, reset, zoomTo, panBy, clamp } = useZoomView();

/** 放照片的这一块屏幕有多大 */
const stage = ref<HTMLElement>();
const stageSize = reactive({ width: 0, height: 0 });
function measure(): void {
  const element = stage.value;
  if (!element) {
    return;
  }
  stageSize.width = element.clientWidth;
  stageSize.height = element.clientHeight;
}

const viewport = computed(() => ({
  width: stageSize.width || window.innerWidth,
  height: stageSize.height || window.innerHeight,
}));
/** 照片转正之后的像素尺寸 */
const oriented = computed(() => {
  const { width, height, orientation } = photo.value;
  if (!width || !height) {
    return { width: 3, height: 2 };
  }
  return orientation >= 5 ? { width: height, height: width } : { width, height };
});
/** "适应窗口"时照片在屏幕上的大小 */
const fit = computed(() => {
  const scale = Math.min(
    viewport.value.width / oriented.value.width,
    viewport.value.height / oriented.value.height,
  );
  return { width: oriented.value.width * scale, height: oriented.value.height * scale };
});
const fitLongEdge = computed(() => Math.max(fit.value.width, fit.value.height));
const originalLongEdge = computed(() => Math.max(photo.value.width, photo.value.height) || 1);
const maxZoom = computed(() =>
  maxZoomFor({
    fitLongEdge: fitLongEdge.value,
    originalLongEdge: originalLongEdge.value,
    allowOriginal: props.isHost,
  }),
);
/** 100%：原图的一个像素占屏幕的一个像素 */
const fullZoom = computed(() => originalLongEdge.value / fitLongEdge.value);
/** 屏幕上现在要把照片显示成多少像素（按屏幕的物理像素算） */
const needed = computed(() => fitLongEdge.value * view.zoom * (window.devicePixelRatio || 1));
const source = computed(() => pickSource(needed.value, props.isHost));
/** 更清楚的那一级图；用不着就是空字符串 */
const hiUrl = computed(() => {
  if (source.value === 1600) {
    return '';
  }
  return source.value === 3200 ? previewUrl(photo.value, 3200) : originalUrl(photo.value);
});
const hiReady = ref(false);
watch(hiUrl, () => {
  hiReady.value = false;
});

const canvasStyle = computed(() => ({
  transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.zoom})`,
}));

function zoomBy(factor: number, origin: { x: number; y: number } = { x: 0, y: 0 }): void {
  zoomTo(view.zoom * factor, origin, maxZoom.value);
}
function goFull(): void {
  zoomTo(fullZoom.value, { x: 0, y: 0 }, maxZoom.value);
}
// 在同一组里翻看时保留缩放位置，方便比较同一处细节；翻到组外回到适应窗口
watch(
  () => photo.value?.id,
  (now, before) => {
    const key = groupKeyOf(now);
    if (!key || key !== groupKeyOf(before)) {
      reset();
    }
  },
);
watch(fit, () => {
  if (view.zoom > 1) {
    clamp(fit.value, viewport.value);
  }
});

// ---- 手势 ----

/** 每根手指上一次的位置，以屏幕中心为原点 */
const pointers = new Map<number, { x: number; y: number }>();
let pinchStart:
  | { distance: number; zoom: number; mid: { x: number; y: number }; tx: number; ty: number }
  | undefined;
/** 单指按下的位置和时刻：用来判断最后是不是一次横向一划 */
let swipeStart: { x: number; y: number; time: number } | undefined;

/** 一划至少要划多远（像素）；划得快（不到这么久）或者划得远（超过舞台的一半宽）都算 */
const SWIPE_MIN_DISTANCE = 50;
const SWIPE_FAST_MS = 700;
/** 捏合之后停在这个倍数以内，看上去就是没放大：直接当作回到适应窗口 */
const FIT_SNAP_BELOW = 1.05;

function local(event: { clientX: number; clientY: number }): { x: number; y: number } {
  const rect = stage.value?.getBoundingClientRect();
  return {
    x: event.clientX - (rect?.left ?? 0) - (rect?.width ?? 0) / 2,
    y: event.clientY - (rect?.top ?? 0) - (rect?.height ?? 0) / 2,
  };
}
const distance = () => {
  const [a, b] = [...pointers.values()];
  return Math.hypot(a!.x - b!.x, a!.y - b!.y);
};
const midpoint = () => {
  const [a, b] = [...pointers.values()];
  return { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
};

function pointerDown(event: PointerEvent): void {
  try {
    stage.value?.setPointerCapture(event.pointerId);
  } catch {
    // 有的环境不支持，没关系
  }
  pointers.set(event.pointerId, local(event));
  if (pointers.size === 1) {
    swipeStart = { ...local(event), time: Date.now() };
    pinchStart = undefined;
  } else if (pointers.size === 2) {
    pinchStart = {
      distance: distance(),
      zoom: view.zoom,
      mid: midpoint(),
      tx: view.tx,
      ty: view.ty,
    };
  }
}

function pointerMove(event: PointerEvent): void {
  const previous = pointers.get(event.pointerId);
  if (!previous) {
    return;
  }
  const point = local(event);
  pointers.set(event.pointerId, point);
  if (pointers.size === 1 && swipeStart) {
    if (view.zoom > 1) {
      // 放大之后单指拖动是平移；没放大时手指划过去不动图，等抬起时再判断是不是一划
      panBy(point.x - previous.x, point.y - previous.y);
      clamp(fit.value, viewport.value);
    }
  } else if (pointers.size === 2 && pinchStart) {
    // 双指捏合：两指之间距离变了多少，倍数就变多少；中点挪动时图片跟着挪
    const start = pinchStart;
    const zoom = Math.min(maxZoom.value, Math.max(1, (start.zoom * distance()) / start.distance));
    const mid = midpoint();
    // 手势开始时中点对着图片上的哪一点，现在还对着它
    view.tx = mid.x - ((start.mid.x - start.tx) / start.zoom) * zoom;
    view.ty = mid.y - ((start.mid.y - start.ty) / start.zoom) * zoom;
    view.zoom = zoom;
    clamp(fit.value, viewport.value);
  }
}

function pointerUp(event: PointerEvent): void {
  pointers.delete(event.pointerId);
  const start = swipeStart;
  const wasPinching = pinchStart !== undefined;
  pinchStart = undefined;
  swipeStart = undefined;
  // 捏合之后差不多回到适应窗口的，就当作回到了：不然图片看着没放大，单指一划却是平移
  if (wasPinching && view.zoom < FIT_SNAP_BELOW) {
    reset();
  }
  if (pointers.size > 0) {
    // 双指抬起了一根：剩下那根从它现在的位置重新开始算
    const [rest] = pointers.values();
    swipeStart = { ...rest, time: Date.now() };
    return;
  }
  // 没放大的时候，横向一划是翻图（手机上的手势）
  if (!start || !props.mobile || view.zoom !== 1) {
    return;
  }
  const point = local(event);
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const ms = Date.now() - start.time;
  const width = stage.value?.clientWidth ?? 0;
  const sideways = Math.abs(dx) > SWIPE_MIN_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.2;
  if (sideways && (ms < SWIPE_FAST_MS || Math.abs(dx) > width / 2)) {
    go(props.index + (dx < 0 ? 1 : -1));
  }
}

/** 系统打断了这次手势（比如长按弹出了菜单）：什么都不算 */
function pointerCancel(event: PointerEvent): void {
  pointers.delete(event.pointerId);
  pinchStart = undefined;
  swipeStart = undefined;
}

function wheel(event: WheelEvent): void {
  zoomBy(Math.exp(-event.deltaY * WHEEL_SENSITIVITY), local(event));
}

/**
 * 双击：电脑上在"适应窗口"和 100% 之间切换，鼠标指着的那一点不动；
 * 手机上 100% 太大（一屏只看得下原图的一角），切到一个放大的档位，再双击回去。
 */
function doubleClick(event: MouseEvent): void {
  if (view.zoom > 1) {
    reset();
  } else if (props.mobile) {
    zoomTo(Math.min(2.5, maxZoom.value), local(event), maxZoom.value);
  } else {
    zoomTo(fullZoom.value, local(event), maxZoom.value);
  }
}

// ---- 翻图、标记 ----

function go(index: number): void {
  if (index >= 0 && index < props.photos.length) {
    emit('navigate', index);
  }
}

function markAndNext(mark: Mark | null): void {
  emit('mark', [photo.value.id], mark);
  if (props.autoNext) {
    go(props.index + 1);
  }
}

/** 只留这张：当前这张标保留，组里其余的标删除 */
function keepOnlyThis(): void {
  const others = group.value.filter((item) => item.id !== photo.value.id);
  emit('mark', [photo.value.id], 'keep');
  if (others.length > 0) {
    emit(
      'mark',
      others.map((item) => item.id),
      'reject',
    );
  }
}

function rejectGroup(): void {
  // 不在组里的时候就只是当前这一张
  const members = group.value.length > 1 ? group.value : [photo.value];
  emit(
    'mark',
    members.map((item) => item.id),
    'reject',
  );
}

async function runSystem(action: 'open' | 'reveal'): Promise<void> {
  if (!props.isHost) {
    return;
  }
  try {
    if (action === 'open') {
      await api.open(photo.value.id);
    } else {
      await api.reveal(photo.value.id);
    }
  } catch (error) {
    emit('error', (error as Error).message);
  }
}

/** 点完按钮把焦点拿走，方向键才能继续翻图 */
function press(event: MouseEvent, action: () => void): void {
  action();
  (event.currentTarget as HTMLElement | null)?.blur();
}

const typing = () => {
  const element = document.activeElement as HTMLElement | null;
  if (!element) {
    return false;
  }
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) || element.isContentEditable;
};
/** 焦点在按钮、链接或滑块上：方向键留给它们自己用，不翻图 */
const onControl = () => {
  const element = document.activeElement as HTMLElement | null;
  if (!element || element === document.body) {
    return false;
  }
  return ['BUTTON', 'A', 'SELECT', 'SUMMARY'].includes(element.tagName) || element.tabIndex >= 0;
};

function onKey(event: KeyboardEvent): void {
  if (typing()) {
    return;
  }
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  switch (key) {
    case 'Escape':
      event.preventDefault();
      emit('close');
      break;
    case 'ArrowLeft':
    case 'ArrowRight':
      if (!onControl()) {
        event.preventDefault();
        go(props.index + (key === 'ArrowRight' ? 1 : -1));
      }
      break;
    case 'p':
      if (event.shiftKey) {
        keepOnlyThis();
      } else {
        markAndNext('keep');
      }
      break;
    case 'x':
      if (event.shiftKey) {
        rejectGroup();
      } else {
        markAndNext('reject');
      }
      break;
    case 'u':
      markAndNext(null);
      break;
    case '+':
    case '=':
      zoomBy(1.5);
      break;
    case '-':
    case '_':
      zoomBy(1 / 1.5);
      break;
    case '0':
      reset();
      break;
    case '1':
      goFull();
      break;
    case 'g': {
      const groupKey = groupKeyOf(photo.value.id);
      if (groupKey) {
        emit('toggle-group', groupKey);
      }
      break;
    }
    case 'o':
      void runSystem(event.shiftKey ? 'reveal' : 'open');
      break;
    case '?':
      emit('help');
      break;
    default:
  }
}

const markNote = computed(() => {
  const item = entry.value;
  if (!item) {
    return '';
  }
  return `${item.by} 标为${item.mark === 'keep' ? '保留' : '删除'} · ${formatDate(item.at)} ${formatTime(item.at)}`;
});

let resizeObserver: ResizeObserver | undefined;

onMounted(() => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', measure);
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(measure);
    if (stage.value) {
      resizeObserver.observe(stage.value);
    }
  }
  measure();
  document.body.classList.add('lightbox-open');
  stage.value?.focus();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', measure);
  resizeObserver?.disconnect();
  document.body.classList.remove('lightbox-open');
});

// 翻图之后让组里当前这一张在胶片条里露出来
const strip = ref<HTMLElement>();
watch(
  () => [props.index, photo.value?.id],
  async () => {
    await nextTick();
    strip.value
      ?.querySelector('.chip.current')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  },
  { immediate: true },
);
</script>

<template>
  <div
    class="lightbox"
    :class="{ mobile }"
    role="dialog"
    aria-modal="true"
    :aria-label="photo?.name"
  >
    <header v-if="photo" class="info">
      <div class="line">
        <strong>{{ photo.name }}</strong>
        <span
          v-if="entry"
          class="badge"
          :class="entry.mark"
          :aria-label="entry.mark === 'keep' ? '已标保留' : '已标删除'"
          >{{ entry.mark === 'keep' ? '✓' : '✗' }}</span
        >
        <span>{{ formatTime(photo.takenAt) }}</span>
        <span v-if="exifText">{{ exifText }}</span>
        <span>{{ formatBytes(photo.size) }}</span>
        <span class="index">{{ index + 1 }}/{{ photos.length }}</span>
      </div>
      <div v-if="markNote" class="note">{{ markNote }}</div>
    </header>

    <div
      ref="stage"
      class="stage"
      tabindex="-1"
      @pointerdown="pointerDown"
      @pointermove="pointerMove"
      @pointerup="pointerUp"
      @pointercancel="pointerCancel"
      @wheel.prevent="wheel"
      @dblclick="doubleClick"
    >
      <div v-if="photo" class="canvas" :style="canvasStyle">
        <img class="base" :src="previewUrl(photo, 1600)" :alt="photo.name" draggable="false" />
        <img
          v-if="hiUrl"
          class="hi"
          :class="{ ready: hiReady }"
          :src="hiUrl"
          alt=""
          draggable="false"
          @load="hiReady = true"
        />
      </div>
    </div>

    <div v-if="photo" ref="strip" class="strips">
      <div v-if="group.length > 1" class="strip">
        <span class="label">同一组 {{ group.length }} 张</span>
        <button
          v-for="member in group"
          :key="member.id"
          type="button"
          class="chip"
          :class="{ current: member.id === photo.id }"
          :title="member.name"
          @click="press($event, () => go(photos.indexOf(member)))"
        >
          <img :src="thumbUrl(member)" alt="" />
          <span v-if="marks[member.id]" class="dot" :class="marks[member.id]!.mark"></span>
        </button>
      </div>
      <div v-if="similarPhotos.length > 0" class="strip">
        <span class="label">相似照片（其它时段）</span>
        <button
          v-for="item in similarPhotos"
          :key="item.id"
          type="button"
          class="chip"
          :title="item.name"
          @click="press($event, () => emit('jump', item))"
        >
          <img :src="thumbUrl(item)" alt="" />
          <span v-if="marks[item.id]" class="dot" :class="marks[item.id]!.mark"></span>
        </button>
      </div>
    </div>

    <div v-if="!mobile" class="toolbar">
      <button type="button" class="mark keep" @click="press($event, () => markAndNext('keep'))">
        保留 <kbd>P</kbd>
      </button>
      <button type="button" class="mark reject" @click="press($event, () => markAndNext('reject'))">
        删除 <kbd>X</kbd>
      </button>
      <button type="button" @click="press($event, () => markAndNext(null))">
        取消标记 <kbd>U</kbd>
      </button>
      <span class="sep"></span>
      <button type="button" @click="press($event, reset)">适应窗口 <kbd>0</kbd></button>
      <button type="button" @click="press($event, goFull)">100% <kbd>1</kbd></button>
      <template v-if="isHost">
        <span class="sep"></span>
        <button type="button" @click="press($event, () => runSystem('open'))">
          系统看图软件打开 <kbd>O</kbd>
        </button>
        <button type="button" @click="press($event, () => runSystem('reveal'))">
          定位文件 <kbd>Shift+O</kbd>
        </button>
      </template>
      <span class="sep"></span>
      <button type="button" @click="emit('close')">关闭 <kbd>Esc</kbd></button>
    </div>

    <div v-else class="mobile-bar">
      <button type="button" @click="emit('close')">关闭</button>
      <button type="button" class="mark keep" @click="markAndNext('keep')">保留</button>
      <button type="button" class="mark reject" @click="markAndNext('reject')">删除</button>
      <button type="button" @click="markAndNext(null)">取消标记</button>
      <!-- 长按保存下来的是屏幕上显示的那张图，也就是预览图；要原图，就在新标签页里打开原图的文件 -->
      <a v-if="photo" :href="originalUrl(photo)" target="_blank" rel="noopener">原图</a>
    </div>

    <template v-if="!mobile">
      <button
        v-if="index > 0"
        type="button"
        class="nav prev"
        aria-label="上一张"
        @click="press($event, () => go(index - 1))"
      >
        ‹
      </button>
      <button
        v-if="index < photos.length - 1"
        type="button"
        class="nav next"
        aria-label="下一张"
        @click="press($event, () => go(index + 1))"
      >
        ›
      </button>
    </template>
  </div>
</template>

<style scoped>
.lightbox {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  background: rgb(0 0 0 / 0.96);
  color: var(--fg);
}

.info {
  padding: 10px 16px 6px;
  font-size: 13px;
  color: var(--muted);
}

.info .line {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
}

.info strong {
  color: var(--fg);
  font-size: 15px;
}

.info .index {
  font-variant-numeric: tabular-nums;
}

.info .note {
  margin-top: 2px;
  color: var(--muted);
}

/* 当前这张的标记角标，和网格里的一样 */
.info .badge {
  display: inline-grid;
  place-items: center;
  align-self: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--keep);
  color: #fff;
  font-size: 14px;
  font-weight: 700;
}

.info .badge.reject {
  background: var(--reject);
}

.stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  outline: none;
  cursor: grab;
}

.stage:active {
  cursor: grabbing;
}

.canvas {
  position: absolute;
  inset: 0;
  transform-origin: center center;
}

.canvas img {
  position: absolute;
  inset: 0;
  display: block;
  margin: auto;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  -webkit-user-drag: none;
}

.canvas .hi {
  opacity: 0;
  transition: opacity 0.15s;
}

.canvas .hi.ready {
  opacity: 1;
}

.strips {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 12px;
}

.strip {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: thin;
}

.strip .label {
  flex: none;
  font-size: 12px;
  color: var(--muted);
}

.chip {
  position: relative;
  flex: none;
  width: 52px;
  height: 52px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 4px;
  background: #222;
  overflow: hidden;
  cursor: pointer;
}

.chip img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.chip.current {
  border-color: var(--accent);
}

.chip .dot {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.dot.keep {
  background: var(--keep);
}

.dot.reject {
  background: var(--reject);
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: center;
  padding: 8px 12px calc(8px + env(safe-area-inset-bottom, 0px));
}

.toolbar button,
.mobile-bar button,
.mobile-bar a {
  padding: 7px 12px;
  border: 1px solid #3a3a3a;
  border-radius: 6px;
  background: #1f1f1f;
  color: var(--fg);
  font-size: 14px;
  text-decoration: none;
  cursor: pointer;
}

.toolbar button:hover,
.mobile-bar button:hover,
.mobile-bar a:hover {
  background: #2c2c2c;
}

.toolbar button:focus-visible,
.mobile-bar button:focus-visible,
.mobile-bar a:focus-visible,
.nav:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.toolbar .mark.keep,
.mobile-bar .mark.keep {
  border-color: var(--keep);
  color: var(--keep);
}

.toolbar .mark.reject,
.mobile-bar .mark.reject {
  border-color: var(--reject);
  color: var(--reject);
}

.toolbar kbd {
  margin-left: 4px;
  padding: 0 5px;
  border: 1px solid #444;
  border-radius: 3px;
  font-family: inherit;
  font-size: 11px;
  color: var(--muted);
}

.toolbar .sep {
  width: 1px;
  align-self: stretch;
  margin: 2px 4px;
  background: #333;
}

.mobile-bar {
  display: grid;
  /* 五个并排：关闭、保留、删除、取消标记、原图。窄屏上也放得下，所以字和间距收一点 */
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
  padding: 8px 12px calc(10px + env(safe-area-inset-bottom, 0px));
}

.mobile-bar button,
.mobile-bar a {
  padding: 14px 2px;
  font-size: 15px;
  text-align: center;
  white-space: nowrap;
}

.nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 44px;
  height: 72px;
  border: 0;
  border-radius: 6px;
  background: rgb(0 0 0 / 0.45);
  color: #fff;
  font-size: 34px;
  line-height: 1;
  cursor: pointer;
}

.nav:hover {
  background: rgb(0 0 0 / 0.7);
}

.nav.prev {
  left: 8px;
}

.nav.next {
  right: 8px;
}

/* 手机：信息更紧凑，胶片条在底部按钮上面 */
.lightbox.mobile .info {
  padding-top: calc(8px + env(safe-area-inset-top, 0px));
}

.lightbox.mobile .strips {
  padding-bottom: 2px;
}
</style>
