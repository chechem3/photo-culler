import { getCurrentInstance, onUnmounted, reactive } from 'vue';
import type { Progress } from '../../shared/types';

export interface EventHandlers {
  /** 哪些照片的标记变了 */
  marks?: (ids: string[]) => void;
  progress?: (progress: Progress) => void;
  lan?: (data: { enabled: boolean; online: number }) => void;
  /** 电脑切换了工程：现在打开的是哪个 */
  project?: (data: { id: string; name: string }) => void;
}

/** 页面和服务端之间一直开着的一条连接：有变化时服务器主动推过来。 */
export function useEvents(handlers: EventHandlers) {
  const state = reactive({ connected: false, online: 0 });
  let source: EventSource | undefined;

  function connect(): void {
    source?.close();
    source = new EventSource('/api/events');
    source.onopen = () => {
      state.connected = true;
    };
    // 断了之后浏览器会自己隔一会儿重连，这里只记一下状态
    source.onerror = () => {
      state.connected = false;
    };
    // 一连上就告诉页面现在有几台在线
    source.addEventListener('hello', (event) => {
      const online = read(event).online;
      if (typeof online === 'number') {
        state.online = online;
      }
    });
    source.addEventListener('marks', (event) => handlers.marks?.(read(event).ids as string[]));
    source.addEventListener('progress', (event) =>
      handlers.progress?.(read(event) as unknown as Progress),
    );
    source.addEventListener('lan', (event) => {
      const data = read(event) as { enabled: boolean; online: number };
      state.online = data.online;
      handlers.lan?.(data);
    });
    source.addEventListener('project', (event) =>
      handlers.project?.(read(event) as { id: string; name: string }),
    );
  }

  function close(): void {
    source?.close();
    source = undefined;
    state.connected = false;
  }

  if (getCurrentInstance()) {
    onUnmounted(close);
  }

  return { state, connect, close };
}

/** 推送来的一条数据：一段 JSON 文本 */
function read(event: Event): Record<string, unknown> {
  return JSON.parse((event as MessageEvent<string>).data) as Record<string, unknown>;
}
