// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PinGate from '../../src/web/components/PinGate.vue';

const calls: unknown[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: { ok: true } };

beforeEach(() => {
  calls.length = 0;
  reply = { status: 200, body: { ok: true } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(init?.body as string));
      return new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const type = (wrapper: ReturnType<typeof mount>, digits: string) =>
  wrapper.find('input').setValue(digits);

describe('PinGate', () => {
  it('输满 6 位数字就自动进入，并告诉页面重新加载', async () => {
    const wrapper = mount(PinGate);
    const button = wrapper.find('button');
    expect(button.text()).toBe('进入');
    await type(wrapper, '123');
    expect(button.attributes('disabled')).toBeDefined();
    expect(calls).toEqual([]);

    await type(wrapper, '123456');
    await flushPromises();
    expect(calls).toEqual([{ pin: '123456' }]);
    expect(wrapper.emitted('logged-in')).toEqual([[]]);
  });

  it('只留数字，最多 6 位', async () => {
    const wrapper = mount(PinGate);
    await type(wrapper, '12ab34');
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('1234');
    await type(wrapper, '123456789');
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('123456');
  });

  it('口令不对时说出来，可以接着再输', async () => {
    reply = { status: 401, body: { error: '口令不对' } };
    const wrapper = mount(PinGate);
    await type(wrapper, '000000');
    await flushPromises();
    expect(wrapper.find('.error').text()).toBe('口令不对');
    expect(wrapper.emitted('logged-in')).toBeUndefined();

    reply = { status: 200, body: { ok: true } };
    await type(wrapper, '111111');
    await flushPromises();
    expect(wrapper.emitted('logged-in')).toEqual([[]]);
    expect(wrapper.find('.error').text()).toBe('');
  });

  it('输错太多次时把服务器的话带出来', async () => {
    reply = { status: 429, body: { error: '口令输错太多次，请 5 分钟后再试' } };
    const wrapper = mount(PinGate);
    await type(wrapper, '000000');
    await flushPromises();
    expect(wrapper.find('.error').text()).toBe('口令输错太多次，请 5 分钟后再试');
  });
});
