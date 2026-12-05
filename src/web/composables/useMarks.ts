import { ref } from 'vue';
import type { Mark, Marks } from '../../shared/types';
import type { Api } from './useApi';

/**
 * 所有照片的标记。改的时候先把界面改掉，再去存；没存上就改回来。
 * 别的设备上的改动通过服务端推送过来，再整体重新读一次。
 */
export function useMarks(api: Api, deviceName: () => string) {
  const marks = ref<Marks>({});

  async function load(): Promise<void> {
    marks.value = await api.marks();
  }

  /** 给一批照片设标记；mark 为 null 是取消。by 记下是哪台设备标的。 */
  async function set(ids: string[], mark: Mark | null): Promise<void> {
    // 记下原样，存不上的时候改回去
    const before = new Map(ids.map((id) => [id, marks.value[id]] as const));
    const by = deviceName();
    const next: Marks = { ...marks.value };
    for (const id of ids) {
      if (mark === null) {
        delete next[id];
      } else {
        next[id] = { mark, by, at: new Date().toISOString() };
      }
    }
    marks.value = next;
    try {
      // 存成功后以服务器记下的为准：时间以服务器为准，也可能带着别的设备刚才的改动
      marks.value = await api.setMarks(ids, mark, by);
    } catch (error) {
      const restored: Marks = { ...marks.value };
      for (const [id, entry] of before) {
        if (entry === undefined) {
          delete restored[id];
        } else {
          restored[id] = entry;
        }
      }
      marks.value = restored;
      throw error;
    }
  }

  const markOf = (id: string) => marks.value[id]?.mark;

  return { marks, load, set, markOf };
}
