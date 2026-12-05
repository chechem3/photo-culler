<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ProjectList } from '../../shared/types';
import { ApiError, useApi } from '../composables/useApi';

interface Props {
  /** 现在的工程列表：填了个已经是工程的文件夹时当场说出来 */
  list: ProjectList;
}

/** 新建工程：选一个照片文件夹，名字和筛选结果的位置自动出来。只在电脑上有。 */
const props = defineProps<Props>();
const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'created'): void;
}>();

const api = useApi();
const photoRoot = ref('');
/** 筛选结果放哪：空着表示按规则自动生成 */
const customOutput = ref('');
const editingOutput = ref(false);
const busy = ref(false);
const error = ref('');
/** 这台电脑能不能调出系统的"选择文件夹"窗口：浏览器报的是 Windows 才先这么认为 */
const platform =
  (navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ??
  navigator.platform ??
  '';
const canPick = ref(/Win/i.test(platform));

const lastSep = (value: string): number =>
  Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
const trimmedRoot = (): string => photoRoot.value.trim().replace(/[\\/]+$/, '');
/** 文件夹的名字：路径的最后一段 */
const folderName = (value: string): string => value.slice(lastSep(value) + 1);
const parentOf = (value: string): string => value.slice(0, lastSep(value));
/** 比较两个路径是不是同一个文件夹：不分大小写，斜杠方向不算差别 */
const sameFolder = (a: string, b: string): boolean =>
  a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();

const name = computed(() => {
  const value = trimmedRoot();
  return value ? folderName(value) : '';
});

/** 按规则生成的筛选结果位置，先给人看一眼；真正建的时候由服务器按那一刻的时间定 */
const autoOutput = computed((): string => {
  const root = trimmedRoot();
  if (!root || !name.value) {
    return '';
  }
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(
    now.getHours(),
  )}${two(now.getMinutes())}`;
  const parent = parentOf(root);
  return parent ? `${parent}\\${stamp} ${name.value} 筛选结果` : `${stamp} ${name.value} 筛选结果`;
});

const outputDir = computed(() => customOutput.value.trim() || autoOutput.value);

/** 填进去就检查：这个文件夹是不是已经是工程了 */
const existing = computed(() => {
  const root = trimmedRoot();
  return root
    ? props.list.projects.find((project) => sameFolder(project.photoRoot, root))
    : undefined;
});
const blank = computed(() => trimmedRoot() === '');
const canCreate = computed(() => !blank.value && !existing.value && !busy.value);

// 路径改了，服务器上次说的原因（文件夹不存在、筛选结果在照片文件夹里面……）就不成立了
watch([photoRoot, customOutput], () => {
  error.value = '';
});

async function pick(): Promise<void> {
  if (busy.value) {
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    const result = await api.pickFolder();
    if (result.unsupported) {
      // 这个系统上调不出来：按钮收起，只留"自己填路径"这一条路
      canPick.value = false;
    } else if (result.path) {
      photoRoot.value = result.path;
    }
  } catch (caught) {
    error.value = caught instanceof ApiError ? caught.message : '操作没成功，请再试一次';
  } finally {
    busy.value = false;
  }
}

async function create(): Promise<void> {
  if (!canCreate.value) {
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    await api.createProject(trimmedRoot(), customOutput.value.trim() || undefined);
    emit('created');
  } catch (caught) {
    // 文件夹不存在、已经是工程、筛选结果在照片文件夹里面……服务器说的原因放在窗口里
    error.value = caught instanceof ApiError ? caught.message : '操作没成功，请再试一次';
  } finally {
    busy.value = false;
  }
}

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !busy.value) {
    emit('close');
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <div class="overlay" @click.self="!busy && emit('close')">
    <section class="dialog new-project" role="dialog" aria-modal="true" aria-label="新建工程">
      <h2>新建工程</h2>

      <div class="field">
        <label for="np-root">照片文件夹</label>
        <div class="line">
          <input
            id="np-root"
            v-model="photoRoot"
            aria-label="照片文件夹"
            type="text"
            placeholder="D:\照片\2027元旦"
            spellcheck="false"
            autocomplete="off"
          />
          <button v-if="canPick" type="button" class="btn" :disabled="busy" @click="pick">
            选择文件夹…
          </button>
        </div>
        <p v-if="!canPick" class="hint">这台电脑上调不出选文件夹的窗口，直接把路径填进去。</p>
        <p v-if="existing" class="error" role="status">
          这个文件夹已经是工程了：{{ existing.name }}
        </p>
      </div>

      <div class="field">
        <span class="label">名字</span>
        <p class="value">{{ name || '——' }}</p>
        <p class="hint">工程的名字就是文件夹的名字，跟着文件夹走，不用填。</p>
      </div>

      <div class="field">
        <label for="np-out">筛选结果</label>
        <input
          v-if="editingOutput"
          id="np-out"
          v-model="customOutput"
          aria-label="筛选结果文件夹"
          type="text"
          spellcheck="false"
          autocomplete="off"
        />
        <p v-else class="value path">{{ outputDir || '——' }}</p>
        <div class="line">
          <button
            type="button"
            class="btn small"
            :disabled="busy"
            @click="editingOutput = !editingOutput"
          >
            {{ editingOutput ? '改回自动' : '改…' }}
          </button>
        </div>
        <p class="hint">
          默认放在照片文件夹的旁边，名字是"时间戳 文件夹名
          筛选结果"，时间戳是创建工程的时刻。这个文件夹现在还不建，第一次"应用筛选"的时候才建。
        </p>
      </div>

      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <div class="actions">
        <button type="button" class="btn" :disabled="busy" @click="emit('close')">取消</button>
        <button type="button" class="btn primary" :disabled="!canCreate" @click="create">
          {{ busy ? '正在创建…' : '创建并打开' }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.field {
  margin-bottom: 12px;
}

.field > .label,
.field > label {
  display: block;
  margin-bottom: 4px;
  color: var(--muted);
  font-size: 12px;
}

.line {
  display: flex;
  gap: 8px;
  align-items: center;
}

.line input {
  flex: 1;
  min-width: 0;
}

.field input {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid #3a3a3a;
  border-radius: 6px;
  background: #1f1f1f;
  color: var(--fg);
  font-size: 14px;
}

.value {
  margin: 0;
  font-size: 14px;
}

.value.path {
  overflow-wrap: anywhere;
  color: var(--muted);
}

.hint {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.field .error {
  margin: 6px 0 0;
  font-size: 13px;
}

.error {
  color: var(--reject);
}

.btn.small {
  margin-top: 6px;
  padding: 3px 8px;
  font-size: 12px;
}
</style>
