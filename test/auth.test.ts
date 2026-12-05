import type { Context } from 'hono';
import { describe, expect, it } from 'vitest';
import { isHost } from '../src/server/auth';

/** 假装是一个来自某个地址的请求 */
const from = (address: string) =>
  ({ env: { incoming: { socket: { remoteAddress: address } } } }) as unknown as Context;

describe('isHost', () => {
  it('来自 127.0.0.1 或 ::1 的是电脑本机', () => {
    expect(isHost(from('127.0.0.1'))).toBe(true);
    expect(isHost(from('::1'))).toBe(true);
    expect(isHost(from('::ffff:127.0.0.1'))).toBe(true);
  });

  it('来自局域网地址的不是本机', () => {
    expect(isHost(from('192.168.1.5'))).toBe(false);
    expect(isHost(from('fe80::1a2b:3c4d:5e6f:7a8b'))).toBe(false);
  });

  it('不是经过网络来的请求（测试里直接调用）当作本机', () => {
    expect(isHost({} as Context)).toBe(true);
  });
});
