import { spawn } from 'node:child_process';
import path from 'node:path';

/** 启动一个系统程序。不等它跑完；只有启动不了（比如找不到这个程序）才拒绝。 */
export type Runner = (command: string, args: string[]) => Promise<void>;

export interface Opener {
  /** 用系统默认的看图程序打开一张照片 */
  openImage(file: string): Promise<void>;
  /** 在资源管理器里定位到这个文件 */
  reveal(file: string): Promise<void>;
  /** 用默认浏览器打开一个网址 */
  openUrl(url: string): Promise<void>;
}

const runDetached: Runner = (command, args) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      // 不拖住本进程：服务退出时这些程序照常留着
      child.unref();
      resolve();
    });
  });

export function createOpener(options: { platform?: NodeJS.Platform; run?: Runner } = {}): Opener {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runDetached;
  const unsupported = async (): Promise<void> => {
    throw new Error(`这个系统（${platform}）上不支持调用系统程序`);
  };

  if (platform === 'win32') {
    // explorer.exe 打开文件或网址后马上返回，退出码一般是 1，不能拿来判断成败
    return {
      openImage: (file) => run('explorer.exe', [file]),
      reveal: (file) => run('explorer.exe', ['/select,', file]),
      openUrl: (url) => run('explorer.exe', [url]),
    };
  }
  if (platform === 'darwin') {
    return {
      openImage: (file) => run('open', [file]),
      reveal: (file) => run('open', ['-R', file]),
      openUrl: (url) => run('open', [url]),
    };
  }
  if (platform === 'linux') {
    return {
      openImage: (file) => run('xdg-open', [file]),
      // 没有统一的"定位到文件"命令，退一步打开它所在的文件夹
      reveal: (file) => run('xdg-open', [path.dirname(file)]),
      openUrl: (url) => run('xdg-open', [url]),
    };
  }
  return { openImage: unsupported, reveal: unsupported, openUrl: unsupported };
}

export const opener: Opener = createOpener();
