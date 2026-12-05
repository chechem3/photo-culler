import { describe, expect, it } from 'vitest';
import { createOpener } from '../src/server/opener';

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
});
