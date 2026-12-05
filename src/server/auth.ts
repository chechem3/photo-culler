import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';

function isLoopback(address: string): boolean {
  // IPv6 写法里的 IPv4 地址：::ffff:127.0.0.1
  const v4 = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1] ?? address;
  return v4 === '::1' || /^127\.\d+\.\d+\.\d+$/.test(v4);
}

/** 这次请求是不是来自这台电脑自己（回环地址）。家人用手机通过局域网连进来的不是。 */
export function isHost(c: Context): boolean {
  let address: string;
  try {
    address = getConnInfo(c).remote.address ?? '';
  } catch {
    // 不是经过网络来的请求（比如测试里直接调用），没有连接信息，当作本机
    return true;
  }
  return isLoopback(address);
}
