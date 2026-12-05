import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ID_LENGTH, NAMESPACE_LENGTH } from '../shared/constants';

/** 把相对路径统一成 a/b/c.JPG 的写法，Windows 的反斜杠也算斜杠。 */
export function normalizeRel(rel: string): string {
  return rel.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** 绝对路径的规范写法：Windows 不分大小写，所以统一成小写。 */
export function normalizeAbsPath(absPath: string): string {
  const resolved = path.resolve(absPath).replace(/\\/g, '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** 照片的 id：相对路径的 SHA-1 前 16 位。改名或移动后 id 就变了。 */
export function photoId(rel: string): string {
  return createHash('sha1').update(normalizeRel(rel)).digest('hex').slice(0, ID_LENGTH);
}

/** 名字空间：照片目录绝对路径的 SHA-1 前 12 位，缓存和标记文件名里都带它。 */
export function namespace(photoRoot: string): string {
  return createHash('sha1')
    .update(normalizeAbsPath(photoRoot))
    .digest('hex')
    .slice(0, NAMESPACE_LENGTH);
}

export interface StatePaths {
  cacheDir: string;
  thumbsDir: string;
  previewsDir: string;
  indexFile: string;
  marksFile: string;
  lanFile: string;
}

export function pathsFor(stateDir: string, ns: string): StatePaths {
  const cacheDir = path.join(stateDir, 'cache', ns);
  return {
    cacheDir,
    thumbsDir: path.join(cacheDir, 'thumbs'),
    previewsDir: path.join(cacheDir, 'previews'),
    indexFile: path.join(cacheDir, 'index.json'),
    marksFile: path.join(stateDir, 'marks', `${ns}.json`),
    lanFile: path.join(stateDir, 'lan.json'),
  };
}

/** child 在 parent 目录里面（不含相等本身）时返回 true。 */
export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** 读 JSON。文件不存在或内容损坏时返回 undefined。 */
export function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}

/** 读 JSON。文件不存在返回 undefined，内容不是 JSON 就抛错，给不能悄悄丢数据的场合用。 */
export function readJsonStrict(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`${file} 不是合法的 JSON：${(error as Error).message}`, { cause: error });
  }
}

/** 改名顶替失败时，每次等多久再试（毫秒）。加起来大约 1.3 秒。 */
const RENAME_RETRY_DELAYS = [20, 40, 80, 160, 320, 640];

/**
 * 改名顶替。Windows 上刚写出的文件常被杀毒软件、搜索索引短暂打开，这时顶替会报
 * EPERM 或 EBUSY，等一下再试就好了。目标位置是个文件夹时也是 EPERM，那种等再久也没用。
 */
async function replaceByRename(tmp: string, file: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const blocked = (await stat(file).catch(() => undefined))?.isDirectory() === true;
      const transient = (code === 'EPERM' || code === 'EBUSY') && !blocked;
      if (!transient || attempt >= RENAME_RETRY_DELAYS.length) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_DELAYS[attempt]));
    }
  }
}

/**
 * 原子写：先写到同目录的临时文件，再改名顶替。中途断电只会留下一个临时文件，
 * 原文件不受影响。
 */
export async function writeFileAtomic(file: string, data: Uint8Array): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  await writeFile(tmp, data);
  try {
    await replaceByRename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await writeFileAtomic(file, new TextEncoder().encode(JSON.stringify(data)));
}
