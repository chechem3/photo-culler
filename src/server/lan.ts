import { randomInt, timingSafeEqual } from 'node:crypto';
import { PIN_DIGITS } from '../shared/constants';
import type { LanAddress, LanStatus } from '../shared/types';
import { pathsFor, readJson, writeJsonAtomic } from './storage';

export interface LanOptions {
  stateDir: string;
  /** 开始在局域网地址上监听，返回监听成功的地址 */
  listenOn(): Promise<LanAddress[]>;
  /** 停止局域网监听 */
  listenOff(): Promise<void>;
  /** 现在在线的设备数 */
  online(): number;
  /** 开关状态变化时调用 */
  onChange?: (enabled: boolean) => void;
}

export interface Lan {
  enabled(): boolean;
  status(): LanStatus;
  enable(): Promise<LanStatus>;
  disable(): Promise<LanStatus>;
  /** 换一个口令，返回新口令 */
  newPin(): Promise<string>;
  checkPin(pin: string): boolean;
}

const PIN_PATTERN = new RegExp(`^\\d{${PIN_DIGITS}}$`);

const generatePin = () => String(randomInt(0, 10 ** PIN_DIGITS)).padStart(PIN_DIGITS, '0');

/**
 * 局域网模式（"家人一起筛"）的开关：默认只让本机访问；开启后在每个局域网地址上
 * 各加一个监听，家人用手机连同一个 Wi-Fi 就能进来；关闭时移除。
 * 口令存在状态目录的 lan.json 里，重新启动不变，电脑上可以更换。
 */
export function createLan(options: LanOptions): Lan {
  const file = pathsFor(options.stateDir, '').lanFile;
  const stored = readJson(file) as { pin?: unknown } | undefined;
  let pin =
    typeof stored?.pin === 'string' && PIN_PATTERN.test(stored.pin) ? stored.pin : undefined;
  let enabled = false;
  let addresses: LanAddress[] = [];

  const status = (): LanStatus => ({ enabled, pin, addresses, online: options.online() });

  async function savePin(value: string): Promise<void> {
    await writeJsonAtomic(file, { pin: value });
    pin = value;
  }

  return {
    enabled: () => enabled,
    status,

    async enable() {
      if (!enabled) {
        // 第一次开启时才生成口令
        if (!pin) {
          await savePin(generatePin());
        }
        addresses = await options.listenOn();
        enabled = true;
        options.onChange?.(true);
      }
      return status();
    },

    async disable() {
      if (enabled) {
        await options.listenOff();
        enabled = false;
        addresses = [];
        options.onChange?.(false);
      }
      return status();
    },

    async newPin() {
      const next = generatePin();
      await savePin(next);
      return next;
    },

    checkPin(given) {
      if (!pin) {
        return false;
      }
      const a = Buffer.from(given);
      const b = Buffer.from(pin);
      // 不因为比较的快慢泄露口令
      return a.length === b.length && timingSafeEqual(a, b);
    },
  };
}
