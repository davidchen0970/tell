import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const MAP_FILE = 'scripts/translations.json';

function loadMap() {
  const data = JSON.parse(readFileSync(join(ROOT, MAP_FILE), 'utf8'));
  return data['對應'];
}

function saveMap(pairs) {
  const path = join(ROOT, MAP_FILE);
  const data = JSON.parse(readFileSync(path, 'utf8'));
  data['對應'] = pairs;
  writeFileSync(path, `${JSON.stringify(data, null, 1)}\n`, 'utf8');
}

function fingerprint(path) {
  return createHash('sha256').update(readFileSync(join(ROOT, path))).digest('hex').slice(0, 16);
}

function structure(path) {
  const lines = readFileSync(join(ROOT, path), 'utf8').split('\n');
  const count = (test) => lines.filter(test).length;
  return {
    章節: count((line) => /^#{1,6} /.test(line)),
    表格列: count((line) => /^\s*\|/.test(line)),
    條目: count((line) => /^\s*(?:[*-]|\d+\.) /.test(line)),
    待勾選: count((line) => /^\s*[*-] \[[ x]\]/.test(line)),
  };
}

function sameShape(a, b) {
  return Object.keys(a).filter((key) => a[key] !== b[key]).map((key) => `${key} ${String(a[key])} 對 ${String(b[key])}`);
}

const pairs = loadMap();
const findings = [];
const wanted = process.argv.slice(2).includes('--stamp')
  ? process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
  : [];

for (const path of wanted) {
  const entry = pairs[path];
  if (entry === undefined) {
    findings.push({
      path,
      rule: '未登記的翻譯對應',
      detail: path,
      why: '要先在 translations.json 裡寫明它對應哪份中文來源，否則它不會被漂移檢查管到',
    });
    continue;
  }
  entry['指紋'] = fingerprint(entry['來源']);
}
if (wanted.length > 0) {
  saveMap(pairs);
}

for (const [path, entry] of Object.entries(pairs)) {
  const source = entry['來源'];
  for (const file of [source, path]) {
    if (!existsSync(join(ROOT, file))) {
      findings.push({
        path,
        rule: '翻譯對應指向不存在的檔案',
        detail: file,
        why: '文件改名或合併時，對應表不會自己跟上',
      });
    }
  }
  if (!existsSync(join(ROOT, source)) || !existsSync(join(ROOT, path))) {
    continue;
  }

  if (fingerprint(source) !== entry['指紋']) {
    findings.push({
      path,
      rule: '英文版落後於中文來源',
      detail: `${source} 已變更`,
      why: '補譯後跑 npm run docs:stamp；要刻意先擱著也要跑同 1 條指令，讓「擱著」是 1 個留痕的決定而不是遺忘',
    });
    continue;
  }

  const diff = sameShape(structure(source), structure(path));
  if (diff.length > 0) {
    findings.push({
      path,
      rule: '中英結構不對齊',
      detail: diff.join('，'),
      why: '漏譯 1 節或少 1 列用眼睛最難抓，用計數 1 秒抓完',
    });
  }
}

if (findings.length === 0) {
  process.stdout.write(
    wanted.length > 0
      ? `已推進 ${String(wanted.length)} 個檔案的指紋。\n`
      : `文件同步檢查通過（${String(Object.keys(pairs).length)} 組對應）。\n`,
  );
} else {
  const byRule = new Map();
  for (const finding of findings) {
    byRule.set(finding.rule, [...(byRule.get(finding.rule) ?? []), finding]);
  }
  for (const [rule, items] of byRule) {
    process.stdout.write(`\n${rule}（${String(items.length)} 處）\n`);
    for (const item of items) {
      process.stdout.write(`  ${item.path}  ${item.detail}\n      → ${item.why}\n`);
    }
  }
  process.stdout.write(`\n共 ${String(findings.length)} 處需要處理。\n`);
  process.exit(1);
}
