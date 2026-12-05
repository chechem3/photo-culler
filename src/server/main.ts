import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Config, ConfigError, loadConfig, projectRoot } from './config';
import { opener } from './opener';
import { startServer } from './server';

/** 页面还没构建时替这个人构建一次。 */
async function ensureBuilt(distDir: string): Promise<void> {
  if (existsSync(path.join(distDir, 'index.html'))) {
    return;
  }
  console.log('还没有构建页面，先构建一次……');
  const vite = path.resolve(
    fileURLToPath(new URL('../../node_modules/vite/bin/vite.js', import.meta.url)),
  );
  await new Promise<void>((resolve, reject) => {
    spawn(process.execPath, [vite, 'build'], { stdio: 'inherit' })
      .once('error', reject)
      .once('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`构建失败（退出码 ${code}）`)),
      );
  });
}

async function main(argv: string[]): Promise<void> {
  const baseDir = projectRoot();
  let config: Config;
  try {
    config = await loadConfig(argv, { baseDir });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`配置有误：${error.message}`);
      process.exit(error.exitCode);
    }
    throw error;
  }

  await ensureBuilt(path.join(baseDir, 'dist'));
  const running = await startServer({ config });
  console.log(`出游照片筛选器已启动：${running.url}`);
  // 用 --lan 启动时，把手机的进入方式和口令也打出来
  const lan = running.lan();
  if (lan.enabled) {
    if (lan.addresses.length === 0) {
      console.log(
        '家人一起筛已开启，但没有找到局域网地址：电脑连上 Wi-Fi 后，在页面里关掉再打开一次。',
      );
    } else {
      console.log('家人一起筛已开启，手机连同一个 Wi-Fi 后打开：');
      for (const { url } of lan.addresses) {
        console.log(`  ${url}`);
      }
      console.log(`  口令 ${lan.pin}`);
    }
  }
  if (config.openBrowser) {
    await opener.openUrl(running.url).catch((error: Error) => {
      console.warn(`没能自动打开浏览器，请手动打开上面的地址：${error.message}`);
    });
  }

  const shutdown = async () => {
    await running.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main(process.argv.slice(2)).catch((error: Error) => {
  console.error(`启动失败：${error.message}`);
  process.exit(1);
});
