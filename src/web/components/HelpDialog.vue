<script setup lang="ts">
/** 快捷键帮助。只在电脑上有（手机没有键盘）。 */
const emit = defineEmits<{ (event: 'close'): void }>();

const ROWS: [string, string][] = [
  ['← →', '上一张 / 下一张'],
  ['Enter / Esc', '打开大图 / 关闭大图'],
  ['滚轮、+ −', '放大缩小'],
  ['0 / 1', '适应窗口 / 100%（原图的像素）'],
  ['O / Shift+O', '用系统看图软件打开 / 在资源管理器里定位'],
  ['P / X / U', '保留 / 删除 / 取消标记（之后自动跳到下一张）'],
  ['Shift+P', '只留这张：当前这张标保留，组里其余的标删除'],
  ['Shift+X', '整组标删除'],
  ['G', '展开或收起当前这一组'],
  ['?', '这份帮助'],
];
</script>

<template>
  <div class="overlay" @click.self="emit('close')" @keydown.esc="emit('close')">
    <section class="dialog help" role="dialog" aria-modal="true" aria-label="快捷键">
      <h2>快捷键</h2>
      <p>焦点在按钮或滑块上的时候，方向键不翻图。</p>
      <table>
        <tbody>
          <tr v-for="[keys, what] in ROWS" :key="keys">
            <td>
              <kbd>{{ keys }}</kbd>
            </td>
            <td>{{ what }}</td>
          </tr>
        </tbody>
      </table>
      <div class="actions">
        <button type="button" class="btn" @click="emit('close')">知道了</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.help p {
  margin: 0 0 10px;
  color: var(--muted);
  font-size: 13px;
}

.help table {
  border-collapse: collapse;
  font-size: 14px;
}

.help td {
  padding: 5px 12px 5px 0;
  vertical-align: top;
}

.help kbd {
  display: inline-block;
  padding: 1px 7px;
  border: 1px solid #444;
  border-radius: 4px;
  background: #222;
  font-family: inherit;
  font-size: 13px;
  white-space: nowrap;
}
</style>
