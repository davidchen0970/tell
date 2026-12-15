import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);

const BLOCK_START = '<!-- 生成區塊開始';
const BLOCK_END = '<!-- 生成區塊結束 -->';

const GLOSSARY = [
  { bad: /服務器/g, good: '伺服器' },
  { bad: /服務端/g, good: '伺服端' },
  { bad: /協定/g, good: '協議' },
  { bad: /界面/g, good: '介面' },
  { bad: /用戶/g, good: '使用者' },
  { bad: /代碼/g, good: '程式碼' },
  { bad: /源碼/g, good: '原始碼' },
  { bad: /端口/g, good: '連接埠' },
  { bad: /內存/g, good: '記憶體' },
  { bad: /身份/g, good: '身分' },
  { bad: /連接(?!埠)/g, good: '連線' },
  { bad: /程序/g, good: '進程' },
];

const SIMPLIFIED =
  /[测试验连讯协这会对说让优级缓队关结转态场帧务们发设备录项错误网线总划检账个与并复启历标达体条没么几丢为风门车页鸟鱼东书见话请读课离穷阵际随后于头数应内据产术挂递断显图员运远专业伪归当径独异彻围]/g;

const TRANSCRIBED = [
  { rule: /[0-9][0-9,]* 項測試/g, why: '測試數量由 npm run status 產生，抄進別的文件就有了第 2 份要同步的真相' },
  { rule: /[0-9][0-9,]* 項全綠/g, why: '測試數量由 npm run status 產生' },
  { rule: /約 [0-9][0-9,]* ?(ms|毫秒)\b/g, why: '量測到的耗時會隨機器變動，要引用就跑 1 次指令；設計常數不在此限' },
];

const COMMIT_HASH = /(?<![0-9a-zA-Z])[0-9a-f]{7,40}(?![0-9a-zA-Z])/g;

const DUMP_FILE = /^(log|dump|scratch|notes|tmp|out).*\.(txt|jsonl|log)$/i;

const SCANNED_EXTENSIONS = new Set([
  '.md', '.ts', '.tsx', '.mjs', '.json', '.yml', '.yaml', '.html', '.css', '.example',
]);
const NEVER_SCANNED = new Set(['package-lock.json', 'scripts/check-text.mjs']);

function filesToScan() {
  const listed = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  return listed.filter((path) => {
    if (NEVER_SCANNED.has(path)) {
      return false;
    }
    const name = path.slice(path.lastIndexOf('/') + 1);
    return name === '.gitignore' || name === '.env.example'
      || SCANNED_EXTENSIONS.has(`.${name.split('.').pop()}`);
  });
}

function untrackedRootDumps() {
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return status
    .split('\n')
    .filter((line) => line.startsWith('?? '))
    .map((line) => line.slice(3).trim())
    .filter((path) => !path.includes('/') && DUMP_FILE.test(path));
}

function generatedBlockLines(lines) {
  const inside = new Set();
  let active = false;
  lines.forEach((line, index) => {
    if (line.includes(BLOCK_START)) {
      active = true;
    }
    if (active) {
      inside.add(index);
    }
    if (line.includes(BLOCK_END)) {
      active = false;
    }
  });
  return inside;
}

function brokenLinks(lines, path, skip) {
  const found = [];
  const dir = dirname(path);
  lines.forEach((line, index) => {
    if (skip.has(index)) {
      return;
    }
    for (const match of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const target = match[1];
      if (/^(https?:|mailto:|#)/.test(target) || target.startsWith('/')) {
        continue;
      }
      const file = target.split('#')[0];
      if (file.length === 0 || /^data:/.test(file)) {
        continue;
      }
      if (!existsSync(join(ROOT, dir, file))) {
        found.push({
          line: index + 1,
          rule: '死連結',
          detail: target,
          why: '文件拆分或改名之後，留下的就是這種指向不存在檔案的連結',
        });
      }
    }
  });
  return found;
}

function scanLines(lines, path) {
  const findings = [];
  const isMarkdown = path.endsWith('.md');
  const skip = generatedBlockLines(lines);
  const report = (lineNumber, rule, detail, why) => {
    findings.push({ path, line: lineNumber, rule, detail, why });
  };

  lines.forEach((line, index) => {
    if (skip.has(index)) {
      return;
    }
    const lineNumber = index + 1;

    for (const entry of GLOSSARY) {
      for (const match of line.matchAll(entry.bad)) {
        report(lineNumber, '異體詞', match[0], `本專案統一寫「${entry.good}」`);
      }
    }

    for (const match of line.matchAll(SIMPLIFIED)) {
      report(lineNumber, '簡體字形', match[0], '本專案文件與訊息一律用正體字');
    }

    if (!isMarkdown) {
      return;
    }

    COMMIT_HASH.lastIndex = 0;
    for (const match of line.matchAll(COMMIT_HASH)) {
      report(
        lineNumber,
        '引用 commit hash',
        match[0],
        'hash 標記的是歷史的位置而不是內容，任何一次分支改寫都會讓引用斷鏈；可追溯性由提交訊息承擔',
      );
    }

    for (const entry of TRANSCRIBED) {
      for (const match of line.matchAll(entry.rule)) {
        report(lineNumber, '手抄的會過期數字', match[0], entry.why);
      }
    }
  });

  if (isMarkdown) {
    findings.push(...brokenLinks(lines, path, skip));
  }
  return findings;
}

const findings = [];
for (const path of filesToScan()) {
  findings.push(...scanLines(readFileSync(join(ROOT, path), 'utf8').split('\n'), path));
}
for (const path of untrackedRootDumps()) {
  findings.push({
    path,
    line: 0,
    rule: '根目錄的指令轉儲',
    detail: path,
    why: '它離一次 git add . 只有 1 步之遙；要留就移到倉庫外，值得分享就寫進文件',
  });
}

if (findings.length === 0) {
  process.stdout.write('文字檢查通過：無異體詞、無簡體字形、無 hash 引用、無手抄數字、無死連結。\n');
} else {
  const byRule = new Map();
  for (const finding of findings) {
    const key = finding.rule;
    byRule.set(key, [...(byRule.get(key) ?? []), finding]);
  }
  for (const [rule, items] of byRule) {
    process.stdout.write(`\n${rule}（${String(items.length)} 處）\n`);
    for (const item of items) {
      const where = item.line > 0 ? `${item.path}:${String(item.line)}` : item.path;
      process.stdout.write(`  ${where}  ${item.detail}\n      → ${item.why}\n`);
    }
  }
  process.stdout.write(`\n共 ${String(findings.length)} 處需要處理。\n`);
  process.exit(1);
}
