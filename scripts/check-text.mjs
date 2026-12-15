import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { emit } from './ascii.mjs';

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
  {
    rule: /\b\d[\d,]* tests?\b/g,
    why: 'npm run status produces the test counts; transcribing them into a 2nd file creates a 2nd truth that goes stale',
  },
  {
    rule: /\b(?:about|around|roughly) ~?\d+ ?(?:ms|milliseconds)\b/gi,
    why: 'a measured duration moves with the machine; design constants are not covered by this',
  },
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
    throw new Error(`${CHARSET_FILE} has no blocked-glyph set`);
  }
  return {
    blocked: blockedPattern(blocked, data['擋加例外'] ?? {}),
    suspect: new RegExp(`[${charClass(suspect)}]`, 'gu'),
  };
}

const { blocked: SIMPLIFIED_BLOCKED, suspect: SIMPLIFIED_SUSPECT } = simplifiedSets();

const TRANSCRIBED = [
  {
    rule: /[0-9][0-9,]* 項測試/g,
    why: 'npm run status produces the test counts; transcribing them into another file creates a 2nd truth to keep in step',
  },
  { rule: /[0-9][0-9,]* 項全綠/g, why: 'npm run status produces the test counts' },
  {
    rule: /約 [0-9][0-9,]* ?(?:ms\b|毫秒)/g,
    why: 'a measured duration moves with the machine; run the command to quote one, design constants are exempt',
  },
];

const COMMIT_HASH = /(?<![0-9a-zA-Z])(?<!Max-Age=)[0-9a-f]{7,40}(?![0-9a-zA-Z])/gu;

const DUMP_FILE = /^(log|dump|scratch|notes|tmp|out).*\.(txt|jsonl|log)$/iu;

const SCANNED_EXTENSIONS = new Set([
  '.md', '.ts', '.tsx', '.mjs', '.json', '.yml', '.yaml', '.html', '.css', '.example',
]);
const ENGLISH_ORIGINALS = new Set(['docs/CONTRIBUTING.md', '.github/workflows/ci.yml']);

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
  const listed = trackedAndUntracked().filter((path) => existsSync(join(ROOT, path)));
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
          rule: 'broken link',
          detail: target,
          why: 'splitting or renaming a document leaves links that point at files which no longer exist',
        });
      }
    }
  });
  return found;
}

const SUSPECT_WHY
  = 'the conversion data reverse-maps this glyph to Simplified, but no human has adjudicated '
  + 'it yet. Move it into the blocked set or the allowlist of simplified-chars.json; that is '
  + 'the only way the suspect layer converges.';

const TEST_TITLE = /^\s*(?:it|test|describe)\(/;
const TEST_VOICE = /(?:assert\.fail|new Error|\bt?\.skip)\s*\(/;

function chineseTestVoice(lines) {
  const found = [];
  lines.forEach((line, index) => {
    const isTitle = TEST_TITLE.test(line);
    if (!isTitle && !TEST_VOICE.test(line)) {
      return;
    }
    if (/^[\x00-\x7F]*$/.test(line)) {
      return;
    }
    const odd = [...new Set([...line].filter((char) => char.charCodeAt(0) > 127))];
    found.push({
      line: index + 1,
      rule: isTitle ? 'Chinese test title' : 'Chinese test narration',
      detail: odd.slice(0, 8).join(' '),
      why: 'a test title and a test failure message are read in the CI log, so they are English '
        + 'like the log around them; the Chinese inside a test - member names, message texts, '
        + 'log patterns - is data and stays',
    });
  });
  return found;
}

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
          'non-ASCII in an English file',
          [...new Set(odd)].slice(0, 8).join(' '),
          'an English file stays ASCII, including the blocks a generator writes; quote a '
          + 'Chinese term by linking to the section that defines it, and when the text comes '
          + 'from a generator, fix the generator',
        );
      }
    }

    if (skip.has(index)) {
      return;
    }

    for (const entry of GLOSSARY) {
      for (const match of line.matchAll(entry.bad)) {
        report(lineNumber, 'non-preferred term', match[0], `this project writes ${entry.good}`);
      }
    }
    for (const match of line.matchAll(SIMPLIFIED_BLOCKED)) {
      report(lineNumber, 'simplified glyph', match[0], 'Chinese text in this project is Traditional only');
    }
    for (const match of line.matchAll(SIMPLIFIED_SUSPECT)) {
      report(lineNumber, 'possible simplified glyph?', match[0], SUSPECT_WHY, suspects);
    }

    const isFence = /^\s*(?:`{3,}|~{3,})/.test(line);

    if (isEnglishDoc(path) && !isFence) {
      const prose = line.replace(/`[^`]*`/g, '').replace(/[\w./-]+\.[A-Za-z]{1,5}\b/g, '');
      for (const entry of GLOSSARY_EN) {
        for (const match of prose.matchAll(entry.bad)) {
          report(lineNumber, 'English term', match[0], `this project writes ${entry.good}`);
        }
      }
      for (const entry of TRANSCRIBED_EN) {
        for (const match of prose.matchAll(entry.rule)) {
          report(lineNumber, 'transcribed number that goes stale', match[0], entry.why);
        }
      }
    }
    if (!isMarkdown) {
      return;
    }

    if (!isFence && /^#{1,6} .*#{1,6} /.test(line)) {
      report(
        lineNumber,
        'malformed heading',
        line.trim().slice(0, 56),
        'a heading line carrying a 2nd heading marker renders as 1 heading with markdown noise '
        + 'inside it, and a guard that counts heading lines cannot see 2 markers on 1 line',
      );
    }

    COMMIT_HASH.lastIndex = 0;
    for (const match of line.matchAll(COMMIT_HASH)) {
      report(
        lineNumber,
        'commit hash reference',
        match[0],
        'a hash names a position in history, not content, so any rewrite of the branch breaks '
        + 'the reference; traceability is carried by the commit message itself',
      );
    }

    for (const entry of TRANSCRIBED) {
      for (const match of line.matchAll(entry.rule)) {
        report(lineNumber, 'transcribed number that goes stale', match[0], entry.why);
      }
    }
  });

  if (isMarkdown) {
    findings.push(...brokenLinks(lines, path, skip));
  }
  if (path.startsWith('tests/') && /\.(test|spec)\.ts$/.test(path)) {
    findings.push(...chineseTestVoice(lines).map((item) => ({ path, ...item })));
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
    rule: 'command dump in the repo root',
    detail: path,
    why: 'it is 1 git add away from being committed; keep it outside the repository, and '
      + 'if it is worth sharing, write it into a document',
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
  emit(`\n${title}\n`);
  for (const [rule, group] of byRule) {
    emit(`${rule} (${String(group.length)} finding(s))\n`);
    for (const item of group) {
      const where = item.line > 0 ? `${item.path}:${String(item.line)}` : item.path;
      emit(`  ${where}  ${item.detail}\n      -> ${item.why}\n`);
    }
  }
  emit(closing);
}

report(suspects, 'Suspects (not blocking, but they need a human call):', '\n');

if (findings.length === 0) {
  report([], '', '');
  process.stdout.write(
    suspects.length === 0
      ? 'text check passed: no non-preferred terms, no simplified glyphs, no hash references, '
        + 'no transcribed numbers, no broken links, no Chinese in test titles or test messages.\n'
      : `blocking checks passed, ${String(suspects.length)} suspect(s) still need a decision.\n`,
  );
} else {
  report(findings, 'Blocking:', `\n${String(findings.length)} finding(s) to handle.\n`);
  process.exit(1);
}
