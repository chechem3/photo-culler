import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { getConnInfo } from '@hono/node-server/conninfo';
import { PIN_BLOCK_MS, PIN_MAX_ATTEMPTS, PIN_WINDOW_MS } from '../shared/constants';

/** 手机登录后，服务端用这个名字的 Cookie 记住它 */
export const COOKIE_NAME = 'pc_session';

export type LoginResult = 'ok' | 'wrong' | 'blocked';

export interface Auth {
  /** 这次请求是不是来自电脑本机 */
  isHost(c: Context): boolean;
  /** 这次请求带着有效的登录 Cookie */
  authorized(c: Context): boolean;
  /** 校验口令。同一个地址 1 分钟内错 5 次，就拒绝它 5 分钟 */
  login(pin: string, address: string): LoginResult;
  /** 登录成功后新建一个会话，返回写进 Cookie 的令牌 */
  startSession(): string;
  /** 作废所有会话（换口令时用）：手机要重新登录 */
  dropSessions(): void;
}

function isLoopback(address: string): boolean {
  // IPv6 写法里的 IPv4 地址：::ffff:127.0.0.1
  const v4 = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1] ?? address;
  return v4 === '::1' || /^127\.\d+\.\d+\.\d+$/.test(v4);
}

/**
 * 这次请求是不是来自这台电脑自己（回环地址）。家人用手机通过局域网连进来的不是。
 * 拿不到来源地址时也不算本机：宁可让接口拒绝，也不能把手机当成电脑放行。
 */
export function isHost(c: Context): boolean {
  let address: string;
  try {
    address = getConnInfo(c).remote.address ?? '';
  } catch {
    return false;
  }
  return isLoopback(address);
}

/** 请求来自哪个地址。拿不到时记作 unknown。 */
export function remoteAddress(c: Context): string {
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

interface Attempts {
  /** 最近输错口令的时刻 */
  wrongAt: number[];
  blockedUntil: number;
}

/**
 * 区分电脑本机和手机，以及手机的口令登录。会话只存在内存里：
 * 工具重新启动后，手机要重新登录。
 */
export function createAuth(options: {
  checkPin: (pin: string) => boolean;
  now?: () => number;
}): Auth {
  const now = options.now ?? Date.now;
  const sessions = new Set<string>();
  const attempts = new Map<string, Attempts>();

  return {
    isHost,

    authorized(c) {
      const token = getCookie(c, COOKIE_NAME);
      return token !== undefined && sessions.has(token);
    },

    login(pin, address) {
      const time = now();
      const record = attempts.get(address);
      if (record && time < record.blockedUntil) {
        return 'blocked';
      }
      if (!options.checkPin(pin)) {
        const current: Attempts = record ?? { wrongAt: [], blockedUntil: 0 };
        attempts.set(address, current);
        current.wrongAt = current.wrongAt.filter((at) => time - at < PIN_WINDOW_MS);
        current.wrongAt.push(time);
        if (current.wrongAt.length >= PIN_MAX_ATTEMPTS) {
          current.blockedUntil = time + PIN_BLOCK_MS;
          current.wrongAt = [];
        }
        return 'wrong';
      }
      attempts.delete(address);
      return 'ok';
    },

    startSession() {
      const token = randomBytes(32).toString('hex');
      sessions.add(token);
      return token;
    },

    dropSessions() {
      sessions.clear();
    },
  };
}
