// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanStatus } from '../../src/shared/types';
import LanPanel from '../../src/web/components/LanPanel.vue';
import { toDataURL } from 'qrcode';

// 二维码不用真的画出来，记下要画的内容就行（组件按默认导入用，这里按具名导入查）
vi.mock('qrcode', () => {
  const toDataURL = vi.fn(async (text: string) => `data:image/png;base64,${text}`);
  return { default: { toDataURL }, toDataURL };
});

const calls: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(() => {
  calls.length = 0;
  vi.mocked(toDataURL).mockClear();
  reply = { status: 200, body: {} };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? 'GET',
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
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

const OFF: LanStatus = { enabled: false, addresses: [], online: 0 };
const ON: LanStatus = {
  enabled: true,
  pin: '483920',
  addresses: [{ ip: '192.168.1.5', url: 'http://192.168.1.5:8787/' }],
  online: 2,
};

const setup = (status: LanStatus) => mount(LanPanel, { props: { status } });
const button = (wrapper: ReturnType<typeof setup>, text: string) =>
  wrapper.findAll('button').find((item) => item.text() === text)!;

describe('LanPanel', () => {
  it('没开启时说明是什么、提醒防火墙，按钮是"开启"', async () => {
    const wrapper = setup(OFF);
    const text = wrapper.text();
    expect(text).toContain('家人一起筛');
    expect(text).toContain('同一个 Wi-Fi');
    expect(text).toContain('允许');
    expect(text).not.toContain('开启 ·');

    reply = { status: 200, body: ON };
    await button(wrapper, '开启').trigger('click');
    await flushPromises();
    expect(calls).toEqual([{ method: 'POST', url: '/api/lan', body: { enabled: true } }]);
    expect(wrapper.emitted('changed')).toEqual([[ON]]);
  });

  it('开启后显示地址、口令和在线几台；二维码里带着地址和口令，扫码直接进', async () => {
    const wrapper = setup(ON);
    await flushPromises();
    const text = wrapper.text();
    expect(text).toContain('已开启 · 2 台在线');
    expect(text).toContain('http://192.168.1.5:8787/');
    expect(text).toContain('483920');
    expect(toDataURL).toHaveBeenCalledExactlyOnceWith(
      'http://192.168.1.5:8787/?pin=483920',
      expect.anything(),
    );
    expect(wrapper.find('.qr').attributes('src')).toContain('data:image/png');
  });

  it('换了口令之后，二维码跟着变', async () => {
    const wrapper = setup(ON);
    await flushPromises();
    reply = { status: 200, body: { ...ON, pin: '111222' } };
    await button(wrapper, '更换口令').trigger('click');
    await flushPromises();
    expect(calls).toEqual([{ method: 'POST', url: '/api/lan', body: { newPin: true } }]);
    await wrapper.setProps({ status: { ...ON, pin: '111222' } });
    await flushPromises();
    expect(wrapper.text()).toContain('111222');
    expect(vi.mocked(toDataURL).mock.calls.at(-1)![0]).toBe('http://192.168.1.5:8787/?pin=111222');
  });

  it('停止家人一起筛', async () => {
    const wrapper = setup(ON);
    reply = { status: 200, body: OFF };
    await button(wrapper, '停止家人一起筛').trigger('click');
    await flushPromises();
    expect(calls).toEqual([{ method: 'POST', url: '/api/lan', body: { enabled: false } }]);
  });

  it('开着但找不到局域网地址时说明怎么办', () => {
    const wrapper = setup({ enabled: true, pin: '483920', addresses: [], online: 0 });
    expect(wrapper.text()).toContain('没有找到局域网地址');
    expect(wrapper.find('.qr').exists()).toBe(false);
  });

  it('操作失败时把原因告诉页面', async () => {
    reply = { status: 500, body: { error: '服务器内部错误' } };
    const wrapper = setup(OFF);
    await button(wrapper, '开启').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('changed')).toBeUndefined();
    expect(wrapper.emitted('error')).toEqual([['服务器内部错误']]);
  });

  it('点窗口外面或者"关闭窗口"就关上', async () => {
    const wrapper = setup(OFF);
    await button(wrapper, '关闭窗口').trigger('click');
    await wrapper.find('.overlay').trigger('click');
    expect(wrapper.emitted('close')).toEqual([[], []]);
  });
});
