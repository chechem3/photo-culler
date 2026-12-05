<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import QRCode from 'qrcode';
import type { LanStatus } from '../../shared/types';
import { ApiError, useApi } from '../composables/useApi';

interface Props {
  status: LanStatus;
}

/** 电脑上的"家人一起筛"面板：二维码、地址、口令、在线几台，开关和换口令。 */
const props = defineProps<Props>();
const emit = defineEmits<{
  (event: 'changed', status: LanStatus): void;
  (event: 'error', message: string): void;
  (event: 'close'): void;
}>();

const api = useApi();
const busy = ref(false);
const qr = ref('');

const firstAddress = computed(() => props.status.addresses[0]);
/** 手机扫这个码就直接进来：地址后面带着口令 */
const entryUrl = computed(() =>
  firstAddress.value && props.status.pin ? `${firstAddress.value.url}?pin=${props.status.pin}` : '',
);

watch(
  entryUrl,
  async (url) => {
    qr.value = '';
    if (url) {
      try {
        qr.value = await QRCode.toDataURL(url, { margin: 0, width: 176 });
      } catch {
        // 画不出二维码就只显示地址
      }
    }
  },
  { immediate: true },
);

async function run(action: () => Promise<LanStatus>): Promise<void> {
  busy.value = true;
  try {
    emit('changed', await action());
  } catch (caught) {
    emit('error', caught instanceof ApiError ? caught.message : '操作没成功，请再试一次');
  } finally {
    busy.value = false;
  }
}

const toggle = () => run(() => api.setLan(!props.status.enabled));
const changePin = () => run(() => api.newLanPin());
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <section class="dialog lan-panel" role="dialog" aria-modal="true" aria-label="家人一起筛">
      <h2>家人一起筛</h2>

      <template v-if="!status.enabled">
        <p>让家里人用手机一起标记。手机和电脑连上同一个 Wi-Fi 就行。</p>
        <p>第一次开启时 Windows 会问要不要允许 Node.js 访问网络，要点「允许」，否则手机连不上。</p>
      </template>

      <template v-else>
        <p class="state">
          已开启<span v-if="status.online > 0"> · {{ status.online }} 台在线</span>
        </p>
        <div v-if="firstAddress" class="entry">
          <img v-if="qr" class="qr" :src="qr" alt="手机扫码进入" />
          <div class="where">
            <p>手机扫码直接进入；或者打开下面的地址，再输口令：</p>
            <p v-for="address in status.addresses" :key="address.ip" class="url">
              {{ address.url }}
            </p>
            <p class="pin">
              口令 <strong>{{ status.pin }}</strong>
              <button type="button" class="btn" :disabled="busy" @click="changePin">
                更换口令
              </button>
            </p>
            <p class="hint">换了口令之后，已经进来的手机要重新输一次。</p>
          </div>
        </div>
        <p v-else class="hint">没有找到局域网地址。电脑连上 Wi-Fi 之后，关掉再打开一次。</p>
      </template>

      <div class="actions">
        <button type="button" class="btn" @click="emit('close')">关闭窗口</button>
        <button
          v-if="status.enabled"
          type="button"
          class="btn reject"
          :disabled="busy"
          @click="toggle"
        >
          停止家人一起筛
        </button>
        <button v-else type="button" class="btn primary" :disabled="busy" @click="toggle">
          开启
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.lan-panel p {
  margin: 0 0 10px;
  color: var(--muted);
  font-size: 14px;
  line-height: 1.6;
}

.lan-panel .state {
  color: var(--fg);
  font-size: 15px;
}

.entry {
  display: flex;
  gap: 16px;
  align-items: flex-start;
}

.qr {
  flex: none;
  width: 176px;
  height: 176px;
  border-radius: 6px;
  background: #fff;
}

.where {
  min-width: 0;
  overflow-wrap: anywhere;
}

.url {
  color: var(--fg);
  font-size: 15px;
}

.pin {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  color: var(--fg);
  font-size: 15px;
}

.pin strong {
  font-size: 24px;
  letter-spacing: 0.15em;
  font-variant-numeric: tabular-nums;
}

.hint {
  font-size: 12px !important;
}

@media (max-width: 520px) {
  .entry {
    flex-direction: column;
    align-items: center;
  }
}
</style>
