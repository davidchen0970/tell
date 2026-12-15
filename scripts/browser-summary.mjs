import { appendFileSync, readFileSync } from 'node:fs';

const REPORT_PATH = '.playwright-artifacts/report.json';

function readReport() {
  try {
    return JSON.parse(readFileSync(REPORT_PATH, 'utf8'));
  } catch (error) {
    throw new Error(
      `no readable Playwright report at ${REPORT_PATH}: ${String(error)}. The browser lane produced no `
      + 'report, which means it never reached a case; the cause is in the step above this one.',
    );
  }
}

function collect(node, path, out) {
  const here = typeof node.title === 'string' && node.title.length > 0 ? [...path, node.title] : path;
  for (const spec of node.specs ?? []) {
    out.push({ title: [...here, spec.title].join(' > '), tests: spec.tests ?? [] });
  }
  for (const child of node.suites ?? []) {
    collect(child, here, out);
  }
}

function statusOf(test) {
  const results = test.results ?? [];
  const last = results[results.length - 1];
  return last?.status ?? 'unknown';
}

function countBy(runs, wanted) {
  return runs.filter((run) => run.status === wanted).length;
}

function markdown(report, runs, retried, failed) {
  const engines = [...new Set(runs.map((run) => run.engine))].sort();
  const lines = ['### Browser lane', ''];
  lines.push('| engine | cases | passed | failed | skipped |');
  lines.push('| :--- | ---: | ---: | ---: | ---: |');
  for (const engine of engines) {
    const mine = runs.filter((run) => run.engine === engine);
    lines.push(
      `| ${engine} | ${String(mine.length)} | ${String(countBy(mine, 'passed'))} `
      + `| ${String(countBy(mine, 'failed'))} | ${String(countBy(mine, 'skipped'))} |`,
    );
  }

  const stats = report.stats ?? {};
  lines.push('');
  lines.push(
    `Runner totals: expected ${String(stats.expected ?? '?')}, unexpected ${String(stats.unexpected ?? '?')}, `
    + `flaky ${String(stats.flaky ?? '?')}, skipped ${String(stats.skipped ?? '?')}.`,
  );

  lines.push('', '#### Cases that only went green after a retry');
  lines.push('');
  if (retried.length === 0) {
    lines.push('None. Every case passed on its first attempt, so nothing here is masking timing fragility.');
  } else {
    for (const run of retried) {
      lines.push(`- ${run.engine}: ${run.title} (${String(run.attempts)} attempts)`);
    }
    lines.push('');
    lines.push('A case on this list is a case whose timing is not yet understood; treat it as a defect in the case.');
  }

  lines.push(
    '',
    'Known noise: a case that restarts the server makes the development proxy print a websocket EPIPE to '
      + 'stderr. That is the proxy noticing the restart, not a failure, and it appears in the log of every '
      + 'lane that runs the restart case.',
  );

  lines.push('', '#### Failed cases', '');
  lines.push(failed.length === 0 ? 'None.' : failed.map((run) => `- ${run.engine}: ${run.title}`).join('\n'));
  lines.push('');

  return lines;
}

let report;
try {
  report = readReport();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`::error::${message}\n`);
  process.exit(1);
}

const specs = [];
for (const suite of report.suites ?? []) {
  collect(suite, [], specs);
}

const runs = [];
for (const spec of specs) {
  for (const test of spec.tests) {
    const attempts = (test.results ?? []).length;
    runs.push({
      engine: test.projectName ?? 'unknown',
      title: spec.title,
      status: statusOf(test),
      attempts,
    });
  }
}

const retried = runs.filter((run) => run.attempts > 1 && run.status === 'passed');

// A retry that rescued a case is the finding, not the green mark. Written as an annotation as well as
// a summary row because an annotation is visible on the checks page without opening anything.
for (const run of retried) {
  process.stdout.write(
    `::warning title=Passed only after a retry\:\:${run.engine} ${run.title} needed `
    + `${String(run.attempts)} attempts. Treat it as a defect in the case, not as noise.\n`,
  );
}
const failed = runs.filter((run) => run.status === 'failed');
const lines = markdown(report, runs, retried, failed);

process.stdout.write(`${lines.join('\n')}\n`);

const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (summaryPath !== undefined && summaryPath.length > 0) {
  appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}
