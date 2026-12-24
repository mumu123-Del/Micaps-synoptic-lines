#!/usr/bin/env node
/**
 * 把识别算法装进 Micaps-system：
 *   node integration/install.mjs ../Micaps-system
 *
 * 首次运行会应用 micaps-system.patch（改 3 个文件、加 2 个文件）并复制算法源码；
 * 再次运行会更新算法源码和这 2 个新增文件。不提交、不推送，改动用 git diff 查看。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(process.argv[2] ?? '.');

if (!process.argv[2] || !existsSync(join(target, 'src/lib/mapRenderer.ts'))) {
  console.error('用法：node integration/install.mjs <Micaps-system 目录>');
  process.exit(1);
}

const patch = join(root, 'integration/micaps-system.patch');
const git = (...args) => execFileSync('git', args, { cwd: target, stdio: ['ignore', 'pipe', 'pipe'] });

/** 由补丁新增、不与原有代码交织的文件，可直接替换。 */
const OWN = ['src/app/api/live/lines/route.ts', 'src/components/useAutoLines.ts'];

if (existsSync(join(target, OWN[0]))) {
  for (const f of OWN) rmSync(join(target, f), { force: true });
  git('apply', '--ignore-whitespace', ...OWN.map((f) => `--include=${f}`), patch);
  console.log('已安装过，更新接口与算法源码。');
} else {
  try {
    git('apply', '--check', '--ignore-whitespace', patch);
  } catch (err) {
    console.error('补丁与当前代码不匹配，未做任何修改。补丁基于 Micaps-system 提交 0710193。\n' + String(err.stderr ?? err));
    process.exit(1);
  }
  git('apply', '--ignore-whitespace', patch);
}

for (const path of [
  'src/lib/synoptic',
  'src/lib/gfs/grib2.ts',
  'src/lib/gfs/source.ts',
  'src/lib/micaps/adapter.ts',
  'src/lib/micaps/diamond.ts',
]) {
  mkdirSync(dirname(join(target, path)), { recursive: true });
  cpSync(join(root, path), join(target, path), { recursive: true });
}
console.log('完成。请在 Micaps-system 中运行 npm run typecheck 和 npm run build。');
