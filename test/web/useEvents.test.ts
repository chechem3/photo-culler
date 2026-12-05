// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEvents } from '../../src/web/composables/useEvents';

/** 假的服务端推送连接：记下每种事件挂了哪些处理函数 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  /** 服务器推来一条事件 */
  emit(type: string, data: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent);
    }
  }
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useEvents', () => {
  it('连的是 /api/events，四种事件各交各的处理函数', () => {
    const seen = {
      marks: [] as string[][],
      progress: [] as number[],
      lan: [] as number[],
      project: [] as string[],
    };
    const events = useEvents({
      marks: (ids) => seen.marks.push(ids),
      progress: (progress) => seen.progress.push(progress.thumbs),
      lan: (data) => seen.lan.push(data.online),
      project: (data) => seen.project.push(data.name),
    });
    events.connect();
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe('/api/events');

    source.emit('marks', { ids: ['a', 'b'] });
    source.emit('progress', {
      total: 9,
      indexed: 9,
      thumbs: 3,
      previews: 0,
      failed: 0,
      done: false,
    });
    source.emit('lan', { enabled: true, online: 2 });
    source.emit('project', { id: 'abc123', name: '2027 元旦' });
    expect(seen).toEqual({ marks: [['a', 'b']], progress: [3], lan: [2], project: ['2027 元旦'] });
    expect(events.state.online).toBe(2);
  });

  it('没给处理函数的事件安静地忽略', () => {
    const events = useEvents({});
    events.connect();
    expect(() => FakeEventSource.instances[0]!.emit('marks', { ids: [] })).not.toThrow();
  });

  it('记下连上没有；连上时的 hello 事件带来在线数', () => {
    const events = useEvents({});
    expect(events.state.connected).toBe(false);
    events.connect();
    const source = FakeEventSource.instances[0]!;
    source.onopen?.();
    expect(events.state.connected).toBe(true);
    source.emit('hello', { online: 3 });
    expect(events.state.online).toBe(3);
    source.onerror?.();
    expect(events.state.connected).toBe(false);
  });

  it('close 之后不再收事件；再 connect 会开一条新连接', () => {
    const events = useEvents({});
    events.connect();
    const first = FakeEventSource.instances[0]!;
    events.close();
    expect(first.closed).toBe(true);
    expect(events.state.connected).toBe(false);

    events.connect();
    expect(FakeEventSource.instances).toHaveLength(2);
  });
});
