import { describe, expect, it } from 'vitest';
import { createOpener, FOLDER_DIALOG_SCRIPT, runDialog } from '../src/server/opener';

type Call = string[];

function fakeRun(calls: Call[]) {
  return async (command: string, args: string[]) => {
    calls.push([command, ...args]);
  };
}

describe('opener', () => {
  it('Windows 上定位文件用 explorer 的 /select', async () => {
    const calls: Call[] = [];
    await createOpener({ platform: 'win32', run: fakeRun(calls) }).reveal('C:\\照片 a\\x.jpg');
    expect(calls).toEqual([['explorer.exe', '/select,', 'C:\\照片 a\\x.jpg']]);
  });

  it('Windows 上打开图片和网址都交给 explorer', async () => {
    const calls: Call[] = [];
    const opener = createOpener({ platform: 'win32', run: fakeRun(calls) });
    await opener.openImage('C:\\a\\x.jpg');
    await opener.openUrl('http://127.0.0.1:8787/');
    expect(calls).toEqual([
      ['explorer.exe', 'C:\\a\\x.jpg'],
      ['explorer.exe', 'http://127.0.0.1:8787/'],
    ]);
  });

  it('macOS 用 open，定位文件加 -R', async () => {
    const calls: Call[] = [];
    const opener = createOpener({ platform: 'darwin', run: fakeRun(calls) });
    await opener.openImage('/a/x.jpg');
    await opener.reveal('/a/x.jpg');
    await opener.openUrl('http://x/');
    expect(calls).toEqual([
      ['open', '/a/x.jpg'],
      ['open', '-R', '/a/x.jpg'],
      ['open', 'http://x/'],
    ]);
  });

  it('Linux 用 xdg-open，定位文件时打开所在文件夹', async () => {
    const calls: Call[] = [];
    const opener = createOpener({ platform: 'linux', run: fakeRun(calls) });
    await opener.openImage('/a/x.jpg');
    await opener.reveal('/a/x.jpg');
    await opener.openUrl('http://x/');
    expect(calls).toEqual([
      ['xdg-open', '/a/x.jpg'],
      ['xdg-open', '/a'],
      ['xdg-open', 'http://x/'],
    ]);
  });

  it('不支持的系统报错，不去启动任何程序', async () => {
    const calls: Call[] = [];
    const opener = createOpener({ platform: 'freebsd', run: fakeRun(calls) });
    await expect(opener.openImage('/x')).rejects.toThrow(/不支持/);
    expect(calls).toEqual([]);
  });

  it('系统程序启动不了时把错误抛出来', async () => {
    const opener = createOpener({
      platform: 'win32',
      run: async () => {
        throw new Error('spawn explorer.exe ENOENT');
      },
    });
    await expect(opener.openImage('x')).rejects.toThrow('ENOENT');
  });

  it('Windows 上选文件夹调 PowerShell 的窗口，返回选中的路径', async () => {
    const calls: string[][] = [];
    const opener = createOpener({
      platform: 'win32',
      pickRun: async (command, args) => {
        calls.push([command, ...args]);
        return 'D:\\照片\\2027元旦';
      },
    });
    await expect(opener.pickFolder()).resolves.toBe('D:\\照片\\2027元旦');
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe('powershell.exe');
    expect(calls[0]!.slice(1, 4)).toEqual(['-NoProfile', '-NonInteractive', '-STA']);
    expect(calls[0]![4]).toBe('-Command');
    // 带地址栏的那种系统窗口（"打开文件"的窗口改成选文件夹用），不是旧式的树状窗口
    const script = calls[0]![5]!;
    expect(script).toContain('OpenFileDialog');
    expect(script).not.toContain('FolderBrowserDialog');
    expect(script).toContain('ValidateNames = $false');
    expect(script).toContain('CheckFileExists = $false');
  });

  it.skipIf(process.platform !== 'win32')(
    'PowerShell 那一头真的跑得通：选中的文件夹原样输出（中文不乱），取消时什么都不输出',
    async () => {
      // 不真的弹窗口：把"显示窗口"的那一行换成直接给出结果
      const shown = FOLDER_DIALOG_SCRIPT.match(/\$ok = [^;]+/)?.[0];
      expect(shown).toBeDefined();
      const picked = 'D:\\照片\\2027元旦\\选择这个文件夹';
      const run = (result: string | null) =>
        runDialog('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-Command',
          FOLDER_DIALOG_SCRIPT.replace(
            shown!,
            result === null ? '$ok = $false' : `$ok = $true; $dialog.FileName = '${result}'`,
          ),
        ]);
      // 窗口里"文件名"一栏末尾带着占用的那个名字，取它所在的文件夹
      await expect(run(picked)).resolves.toBe('D:\\照片\\2027元旦');
      await expect(run(null)).resolves.toBe('');
    },
    30_000,
  );

  it('选文件夹的窗口被取消时返回 undefined', async () => {
    const opener = createOpener({ platform: 'win32', pickRun: async () => '' });
    await expect(opener.pickFolder()).resolves.toBeUndefined();
  });

  it('窗口那边出错时把错误抛出来', async () => {
    const opener = createOpener({
      platform: 'win32',
      pickRun: async () => {
        throw new Error('powershell 坏了');
      },
    });
    await expect(opener.pickFolder()).rejects.toThrow('powershell 坏了');
  });

  it('不是 Windows 就说做不了，不调任何程序', async () => {
    const calls: string[][] = [];
    const opener = createOpener({
      platform: 'darwin',
      pickRun: async (command, args) => {
        calls.push([command, ...args]);
        return 'x';
      },
    });
    await expect(opener.pickFolder()).rejects.toThrow(/不支持/);
    expect(calls).toEqual([]);
  });
});
