import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);

const SUBJECT = /^(?:feat|fix|docs|test|chore|refactor|perf|build|ci|revert)(?:\([^()]+\))?!?: \S/;
const SUBJECT_MAX = 72;
const BODY_MAX = 78;
const DEFAULT_RANGE = 'HEAD~1..HEAD';
const COMMIT_TRAILER = /^#[ \t]*------------------------ >8 ------------------------/;

const WHY_ASCII =
  '提交訊息一律用英文。要引用畫面文案時寫識別符（例如 server_closing、invalid_name），不要貼原文；只有這 1 條死規則能讓語言檢查不必每次靠人判斷場合。';

function stripComments(raw) {
  const lines = [];
  for (const line of raw.split('\n')) {
    if (COMMIT_TRAILER.test(line)) {
      break;
    }
    if (line.startsWith('#')) {
      continue;
    }
    lines.push(line.replace(/[ \t]+$/, ''));
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
    lines.pop();
  }
  return lines;
}

function inspect(lines, label) {
  const findings = [];
  const report = (rule, detail, why) => findings.push({ label, rule, detail, why });

  if (lines.length === 0) {
    report('空訊息', label, '提交訊息不能是空的');
    return findings;
  }

  const subject = lines[0];
  const body = lines.slice(1);

  const odd = [...new Set([...subject, ...body.join('\n')].filter((char) => char.charCodeAt(0) > 127))];
  if (odd.length > 0) {
    report('非英文內容', `${odd.slice(0, 8).join(' ')}${odd.length > 8 ? ` …共 ${String(odd.length)} 字` : ''}`, WHY_ASCII);
  }

  if (!SUBJECT.test(subject)) {
    report(
      '標題格式',
      subject,
      '標題要寫 `<型別>: <敘述>`，型別限 feat fix docs test chore refactor perf build ci revert',
    );
  }
  if (subject.length > SUBJECT_MAX) {
    report('標題過長', `${String(subject.length)} 字元`, `標題上限 ${String(SUBJECT_MAX)} 字元，細節放正文`);
  }
  if (/[.。]$/.test(subject.trim())) {
    report('標題結尾標點', subject.slice(-1), '標題結尾不加句號');
  }

  if (body.length > 0 && body[0].trim() !== '') {
    report('標題與正文缺少空行', body[0], '標題之後要空 1 行');
  }

  body.forEach((line, index) => {
    if (line.length > BODY_MAX) {
      report('正文行過長', `第 ${String(index + 2)} 行 ${String(line.length)} 字元`, `正文每行上限 ${String(BODY_MAX)} 字元`);
    }
    if (/\s$/.test(line)) {
      report('行尾空白', `第 ${String(index + 2)} 行`, '行尾空白會在 diff 裡留下看不見的髒字元');
    }
  });

  return findings;
}

function commitsFromRange(range) {
  const raw = execFileSync('git', ['log', range, '--format=%x00%h %s%n%B'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return raw
    .split('\0')
    .filter((chunk) => chunk.trim().length > 0)
    .map((chunk) => {
      const [first, ...rest] = chunk.split('\n');
      return { label: first.trim(), lines: stripComments(rest.join('\n')) };
    });
}

function commitsFromFile(path) {
  return [{ label: path, lines: stripComments(readFileSync(path, 'utf8')) }];
}

const args = process.argv.slice(2);
function flag(name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

const file = flag('--file');
const range = flag('--range') ?? process.env.TELL_COMMIT_RANGE ?? DEFAULT_RANGE;
const commits = file === undefined ? commitsFromRange(range) : commitsFromFile(file);

const findings = commits.flatMap((commit) => inspect(commit.lines, commit.label));

if (findings.length === 0) {
  process.stdout.write(
    `提交訊息檢查通過（${String(commits.length)} 筆${file === undefined ? `，範圍 ${range}` : ''}）。\n`,
  );
} else {
  const byRule = new Map();
  for (const finding of findings) {
    byRule.set(finding.rule, [...(byRule.get(finding.rule) ?? []), finding]);
  }
  for (const [rule, items] of byRule) {
    process.stdout.write(`\n${rule}（${String(items.length)} 處）\n`);
    for (const item of items) {
      process.stdout.write(`  ${item.label}  ${item.detail}\n      → ${item.why}\n`);
    }
  }
  process.stdout.write(`\n共 ${String(findings.length)} 處需要處理。\n`);
  process.exit(1);
}
