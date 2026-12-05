import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { streamSSE, type SSEStreamingApi } from 'hono/streaming';
import type { Progress } from '../shared/types';

/** 没有事件的时候，隔这么久发一个心跳，连接不会被路由器当成闲置而掐断 */
const KEEPALIVE_MS = 25_000;

export interface Events {
  /** GET /api/events 的处理函数 */
  handler(c: Context): Promise<Response>;
  /** 给所有在线的设备发事件 */
  broadcast(type: 'marks', data: { ids: string[] }): void;
  broadcast(type: 'progress', data: Progress): void;
  broadcast(type: 'lan', data: { enabled: boolean; online: number }): void;
  /** 电脑切换了工程：所有页面整页刷新成新工程 */
  broadcast(type: 'project', data: { id: string; name: string }): void;
  /** 在线的设备数：按来源地址去重 */
  clientCount(): number;
  /** 在线数变化时调用 */
  onCountChange(listener: (online: number) => void): void;
}

/**
 * 服务端推送（SSE）：页面连上 /api/events 后一直开着，
 * 有标记变化、索引进度、局域网开关变化时立刻推给所有在线设备。
 */
export function createEvents(): Events {
  // 每个连着的页面 → 它的来源地址
  const clients = new Map<SSEStreamingApi, string>();
  const listeners: ((online: number) => void)[] = [];

  const addressOf = (c: Context): string => {
    try {
      return getConnInfo(c).remote.address ?? 'unknown';
    } catch {
      // 不是经过网络来的请求（测试里直接调用）
      return 'local';
    }
  };
  const online = () => new Set(clients.values()).size;
  const countChanged = () => {
    const count = online();
    for (const listener of listeners) {
      listener(count);
    }
  };
  const forget = (stream: SSEStreamingApi) => {
    if (clients.delete(stream)) {
      countChanged();
    }
  };

  return {
    async handler(c) {
      const address = addressOf(c);
      return streamSSE(c, async (stream) => {
        // 先登记"对方断开"的通知，再做别的：刚连上就断开的页面也要能清掉
        const closed = new Promise<void>((resolve) => stream.onAbort(resolve));
        clients.set(stream, address);
        countChanged();
        const keepAlive = setInterval(() => {
          void stream.writeSSE({ event: 'ping', data: '' }).catch(() => forget(stream));
        }, KEEPALIVE_MS);
        try {
          // 一连上就告诉它现在有几台在线。对方不读也不卡住：它断了就结束
          await Promise.race([
            stream.writeSSE({ event: 'hello', data: JSON.stringify({ online: online() }) }),
            closed,
          ]);
          // 连接一直开着，直到对方断开
          await closed;
        } finally {
          clearInterval(keepAlive);
          forget(stream);
        }
      });
    },

    broadcast(type, data) {
      const message = { event: type, data: JSON.stringify(data) };
      for (const stream of [...clients.keys()]) {
        // 不等它写完：有设备读得慢，不能拖住别的
        void stream.writeSSE(message).catch(() => forget(stream));
      }
    },

    clientCount: online,

    onCountChange(listener) {
      listeners.push(listener);
    },
  };
}
