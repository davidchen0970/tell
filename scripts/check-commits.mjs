import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emit } from './ascii.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);

const SUBJECT = /^(?:feat|fix|docs|test|chore|refactor|perf|build|ci|revert)(?:\([^()]+\))?!?: \S/;
const SUBJECT_MAX = 72;
const BODY_MAX = 78;
const DEFAULT_RANGE = 'HEAD~1..HEAD';
const COMMIT_TRAILER = /^#[ \t]*------------------------ >8 ------------------------/;

const TYPES = 'feat fix docs test chore refactor perf build ci revert';

const WHY_ASCII
  = 'commit messages are English only. To refer to on-screen text, name the identifier '
  + '(server_closing, invalid_name) rather than quoting it; 1 dead rule beats deciding the '
  + 'language again on every message.';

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
    report('empty message', label, 'a commit message cannot be empty');
    return findings;
  }

  const subject = lines[0];
  const body = lines.slice(1);

  const odd = [...new Set([...subject, ...body.join('\n')].filter((char) => char.charCodeAt(0) > 127))];
  if (odd.length > 0) {
    report(
      'non-ASCII content',
      `${odd.slice(0, 8).join(' ')}${odd.length > 8 ? ` ... ${String(odd.length)} distinct` : ''}`,
      WHY_ASCII,
    );
  }

  if (!SUBJECT.test(subject)) {
    report(
      'subject format',
      subject,
      `the subject is \`<type>: <description>\`, where type is one of ${TYPES}`,
    );
  }
  if (subject.length > SUBJECT_MAX) {
    report(
      'subject too long',
      `${String(subject.length)} characters`,
      `the subject is capped at ${String(SUBJECT_MAX)} characters, and the detail belongs in the body`,
    );
  }
  if (/[.。]$/.test(subject.trim())) {
    report('subject ends in punctuation', subject.slice(-1), 'a subject does not end in a period');
  }

  if (body.length > 0 && body[0].trim() !== '') {
    report('missing blank line', body[0], 'leave 1 blank line between the subject and the body');
  }

  body.forEach((line, index) => {
    if (line.length > BODY_MAX) {
      report(
        'body line too long',
        `line ${String(index + 2)}, ${String(line.length)} characters`,
        `body lines are capped at ${String(BODY_MAX)} characters`,
      );
    }
    if (/\s$/.test(line)) {
      report(
        'trailing whitespace',
        `line ${String(index + 2)}`,
        'trailing whitespace leaves invisible dirt in the diff',
      );
    }
  });

  return findings;
}

function commitsFromRange(range) {
  let raw;
  try {
    raw = execFileSync('git', ['log', range, '--format=%x00%h %s%n%B'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const first = String(error.stderr ?? error.message).trim().split('\n')[0].replace(/^fatal: /, '');
    emit(`the commit range cannot be resolved: ${range}\n  ${first}\n`);
    emit('  -> a range needs both ends to exist in this clone. After a rewrite or a force-push '
      + 'the previous tip is usually absent; pass a single commit, typically the branch head, '
      + 'as the range to check every commit reachable from it.\n');
    process.exit(1);
  }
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
  const scope = file === undefined ? `, range ${range}` : '';
  emit(`commit message check passed (${String(commits.length)} message(s)${scope}).\n`);
} else {
  const byRule = new Map();
  for (const finding of findings) {
    byRule.set(finding.rule, [...(byRule.get(finding.rule) ?? []), finding]);
  }
  for (const [rule, items] of byRule) {
    emit(`\n${rule} (${String(items.length)} finding(s))\n`);
    for (const item of items) {
      emit(`  ${item.label}  ${item.detail}\n      -> ${item.why}\n`);
    }
  }
  emit(`\n${String(findings.length)} finding(s) to handle.\n`);
  process.exit(1);
}
