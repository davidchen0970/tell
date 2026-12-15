import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emit } from './ascii.mjs';
import { createRequire } from 'node:module';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const BLOCK_START = '<!-- npm:status:start -->';
const BLOCK_END = '<!-- npm:status:end -->';

const STATUS_FILES = [
  { path: 'docs/STATUS.md', lang: 'zh' },
  { path: 'docs/STATUS.en.md', lang: 'en' },
];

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
    throw new Error(`cannot parse a test summary from the runner output: ${pattern}`);
  }
  return summary;
}

function browserLane() {
  const result = spawnSync(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', '--list', '--reporter=json'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  let report;
  try {
    report = JSON.parse(result.stdout ?? '');
  } catch {
    process.stdout.write(`${result.stdout ?? ''}${result.stderr ?? ''}`);
    throw new Error('cannot enumerate the browser lane; the command above is the one the state script ran');
  }
  const specs = [];
  const collect = (node) => {
    for (const spec of node.specs ?? []) {
      specs.push(spec);
    }
    for (const child of node.suites ?? []) {
      collect(child);
    }
  };
  for (const suite of report.suites ?? []) {
    collect(suite);
  }
  return {
    specs: specs.length,
    engines: (report.config?.projects ?? []).length,
    files: (report.suites ?? []).length,
  };
}

function measure() {
  const require = createRequire(import.meta.url);
  const pkg = require(join(ROOT, 'package.json'));
  const unit = runSuite('tests/*.test.ts');
  const e2e = runSuite('tests/e2e/*.test.ts', ['--test-timeout=60000']);
  return {
    pkg,
    unit,
    e2e,
    browser: browserLane(),
    product: countLines(PRODUCT_DIRS, PRODUCT_EXTENSIONS),
    test: countLines(TEST_DIRS, TEST_EXTENSIONS),
    tags: git(['tag']).split('\n').filter(Boolean).length,
    remotes: git(['remote']).split('\n').filter(Boolean).length,
  };
}

function rows(data, lang) {
  const zh = lang === 'zh';
  const suite = (s) => (zh
    ? `${String(s.tests)} 項，${String(s.suites)} 個分類，失敗 ${String(s.fail)}`
    : `${String(s.tests)} cases, ${String(s.suites)} suites, ${String(s.fail)} failed`);
  const unit = (n, zhUnit, one, many) =>
    (zh ? `${String(n)} ${zhUnit}` : `${String(n)} ${n === 1 ? one : many}`);
  return [
    [zh ? '項目' : 'Item', zh ? '值' : 'Value'],
    [zh ? '單元測試' : 'Unit tests', suite(data.unit)],
    [zh ? '端到端測試' : 'End-to-end tests', suite(data.e2e)],
    [
      zh ? '瀏覽器測試' : 'Browser tests',
      zh
        ? `${String(data.browser.specs)} 個案例，${String(data.browser.engines)} 個引擎，${String(data.browser.files)} 支檔案`
        : `${String(data.browser.specs)} cases, ${String(data.browser.engines)} engines, ${String(data.browser.files)} files`,
    ],
    [zh ? '產品碼' : 'Product code', `${String(data.product)}${zh ? ' 行' : ' lines'}`],
    [zh ? '測試碼' : 'Test code', `${String(data.test)}${zh ? ' 行' : ' lines'}`],
    [zh ? '生產相依' : 'Production dependencies', unit(Object.keys(data.pkg.dependencies ?? {}).length, '個套件', 'package', 'packages')],
    [zh ? '開發相依' : 'Development dependencies', unit(Object.keys(data.pkg.devDependencies ?? {}).length, '個套件', 'package', 'packages')],
    [zh ? '最低 Node 版本' : 'Minimum Node version', (data.pkg.engines?.node ?? '').replace('>=', '')],
    [zh ? '版本號' : 'Version', data.pkg.version ?? (zh ? '未設定' : 'not set')],
    [zh ? 'tag 數' : 'Tags', unit(data.tags, '個', 'tag', 'tags')],
    [zh ? '遠端倉庫' : 'Git remotes', unit(data.remotes, '個', 'remote', 'remotes')],
  ];
}

function render(data, lang) {
  const table = rows(data, lang);
  const body = table.map((cells, index) => `| ${cells.join(' | ')} |${index === 0 ? `\n| :--- | :--- |` : ''}`).join('\n');
  return body;
}

function splice(content, table, path) {
  const start = content.indexOf(BLOCK_START);
  const end = content.indexOf(BLOCK_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`${path} has no generated block marker ${BLOCK_START}`);
  }
  const head = content.slice(0, start + BLOCK_START.length);
  const tail = content.slice(end);
  return `${head}\n\n${table}\n\n${tail}`;
}

const data = measure();
const check = process.argv.includes('--check');
let stale = 0;

for (const target of STATUS_FILES) {
  const path = join(ROOT, target.path);
  if (!existsSync(path)) {
    emit(`${target.path} does not exist; create it with a ${BLOCK_START} marker\n`);
    process.exit(1);
  }
  const current = readFileSync(path, 'utf8');
  const next = splice(current, render(data, target.lang), target.path);
  if (check) {
    if (next !== current) {
      stale += 1;
      const before = current.split('\n');
      const after = next.split('\n');
      emit(`${target.path} disagrees with what the repository measures:\n`);
      for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
        if (before[index] !== after[index]) {
          emit(`  recorded: ${before[index] ?? '(absent)'}\n  measured: ${after[index] ?? '(absent)'}\n`);
        }
      }
    }
  } else {
    writeFileSync(path, next, 'utf8');
  }
}

if (check) {
  emit(stale === 0
    ? 'status numbers are current (both languages).\n'
    : `${String(stale)} status file(s) are stale. Run: npm run status\n`);
  if (stale > 0) {
    process.exit(1);
  }
} else {
  emit(`updated ${STATUS_FILES.map((target) => target.path).join(' and ')}\n`);
}
