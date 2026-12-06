import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseArgs } from '../src/server/config';

let base: string;
let cwd: string;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'pc-config-'));
  cwd = mkdtempSync(path.join(tmpdir(), 'pc-cwd-'));
  mkdirSync(path.join(base, '原始照片'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
});

async function load(argv: string[] = []) {
  return loadConfig(argv, { baseDir: base, cwd });
}

describe('parseArgs', () => {
  it('认得计划里列出的参数，也认得 --key=value 的写法', () => {
    expect(parseArgs(['--root', 'a', '--out=b', '--port', '0', '--lan', '--no-open'])).toEqual({
      root: 'a',
      out: 'b',
      state: undefined,
      port: 0,
      lan: true,
      openBrowser: false,
    });
  });

  it('不认识的参数报错', () => {
    expect(() => parseArgs(['--nope'])).toThrow(ConfigError);
    expect(() => parseArgs(['--port'])).toThrow(ConfigError);
    expect(() => parseArgs(['--port', 'x'])).toThrow(ConfigError);
  });
});

describe('loadConfig', () => {
  it('没有配置文件时用默认值，目录解析成绝对路径', async () => {
    const cfg = await load();
    expect(cfg.photoRoot).toBe(path.join(base, '原始照片'));
    expect(cfg.outputDir).toBe(path.join(base, '筛选结果'));
    expect(cfg.stateDir).toBe(path.join(base, '.photo-culler'));
    expect(cfg.port).toBe(8787);
    expect(cfg.openBrowser).toBe(true);
    expect(cfg.lan).toBe(false);
  });

  it('读配置文件，里面的相对路径按配置文件所在的目录解释', async () => {
    mkdirSync(path.join(base, 'photos-in'));
    writeFileSync(
      path.join(base, 'photo-culler.config.json'),
      JSON.stringify({
        photoRoot: 'photos-in',
        outputDir: 'out-dir',
        stateDir: 'state-dir',
        port: 9000,
      }),
    );
    const cfg = await load();
    expect(cfg.photoRoot).toBe(path.join(base, 'photos-in'));
    expect(cfg.outputDir).toBe(path.join(base, 'out-dir'));
    expect(cfg.stateDir).toBe(path.join(base, 'state-dir'));
    expect(cfg.port).toBe(9000);
  });

  it('命令行优先于配置文件，相对路径按当前目录解释', async () => {
    mkdirSync(path.join(cwd, 'cli-photos'));
    mkdirSync(path.join(cwd, 'elsewhere'));
    const cfg = await load([
      '--root',
      'cli-photos',
      '--out',
      'elsewhere/out',
      '--state',
      'elsewhere/state',
      '--port',
      '0',
      '--lan',
      '--no-open',
    ]);
    expect(cfg.photoRoot).toBe(path.join(cwd, 'cli-photos'));
    expect(cfg.outputDir).toBe(path.join(cwd, 'elsewhere', 'out'));
    expect(cfg.stateDir).toBe(path.join(cwd, 'elsewhere', 'state'));
    expect(cfg.port).toBe(0);
    expect(cfg.lan).toBe(true);
    expect(cfg.openBrowser).toBe(false);
  });

  it('配置文件里有不认识的字段时报错，避免拼错被悄悄忽略', async () => {
    writeFileSync(path.join(base, 'photo-culler.config.json'), JSON.stringify({ photoRot: 'x' }));
    await expect(load()).rejects.toThrow(ConfigError);
  });

  it('输出目录在照片目录里面时拒绝启动', async () => {
    await expect(load(['--out', path.join(base, '原始照片', '筛选结果')])).rejects.toThrow(
      /输出目录.*照片目录/,
    );
    await expect(load(['--out', path.join(base, '原始照片')])).rejects.toThrow(ConfigError);
  });

  it('输出目录在照片目录外面时允许，比如和它并列', async () => {
    const cfg = await load(['--out', path.join(base, '筛选结果')]);
    expect(cfg.outputDir).toBe(path.join(base, '筛选结果'));
  });

  it('状态目录在照片目录里面时拒绝启动', async () => {
    await expect(load(['--state', path.join(base, '原始照片', '.state')])).rejects.toThrow(
      /状态目录.*照片目录/,
    );
  });

  it('照片目录不存在时拒绝启动', async () => {
    await expect(load(['--root', 'no-such-dir'])).rejects.toThrow(/照片目录/);
  });

  it('端口不是 0 到 65535 的整数时拒绝启动', async () => {
    await expect(load(['--port', '-1'])).rejects.toThrow(ConfigError);
    await expect(load(['--port', '65536'])).rejects.toThrow(ConfigError);
    await expect(load(['--port', '1.5'])).rejects.toThrow(ConfigError);
  });

  it('命令行给了 --root、--out 时记下原始值，工程功能靠它判断"随 --root 新建"', async () => {
    mkdirSync(path.join(cwd, '出行'));
    const cfg = await load(['--root', path.join(cwd, '出行'), '--out', path.join(cwd, '别处')]);
    expect(cfg.cliRoot).toBe(path.join(cwd, '出行'));
    expect(cfg.cliOut).toBe(path.join(cwd, '别处'));
  });

  it('没给 --root、--out 时这两个字段是 undefined', async () => {
    const cfg = await load();
    expect(cfg.cliRoot).toBeUndefined();
    expect(cfg.cliOut).toBeUndefined();
  });
});
