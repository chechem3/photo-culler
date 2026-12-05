import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLan, type LanOptions } from '../src/server/lan';
import { pathsFor } from '../src/server/storage';

let state: string;
let file: string;

beforeEach(() => {
  state = mkdtempSync(path.join(tmpdir(), 'pc-lan-'));
  file = pathsFor(state, '').lanFile;
});

afterEach(() => {
  rmSync(state, { recursive: true, force: true });
});

/** 一个记录调用情况的局域网模块 */
function setup(extra: Partial<LanOptions> = {}) {
  const calls = { listenOn: 0, listenOff: 0, changes: [] as boolean[] };
  const lan = createLan({
    stateDir: state,
    listenOn: async () => {
      calls.listenOn++;
      return [
        { ip: '192.168.1.5', url: 'http://192.168.1.5:8787/' },
        { ip: '192.168.1.6', url: 'http://192.168.1.6:8787/' },
      ];
    },
    listenOff: async () => {
      calls.listenOff++;
    },
    online: () => 2,
    onChange: (enabled) => calls.changes.push(enabled),
    ...extra,
  });
  return { lan, calls };
}

const isPin = (value: unknown) => typeof value === 'string' && /^\d{6}$/.test(value);

describe('局域网模式的开关', () => {
  it('默认关闭，状态里没有地址', () => {
    const { lan, calls } = setup();
    expect(lan.enabled()).toBe(false);
    expect(lan.status()).toEqual({ enabled: false, pin: undefined, addresses: [], online: 2 });
    expect(calls.listenOn).toBe(0);
  });

  it('开启：生成 6 位口令并保存，在每个局域网地址上监听，通知变化', async () => {
    const { lan, calls } = setup();
    const status = await lan.enable();
    expect(lan.enabled()).toBe(true);
    expect(isPin(status.pin)).toBe(true);
    expect(status.addresses).toHaveLength(2);
    expect(status.online).toBe(2);
    expect(calls.listenOn).toBe(1);
    expect(calls.changes).toEqual([true]);
    // 口令存在状态目录的 lan.json 里，重启后不变
    expect(file).toBe(path.join(state, 'lan.json'));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pin: status.pin });
  });

  it('已经开着时再开一次，不会重复监听', async () => {
    const { lan, calls } = setup();
    await lan.enable();
    await lan.enable();
    expect(calls.listenOn).toBe(1);
    expect(calls.changes).toEqual([true]);
  });

  it('关闭：停止监听、清掉地址，口令留着下次用', async () => {
    const { lan, calls } = setup();
    const { pin } = await lan.enable();
    const status = await lan.disable();
    expect(lan.enabled()).toBe(false);
    expect(calls.listenOff).toBe(1);
    expect(calls.changes).toEqual([true, false]);
    expect(status.addresses).toEqual([]);
    expect((await lan.enable()).pin).toBe(pin);
  });

  it('已经关着时再关一次，什么都不做', async () => {
    const { lan, calls } = setup();
    await lan.disable();
    expect(calls.listenOff).toBe(0);
    expect(calls.changes).toEqual([]);
  });

  it('监听失败时保持关闭，并说出原因', async () => {
    const { lan } = setup({
      listenOn: async () => {
        throw new Error('EADDRNOTAVAIL');
      },
    });
    await expect(lan.enable()).rejects.toThrow('EADDRNOTAVAIL');
    expect(lan.enabled()).toBe(false);
  });
});

describe('口令', () => {
  it('下次启动读到同一个口令', async () => {
    const { lan } = setup();
    const { pin } = await lan.enable();
    const { lan: again } = setup();
    expect(again.status().pin).toBe(pin);
  });

  it('可以更换，换完存盘', async () => {
    const { lan } = setup();
    const first = (await lan.enable()).pin!;
    const second = await lan.newPin();
    expect(isPin(second)).toBe(true);
    expect(second).not.toBe(first);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pin: second });
  });

  it('lan.json 坏了就当没有，重新生成一个', async () => {
    const { lan } = setup();
    await lan.enable();
    writeFileSync(file, 'not json');
    const { lan: again } = setup();
    expect(isPin((await again.enable()).pin)).toBe(true);
  });

  it('lan.json 里不是 6 位数字的口令也不认', async () => {
    writeFileSync(file, JSON.stringify({ pin: '12345' }));
    const { lan } = setup();
    expect(isPin((await lan.enable()).pin)).toBe(true);
  });

  it('checkPin 判断口令对不对', async () => {
    const { lan } = setup();
    const { pin } = await lan.enable();
    expect(lan.checkPin(pin!)).toBe(true);
    expect(lan.checkPin('000000' === pin ? '111111' : '000000')).toBe(false);
    expect(lan.checkPin('')).toBe(false);
  });
});
