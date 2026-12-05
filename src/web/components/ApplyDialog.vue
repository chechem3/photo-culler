<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ApplyResult, KeepMode, PhotoDto } from '../../shared/types';
import { ApiError, useApi } from '../composables/useApi';

interface Props {
  /** 全部照片，用来把 id 换成文件名显示 */
  photos: PhotoDto[];
}

/** 应用筛选：先预览将要做的事，确认之后才真的动文件。只在电脑上有。 */
const props = defineProps<Props>();
const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'applied', result: ApplyResult): void;
  (event: 'error', message: string): void;
}>();

const api = useApi();
const keepMode = ref<KeepMode>('copy');
const moveRejects = ref(true);
const busy = ref(false);
/** 做到了哪一步：还没预览、预览过、执行过 */
const phase = ref<'none' | 'preview' | 'done'>('none');
const result = ref<ApplyResult | null>(null);
const error = ref('');

// 选项改了，上次的预览就不算数，要重新预览才能执行
watch([keepMode, moveRejects], () => {
  phase.value = 'none';
  result.value = null;
  error.value = '';
});

const done = computed(() => phase.value === 'done');
const canRun = computed(() => phase.value === 'preview' && !busy.value);

const nameOf = (id: string) => props.photos.find((photo) => photo.id === id)?.name ?? id;
const lastSep = (path: string) => Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
const fileName = (path: string) => path.slice(lastSep(path) + 1);
/** 目标文件夹的名字：保留 还是 待删除 */
const folderOf = (path: string) => fileName(path.slice(0, lastSep(path)));

async function run(dryRun: boolean): Promise<void> {
  if (busy.value || (!dryRun && !canRun.value)) {
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    const outcome = await api.apply({
      keepMode: keepMode.value,
      moveRejects: moveRejects.value,
      dryRun,
    });
    result.value = outcome;
    phase.value = dryRun ? 'preview' : 'done';
    if (!dryRun) {
      emit('applied', outcome);
    }
  } catch (caught) {
    // 预览失败说在窗口里；执行失败另外告诉页面一声
    error.value = caught instanceof ApiError ? caught.message : '操作没成功，请再试一次';
    if (!dryRun) {
      emit('error', error.value);
    }
  } finally {
    busy.value = false;
  }
}

// 清单里没跳过的，就是要做的（预览时）或者做成了的（执行后）；
// 执行时没做成的那些在 errors 里，单独列出来，不算进 successes
const succeeded = computed(() => {
  const failed = new Set(result.value?.errors.map((item) => item.id));
  return (result.value?.plan ?? []).filter((item) => !item.skipped && !failed.has(item.id));
});
const inFolder = (folder: string) => succeeded.value.filter((item) => folderOf(item.to) === folder);
const keeps = computed(() => inFolder('保留'));
const rejects = computed(() => inFolder('待删除'));
const copies = computed(() => succeeded.value.filter((item) => item.action === 'copy'));
const moves = computed(() => succeeded.value.filter((item) => item.action === 'move'));
</script>

<template>
  <div class="overlay" @click.self="!busy && emit('close')">
    <section class="dialog apply" role="dialog" aria-modal="true" aria-label="应用筛选">
      <h2>应用筛选</h2>

      <fieldset :disabled="busy || done">
        <legend>标了「保留」的照片</legend>
        <label>
          <input v-model="keepMode" type="radio" value="copy" />
          复制到 筛选结果/保留/（原位置的照片不动）
        </label>
        <label>
          <input v-model="keepMode" type="radio" value="move" />
          移动到 筛选结果/保留/
        </label>
      </fieldset>
      <label class="check">
        <input v-model="moveRejects" type="checkbox" :disabled="busy || done" />
        把标了「删除」的照片移到 筛选结果/待删除/
      </label>
      <p class="hint">
        工具不会物理删除任何照片。「待删除」里的照片由你自己在资源管理器里处理。
        移动只在同一个磁盘内进行，随时可以移回。
      </p>

      <div v-if="result" class="result">
        <p class="lead">
          {{ phase === 'preview' ? '预览（还没有写任何文件）：' : '已经整理好了：' }}
        </p>
        <ul>
          <li v-if="keeps.length > 0">
            {{ phase === 'preview' ? '将' : '已' }}{{ keepMode === 'copy' ? '复制' : '移动' }}
            {{ keeps.length }} 张到「保留」
          </li>
          <li v-if="rejects.length > 0">
            {{ phase === 'preview' ? '将' : '已' }}移动 {{ rejects.length }} 张到「待删除」
          </li>
          <li v-if="result.skipped > 0">已经在位置上，跳过 {{ result.skipped }} 张</li>
          <li v-if="keeps.length === 0 && rejects.length === 0 && result.skipped === 0">
            没有需要整理的照片
          </li>
        </ul>
        <details v-if="copies.length > 0">
          <summary>
            {{ phase === 'preview' ? '要复制' : '复制了' }}的 {{ copies.length }} 张
          </summary>
          <ul>
            <li v-for="item in copies" :key="item.id">{{ fileName(item.from) }} → 保留/</li>
          </ul>
        </details>
        <details v-if="moves.length > 0">
          <summary>{{ phase === 'preview' ? '要移动' : '移动了' }}的 {{ moves.length }} 张</summary>
          <ul>
            <li v-for="item in moves" :key="item.id">
              {{ fileName(item.from) }} → {{ folderOf(item.to) }}/{{ fileName(item.to) }}
            </li>
          </ul>
        </details>
        <details v-if="result.errors.length > 0" open class="bad">
          <summary>{{ result.errors.length }} 张没处理成</summary>
          <ul>
            <li v-for="item in result.errors" :key="item.id">
              {{ nameOf(item.id) }}：{{ item.error }}
            </li>
          </ul>
        </details>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <div class="actions">
        <button type="button" class="btn" :disabled="busy" @click="emit('close')">关闭</button>
        <button type="button" class="btn" :disabled="busy || done" @click="run(true)">
          {{ phase === 'preview' ? '重新预览' : '预览（不写入）' }}
        </button>
        <button type="button" class="btn primary" :disabled="!canRun" @click="run(false)">
          {{ busy ? '正在处理…' : '执行' }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.apply fieldset {
  margin: 0 0 12px;
  padding: 8px 12px 10px;
  border: 1px solid #333;
  border-radius: 8px;
}

.apply legend {
  padding: 0 6px;
  font-size: 14px;
}

.apply label {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 6px 0;
  font-size: 14px;
}

.apply .hint {
  margin: 0 0 12px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.result {
  padding: 10px 12px;
  border: 1px solid #333;
  border-radius: 8px;
  font-size: 14px;
}

.result .lead {
  margin: 0 0 6px;
}

.result ul {
  margin: 4px 0;
  padding-left: 20px;
}

.result details {
  margin-top: 6px;
  color: var(--muted);
}

.result summary {
  cursor: pointer;
  color: var(--fg);
}

.result .bad summary,
.error {
  color: var(--reject);
}
</style>
