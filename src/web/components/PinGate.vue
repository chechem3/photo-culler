<script setup lang="ts">
import { ref, watch } from 'vue';
import { ApiError, useApi } from '../composables/useApi';

/** 手机第一次进来（或者工具重启之后）要输口令。输对了告诉页面重新加载。 */
const emit = defineEmits<{ (event: 'logged-in'): void }>();

const api = useApi();
const pin = ref('');
const error = ref('');
const busy = ref(false);

async function submit(): Promise<void> {
  if (busy.value || !/^\d{6}$/.test(pin.value)) {
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    await api.login(pin.value);
    emit('logged-in');
  } catch (caught) {
    error.value = caught instanceof ApiError ? caught.message : '没能进去，请再试一次';
  } finally {
    busy.value = false;
  }
}

// 只留数字，输满 6 位自动进入
watch(pin, (value) => {
  const clean = value.replace(/\D/g, '').slice(0, 6);
  if (clean !== value) {
    pin.value = clean;
    return;
  }
  if (clean.length === 6) {
    void submit();
  }
});
</script>

<template>
  <main class="pin-gate">
    <form class="card" @submit.prevent="submit">
      <h1>出游照片筛选器</h1>
      <p>在电脑上点「家人一起筛」，把上面显示的 6 位口令输进来。</p>
      <input
        v-model="pin"
        class="pin"
        inputmode="numeric"
        autocomplete="one-time-code"
        placeholder="6 位口令"
        aria-label="口令"
        :disabled="busy"
      />
      <p class="error" role="alert">{{ error }}</p>
      <button class="btn primary" type="submit" :disabled="busy || pin.length !== 6">
        {{ busy ? '正在进入…' : '进入' }}
      </button>
    </form>
  </main>
</template>

<style scoped>
.pin-gate {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px 16px;
}

.card {
  width: min(360px, 100%);
  padding: 24px 22px;
  border: 1px solid #333;
  border-radius: 12px;
  background: #1b1b1b;
  text-align: center;
}

.card h1 {
  margin: 0 0 12px;
  font-size: 20px;
}

.card p {
  margin: 0 0 14px;
  color: var(--muted);
  font-size: 14px;
  line-height: 1.6;
}

.pin {
  width: 100%;
  padding: 12px;
  border: 1px solid #444;
  border-radius: 8px;
  background: #111;
  color: var(--fg);
  font-size: 28px;
  letter-spacing: 0.5em;
  text-align: center;
}

.error {
  min-height: 20px;
  margin: 8px 0 !important;
  color: var(--reject) !important;
}
</style>
