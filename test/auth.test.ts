import { Hono, type Context } from 'hono';
import { describe, expect, it } from 'vitest';
import { PIN_BLOCK_MS, PIN_MAX_ATTEMPTS, PIN_WINDOW_MS } from '../src/shared/constants';
import { COOKIE_NAME, createAuth, isHost } from '../src/server/auth';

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

  it('拿不到来源地址时不算本机：宁可拒绝，也不能把手机当成电脑', () => {
    expect(isHost({} as Context)).toBe(false);
  });
});

/** 时间可以拨动的登录模块，口令是 123456 */
function setup() {
  const clock = { now: 1_000_000 };
  const auth = createAuth({ checkPin: (pin) => pin === '123456', now: () => clock.now });
  const app = new Hono();
  app.get('/check', (c) => c.json({ authorized: auth.authorized(c) }));
  return { auth, clock, app };
}

describe('登录', () => {
  it('口令对就通过，口令错就拒绝', () => {
    const { auth } = setup();
    expect(auth.login('123456', '192.168.1.20')).toBe('ok');
    expect(auth.login('000000', '192.168.1.20')).toBe('wrong');
  });

  it('同一地址 1 分钟内错满 5 次，就被拒绝 5 分钟（口令对了也不行）', () => {
    const { auth, clock } = setup();
    for (let i = 0; i < PIN_MAX_ATTEMPTS; i++) {
      expect(auth.login('000000', 'phone')).toBe('wrong');
    }
    expect(auth.login('123456', 'phone')).toBe('blocked');
    // 被拒绝的这几次不另外计数
    clock.now += 1000;
    expect(auth.login('000000', 'phone')).toBe('blocked');

    // 5 分钟后解封
    clock.now += PIN_BLOCK_MS - 1000;
    expect(auth.login('123456', 'phone')).toBe('ok');
  });

  it('错得没那么密就不封锁：隔了 1 分钟以上的错误不再算', () => {
    const { auth, clock } = setup();
    for (let i = 0; i < PIN_MAX_ATTEMPTS - 1; i++) {
      auth.login('000000', 'phone');
    }
    clock.now += PIN_WINDOW_MS;
    expect(auth.login('000000', 'phone')).toBe('wrong');
  });

  it('登录成功后，之前的错误记录清零', () => {
    const { auth } = setup();
    for (let i = 0; i < PIN_MAX_ATTEMPTS - 1; i++) {
      auth.login('000000', 'phone');
    }
    expect(auth.login('123456', 'phone')).toBe('ok');
    for (let i = 0; i < PIN_MAX_ATTEMPTS - 1; i++) {
      expect(auth.login('000000', 'phone')).toBe('wrong');
    }
  });

  it('一个地址被拒绝，不影响别的地址', () => {
    const { auth } = setup();
    for (let i = 0; i < PIN_MAX_ATTEMPTS; i++) {
      auth.login('000000', '爸爸的手机');
    }
    expect(auth.login('123456', '妈妈的手机')).toBe('ok');
  });
});

describe('会话', () => {
  const check = async (app: Hono, token?: string) => {
    const res = await app.request('/check', {
      headers: token ? { cookie: `${COOKIE_NAME}=${token}` } : {},
    });
    return (await res.json()) as { authorized: boolean };
  };

  it('登录后发的令牌有效，只存在内存里', async () => {
    const { auth, app } = setup();
    expect((await check(app)).authorized).toBe(false);
    expect((await check(app, 'deadbeef')).authorized).toBe(false);
    const token = auth.startSession();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect((await check(app, token)).authorized).toBe(true);
  });

  it('换口令时把所有会话作废，手机要重新登录', async () => {
    const { auth, app } = setup();
    const token = auth.startSession();
    auth.dropSessions();
    expect((await check(app, token)).authorized).toBe(false);
  });

  it('每次的令牌都不一样', () => {
    const { auth } = setup();
    expect(auth.startSession()).not.toBe(auth.startSession());
  });
});
