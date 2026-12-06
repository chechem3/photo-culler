<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { ProjectList, ProjectSummary } from '../../shared/types';

interface Props {
  list: ProjectList;
  /** 一开始就把列表展开（没有打开的工程的时候） */
  open?: boolean;
  /** 能不能新建、切换、移除：只有电脑本机能。手机上只看 */
  canManage?: boolean;
}

/**
 * 顶栏的工程切换器：按钮上是当前工程的名字，点开是工程列表。
 * 只管显示和问一句，真正去切换、移除、新建由页面来做。
 */
const props = withDefaults(defineProps<Props>(), { open: false, canManage: true });
const emit = defineEmits<{
  (event: 'switch', id: string): void;
  (event: 'forget', id: string): void;
  (event: 'create'): void;
}>();

const expanded = ref(props.open);
/** 点了找不到文件夹的工程之后的那句说明 */
const note = ref('');
const root = ref<HTMLElement>();

const current = computed(
  () => props.list.projects.find((project) => project.id === props.list.active) ?? null,
);

/** 名字后面跟着的：张数和标记数。没打开过、找不到文件夹的各有一句 */
const statsOf = (project: ProjectSummary): string => {
  if (project.missing) {
    return `找不到文件夹：${project.photoRoot}`;
  }
  if (project.total === null) {
    return '还没打开过';
  }
  if (project.keep + project.reject === 0) {
    return `${project.total} 张 · 还没标过`;
  }
  return `${project.total} 张 · 保留 ${project.keep} · 未标记 ${
    project.total - project.keep - project.reject
  }`;
};

function choose(project: ProjectSummary): void {
  if (project.missing) {
    note.value = '找不到文件夹，切不过去。可以把它从列表移除，以后对文件夹新的位置重新新建工程。';
    return;
  }
  note.value = '';
  if (project.id !== props.list.active) {
    emit('switch', project.id);
  }
}

function remove(project: ProjectSummary): void {
  if (window.confirm('只是不再显示，照片和标记都不会删。移除吗？')) {
    emit('forget', project.id);
  }
}

function create(): void {
  expanded.value = false;
  emit('create');
}

/** 点了列表外面的地方就收起来 */
function onDocumentClick(event: MouseEvent): void {
  if (expanded.value && root.value && !root.value.contains(event.target as Node)) {
    expanded.value = false;
  }
}

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape' && expanded.value) {
    expanded.value = false;
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick);
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <div ref="root" class="switcher">
    <button
      type="button"
      class="btn trigger"
      :aria-expanded="expanded"
      aria-haspopup="dialog"
      :aria-label="current ? `工程：${current.name}` : '工程：没有打开的工程'"
      @click="expanded = !expanded"
    >
      <span class="label">{{ current?.name ?? '工程' }}</span>
      <span class="caret" aria-hidden="true">▾</span>
    </button>

    <section v-if="expanded" class="panel" role="dialog" aria-label="工程">
      <h2>工程</h2>
      <p v-if="list.projects.length === 0" class="note">列表里还没有工程。</p>
      <ul v-else>
        <li
          v-for="project in list.projects"
          :key="project.id"
          class="project"
          :class="{ current: project.id === list.active, missing: project.missing }"
          :title="project.photoRoot"
        >
          <button
            type="button"
            class="pick"
            :disabled="project.id === list.active"
            :title="project.photoRoot"
            @click="choose(project)"
          >
            <!-- 每一行都留着 ● 的位置（不是当前工程的空着）：不然名字会被挤进这个窄格子里 -->
            <span class="dot" aria-hidden="true">
              {{ project.id === list.active ? '●' : '' }}
            </span>
            <span class="name">{{ project.name }}</span>
            <span class="stats">{{ statsOf(project) }}</span>
          </button>
          <button
            v-if="canManage && project.id !== list.active"
            type="button"
            class="btn small remove"
            @click="remove(project)"
          >
            从列表移除
          </button>
        </li>
      </ul>
      <p v-if="note" class="note" role="status">{{ note }}</p>
      <div v-if="canManage" class="footer">
        <button type="button" class="btn" @click="create">＋ 新建工程…</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.switcher {
  position: relative;
  flex-shrink: 0;
}

.trigger {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  max-width: 280px;
}

.trigger .label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.caret {
  color: var(--muted);
  font-size: 11px;
}

.panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 60;
  width: min(540px, calc(100vw - 32px));
  padding: 10px 0 8px;
  border: 1px solid #333;
  border-radius: 10px;
  background: #1b1b1b;
  box-shadow: 0 12px 40px rgb(0 0 0 / 0.5);
}

.panel h2 {
  margin: 0 0 4px;
  padding: 0 16px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
}

.panel ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.project {
  display: flex;
  gap: 8px;
  align-items: center;
  padding-right: 10px;
  padding-left: 12px;
}

.project:hover {
  background: #242424;
}

.project.current {
  background: #20262e;
}

.pick {
  display: grid;
  flex: 1;
  grid-template-columns: 14px minmax(80px, auto) minmax(0, 1fr);
  gap: 6px;
  align-items: baseline;
  min-width: 0;
  padding: 9px 4px 9px 0;
  border: 0;
  background: none;
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}

.pick:disabled {
  cursor: default;
}

.pick:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.dot {
  color: var(--accent);
  font-size: 10px;
}

.name {
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stats {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project.missing .name,
.project.missing .stats {
  color: var(--reject);
}

.btn.small {
  flex-shrink: 0;
  padding: 3px 8px;
  font-size: 12px;
}

.note {
  margin: 6px 16px 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.footer {
  margin-top: 8px;
  padding: 8px 12px 0;
  border-top: 1px solid #2a2a2a;
}
</style>
