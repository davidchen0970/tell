import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const STATUS_FILE = 'docs/STATUS.md';
const BLOCK_START = '<!-- 生成區塊開始：npm run status -->';
const BLOCK_END = '<!-- 生成區塊結束 -->';

const PRODUCT_DIRS = ['src', 'server', 'shared'];
const PRODUCT_EXTENSIONS = new Set(['.ts', '.tsx', '.css']);
const TEST_DIRS = ['tests'];
const TEST_EXTENSIONS = new Set(['.ts']);

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

function countMatching(dir, extensions, total = 0) {
  for (const entry of readdirSync(join(ROOT, dir))) {
    const path = join(ROOT, dir, entry);
    if (statSync(path).isDirectory()) {
      total = countMatching(path.slice(ROOT.length + 1), extensions, total);
      continue;
    }
    const extension = entry.slice(entry.lastIndexOf('.'));
    if (extensions.has(extension)) {
      total += readFileSync(path, 'utf8').split('\n').length - 1;
    }
  }
  return total;
}

function countLines(dirs, extensions) {
  return dirs.reduce((total, dir) => countMatching(dir, extensions, total), 0);
}

function runSuite(pattern, extraArgs = []) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--test', '--test-reporter=tap', ...extraArgs, pattern],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const field = (name) => {
    const match = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(output);
    return match === null ? Number.NaN : Number(match[1]);
  };
  const summary = { tests: field('tests'), suites: field('suites'), fail: field('fail') };
  if (!Number.isInteger(summary.tests) || !Number.isInteger(summary.suites)) {
    process.stdout.write(output);
    throw new Error(`無法從測試輸出解析統計：${pattern}`);
  }
  return summary;
}

function render() {
  const require = createRequire(import.meta.url);
  const pkg = require(join(ROOT, 'package.json'));
  const unit = runSuite('tests/*.test.ts');
  const e2e = runSuite('tests/e2e/*.test.ts', ['--test-timeout=60000']);

  const rows = [
    ['項目', '值'],
    [':---', ':---'],
    ['單元測試', `${String(unit.tests)} 項，${String(unit.suites)} 個分類，失敗 ${String(unit.fail)}`],
    ['端到端測試', `${String(e2e.tests)} 項，${String(e2e.suites)} 個分類，失敗 ${String(e2e.fail)}`],
    ['產品碼', `${String(countLines(PRODUCT_DIRS, PRODUCT_EXTENSIONS))} 行`],
    ['測試碼', `${String(countLines(TEST_DIRS, TEST_EXTENSIONS))} 行`],
    ['生產相依', `${String(Object.keys(pkg.dependencies ?? {}).length)} 個套件`],
    ['開發相依', `${String(Object.keys(pkg.devDependencies ?? {}).length)} 個套件`],
    ['最低 Node 版本', (pkg.engines?.node ?? '').replace('>=', '')],
    ['版本號', pkg.version ?? '未設定'],
    ['tag 數', `${String(git(['tag']).split('\n').filter(Boolean).length)} 個`],
    ['遠端倉庫', `${String(git(['remote']).split('\n').filter(Boolean).length)} 個`],
  ];
  return rows.map((cells) => `| ${cells.join(' | ')} |`).join('\n');
}

function splice(content, table) {
  const start = content.indexOf(BLOCK_START);
  const end = content.indexOf(BLOCK_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`${STATUS_FILE} 缺少生成區塊標記：${BLOCK_START}`);
  }
  const head = content.slice(0, start + BLOCK_START.length);
  const tail = content.slice(end);
  return `${head}\n\n${table}\n\n${tail}`;
}

const current = readFileSync(join(ROOT, STATUS_FILE), 'utf8');
const next = splice(current, render());

if (process.argv.includes('--check')) {
  if (next === current) {
    process.stdout.write('狀態數字是最新的。\n');
  } else {
    process.stdout.write(`${STATUS_FILE} 的數字與實際狀況不一致。跑：npm run status\n\n差異：\n`);
    const before = current.split('\n');
    const after = next.split('\n');
    for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
      if (before[index] !== after[index]) {
        process.stdout.write(`  目前：${before[index] ?? '(無)'}\n  實際：${after[index] ?? '(無)'}\n`);
      }
    }
    process.exit(1);
  }
} else {
  writeFileSync(join(ROOT, STATUS_FILE), next, 'utf8');
  process.stdout.write(`已更新 ${STATUS_FILE}\n`);
}
