import { Hono, type Context } from 'hono';
import { describe, expect, it } from 'vitest';
import { createEvents } from '../src/server/events';

/** 从流里读到包含指定内容为止 */
async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
  already = '',
): Promise<string> {
  let text = already;
  for (let i = 0; i < 50 && !text.includes(needle); i++) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    text += new TextDecoder().decode(value);
  }
  return text;
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function setup() {
  const events = createEvents();
  const app = new Hono();
  app.get('/api/events', (c: Context) => events.handler(c));
  return { events, app };
}

describe('服务端推送', () => {
  it('连上后能收到广播的事件，格式是 SSE', async () => {
    const { events, app } = setup();
    expect(events.clientCount()).toBe(0);

    const res = await app.request('/api/events');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();

    // 一连上就告诉它现在有几台在线
    const hello = await readUntil(reader, 'event: hello');
    expect(hello).toContain('"online":1');
    expect(events.clientCount()).toBe(1);

    events.broadcast('marks', { ids: ['a', 'b'] });
    const marks = await readUntil(reader, 'event: marks', hello);
    expect(marks).toContain('data: {"ids":["a","b"]}');

    events.broadcast('progress', {
      total: 3,
      indexed: 1,
      thumbs: 0,
      previews: 0,
      failed: 0,
      done: false,
    });
    const progress = await readUntil(reader, 'event: progress', marks);
    expect(progress).toContain('"total":3');

    await reader.cancel();
    await until(() => events.clientCount() === 0);
  });

  it('在线数按来源地址去重', async () => {
    const { events, app } = setup();
    // 这里没有真实连接，来源地址都算本机，所以开三个连接也算一台
    const readers = [
      (await app.request('/api/events')).body!.getReader(),
      (await app.request('/api/events')).body!.getReader(),
      (await app.request('/api/events')).body!.getReader(),
    ];
    for (const reader of readers) {
      await readUntil(reader, 'event: hello');
    }
    expect(events.clientCount()).toBe(1);
    for (const reader of readers) {
      await reader.cancel();
    }
    await until(() => events.clientCount() === 0);
  });

  it('没有连接时广播什么都不发生', () => {
    const { events } = setup();
    expect(() => events.broadcast('marks', { ids: [] })).not.toThrow();
  });

  it('在线数变化时通知订阅者', async () => {
    const { events, app } = setup();
    const seen: number[] = [];
    events.onCountChange((online) => seen.push(online));
    const reader = (await app.request('/api/events')).body!.getReader();
    await readUntil(reader, 'event: hello');
    await reader.cancel();
    await until(() => events.clientCount() === 0);
    expect(seen).toEqual([1, 0]);
  });
});
