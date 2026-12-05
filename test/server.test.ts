import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/server/config';
import { startServer, type RunningServer } from '../src/server/server';
import { namespace } from '../src/server/storage';

let tmp: string;
let dist: string;
const running: RunningServer[] = [];

beforeAll(() => {
  // "不依赖当前工作目录"那条用例走默认的页面目录，所以先确保页面已经构建出来
  const index = path.resolve(import.meta.dirname, '..', 'dist', 'index.html');
  if (!existsSync(index)) {
    execFileSync(
      process.execPath,
      [path.resolve(import.meta.dirname, '..', 'node_modules/vite/bin/vite.js'), 'build'],
      { stdio: 'ignore' },
    );
  }
});

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'pc-server-'));
  mkdirSync(path.join(tmp, 'photos'));
  dist = path.join(tmp, 'dist');
  mkdirSync(dist);
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>pc-server</title>');
});

afterEach(async () => {
  for (const server of running.splice(0)) {
    await server.close();
  }
  rmSync(tmp, { recursive: true, force: true });
});

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    baseDir: tmp,
    photoRoot: path.join(tmp, 'photos'),
    outputDir: path.join(tmp, 'out'),
    stateDir: path.join(tmp, 'state'),
    port: 0,
    openBrowser: false,
    lan: false,
    ...overrides,
  };
}

async function start(overrides: Partial<Config> = {}) {
  const server = await startServer({ config: makeConfig(overrides), staticDir: dist });
  running.push(server);
  return server;
}

describe('startServer', () => {
  it('只监听 127.0.0.1，端口可以随机分配，并给出实际地址', async () => {
    const server = await start();
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(server.port).toBeGreaterThan(0);
    const res = await fetch(`${server.url}api/health`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('提供页面', async () => {
    const server = await start();
    const res = await fetch(server.url);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>pc-server</title>');
  });

  it('名字空间跟着照片目录走', async () => {
    const server = await start();
    const health = (await (await fetch(`${server.url}api/health`)).json()) as { namespace: string };
    expect(health.namespace).toBe(namespace(path.join(tmp, 'photos')));
  });

  it('关闭后端口释放', async () => {
    const server = await start();
    const { url } = server;
    await server.close();
    running.pop();
    await expect(fetch(`${url}api/health`)).rejects.toThrow();
  });

  it('端口被占用时报错并说明原因', async () => {
    const first = await start();
    await expect(start({ port: first.port })).rejects.toThrow(/被占用/);
  });

  it('不依赖当前工作目录', async () => {
    const before = process.cwd();
    process.chdir(tmp);
    try {
      // 不传页面目录，用默认的那个：它按代码文件的位置定位
      const server = await startServer({ config: makeConfig() });
      running.push(server);
      const res = await fetch(server.url);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('出游照片筛选器');
    } finally {
      process.chdir(before);
    }
  });
});
