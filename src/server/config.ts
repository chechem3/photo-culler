import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, PROJECTS_FILE } from '../shared/constants';
import { isInside } from './storage';

export const CONFIG_FILE = 'photo-culler.config.json';

/** 配置有问题。带上退出码，入口直接用它退出。 */
export class ConfigError extends Error {
  readonly exitCode = 2;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ConfigError';
  }
}

export interface Config {
  /** 项目根目录，配置文件所在的地方 */
  baseDir: string;
  photoRoot: string;
  outputDir: string;
  stateDir: string;
  port: number;
  openBrowser: boolean;
  lan: boolean;
  /** 命令行给了 --root：打开（或新建）这个文件夹的工程 */
  cliRoot?: string;
  /** 命令行给了 --out：只对这一次运行生效；随 --root 新建工程时才记进那个工程 */
  cliOut?: string;
}

export interface ParsedArgs {
  root?: string;
  out?: string;
  state?: string;
  port?: number;
  lan?: boolean;
  openBrowser?: boolean;
}

function parsePort(text: string): number {
  const port = Number(text);
  if (!/^\d+$/.test(text.trim()) || port > 65535) {
    throw new ConfigError(`端口要是 0 到 65535 的整数，收到的是「${text}」`);
  }
  return port;
}

/** 解析命令行参数。--port 0 表示由系统随机分配。 */
export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {};
  const valueOf = (name: string, value: string | undefined): string => {
    if (value === undefined || value.startsWith('--')) {
      throw new ConfigError(`${name} 后面要跟一个值`);
    }
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    switch (name) {
      case '--root':
        parsed.root = valueOf(name, inline ?? argv[++i]);
        break;
      case '--out':
        parsed.out = valueOf(name, inline ?? argv[++i]);
        break;
      case '--state':
        parsed.state = valueOf(name, inline ?? argv[++i]);
        break;
      case '--port':
        parsed.port = parsePort(valueOf(name, inline ?? argv[++i]));
        break;
      case '--lan':
        parsed.lan = true;
        break;
      case '--no-open':
        parsed.openBrowser = false;
        break;
      default:
        throw new ConfigError(`不认识的参数：${arg}`);
    }
  }
  return parsed;
}

type FileConfig = Partial<Record<'photoRoot' | 'outputDir' | 'stateDir' | 'port', unknown>>;

async function readConfigFile(file: string): Promise<FileConfig> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw error;
  }
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new ConfigError(`${file} 不是合法的 JSON：${(error as Error).message}`, {
      cause: error,
    });
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new ConfigError(`${file} 的内容应该是一个 JSON 对象`);
  }
  const allowed = new Set<string>(['photoRoot', 'outputDir', 'stateDir', 'port']);
  const unknown = Object.keys(data).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new ConfigError(`${file} 里有不认识的字段：${unknown.join('、')}`);
  }
  return data as FileConfig;
}

/**
 * 读配置：默认值 ← 配置文件 ← 命令行。配置文件里的相对路径按配置文件所在的目录解释，
 * 命令行里的相对路径按当前目录解释，最后都变成绝对路径。
 */
export async function loadConfig(
  argv: string[],
  options: { baseDir: string; cwd?: string },
): Promise<Config> {
  const baseDir = path.resolve(options.baseDir);
  const cwd = options.cwd ?? process.cwd();
  const args = parseArgs(argv);
  const file = await readConfigFile(path.join(baseDir, CONFIG_FILE));

  const dirFrom = (label: string, value: unknown, fallback: string, from: string): string => {
    if (value === undefined) {
      return path.resolve(from, fallback);
    }
    if (typeof value !== 'string' || value.trim() === '') {
      throw new ConfigError(`配置文件里的 ${label} 应该是文件夹路径`);
    }
    return path.resolve(from, value);
  };

  const photoRoot =
    args.root !== undefined
      ? path.resolve(cwd, args.root)
      : dirFrom('photoRoot', file.photoRoot, '原始照片', baseDir);
  const outputDir =
    args.out !== undefined
      ? path.resolve(cwd, args.out)
      : dirFrom('outputDir', file.outputDir, '筛选结果', baseDir);
  const stateDir =
    args.state !== undefined
      ? path.resolve(cwd, args.state)
      : dirFrom('stateDir', file.stateDir, '.photo-culler', baseDir);

  let port: number;
  if (args.port !== undefined) {
    port = args.port;
  } else if (file.port === undefined) {
    port = DEFAULT_PORT;
  } else if (typeof file.port === 'number' && Number.isInteger(file.port)) {
    port = file.port;
  } else {
    throw new ConfigError('配置文件里的 port 应该是整数');
  }
  if (port < 0 || port > 65535) {
    throw new ConfigError(`端口要在 0 到 65535 之间，收到的是 ${port}`);
  }

  // 有了工程列表以后，配置里的照片目录只在第一次运行时用（变成第一个工程）。上次的工程找不找得到
  // 由工程列表自己判断（打开别的，或者空着），这里不再拦着不让启动
  const projectsListed = args.root === undefined && existsSync(path.join(stateDir, PROJECTS_FILE));
  if (!projectsListed && !(await stat(photoRoot).catch(() => undefined))?.isDirectory()) {
    throw new ConfigError(`照片目录不存在或不是文件夹：${photoRoot}`);
  }
  if (isInside(photoRoot, outputDir) || path.resolve(photoRoot) === path.resolve(outputDir)) {
    throw new ConfigError(`输出目录不能在照片目录里面（原图只读）：${outputDir}`);
  }
  if (isInside(photoRoot, stateDir) || path.resolve(photoRoot) === path.resolve(stateDir)) {
    throw new ConfigError(`状态目录不能在照片目录里面：${stateDir}`);
  }

  return {
    baseDir,
    photoRoot,
    outputDir,
    stateDir,
    port,
    openBrowser: args.openBrowser ?? true,
    lan: args.lan ?? false,
    cliRoot: args.root !== undefined ? photoRoot : undefined,
    cliOut: args.out !== undefined ? outputDir : undefined,
  };
}

/** 项目根目录：本文件在 src/server 下，往上两级。 */
export function projectRoot(): string {
  return path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
}
