import { spawn } from 'node:child_process';
import path from 'node:path';

/** 启动一个系统程序。不等它跑完；只有启动不了（比如找不到这个程序）才拒绝。 */
export type Runner = (command: string, args: string[]) => Promise<void>;

/** 启动一个系统程序并等它跑完，拿标准输出（选择文件夹的窗口用）。退出码不是 0 就拒绝。 */
export type DialogRunner = (command: string, args: string[]) => Promise<string>;

export interface Opener {
  /** 用系统默认的看图程序打开一张照片 */
  openImage(file: string): Promise<void>;
  /** 在资源管理器里定位到这个文件 */
  reveal(file: string): Promise<void>;
  /** 用默认浏览器打开一个网址 */
  openUrl(url: string): Promise<void>;
  /**
   * 调出系统的"选择文件夹"窗口。选了返回路径；取消了返回 undefined；
   * 这个系统上做不了就抛错（接口层把它转成"不支持"）。
   */
  pickFolder(): Promise<string | undefined>;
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

/** 启动一个系统程序并等它跑完，拿标准输出（选择文件夹的窗口用）。退出码不是 0 就拒绝。 */
export const runDialog: DialogRunner = (command, args) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) {
        resolve(out);
      } else {
        reject(new Error(`选择文件夹的窗口没能打开（退出码 ${code}）：${err.trim()}`));
      }
    });
  });

/**
 * 系统自带的"选择文件夹"窗口：带地址栏、能粘贴路径的那一种（Windows Forms 的 OpenFileDialog，
 * 关掉"名字必须是真的"的检查，当成选文件夹用）。文件名一栏先填上"选择这个文件夹"，
 * 进到哪个文件夹以后点"打开"，取的就是那个文件夹。
 * 用 PowerShell 调，线程得是单线程单元（STA），5.1 的 powershell.exe 加 -STA 就是。
 * 输出编码先设成 UTF-8，中文路径才不会乱。选中时输出文件夹的路径，取消时什么都不输出。
 */
export const FOLDER_DIALOG_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
  '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
  "$dialog.Title = '选择照片文件夹'",
  '$dialog.ValidateNames = $false',
  '$dialog.CheckFileExists = $false',
  "$dialog.FileName = '选择这个文件夹'",
  '$ok = $dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK',
  'if ($ok -and $dialog.FileName) { [Console]::Out.Write([System.IO.Path]::GetDirectoryName($dialog.FileName)) }',
].join('; ');

export function createOpener(
  options: { platform?: NodeJS.Platform; run?: Runner; pickRun?: DialogRunner } = {},
): Opener {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runDetached;
  const pickRun = options.pickRun ?? runDialog;
  const unsupported = async (): Promise<void> => {
    throw new Error(`这个系统（${platform}）上不支持调用系统程序`);
  };
  const noDialog = async (): Promise<string> => {
    throw new Error(`这个系统（${platform}）不支持选择文件夹的窗口`);
  };

  if (platform === 'win32') {
    // explorer.exe 打开文件或网址后马上返回，退出码一般是 1，不能拿来判断成败
    return {
      openImage: (file) => run('explorer.exe', [file]),
      reveal: (file) => run('explorer.exe', ['/select,', file]),
      openUrl: (url) => run('explorer.exe', [url]),
      pickFolder: async () => {
        const out = await pickRun('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-Command',
          FOLDER_DIALOG_SCRIPT,
        ]);
        const picked = out.trim();
        return picked === '' ? undefined : picked;
      },
    };
  }
  if (platform === 'darwin') {
    return {
      openImage: (file) => run('open', [file]),
      reveal: (file) => run('open', ['-R', file]),
      openUrl: (url) => run('open', [url]),
      pickFolder: noDialog,
    };
  }
  if (platform === 'linux') {
    return {
      openImage: (file) => run('xdg-open', [file]),
      // 没有统一的"定位到文件"命令，退一步打开它所在的文件夹
      reveal: (file) => run('xdg-open', [path.dirname(file)]),
      openUrl: (url) => run('xdg-open', [url]),
      pickFolder: noDialog,
    };
  }
  return {
    openImage: unsupported,
    reveal: unsupported,
    openUrl: unsupported,
    pickFolder: noDialog,
  };
}

export const opener: Opener = createOpener();
