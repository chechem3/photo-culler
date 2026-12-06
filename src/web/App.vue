<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  LanStatus,
  Mark,
  MarkFilter,
  PhotoDto,
  Progress,
  ProjectList,
  Session,
  ThresholdPreset,
} from '../shared/types';
import { GROUP_THRESHOLDS } from '../shared/constants';
import { ApiError, useApi } from './composables/useApi';
import {
  type Preferences,
  defaultPreferences,
  useMedia,
  usePreferences,
} from './composables/usePreferences';
import { useMarks } from './composables/useMarks';
import { useEvents } from './composables/useEvents';
import PhotoGrid from './components/PhotoGrid.vue';
import Lightbox from './components/Lightbox.vue';
import PinGate from './components/PinGate.vue';
import LanPanel from './components/LanPanel.vue';
import ApplyDialog from './components/ApplyDialog.vue';
import HelpDialog from './components/HelpDialog.vue';
import ProjectSwitcher from './components/ProjectSwitcher.vue';
import NewProjectDialog from './components/NewProjectDialog.vue';

const api = useApi();

// ---- 页面上的数据 ----

const EMPTY_PROGRESS: Progress = {
  total: 0,
  indexed: 0,
  thumbs: 0,
  previews: 0,
  failed: 0,
  done: false,
};
const LAN_OFF: LanStatus = { enabled: false, addresses: [], online: 0 };

/** 页面走到了哪一步：正在加载、要输口令、可以用了、连不上服务 */
const boot = ref<'loading' | 'gate' | 'ready' | 'failed'>('loading');
const bootError = ref('');
/** 是不是在电脑本机上打开的：只有这里能改文件、调系统程序 */
const isHost = ref(false);
const prefs = ref<Preferences>(defaultPreferences());
const photos = ref<PhotoDto[]>([]);
const sessions = ref<Session[]>([]);
const groups = ref<string[][]>([]);
const progress = ref<Progress>(EMPTY_PROGRESS);
/** 家人一起筛的状态。只在电脑上有用（口令只给电脑端） */
const lan = ref<LanStatus | null>(null);
/** 工程列表：哪个工程打开着，每个工程的张数和标记数。还没读到之前是 null */
const projects = ref<ProjectList | null>(null);
const NO_PROJECTS: ProjectList = { active: null, projects: [] };
/** 新建工程的窗口 */
const projectOpen = ref(false);

const marks = useMarks(api, () => prefs.value.deviceName.trim() || '没起名的设备');
const events = useEvents({ marks: onMarks, progress: onProgress, lan: onLan, project: onProject });

// 手机：触屏，或者屏幕很窄。同一套页面换一种排法
const coarse = useMedia('(pointer: coarse)');
const narrow = useMedia('(max-width: 720px)');
const mobile = computed(() => coarse.value || narrow.value);

/** 一个工程都没打开：页面上只有工程列表和一句提示 */
const noProject = computed(() => projects.value !== null && projects.value.active === null);
const currentProject = computed(() => {
  const list = projects.value;
  return list ? (list.projects.find((project) => project.id === list.active) ?? null) : null;
});

const FILTERS: { value: MarkFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'unmarked', label: '未标记' },
  { value: 'keep', label: '保留' },
  { value: 'reject', label: '删除' },
];
const THRESHOLDS: { value: ThresholdPreset; label: string }[] = [
  { value: 'strict', label: '严格' },
  { value: 'normal', label: '标准' },
  { value: 'loose', label: '宽松' },
];

// ---- 启动 ----

/** 页面一打开：先试着直接加载（电脑本机不用口令；手机登录过一次也不用） */
async function start(): Promise<void> {
  boot.value = 'loading';
  bootError.value = '';
  // 扫二维码进来的地址带着口令：替使用者输一次，再把口令从地址栏里去掉，免得被转发出去
  const pin = new URLSearchParams(window.location.search).get('pin');
  if (pin) {
    window.history.replaceState(null, '', window.location.pathname);
    // 没登录上也没关系：下面会请使用者输口令
    await api.login(pin).catch(() => undefined);
  }
  let health;
  try {
    health = await api.health();
  } catch (error) {
    boot.value = 'failed';
    bootError.value = message(error);
    return;
  }
  isHost.value = health.isHost;
  prefs.value = usePreferences(health.namespace);
  await enter();
}

/** 手机输对了口令之后再来一次 */
async function loggedIn(): Promise<void> {
  await enter();
}

async function enter(): Promise<void> {
  try {
    const loaded = await loadFirstBatch();
    if (!loaded) {
      boot.value = 'gate';
      return;
    }
    projects.value = await api.projects();
    if (isHost.value) {
      lan.value = await api.lan().catch(() => null);
    }
  } catch (error) {
    boot.value = 'failed';
    bootError.value = message(error);
    return;
  }
  boot.value = 'ready';
  events.connect();
}

/** 读第一批数据。还没登录（401）时返回 false。 */
async function loadFirstBatch(): Promise<boolean> {
  try {
    const [photoList, sessionList, current] = await Promise.all([
      api.photos(),
      api.sessions(),
      api.progress(),
    ]);
    photos.value = photoList;
    sessions.value = sessionList;
    progress.value = current;
    await Promise.all([marks.load(), loadGroups()]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return false;
    }
    throw error;
  }
  return true;
}

// ---- 清单和分组 ----

let groupsRequest = 0;
async function loadGroups(): Promise<void> {
  const request = ++groupsRequest;
  const list = await api.groups(GROUP_THRESHOLDS[prefs.value.threshold]);
  // 期间灵敏度又改过的话，这一次的结果就不要了
  if (request === groupsRequest) {
    groups.value = list;
  }
}

/** 现在的分组阈值，大图找相似照片时也用它 */
const threshold = computed(() => GROUP_THRESHOLDS[prefs.value.threshold]);

watch(
  () => prefs.value.threshold,
  () => {
    loadGroups().catch(showError);
  },
);

let refreshing = false;
let refreshQueued = false;
/** 把照片、会话、分组重新读一遍（后台还在处理、或者整理过照片之后） */
async function refresh(): Promise<void> {
  if (refreshing) {
    refreshQueued = true;
    return;
  }
  refreshing = true;
  try {
    const [photoList, sessionList] = await Promise.all([api.photos(), api.sessions()]);
    photos.value = photoList;
    sessions.value = sessionList;
    await loadGroups();
    reanchor();
  } catch (error) {
    showError(error);
  } finally {
    refreshing = false;
    if (refreshQueued) {
      refreshQueued = false;
      void refresh();
    }
  }
}

let refreshTimer: number | undefined;
function scheduleRefresh(): void {
  if (refreshTimer !== undefined) {
    return;
  }
  refreshTimer = window.setTimeout(() => {
    refreshTimer = undefined;
    void refresh();
  }, 1500);
}

// ---- 服务端推送 ----

function onMarks(): void {
  marks.load().catch(showError);
}

function onProgress(current: Progress): void {
  // 刚从不完整变成全部处理完：清单跟着刷新一次，分组就齐了
  const finished = current.done && !progress.value.done;
  progress.value = current;
  if (finished) {
    void refresh();
  } else if (!current.done) {
    // 分组要等照片的特征算完才会出来，后台处理着的时候隔一会儿刷新一遍
    scheduleRefresh();
  }
}

function onLan(): void {
  if (!isHost.value) {
    return;
  }
  api
    .lan()
    .then((status) => {
      lan.value = status;
    })
    .catch(() => undefined);
}

/** 电脑切换了工程：照片、标记、界面偏好全换成新工程的，整页刷新最稳妥 */
function onProject(): void {
  window.location.reload();
}

// ---- 筛选和计数 ----

const markOf = (photo: PhotoDto) => marks.marks.value[photo.id]?.mark;
const matches = (photo: PhotoDto) => {
  const filter = prefs.value.filter;
  return (
    filter === 'all' ||
    (filter === 'unmarked' ? markOf(photo) === undefined : markOf(photo) === filter)
  );
};
/** 按筛选条件留下来的照片 */
const shown = computed(() => photos.value.filter(matches));

const counts = computed(() => {
  let keep = 0;
  let reject = 0;
  for (const photo of photos.value) {
    const mark = markOf(photo);
    if (mark === 'keep') {
      keep++;
    } else if (mark === 'reject') {
      reject++;
    }
  }
  return { keep, reject, unmarked: photos.value.length - keep - reject };
});

/**
 * 给工程列表的数据。当前打开的工程用页面上的数（和顶栏的计数是同一份，标记一变就跟着变）；
 * 别的工程页面不知道，用服务器读出来的。
 */
const switcherList = computed<ProjectList>(() => {
  const list = projects.value;
  if (!list || list.active === null) {
    return list ?? NO_PROJECTS;
  }
  return {
    ...list,
    projects: list.projects.map((project) =>
      project.id === list.active
        ? {
            ...project,
            total: photos.value.length,
            keep: counts.value.keep,
            reject: counts.value.reject,
          }
        : project,
    ),
  };
});

const progressText = computed(() => {
  const current = progress.value;
  if (current.done || current.total === 0) {
    return '';
  }
  return `后台还在处理：缩略图 ${current.thumbs}/${current.total} · 预览图 ${current.previews}/${current.total}`;
});

const onlineText = computed(() => {
  const online = events.state.online;
  return lan.value?.enabled || online > 1 ? `${online} 台在线` : '';
});
/** 连上过一次之后又断了，才提醒（浏览器会自己重连）。刚打开页面时还没连上属正常，不提醒。 */
const everConnected = ref(false);
watch(
  () => events.state.connected,
  (connected) => {
    if (connected) {
      everConnected.value = true;
    }
  },
);
const offlineText = computed(() =>
  everConnected.value && !events.state.connected ? '实时连接断了，正在重连…' : '',
);

// ---- 大图 ----

const grid = ref<InstanceType<typeof PhotoGrid>>();

/**
 * 大图里在翻看的那一批照片，是打开那一刻的名单快照。
 * 不能用实时筛选结果：在"未标记"里标了一张，它就从筛选结果里消失了，
 * 当前这张会被抽走、后面往前挪一格。用快照的话标完照常翻下一张，关掉大图后网格再按新筛选显示。
 */
const viewer = ref<{ photos: PhotoDto[]; index: number } | null>(null);
/** 上次在大图里看的是哪张：按回车再打开时回到它，网格上也标出来 */
const lastViewed = ref('');

function openViewer(photo: PhotoDto): void {
  const index = shown.value.findIndex((item) => item.id === photo.id);
  if (index < 0) {
    return;
  }
  lastViewed.value = photo.id;
  viewer.value = { photos: [...shown.value], index };
}

function navigate(index: number): void {
  if (viewer.value) {
    viewer.value.index = index;
    lastViewed.value = viewer.value.photos[index]?.id ?? lastViewed.value;
  }
}

/** 从"相似照片"跳过去：那张可能不在当前的筛选结果里，换成全部照片的名单 */
function jump(photo: PhotoDto): void {
  const index = photos.value.findIndex((item) => item.id === photo.id);
  if (index < 0) {
    return;
  }
  lastViewed.value = photo.id;
  viewer.value = { photos: [...photos.value], index };
}

function closeViewer(): void {
  const current = viewer.value?.photos[viewer.value.index];
  viewer.value = null;
  // 网格滚回刚才看的那张，接着往下看
  if (current) {
    grid.value?.reveal(current.id);
  }
}

/** 清单刷新过了，大图里的快照就旧了：换成新的名单，还停在原来那张上；那张已经不在就关掉 */
function reanchor(): void {
  const current = viewer.value;
  if (!current) {
    return;
  }
  const id = current.photos[current.index]?.id;
  const list = shown.value;
  const index = list.findIndex((item) => item.id === id);
  viewer.value = index < 0 ? null : { photos: [...list], index };
}

async function setMarks(ids: string[], mark: Mark | null): Promise<void> {
  try {
    await marks.set(ids, mark);
  } catch (error) {
    showError(error);
  }
}

// ---- 弹窗 ----

const lanOpen = ref(false);
const applyOpen = ref(false);
const helpOpen = ref(false);
/** 手机上收起来的那一栏菜单 */
const menuOpen = ref(false);

function applied(): void {
  // 挪走过的照片已经不在原位，服务器也重新扫描过了：清单跟着刷新
  void refresh();
}

async function rescan(): Promise<void> {
  try {
    progress.value = await api.rescan();
    await refresh();
  } catch (error) {
    showError(error);
  }
}

// ---- 工程 ----

async function switchTo(id: string): Promise<void> {
  try {
    // 切好了服务器会推送 project 事件，页面整页刷新；没切成就把服务器说的原因说出来
    projects.value = await api.openProject(id);
  } catch (error) {
    showError(error);
  }
}

async function forgetProject(id: string): Promise<void> {
  try {
    projects.value = await api.forgetProject(id);
  } catch (error) {
    showError(error);
  }
}

/** 新工程建好了，服务器已经切过去并推送了 project 事件。这里再刷一次：推送万一没到也能进到新工程 */
function created(): void {
  window.location.reload();
}

// ---- 提示 ----

const notice = ref('');
let noticeTimer: number | undefined;

function message(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return error instanceof Error && error.message ? error.message : '操作没成功，请再试一次';
}

function showError(error: unknown): void {
  notice.value = message(error);
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice.value = '';
  }, 6000);
}

// ---- 键盘 ----

const typing = () => {
  const element = document.activeElement as HTMLElement | null;
  if (!element) {
    return false;
  }
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) || element.isContentEditable;
};

/** 焦点在按钮、链接这类东西上：回车留给它们自己用 */
const onControl = () => {
  const element = document.activeElement as HTMLElement | null;
  return !!element && element !== document.body && element.tabIndex >= 0;
};

function onKey(event: KeyboardEvent): void {
  // 大图开着的时候键盘归大图管
  if (viewer.value || boot.value !== 'ready' || typing()) {
    return;
  }
  if (lanOpen.value || applyOpen.value || projectOpen.value) {
    return;
  }
  if (event.key === '?') {
    helpOpen.value = !helpOpen.value;
    return;
  }
  if (event.key === 'Enter' && !onControl() && !helpOpen.value) {
    // 回到上次看的那张；第一次打开看第一张
    const list = shown.value;
    const last = list.findIndex((item) => item.id === lastViewed.value);
    const first = list[last >= 0 ? last : 0];
    if (first) {
      event.preventDefault();
      openViewer(first);
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey);
  void start();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  window.clearTimeout(refreshTimer);
  window.clearTimeout(noticeTimer);
});
</script>

<template>
  <div class="app" :class="{ mobile }">
    <main v-if="boot === 'loading'" class="center">
      <p>正在加载照片…</p>
    </main>

    <main v-else-if="boot === 'failed'" class="center">
      <p class="error">{{ bootError }}</p>
      <button type="button" class="btn" @click="start">重试</button>
    </main>

    <PinGate v-else-if="boot === 'gate'" @logged-in="loggedIn" />

    <template v-else>
      <header v-if="!mobile" class="topbar">
        <ProjectSwitcher
          :list="switcherList"
          :open="noProject"
          can-manage
          @switch="switchTo"
          @forget="forgetProject"
          @create="projectOpen = true"
        />
        <h1>照片筛选器</h1>
        <nav class="seg" aria-label="只看哪种照片">
          <label v-for="option in FILTERS" :key="option.value">
            <input v-model="prefs.filter" type="radio" name="filter" :value="option.value" />
            <span>{{ option.label }}</span>
          </label>
        </nav>
        <nav class="seg" aria-label="分组灵敏度">
          <span class="seg-label">分组</span>
          <label v-for="option in THRESHOLDS" :key="option.value">
            <input v-model="prefs.threshold" type="radio" name="threshold" :value="option.value" />
            <span>{{ option.label }}</span>
          </label>
        </nav>
        <p class="counts">
          保留 {{ counts.keep }} · 删除 {{ counts.reject }} · 未标记 {{ counts.unmarked }}
        </p>
        <div class="tools">
          <button v-if="isHost" type="button" class="btn" @click="lanOpen = true">
            家人一起筛
          </button>
          <button v-if="isHost" type="button" class="btn" @click="applyOpen = true">
            应用筛选…
          </button>
          <button v-if="isHost" type="button" class="btn" @click="rescan">重新扫描</button>
          <button
            type="button"
            class="btn help-button"
            aria-label="快捷键帮助"
            @click="helpOpen = true"
          >
            ?
          </button>
        </div>
        <p v-if="progressText || onlineText || offlineText" class="statusline">
          <span v-if="progressText">{{ progressText }}</span>
          <span v-if="onlineText">{{ onlineText }}</span>
          <span v-if="offlineText" class="warn">{{ offlineText }}</span>
        </p>
        <div class="settings">
          <label>
            缩略图宽度
            <input v-model.number="prefs.thumbWidth" type="range" min="120" max="320" step="20" />
            {{ prefs.thumbWidth }}px
          </label>
          <label>
            <input v-model="prefs.autoNext" type="checkbox" />
            标记后自动跳到下一张
          </label>
          <label>
            这台设备的名字
            <input v-model="prefs.deviceName" type="text" maxlength="40" />
          </label>
        </div>
      </header>

      <header v-else class="topbar phone">
        <div class="row">
          <h1>照片筛选器</h1>
          <button type="button" class="btn" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
            {{ menuOpen ? '收起' : '菜单' }}
          </button>
        </div>
        <div class="row">
          <select v-model="prefs.filter" aria-label="只看哪种照片">
            <option v-for="option in FILTERS" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <select v-model="prefs.threshold" aria-label="分组灵敏度">
            <option v-for="option in THRESHOLDS" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <span v-if="onlineText" class="online">{{ onlineText }}</span>
        </div>
        <div v-if="menuOpen" class="menu">
          <!-- 窄窗口里的电脑：菜单里有工程切换器，切换和新建都能做 -->
          <ProjectSwitcher
            v-if="isHost"
            :list="switcherList"
            can-manage
            @switch="switchTo"
            @forget="forgetProject"
            @create="projectOpen = true"
          />
          <!-- 家人的手机上只写当前工程的名字，没有列表 -->
          <p v-else class="counts">工程：{{ currentProject?.name ?? '没有打开的工程' }}</p>
          <p class="counts">
            保留 {{ counts.keep }} · 删除 {{ counts.reject }} · 未标记 {{ counts.unmarked }}
          </p>
          <p v-if="progressText || offlineText" class="statusline">
            <span v-if="progressText">{{ progressText }}</span>
            <span v-if="offlineText" class="warn">{{ offlineText }}</span>
          </p>
          <label>
            <input v-model="prefs.autoNext" type="checkbox" />
            标记后自动跳到下一张
          </label>
          <label>
            这台设备的名字
            <input v-model="prefs.deviceName" type="text" maxlength="40" />
          </label>
          <div v-if="isHost" class="tools">
            <button type="button" class="btn" @click="lanOpen = true">家人一起筛</button>
            <button type="button" class="btn" @click="applyOpen = true">应用筛选…</button>
            <button type="button" class="btn" @click="rescan">重新扫描</button>
          </div>
        </div>
      </header>

      <main v-if="noProject" class="center">
        <p>{{ isHost ? '打开一个工程，或者新建一个。' : '电脑上还没有打开工程。' }}</p>
      </main>

      <PhotoGrid
        v-else
        ref="grid"
        :photos="photos"
        :sessions="sessions"
        :groups="groups"
        :marks="marks.marks.value"
        :filter="prefs.filter"
        :thumb-width="prefs.thumbWidth"
        :columns="mobile ? 3 : undefined"
        :focus-id="lastViewed"
        @open="openViewer"
      />
    </template>

    <Lightbox
      v-if="viewer"
      :photos="viewer.photos"
      :index="viewer.index"
      :all-photos="photos"
      :groups="groups"
      :marks="marks.marks.value"
      :threshold="threshold"
      :auto-next="prefs.autoNext"
      :is-host="isHost"
      :mobile="mobile"
      @close="closeViewer"
      @navigate="navigate"
      @mark="setMarks"
      @jump="jump"
      @toggle-group="grid?.toggleGroup($event)"
      @help="helpOpen = true"
      @error="showError"
    />

    <LanPanel
      v-if="lanOpen"
      :status="lan ?? LAN_OFF"
      @changed="lan = $event"
      @close="lanOpen = false"
      @error="showError"
    />
    <ApplyDialog
      v-if="applyOpen"
      :photos="photos"
      @close="applyOpen = false"
      @applied="applied"
      @error="showError"
    />
    <HelpDialog v-if="helpOpen" @close="helpOpen = false" />
    <NewProjectDialog
      v-if="projectOpen"
      :list="projects ?? NO_PROJECTS"
      @close="projectOpen = false"
      @created="created"
    />

    <p v-if="notice" class="toast" role="status">{{ notice }}</p>
  </div>
</template>

<style scoped>
.app {
  padding: 12px 16px 40px;
}

.center {
  padding: 48px 16px;
  text-align: center;
  color: var(--muted);
}

.error {
  color: var(--reject);
}

.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 18px;
  margin-bottom: 10px;
}

.topbar h1 {
  margin: 0;
  font-size: 17px;
}

/* 分段选择：一组排在一起的选项 */
.seg {
  display: flex;
  align-items: center;
  border: 1px solid #3a3a3a;
  border-radius: 6px;
  overflow: hidden;
}

.seg-label {
  padding: 0 4px 0 10px;
  color: var(--muted);
  font-size: 13px;
}

.seg label {
  position: relative;
}

.seg input {
  position: absolute;
  inset: 0;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.seg span {
  display: block;
  padding: 5px 12px;
  font-size: 14px;
  cursor: pointer;
}

.seg input:checked + span {
  background: var(--accent);
  color: #fff;
}

.seg input:focus-visible + span {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.counts {
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}

.tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-left: auto;
}

.help-button {
  min-width: 34px;
  padding: 7px 10px;
  font-weight: 700;
}

.topbar .statusline,
.topbar .settings {
  flex-basis: 100%;
}

.statusline {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}

.warn {
  color: var(--reject);
}

.settings {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 18px;
  color: var(--muted);
  font-size: 12px;
}

.settings label,
.menu label {
  display: flex;
  align-items: center;
  gap: 6px;
}

.settings input[type='text'],
.menu input[type='text'] {
  width: 110px;
  padding: 3px 6px;
  border: 1px solid #3a3a3a;
  border-radius: 4px;
  background: #1f1f1f;
  color: var(--fg);
  font-size: 12px;
}

/* 手机：顶栏贴在最上面，其余的收进菜单 */
.phone {
  position: sticky;
  top: 0;
  z-index: 10;
  margin: -12px -16px 10px;
  padding: calc(8px + env(safe-area-inset-top, 0px)) 12px 8px;
  background: var(--bg);
  border-bottom: 1px solid #2a2a2a;
}

.phone .row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.phone .row + .row {
  margin-top: 8px;
}

.phone .row h1 {
  flex: 1;
  font-size: 16px;
}

.phone select {
  padding: 4px 6px;
  border: 1px solid #3a3a3a;
  border-radius: 6px;
  background: #1f1f1f;
  color: var(--fg);
  font-size: 14px;
}

.phone .online {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}

.phone .menu {
  display: grid;
  gap: 10px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid #2a2a2a;
  font-size: 12px;
  color: var(--muted);
}

.phone .menu .tools {
  margin: 0;
}

.toast {
  position: fixed;
  left: 50%;
  z-index: 90;
  max-width: calc(100vw - 32px);
  margin: 0;
  padding: 10px 16px;
  border-radius: 8px;
  background: #3a1512;
  color: #ffb3ad;
  font-size: 14px;
  transform: translateX(-50%);
  bottom: 24px;
}
</style>
