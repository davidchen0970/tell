import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emit } from './ascii.mjs';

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

const GENERATED = /<!--[ ]*npm:status:start[\s\S]*?<!--[ ]*npm:status:end -->/g;

function fingerprint(path) {
  const body = readFileSync(join(ROOT, path), 'utf8').replace(GENERATED, 'npm:status');
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
}

function structure(path) {
  const all = readFileSync(join(ROOT, path), 'utf8').split('\n');
  const lines = [];
  let inFence = false;
  for (const line of all) {
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      lines.push(line);
    }
  }
  const count = (test) => lines.filter(test).length;
  return {
    章節: count((line) => /^#{1,6} /.test(line)),
    表格列: count((line) => /^\s*\|/.test(line)),
    條目: count((line) => /^\s*(?:[*-]|\d+\.) /.test(line)),
    待勾選: count((line) => /^\s*[*-] \[[ x]\]/.test(line)),
  };
}

const SHAPE_LABELS = { 章節: 'sections', 表格列: 'table rows', 條目: 'list items', 待勾選: 'checklist items' };

function sameShape(a, b) {
  return Object.keys(a)
    .filter((key) => a[key] !== b[key])
    .map((key) => `${SHAPE_LABELS[key] ?? key}: ${String(a[key])} vs ${String(b[key])}`);
}

const pairs = loadMap();
const findings = [];

function englishFilesInTree() {
  return execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .concat(execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n'))
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.en.md'));
}

for (const path of new Set(englishFilesInTree())) {
  if (pairs[path] === undefined) {
    findings.push({
      path,
      rule: 'unregistered English file',
      detail: 'the map has no Chinese source for it',
      why: 'an English file with no registered source is invisible to the drift check and will '
        + 'fall behind in silence. Register the source in translations.json, then stamp: npm run docs:stamp',
    });
  }
}
const args = process.argv.slice(2);
const wanted = args.includes('--stamp') ? args.filter((arg) => !arg.startsWith('--')) : [];
const keeping = args.includes('--keep');
const deferred = [];

function touchedInTree(path) {
  return execFileSync('git', ['status', '--porcelain', '--', path], { cwd: ROOT, encoding: 'utf8' })
    .trim()
    .length > 0;
}

function lastCommitTouching(path) {
  return execFileSync('git', ['log', '-1', '--format=%H', '--', path], { cwd: ROOT, encoding: 'utf8' }).trim();
}

function changedInCommit(commit, path) {
  return execFileSync('git', ['show', '--name-only', '--format=', path.length > 0 ? commit : ''], {
    cwd: ROOT,
    encoding: 'utf8',
  }).split('\n').includes(path);
}

function reviewedWithSource(source, english) {
  const englishDirty = touchedInTree(english);
  if (touchedInTree(source)) {
    return englishDirty;
  }
  if (englishDirty) {
    return true;
  }
  const commit = lastCommitTouching(source);
  return commit.length > 0 && changedInCommit(commit, english);
}

for (const path of wanted) {
  const entry = pairs[path];
  if (entry === undefined) {
    findings.push({
      path,
      rule: 'unregistered translation pair',
      detail: path,
      why: 'translations.json has to name the Chinese source first, or nothing watches this pair',
    });
    continue;
  }
  const drifted = fingerprint(entry['來源']) !== entry['指紋'];
  if (drifted && !keeping && !reviewedWithSource(entry['來源'], path)) {
    findings.push({
      path,
      rule: 'fingerprint would advance, English file untouched',
      detail: `${entry['來源']} changed, and ${path} was neither edited in the working tree `
        + 'nor carried into the commit that moved the source',
      why: 'if this round is the translation, edit it and then stamp; if the translation is '
        + 'postponed on purpose, run docs:stamp --keep, so postponing is 1 deliberate command '
        + 'rather than a fingerprint pushed forward in passing',
    });
    continue;
  }
  if (drifted && keeping) {
    deferred.push(path);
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
        rule: 'translation pair points at a missing file',
        detail: file,
        why: 'renaming or merging a document does not update the map by itself',
      });
    }
  }
  if (!existsSync(join(ROOT, source)) || !existsSync(join(ROOT, path))) {
    continue;
  }

  if (fingerprint(source) !== entry['指紋']) {
    findings.push({
      path,
      rule: 'English file behind its Chinese source',
      detail: `${source} changed`,
      why: 'translate, then run npm run docs:stamp; to postpone on purpose run '
        + 'npm run docs:stamp --keep, which records the decision instead of pushing a '
        + 'fingerprint forward in passing',
    });
    continue;
  }

  const diff = sameShape(structure(source), structure(path));
  if (diff.length > 0) {
    findings.push({
      path,
      rule: 'Chinese and English structures disagree',
      detail: diff.join(', '),
      why: 'a skipped section or a dropped table row is the hardest thing to catch by reading '
        + 'and the easiest to catch by counting',
    });
  }
}

if (findings.length === 0) {
  process.stdout.write(
    wanted.length > 0
      ? `fingerprints advanced for ${String(wanted.length)} file(s).`
        + (deferred.length > 0
            ? ` ${String(deferred.length)} of them postponed on purpose: ${deferred.join(', ')}\n`
            : '\n')
      : `documentation sync check passed (${String(Object.keys(pairs).length)} pairs).\n`,
  );
} else {
  const byRule = new Map();
  for (const finding of findings) {
    byRule.set(finding.rule, [...(byRule.get(finding.rule) ?? []), finding]);
  }
  for (const [rule, items] of byRule) {
    emit(`\n${rule} (${String(items.length)} finding(s))\n`);
    for (const item of items) {
      emit(`  ${item.path}  ${item.detail}\n      -> ${item.why}\n`);
    }
  }
  emit(`\n${String(findings.length)} finding(s) to handle.\n`);
  process.exit(1);
}
