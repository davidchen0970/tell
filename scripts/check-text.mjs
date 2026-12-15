import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);

const BLOCK_START = '<!-- npm:status:start -->';
const BLOCK_END = '<!-- npm:status:end -->';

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

const GLOSSARY_EN = [
  { bad: /(?<![A-Za-z])e-mail(?![A-Za-z])/gi, good: 'email' },
  { bad: /(?<![A-Za-z])(?:websocket|Websocket|web socket|WEB SOCKET)(?![A-Za-z])/g, good: 'WebSocket' },
  { bad: /(?<![A-Za-z])json(?![A-Za-z])/g, good: 'JSON' },
  { bad: /(?<![A-Za-z])(?:realtime|real time|Real Time)(?![A-Za-z])/g, good: 'real-time' },
  { bad: /(?<![A-Za-z])signin(?![A-Za-z])/gi, good: 'sign-in' },
  { bad: /(?<![A-Za-z])(?:backend|back-end)(?![A-Za-z])/gi, good: 'server' },
  { bad: /(?<![A-Za-z])(?:frontend|front-end)(?![A-Za-z])/gi, good: 'client' },
  { bad: /(?<![A-Za-z])(?:roster|user list)(?![A-Za-z])/gi, good: 'presence list' },
  { bad: /(?<![A-Za-z])(?:white ?list)(?![A-Za-z])/gi, good: 'allowlist' },
  { bad: /(?<![A-Za-z])(?:black ?list)(?![A-Za-z])/gi, good: 'blocklist' },
];

const TRANSCRIBED_EN = [
  { rule: /\b\d[\d,]* tests?\b/g, why: '測試數量由 npm run status 產生，抄進英文檔就有了第 2 份會過期的真相' },
  { rule: /\b(?:about|around|roughly) ~?\d+ ?(?:ms|milliseconds)\b/gi, why: '量測到的耗時會隨機器變動；設計常數不在此限' },
];

const CHARSET_FILE = 'scripts/simplified-chars.json';

function charClass(chars) {
  return chars.replace(/[-[\]\\^]/g, '\\$&');
}

function blockedPattern(blocked, except) {
  const parts = [];
  const exempted = new Set(Object.keys(except));
  const plain = [...blocked].filter((char) => !exempted.has(char));
  if (plain.length > 0) {
    parts.push(`[${charClass(plain.join(''))}]`);
  }
  for (const [char, previous] of Object.entries(except)) {
    parts.push(`(?<!${charClass(previous)})${char}`);
  }
  return new RegExp(parts.join('|'), 'gu');
}

function simplifiedSets() {
  const data = JSON.parse(readFileSync(join(ROOT, CHARSET_FILE), 'utf8'));
  const blocked = data['擋'];
  const suspect = data['嫌疑'];
  if (typeof blocked !== 'string' || blocked.length === 0) {
    throw new Error(`${CHARSET_FILE} 缺少「擋」字集`);
  }
  return {
    blocked: blockedPattern(blocked, data['擋加例外'] ?? {}),
    suspect: new RegExp(`[${charClass(suspect)}]`, 'gu'),
  };
}

const { blocked: SIMPLIFIED_BLOCKED, suspect: SIMPLIFIED_SUSPECT } = simplifiedSets();

const TRANSCRIBED = [
  { rule: /[0-9][0-9,]* 項測試/g, why: '測試數量由 npm run status 產生，抄進別的文件就有了第 2 份要同步的真相' },
  { rule: /[0-9][0-9,]* 項全綠/g, why: '測試數量由 npm run status 產生' },
  { rule: /約 [0-9][0-9,]* ?(ms|毫秒)\b/g, why: '量測到的耗時會隨機器變動，要引用就跑 1 次指令；設計常數不在此限' },
];

const COMMIT_HASH = /(?<![0-9a-zA-Z])[0-9a-f]{7,40}(?![0-9a-zA-Z])/gu;

const DUMP_FILE = /^(log|dump|scratch|notes|tmp|out).*\.(txt|jsonl|log)$/iu;

const SCANNED_EXTENSIONS = new Set([
  '.md', '.ts', '.tsx', '.mjs', '.json', '.yml', '.yaml', '.html', '.css', '.example',
]);
const ENGLISH_ORIGINALS = new Set(['docs/CONTRIBUTING.md']);

function isEnglishDoc(path) {
  return path.endsWith('.en.md') || ENGLISH_ORIGINALS.has(path);
}

const NEVER_SCANNED = new Set([
  'package-lock.json',
  'scripts/check-text.mjs',
  'scripts/simplified-chars.json',
]);

function trackedAndUntracked() {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  const untracked = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((line) => line.startsWith('?? '))
    .map((line) => line.slice(3).trim());
  return [...new Set([...tracked.split('\n'), ...untracked])].filter(Boolean);
}

function filesToScan() {
  const listed = trackedAndUntracked();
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
      if (/^(https?:|mailto:|#)/.test(target) || target.startsWith('/') || target.startsWith('data:')) {
        continue;
      }
      const file = target.split('#')[0];
      if (file.length > 0 && !existsSync(join(ROOT, dir, file))) {
        found.push({
          path,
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

const SUSPECT_WHY = '這個字由轉換庫反查判定為簡體，但不在已審理過的清單裡。判斷後把它移進 simplified-chars.json 的「擋」或「白名單」，嫌疑層才會收斂。';

function scanLines(lines, path) {
  const findings = [];
  const suspects = [];
  const isMarkdown = path.endsWith('.md');
  const skip = generatedBlockLines(lines);
  const report = (lineNumber, rule, detail, why, bucket = findings) => {
    bucket.push({ path, line: lineNumber, rule, detail, why });
  };

  lines.forEach((line, index) => {
    const lineNumber = index + 1;

    if (isEnglishDoc(path)) {
      const odd = [...line].filter((char) => char.charCodeAt(0) > 127);
      if (odd.length > 0) {
        report(
          lineNumber,
          '英文檔含非 ASCII 字元',
          [...new Set(odd)].slice(0, 8).join(' '),
          '英文檔是中文檔的產生器輸出也一樣要 ASCII；要引用中文術語就連結到對應的中文章節，'
            + '內容出自產生器就改產生器',
        );
      }
    }

    if (skip.has(index)) {
      return;
    }

    for (const entry of GLOSSARY) {
      for (const match of line.matchAll(entry.bad)) {
        report(lineNumber, '異體詞', match[0], `本專案統一寫「${entry.good}」`);
      }
    }
    for (const match of line.matchAll(SIMPLIFIED_BLOCKED)) {
      report(lineNumber, '簡體字形', match[0], '本專案的文件、測試名稱與提交訊息一律用正體字');
    }
    for (const match of line.matchAll(SIMPLIFIED_SUSPECT)) {
      report(lineNumber, '簡體字形？', match[0], SUSPECT_WHY, suspects);
    }

    if (isEnglishDoc(path)) {
      const prose = line.replace(/`[^`]*`/g, '');
      for (const entry of GLOSSARY_EN) {
        for (const match of prose.matchAll(entry.bad)) {
          report(lineNumber, '英文檔用詞', match[0], `本專案的英文譯名統一寫「${entry.good}」`);
        }
      }
      for (const entry of TRANSCRIBED_EN) {
        for (const match of prose.matchAll(entry.rule)) {
          report(lineNumber, '手抄的會過期數字', match[0], entry.why);
        }
      }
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
  return { findings, suspects };
}

const findings = [];
const suspects = [];
for (const path of filesToScan()) {
  const result = scanLines(readFileSync(join(ROOT, path), 'utf8').split('\n'), path);
  findings.push(...result.findings);
  suspects.push(...result.suspects);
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

function report(items, title, closing) {
  if (items.length === 0) {
    return;
  }
  const byRule = new Map();
  for (const item of items) {
    byRule.set(item.rule, [...(byRule.get(item.rule) ?? []), item]);
  }
  process.stdout.write(`\n${title}\n`);
  for (const [rule, group] of byRule) {
    process.stdout.write(`${rule}（${String(group.length)} 處）\n`);
    for (const item of group) {
      const where = item.line > 0 ? `${item.path}:${String(item.line)}` : item.path;
      process.stdout.write(`  ${where}  ${item.detail}\n      → ${item.why}\n`);
    }
  }
  process.stdout.write(closing);
}

report(suspects, '嫌疑（不擋，但要人工判斷）：', '\n');

if (findings.length === 0) {
  report([], '', '');
  process.stdout.write(
    suspects.length === 0
      ? '文字檢查通過：無異體詞、無簡體字形、無 hash 引用、無手抄數字、無死連結。\n'
      : `阻塞項目通過，另有 ${String(suspects.length)} 處嫌疑待判斷。\n`,
  );
} else {
  report(findings, '阻塞：', `\n共 ${String(findings.length)} 處需要處理。\n`);
  process.exit(1);
}
