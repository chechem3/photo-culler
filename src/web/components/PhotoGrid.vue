<script setup lang="ts">
import { computed, ref, type StyleValue } from 'vue';
import type { MarkFilter, Marks, PhotoDto, Session } from '../../shared/types';
import { thumbUrl } from '../composables/useApi';
import { formatSession } from '../format';

interface Props {
  /** 按拍摄时间排好的全部照片 */
  photos: PhotoDto[];
  /** 会话：相邻两张间隔超过 20 分钟就另起一段 */
  sessions: Session[];
  /** 相似分组，只含两张及以上的 */
  groups: string[][];
  marks: Marks;
  filter: MarkFilter;
  /** 缩略图的显示宽度（像素） */
  thumbWidth: number;
  /** 固定列数（手机上 3 列）。给了就不再按宽度排 */
  columns?: number;
  /** 正在大图里看的那张 */
  focusId?: string;
}

/** 网格里的一个格子 */
interface Tile {
  photo: PhotoDto;
  /** 这张照片所属的组 */
  group?: PhotoDto[];
  /** 封面角上的 ×N */
  groupSize?: number;
  /** 角上的箭头：展开还是收起这一组 */
  toggle?: 'expand' | 'collapse';
  groupKey?: string;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  (event: 'open', photo: PhotoDto, group: PhotoDto[] | undefined): void;
}>();

/** 网格里展开了哪些组 */
const expanded = ref(new Set<string>());

const byId = computed(() => new Map(props.photos.map((photo) => [photo.id, photo] as const)));
/** 每张照片所属的组 */
const membersOf = computed(() => {
  const result = new Map<string, PhotoDto[]>();
  for (const group of props.groups) {
    const members = group
      .map((id) => byId.value.get(id))
      .filter((photo): photo is PhotoDto => photo !== undefined);
    for (const member of members) {
      result.set(member.id, members);
    }
  }
  return result;
});

const markOf = (photo: PhotoDto) => props.marks[photo.id]?.mark;
const matches = (photo: PhotoDto) =>
  props.filter === 'all' ||
  (props.filter === 'unmarked' ? markOf(photo) === undefined : markOf(photo) === props.filter);

/** 一段里的格子。看"全部"时相似的几张合成一个封面；筛选时拆开成单张。 */
function tilesFor(photos: PhotoDto[]): Tile[] {
  if (props.filter !== 'all') {
    const tiles: Tile[] = [];
    for (const photo of photos) {
      if (!matches(photo)) {
        continue;
      }
      const members = membersOf.value.get(photo.id);
      tiles.push(
        members && members.length > 1
          ? { photo, group: members, groupSize: members.length }
          : { photo },
      );
    }
    return tiles;
  }
  const tiles: Tile[] = [];
  const grouped = new Set<string>();
  for (const photo of photos) {
    const members = membersOf.value.get(photo.id);
    if (!members || members.length < 2) {
      tiles.push({ photo });
      continue;
    }
    if (grouped.has(photo.id)) {
      continue;
    }
    for (const member of members) {
      grouped.add(member.id);
    }
    const key = members.map((member) => member.id).join(',');
    if (expanded.value.has(key)) {
      members.forEach((member, index) =>
        tiles.push({
          photo: member,
          group: members,
          groupKey: key,
          toggle: index === 0 ? 'collapse' : undefined,
        }),
      );
    } else {
      // 组里已经挑出"保留"的那张时，用它当封面
      const cover = members.find((member) => markOf(member) === 'keep') ?? members[0]!;
      tiles.push({
        photo: cover,
        group: members,
        groupSize: members.length,
        toggle: 'expand',
        groupKey: key,
      });
    }
  }
  return tiles;
}

const sections = computed(() => {
  const result: { key: string; session?: Session; count: number; tiles: Tile[] }[] = [];
  // 会话的 张数 加起来要正好等于照片数，否则说明一边还没刷新完
  const linedUp =
    props.sessions.reduce((sum, session) => sum + session.count, 0) === props.photos.length;
  let cursor = 0;
  const parts = linedUp
    ? props.sessions.map((session) => ({
        session,
        photos: props.photos.slice(cursor, (cursor += session.count)),
      }))
    : [{ session: undefined, photos: props.photos }];
  for (const [index, part] of parts.entries()) {
    const tiles = tilesFor(part.photos);
    if (tiles.length > 0) {
      result.push({ key: String(index), session: part.session, count: part.photos.length, tiles });
    }
  }
  return result;
});

const FILTER_LABEL: Record<MarkFilter, string> = {
  all: '',
  unmarked: '未标记',
  keep: '标了"保留"',
  reject: '标了"删除"',
};

const tilesStyle = computed<StyleValue>(() => ({
  gridTemplateColumns: props.columns
    ? `repeat(${props.columns}, 1fr)`
    : `repeat(auto-fill, minmax(${props.thumbWidth}px, 1fr))`,
}));

/** 存在照片里的宽高没按方向转正：竖着拍的（方向 5 到 8）要对调 */
const ratio = (photo: PhotoDto) =>
  photo.orientation >= 5 && photo.width > 0 && photo.height > 0
    ? photo.height / photo.width
    : photo.width / photo.height;

function toggleGroup(key: string) {
  const next = new Set(expanded.value);
  if (!next.delete(key)) {
    next.add(key);
  }
  expanded.value = next;
}

function open(tile: Tile) {
  emit('open', tile.photo, tile.group);
}

/** 把某一张照片滚到眼前并选中。大图关掉之后，网格接着停在刚看的那张上。 */
function reveal(id: string): void {
  const element = root.value?.querySelector<HTMLElement>(`[data-id="${id}"]`);
  element?.scrollIntoView?.({ block: 'center' });
  element?.focus({ preventScroll: true });
}

const root = ref<HTMLElement>();

defineExpose({ toggleGroup, reveal });
</script>

<template>
  <div ref="root" class="photo-grid">
    <p v-if="photos.length === 0" class="empty">还没有照片。把照片放进照片目录，再点"重新扫描"。</p>
    <p v-else-if="sections.length === 0" class="empty">没有{{ FILTER_LABEL[filter] }}的照片。</p>
    <section v-for="section in sections" :key="section.key" class="session">
      <h2 v-if="section.session" class="session-title">
        {{ formatSession(section.session.start, section.session.end, section.count) }}
      </h2>
      <div class="tiles" :style="tilesStyle">
        <div v-for="tile in section.tiles" :key="tile.photo.id" class="tile-wrap">
          <button
            type="button"
            class="tile"
            :class="{ focus: tile.photo.id === focusId }"
            :data-id="tile.photo.id"
            :title="tile.photo.name"
            @click="open(tile)"
          >
            <img
              :src="thumbUrl(tile.photo)"
              :alt="tile.photo.name"
              loading="lazy"
              :style="{ aspectRatio: ratio(tile.photo) }"
            />
            <span v-if="markOf(tile.photo)" class="mark" :class="markOf(tile.photo)">
              {{ markOf(tile.photo) === 'keep' ? '✓' : '✗' }}
            </span>
            <span v-if="tile.groupSize" class="group-size">×{{ tile.groupSize }}</span>
          </button>
          <button
            v-if="tile.toggle"
            type="button"
            class="toggle"
            :aria-label="tile.toggle === 'expand' ? '展开这一组的照片' : '收起'"
            :title="tile.toggle === 'expand' ? '展开这一组' : '收起'"
            @click="toggleGroup(tile.groupKey!)"
          >
            {{ tile.toggle === 'expand' ? '▸' : '▾' }}
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.empty {
  padding: 48px 16px;
  text-align: center;
  color: var(--muted);
}

.session-title {
  margin: 20px 0 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--muted);
}

.tiles {
  display: grid;
  gap: 4px;
}

.tile-wrap {
  position: relative;
  min-width: 0;
}

.tile {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: #1f1f1f;
  overflow: hidden;
  cursor: zoom-in;
}

.tile img {
  display: block;
  width: 100%;
  height: auto;
  object-fit: contain;
}

.tile:hover img {
  filter: brightness(1.12);
}

.tile:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tile.focus {
  outline: 3px solid var(--accent);
  outline-offset: -3px;
}

.mark {
  position: absolute;
  top: 6px;
  right: 6px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  font-size: 14px;
  font-weight: 700;
  color: #fff;
}

.mark.keep {
  background: var(--keep);
}

.mark.reject {
  background: var(--reject);
}

.group-size {
  position: absolute;
  left: 6px;
  bottom: 6px;
  padding: 1px 8px;
  border-radius: 10px;
  background: rgb(0 0 0 / 0.7);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.toggle {
  position: absolute;
  top: 0;
  left: 0;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 0 0 10px 0;
  background: rgb(0 0 0 / 0.65);
  color: #fff;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.toggle:hover {
  background: rgb(0 0 0 / 0.9);
}

.toggle:focus-visible {
  outline: 2px solid var(--accent);
}
</style>
