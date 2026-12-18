import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RULES } from '../src/rules.js';
import { commitFile, makeDirtyBranch, makeRepo, makeTempDir } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/slop-check.js', import.meta.url));

function run(cwd, args, env = {}, input = undefined) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '', ...env },
    input,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('--version prints the package version', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(run(tmpdir(), ['--version']).stdout.trim(), version);
});

test('--help lists every flag', () => {
  const { stdout, code } = run(tmpdir(), ['--help']);
  assert.equal(code, 0);
  for (const flag of ['--staged', '--all', '--stdin', '--commit-msg', '--json', '--badge', '--max-score', '--ignore', '--list-rules', '--explain', '--no-color', '--help', '--version']) {
    assert.ok(stdout.includes(flag), flag);
  }
});

test('--list-rules lists all 16 rules with weight and status', () => {
  const { stdout } = run(tmpdir(), ['--list-rules']);
  const rows = stdout.trim().split('\n');
  assert.equal(rows.length, 16);
  assert.match(stdout, /empty-catch\s+high\s+on/);
  assert.match(stdout, /lint-escape\s+low\s+on/);
  assert.match(stdout, /focused-test\s+high\s+on/);
  assert.match(stdout, /ai-attribution\s+high\s+off/);
});

test('a dirty branch prints the score and exits 0', (t) => {
  const { stdout, code } = run(makeDirtyBranch(t), []);
  assert.equal(code, 0);
  assert.match(stdout, /Slop score: 25\/100/);
});

test('--max-score fails when the score is above it', (t) => {
  const fail = run(makeDirtyBranch(t), ['--max-score', '0']);
  assert.equal(fail.code, 1);
  assert.match(fail.stdout, /Score 25 is above the limit of 0\./);

  const pass = run(makeDirtyBranch(t), ['--max-score', '25']);
  assert.equal(pass.code, 0);
  assert.doesNotMatch(pass.stdout, /above the limit/);
});

test('--max-score only accepts digits', (t) => {
  const dir = makeDirtyBranch(t);
  for (const value of ['', '0x1e', '1e1', 'high', '101']) {
    const { code, stderr } = run(dir, ['--max-score', value]);
    assert.equal(code, 2, value);
    assert.match(stderr, /--max-score must be a whole number from 0 to 100/);
  }
  assert.equal(run(dir, ['--max-score', '7']).code, 1);
  assert.equal(run(dir, ['--max-score', ' 7 ']).code, 1);
});

test('--json prints parseable JSON', (t) => {
  const dir = makeDirtyBranch(t);
  const parsed = JSON.parse(run(dir, ['--json']).stdout);
  assert.equal(parsed.score, 25);
  assert.equal(parsed.maxScore, null);
  assert.equal(parsed.passed, true);
  assert.equal(parsed.findings[0].rule, 'empty-catch');

  const failing = run(dir, ['--max-score', '10', '--json']);
  assert.equal(failing.code, 1);
  const failJson = JSON.parse(failing.stdout);
  assert.equal(failJson.maxScore, 10);
  assert.equal(failJson.passed, false);

  const passing = run(dir, ['--max-score', '25', '--json']);
  assert.equal(passing.code, 0);
  const passJson = JSON.parse(passing.stdout);
  assert.equal(passJson.maxScore, 25);
  assert.equal(passJson.passed, true);
});

test('--badge prints only the badge', (t) => {
  assert.equal(
    run(makeDirtyBranch(t), ['--badge']).stdout,
    '[![slop score](https://img.shields.io/badge/slop_score-25-yellow)](https://github.com/tisankanj/slop-check)\n',
  );
});

test('NO_COLOR and --no-color turn colour off', (t) => {
  assert.ok(!run(makeDirtyBranch(t), [], { NO_COLOR: '1' }).stdout.includes('\x1b['));
  assert.ok(!run(makeDirtyBranch(t), ['--no-color']).stdout.includes('\x1b['));
});

test('outside a git repo it exits 2 with one line', (t) => {
  const dir = makeTempDir(t, 'slop-check-cli-');
  const { code, stderr } = run(dir, []);
  assert.equal(code, 2);
  assert.equal(stderr, 'slop-check: not inside a git repository\n');
});

test('an unknown flag exits 2', () => {
  const { code, stderr } = run(tmpdir(), ['--nope']);
  assert.equal(code, 2);
  assert.match(stderr, /^slop-check: /);
});

test('--staged and --all together exit 2', (t) => {
  assert.equal(run(makeDirtyBranch(t), ['--staged', '--all']).code, 2);
});

test('--staged or --all with a base argument exit 2', (t) => {
  for (const flag of ['--staged', '--all']) {
    const { code, stderr } = run(makeDirtyBranch(t), [flag, 'develop']);
    assert.equal(code, 2);
    assert.equal(stderr, 'slop-check: a base only works without --staged or --all\n');
  }
});

test('maxScore from config is used and the flag wins', (t) => {
  const dir = makeDirtyBranch(t);
  writeFileSync(join(dir, '.slopcheckrc.json'), '{ "maxScore": 10 }');
  assert.equal(run(dir, []).code, 1);
  assert.equal(run(dir, ['--max-score', '50']).code, 0);
});

test('the CLI honours maxScore from a config with a UTF-8 BOM', (t) => {
  const dir = makeDirtyBranch(t);
  writeFileSync(join(dir, '.slopcheckrc.json'), '\uFEFF{"maxScore": 0}');
  const { code, stderr } = run(dir, []);
  assert.equal(code, 1);
  assert.equal(stderr, '');
});

test('config warnings go to stderr', (t) => {
  const dir = makeDirtyBranch(t);
  writeFileSync(join(dir, '.slopcheckrc.json'), '{ "rules": { "nope": "off" } }');
  const { stderr, code } = run(dir, []);
  assert.equal(code, 0);
  assert.match(stderr, /slop-check: warning: unknown rule "nope"/);
});

test('a broken config stops the run with exit 2', (t) => {
  const dir = makeDirtyBranch(t);
  for (const content of ['{ "maxScore": 0, }', '{ "maxScore": "0" }']) {
    writeFileSync(join(dir, '.slopcheckrc.json'), content);
    const { code, stdout, stderr } = run(dir, []);
    assert.equal(code, 2, content);
    assert.equal(stdout, '');
    assert.match(stderr, /slop-check: error: .*\.slopcheckrc\.json/);
  }
});

test('--ignore skips matching paths in addition to config ignore', (t) => {
  const dir = makeRepo(t);
  const sloppy = 'try {\n  run();\n} catch (e) {}\n';
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  commitFile(dir, 'vendor/a.js', sloppy);
  commitFile(dir, 'api.pb.go', 'if err != nil {}\n');
  commitFile(dir, 'cfg.js', sloppy);
  commitFile(dir, 'keep.js', sloppy);
  writeFileSync(join(dir, '.slopcheckrc.json'), '{ "ignore": ["cfg.js"] }');

  const { code, stdout } = run(dir, ['--all', '--json', '--ignore', 'vendor/**', '--ignore', '**/*.pb.go']);
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout);
  assert.deepEqual(parsed.findings.map((f) => f.file), ['keep.js']);
});

test('an unexpected crash exits 2 and still prints its stack trace', (t) => {
  const dir = makeTempDir(t, 'slop-check-crash-');
  cpSync(fileURLToPath(new URL('../bin', import.meta.url)), join(dir, 'bin'), { recursive: true });
  cpSync(fileURLToPath(new URL('../src', import.meta.url)), join(dir, 'src'), { recursive: true });
  const result = spawnSync(process.execPath, [join(dir, 'bin', 'slop-check.js'), '--version'], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /ENOENT/);
  assert.match(result.stderr, /at readVersion/);
});

// Runs slop-check on a large report and closes the pipe after the first chunk,
// like `slop-check ... | head -1`. Resolves to the exit code and stderr.
async function runWithClosedPipe(t, extraArgs) {
  const dir = makeRepo(t);
  // Enough output that the report is still being written after the reader leaves.
  commitFile(dir, 'big.js', 'try {\n  run();\n} catch (e) {}\n'.repeat(3000));

  const child = spawn(process.execPath, [BIN, '--all', '--json', ...extraArgs], { cwd: dir });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.once('data', () => child.stdout.destroy());
  const code = await new Promise((resolve) => child.on('close', resolve));
  return { code, stderr };
}

test('a closed stdout pipe ends the run quietly with exit 0', async (t) => {
  const { code, stderr } = await runWithClosedPipe(t, []);

  assert.equal(code, 0);
  assert.equal(stderr, '');
});

test('a closed stdout pipe keeps exit 1 when the score is above --max-score', async (t) => {
  const { code, stderr } = await runWithClosedPipe(t, ['--max-score', '0']);

  assert.equal(code, 1);
  assert.equal(stderr, '');
});

// Linux never reports ENOTCONN on its own, so a preload makes the first stdout
// write fail with the given code, as a reader that has gone away would.
function runWithStdoutError(t, code, args) {
  const dir = makeDirtyBranch(t);
  const preload = join(makeTempDir(t, 'slop-check-preload-'), 'fail-stdout.mjs');
  writeFileSync(
    preload,
    [
      'const error = Object.assign(new Error(`write ${process.env.STDOUT_ERROR_CODE}`), {',
      '  code: process.env.STDOUT_ERROR_CODE,',
      '});',
      'process.stdout.write = () => {',
      "  setImmediate(() => process.stdout.emit('error', error));",
      '  return true;',
      '};',
      '',
    ].join('\n'),
  );
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, BIN, '--all', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, STDOUT_ERROR_CODE: code },
  });
  return { code: result.status, stderr: result.stderr };
}

test('a reader that closes stdout with ENOTCONN ends the run quietly', (t) => {
  const noLimit = runWithStdoutError(t, 'ENOTCONN', []);
  assert.equal(noLimit.code, 0);
  assert.equal(noLimit.stderr, '');

  const overLimit = runWithStdoutError(t, 'ENOTCONN', ['--max-score', '0']);
  assert.equal(overLimit.code, 1);
  assert.equal(overLimit.stderr, '');
});

test('a reader that closes stdout with EPIPE keeps exit 1 when the score is above --max-score', (t) => {
  const { code, stderr } = runWithStdoutError(t, 'EPIPE', ['--max-score', '0']);
  assert.equal(code, 1);
  assert.equal(stderr, '');
});

test('other stdout write errors still exit 2 with the error', (t) => {
  const { code, stderr } = runWithStdoutError(t, 'EIO', []);
  assert.equal(code, 2);
  assert.match(stderr, /write EIO/);
});

test('warns on stderr and in text scope when no base branch is found', (t) => {
  const dir = makeTempDir(t, 'slop-check-trunk-');
  const gitOpts = { cwd: dir, encoding: 'utf8' };
  spawnSync('git', ['init', '-b', 'trunk'], gitOpts);
  spawnSync('git', ['config', 'user.email', 'test@example.com'], gitOpts);
  spawnSync('git', ['config', 'user.name', 'Test'], gitOpts);
  commitFile(dir, 'base.js', 'export const ok = 1;\n');
  spawnSync('git', ['checkout', '-b', 'feature'], gitOpts);
  commitFile(dir, 'a.js', 'const a = 1;\n// ... existing code ...\n');

  const noBase = run(dir, []);
  assert.equal(noBase.code, 0);
  assert.match(noBase.stderr, /no base branch found, checking uncommitted changes only/i);
  assert.match(noBase.stderr, /slop-check trunk/);
  assert.match(noBase.stdout, /uncommitted changes \(no base branch found\)/);

  const withBase = run(dir, ['trunk']);
  assert.equal(withBase.code, 0);
  assert.equal(withBase.stderr, '');
  assert.match(withBase.stdout, /changes since trunk/);
  assert.match(withBase.stdout, /placeholder-code/);
});

test('--explain prints severity, default status, why, and examples for a rule', () => {
  const emptyCatch = run(tmpdir(), ['--explain', 'empty-catch']);
  assert.equal(emptyCatch.code, 0);
  assert.equal(emptyCatch.stderr, '');
  assert.match(emptyCatch.stdout, /^## empty-catch\n/);
  assert.match(emptyCatch.stdout, /High\./);
  assert.match(emptyCatch.stdout, /On by default\./);
  assert.match(emptyCatch.stdout, /Why:/);
  assert.match(emptyCatch.stdout, /\/\/ Bad/);
  assert.match(emptyCatch.stdout, /\/\/ Good/);

  const emDash = run(tmpdir(), ['--explain', 'em-dash']);
  assert.equal(emDash.code, 0);
  assert.match(emDash.stdout, /Off by default\./);
  assert.match(emDash.stdout, /Why it is off:/);
});

test('--explain documents every rule with severity, default status, why, and Bad/Good examples', () => {
  for (const rule of RULES) {
    const result = run(tmpdir(), ['--explain', rule.id]);
    assert.equal(result.code, 0, rule.id);
    assert.equal(result.stderr, '', rule.id);
    assert.ok(result.stdout.startsWith(`## ${rule.id}\n`), rule.id);
    assert.deepEqual(result.stdout.match(/^## .+$/gm), [`## ${rule.id}`]);
    const severity = rule.weight >= 5 ? 'High' : (rule.weight >= 3 ? 'Medium' : 'Low');
    assert.match(result.stdout, new RegExp(`\\b${severity}\\.`), rule.id);
    const expectedDefault = rule.defaultOn ? 'On by default\\.' : 'Off by default\\.';
    assert.match(result.stdout, new RegExp(expectedDefault), rule.id);
    assert.match(result.stdout, /\bWhy(?: it is off)?:/, rule.id);
    assert.match(result.stdout, /\bBad[:\s]/, rule.id);
    assert.match(result.stdout, /\bGood[:\s]/, rule.id);
    // A JavaScript escape in a Markdown example prints as six plain characters.
    assert.doesNotMatch(result.stdout, /\\u[0-9a-f]{4}/i, rule.id);
  }
});

test('--explain with an unknown or missing rule exits 2 and lists valid ids', () => {
  const unknown = run(tmpdir(), ['--explain', 'nope']);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /^slop-check: unknown rule "nope"/);
  assert.match(unknown.stderr, /empty-catch/);
  assert.match(unknown.stderr, /ai-attribution/);

  const missing = run(tmpdir(), ['--explain']);
  assert.equal(missing.code, 2);
  assert.equal(missing.stdout, '');
});

test('package.json includes docs/rules.md in files', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes('docs/rules.md'));
});

test('--stdin checks a piped diff and matches branch mode findings and score (#193)', (t) => {
  const dir = makeDirtyBranch(t);
  const diff = spawnSync('git', ['diff', 'main'], { cwd: dir, encoding: 'utf8' }).stdout;

  const branchJson = JSON.parse(run(dir, ['main', '--json']).stdout);
  const stdinRun = run(dir, ['--stdin', '--json'], {}, diff);
  assert.equal(stdinRun.code, 0);
  const stdinJson = JSON.parse(stdinRun.stdout);
  assert.equal(stdinJson.mode, 'stdin');
  assert.equal(stdinJson.base, null);
  assert.equal(stdinJson.score, branchJson.score);
  assert.equal(stdinJson.files, branchJson.files);
  assert.equal(stdinJson.addedLines, branchJson.addedLines);
  assert.deepEqual(stdinJson.findings, branchJson.findings);

  const textRun = run(dir, ['--stdin'], {}, diff);
  assert.equal(textRun.code, 0);
  assert.match(textRun.stdout, /diff from stdin/);
  assert.match(textRun.stdout, /empty-catch/);
});

test('--stdin works outside a git repo, reads local config and handles empty input (#193)', (t) => {
  const dir = makeTempDir(t, 'slop-check-stdin-');
  const diff = [
    'diff --git a/app.js b/app.js',
    '--- /dev/null',
    '+++ b/app.js',
    '@@ -0,0 +1,2 @@',
    '+try { run(); } catch (e) {}',
    '+debugger;',
    '',
  ].join('\n');

  const empty = run(dir, ['--stdin'], {}, '');
  assert.equal(empty.code, 0);
  assert.match(empty.stdout, /diff from stdin/);
  assert.match(empty.stdout, /Nothing to check\.\n$/);
  assert.doesNotMatch(empty.stdout, /Use --all/);

  writeFileSync(join(dir, '.slopcheckrc.json'), '{ "maxScore": 10 }');
  const over = run(dir, ['--stdin'], {}, diff);
  assert.equal(over.code, 1);
  assert.match(over.stdout, /empty-catch/);
  assert.match(over.stdout, /debug-leftover/);

  const ignored = run(dir, ['--stdin', '--ignore', 'app.js'], {}, diff);
  assert.equal(ignored.code, 0);
  assert.match(ignored.stdout, /Nothing to check\./);
});

test('--stdin with a base, --staged or --all exits 2 (#193)', (t) => {
  const dir = makeTempDir(t, 'slop-check-stdin-err-');
  for (const args of [['--stdin', 'main'], ['--stdin', '--staged'], ['--stdin', '--all']]) {
    const { code, stderr } = run(dir, args, {}, '');
    assert.equal(code, 2, args.join(' '));
    assert.match(stderr, /^slop-check: --stdin cannot be used with /);
  }
});

test('--commit-msg flags buzzwords, skips # lines and respects --max-score', (t) => {
  const dir = makeRepo(t);
  const msgFile = join(dir, '.git', 'COMMIT_EDITMSG');
  writeFileSync(
    msgFile,
    [
      'feat: supercharge retries',
      '',
      '# Please enter the commit message for your changes.',
      '# Co-Authored-By: Claude <noreply@anthropic.com>',
      '# ------------------------ >8 ------------------------',
      'diff --git a/a.js b/a.js',
      '+// cutting-edge tapestry',
      '',
    ].join('\n'),
  );

  const report = run(dir, ['--commit-msg', msgFile]);
  assert.equal(report.code, 0);
  assert.equal(report.stderr, '');
  assert.match(report.stdout, /commit message/);
  assert.match(report.stdout, /buzzword/);
  assert.match(report.stdout, /Slop score: 5\/100/);

  const fail = run(dir, ['--commit-msg', msgFile, '--max-score', '0']);
  assert.equal(fail.code, 1);
  assert.match(fail.stdout, /Score 5 is above the limit of 0\./);

  const pass = run(dir, ['--commit-msg', msgFile, '--max-score', '5']);
  assert.equal(pass.code, 0);
  assert.doesNotMatch(pass.stdout, /above the limit/);
});

test('--commit-msg reports ai-attribution only when enabled in config', (t) => {
  const dir = makeRepo(t);
  const msgFile = join(dir, 'COMMIT_EDITMSG');
  writeFileSync(
    msgFile,
    'feat: add cache\r\n\r\nCo-Authored-By: Claude <noreply@anthropic.com>\r\n# Co-Authored-By: Copilot <copilot@github.com>\r\n',
  );

  const off = run(dir, ['--commit-msg', msgFile, '--max-score', '0', '--json']);
  assert.equal(off.code, 0);
  assert.deepEqual(JSON.parse(off.stdout).findings, []);

  writeFileSync(join(dir, '.slopcheckrc.json'), '{ "rules": { "ai-attribution": "on" }, "maxScore": 0 }');
  const on = run(dir, ['--commit-msg', msgFile, '--json']);
  assert.equal(on.code, 1);
  const parsed = JSON.parse(on.stdout);
  assert.equal(parsed.mode, 'commit-msg');
  assert.equal(parsed.base, null);
  assert.equal(parsed.files, 0);
  assert.equal(parsed.addedLines, 2);
  assert.equal(parsed.score, 25);
  assert.equal(parsed.passed, false);
  assert.deepEqual(parsed.findings.map((f) => [f.rule, f.commit]), [['ai-attribution', 'message']]);

  const override = run(dir, ['--commit-msg', msgFile, '--max-score', '25']);
  assert.equal(override.code, 0);
});

test('--commit-msg ignores buzzwords in # comment lines and accepts clean messages', (t) => {
  const dir = makeRepo(t);
  const msgFile = join(dir, 'COMMIT_EDITMSG');
  writeFileSync(
    msgFile,
    '\uFEFFfeat: cache user lookups\n\n# supercharge cutting-edge tapestry\n',
  );

  const result = run(dir, ['--commit-msg', msgFile, '--max-score', '0']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /Slop score: 0\/100/);
  assert.match(result.stdout, /No slop found\./);
});

test('--commit-msg supports pre-commit argument order and --commit-msg=<file>', (t) => {
  const dir = makeRepo(t);
  const msgFile = join(dir, 'COMMIT_EDITMSG');
  writeFileSync(msgFile, 'feat: supercharge retries\n');

  // pre-commit runs: <entry> <args...> <filename>
  const preCommitOrder = run(dir, ['--commit-msg', '--max-score', '0', msgFile]);
  assert.equal(preCommitOrder.code, 1);
  assert.match(preCommitOrder.stdout, /buzzword/);

  const equalsForm = run(dir, [`--commit-msg=${msgFile}`, '--max-score', '0']);
  assert.equal(equalsForm.code, 1);
  assert.match(equalsForm.stdout, /buzzword/);
});

test('--commit-msg validates usage and unreadable files with exit 2', (t) => {
  const dir = makeRepo(t);
  const msgFile = join(dir, 'COMMIT_EDITMSG');
  writeFileSync(msgFile, 'feat: clean message\n');

  const missingArg = run(dir, ['--commit-msg']);
  assert.equal(missingArg.code, 2);
  assert.match(missingArg.stderr, /^slop-check: /);

  const emptyEquals = run(dir, ['--commit-msg=']);
  assert.equal(emptyEquals.code, 2);
  assert.match(emptyEquals.stderr, /^slop-check: /);

  const extraArg = run(dir, ['--commit-msg', msgFile, 'main']);
  assert.equal(extraArg.code, 2);
  assert.match(extraArg.stderr, /^slop-check: /);

  const missingFile = run(dir, ['--commit-msg', join(dir, 'nope.txt')]);
  assert.equal(missingFile.code, 2);
  assert.match(missingFile.stderr, /^slop-check: could not read commit message file/);

  for (const other of ['--staged', '--all']) {
    const conflict = run(dir, ['--commit-msg', other, msgFile]);
    assert.equal(conflict.code, 2);
    assert.match(conflict.stderr, /^slop-check: /);
  }

  for (const repeated of [
    ['--commit-msg', '--commit-msg', msgFile],
    [`--commit-msg=${msgFile}`, `--commit-msg=${msgFile}`],
    ['--commit-msg', `--commit-msg=${msgFile}`],
    [`--commit-msg=${msgFile}`, '--commit-msg'],
    ['--commit-msg', msgFile, `--commit-msg=${msgFile}`],
  ]) {
    const dup = run(dir, repeated);
    assert.equal(dup.code, 2, repeated.join(' '));
    assert.match(dup.stderr, /^slop-check: use --commit-msg only once\n$/);
  }
});

test('--commit-msg respects git core.commentChar and falls back to #', (t) => {
  const dir = makeRepo(t);
  const emptyConfig = join(dir, 'empty.gitconfig');
  writeFileSync(emptyConfig, '');
  const isolatedEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig };
  const msgFile = join(dir, '.git', 'COMMIT_EDITMSG');

  // With core.commentChar set to ';', ';' comments and scissors are skipped while '#' stays part of the message.
  spawnSync('git', ['config', 'core.commentChar', ';'], { cwd: dir, encoding: 'utf8' });
  writeFileSync(
    msgFile,
    [
      'feat: clean title',
      '',
      '; supercharge comment line',
      '; ------------------------ >8 ------------------------',
      'diff --git a/a.js b/a.js',
      '+// cutting-edge tapestry',
    ].join('\n'),
  );
  const clean = run(dir, ['--commit-msg', msgFile, '--max-score', '0'], isolatedEnv);
  assert.equal(clean.code, 0);
  assert.match(clean.stdout, /Slop score: 0\/100/);

  writeFileSync(msgFile, 'feat: clean title\n\n# supercharge heading\n; ignored comment\n');
  const hashKept = run(dir, ['--commit-msg', msgFile, '--max-score', '0'], isolatedEnv);
  assert.equal(hashKept.code, 1);
  assert.match(hashKept.stdout, /buzzword/);

  // 'auto' detects a non-# Git comment prefix (scissors or template block) and falls back to '#'.
  spawnSync('git', ['config', 'core.commentChar', 'auto'], { cwd: dir, encoding: 'utf8' });
  writeFileSync(
    msgFile,
    [
      'feat: clean title',
      '',
      '# supercharge heading',
      '',
      '; Please enter the commit message for your changes.',
      '; cutting-edge comment',
      '; ------------------------ >8 ------------------------',
      '+// unleash the beast',
    ].join('\n'),
  );
  const autoSemicolon = run(dir, ['--commit-msg', msgFile, '--max-score', '0', '--json'], isolatedEnv);
  assert.equal(autoSemicolon.code, 1);
  const autoParsed = JSON.parse(autoSemicolon.stdout);
  assert.equal(autoParsed.addedLines, 2);
  assert.deepEqual(autoParsed.findings.map((f) => f.rule), ['buzzword']);

  writeFileSync(msgFile, 'auto: clean title\n\n# supercharge comment\n');
  const autoFallback = run(dir, ['--commit-msg', msgFile, '--max-score', '0', '--json'], isolatedEnv);
  assert.equal(autoFallback.code, 0);
  assert.equal(JSON.parse(autoFallback.stdout).addedLines, 1);

  // core.commentString overrides an earlier core.commentChar (and vice versa).
  spawnSync('git', ['config', 'core.commentChar', '#'], { cwd: dir, encoding: 'utf8' });
  spawnSync('git', ['config', 'core.commentString', '//'], { cwd: dir, encoding: 'utf8' });
  writeFileSync(
    msgFile,
    [
      'feat: clean title',
      '',
      '// supercharge comment',
      '// ------------------------ >8 ------------------------',
      'diff --git a/a.js b/a.js',
      '+// cutting-edge tapestry',
    ].join('\n'),
  );
  const commentStringWins = run(dir, ['--commit-msg', msgFile, '--max-score', '0', '--json'], isolatedEnv);
  assert.equal(commentStringWins.code, 0);
  assert.equal(JSON.parse(commentStringWins.stdout).addedLines, 1);

  writeFileSync(msgFile, 'feat: clean title\n\n# supercharge heading\n// ignored comment\n');
  const hashKeptUnderCommentString = run(dir, ['--commit-msg', msgFile, '--max-score', '0'], isolatedEnv);
  assert.equal(hashKeptUnderCommentString.code, 1);
  assert.match(hashKeptUnderCommentString.stdout, /buzzword/);

  const nonRepo = makeTempDir(t, 'slop-check-msg-nogit-');
  const outsideMsg = join(nonRepo, 'COMMIT_EDITMSG');
  writeFileSync(outsideMsg, 'feat: clean title\n\n# supercharge comment\n');
  const outside = run(nonRepo, ['--commit-msg', outsideMsg, '--max-score', '0', '--json'], isolatedEnv);
  assert.equal(outside.code, 0);
  assert.equal(JSON.parse(outside.stdout).addedLines, 1);
});

test('.pre-commit-hooks.yaml defines a commit-msg hook whose entry works with args', (t) => {
  const hooksYaml = readFileSync(new URL('../.pre-commit-hooks.yaml', import.meta.url), 'utf8');
  assert.match(hooksYaml, /id:\s*slop-check-commit-msg/);
  assert.match(hooksYaml, /entry:\s*slop-check --commit-msg/);
  assert.match(hooksYaml, /stages:\s*\[commit-msg\]/);

  const dir = makeRepo(t);
  const msgFile = join(dir, 'COMMIT_EDITMSG');
  writeFileSync(msgFile, 'feat: elevate your workflow\n');
  const result = run(dir, ['--commit-msg', '--max-score', '0', msgFile]);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /buzzword/);
});

test('--path keeps only the files under that folder', (t) => {
  const repo = makeRepo(t);
  const dir = join(repo, 'packages/api');
  mkdirSync(join(repo, 'packages/web'), { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.js'), 'try {\n  run();\n} catch (e) {}\n');
  writeFileSync(join(repo, 'packages/web/b.js'), 'try {\n  run();\n} catch (e) {}\n');
  spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['commit', '-q', '-m', 'feat: two packages'], { cwd: repo });

  const all = JSON.parse(run(repo, ['--all', '--json']).stdout);
  assert.deepEqual([...new Set(all.findings.map((finding) => finding.file))].sort(), ['packages/api/a.js', 'packages/web/b.js']);

  const scoped = JSON.parse(run(repo, ['--all', '--json', '--path', 'packages/api']).stdout);
  assert.deepEqual([...new Set(scoped.findings.map((finding) => finding.file))], ['packages/api/a.js']);

  // Paths are read from the folder the command runs in, and reported repo-relative.
  const fromPackage = JSON.parse(run(dir, ['--all', '--json', '--path', '.']).stdout);
  assert.deepEqual([...new Set(fromPackage.findings.map((finding) => finding.file))], ['packages/api/a.js']);

  const pattern = JSON.parse(run(repo, ['--all', '--json', '--path', 'packages/*/b.js']).stdout);
  assert.deepEqual([...new Set(pattern.findings.map((finding) => finding.file))], ['packages/web/b.js']);

  assert.equal(spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' }).stdout.includes('--path <path>'), true);
});

test('--path . at the repository root keeps every file', (t) => {
  const repo = makeRepo(t);
  mkdirSync(join(repo, 'packages/api'), { recursive: true });
  writeFileSync(join(repo, 'packages/api/a.js'), 'try {\n  run();\n} catch (e) {}\n');
  writeFileSync(join(repo, 'top.js'), 'try {\n  run();\n} catch (e) {}\n');
  spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['commit', '-q', '-m', 'feat: two files'], { cwd: repo });

  const all = JSON.parse(run(repo, ['--all', '--json']).stdout);
  const root = JSON.parse(run(repo, ['--all', '--json', '--path', '.']).stdout);
  assert.deepEqual(
    [...new Set(root.findings.map((finding) => finding.file))].sort(),
    [...new Set(all.findings.map((finding) => finding.file))].sort(),
  );
});

test('--path .. at the repository root keeps every file', (t) => {
  const repo = makeRepo(t);
  writeFileSync(join(repo, 'top.js'), 'debugger;\n');
  spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['commit', '-q', '-m', 'feat: add debugger'], { cwd: repo });

  const ancestor = JSON.parse(run(repo, ['--all', '--json', '--path', '..']).stdout);
  assert.equal(ancestor.files, 2);
  assert.deepEqual([...new Set(ancestor.findings.map((finding) => finding.file))], ['top.js']);
});

test('--path with a wildcard ancestor matches the checkout folder', (t) => {
  const repo = makeRepo(t);
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src/a.js'), 'debugger;\n');
  spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['commit', '-q', '-m', 'feat: add debugger'], { cwd: repo });

  const wildcard = JSON.parse(run(repo, ['--all', '--json', '--path', '../*/src']).stdout);
  assert.equal(wildcard.files, 1);
  assert.deepEqual([...new Set(wildcard.findings.map((finding) => finding.file))], ['src/a.js']);
});

test('--path / keeps every file in the repository', (t) => {
  const repo = makeRepo(t);
  writeFileSync(join(repo, 'top.js'), 'debugger;\n');
  spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['commit', '-q', '-m', 'feat: add debugger'], { cwd: repo });

  const rootScope = JSON.parse(run(repo, ['--all', '--json', '--path', '/']).stdout);
  assert.equal(rootScope.files, 2);
  assert.deepEqual([...new Set(rootScope.findings.map((finding) => finding.file))], ['top.js']);
});

test('--path leaves out a commit that touches another folder', (t) => {
  // A commit-message finding used to score even when the commit touched no selected
  // file, so an unrelated package failed this one's gate (codex P2 on #176).
  const repo = makeRepo(t);
  mkdirSync(join(repo, 'packages/api'), { recursive: true });
  mkdirSync(join(repo, 'packages/web'), { recursive: true });
  writeFileSync(join(repo, 'packages/api/a.js'), 'const a = 1;\n');
  spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['commit', '-q', '-m', 'chore: the two packages'], { cwd: repo });
  spawnSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: repo });
  writeFileSync(join(repo, 'packages/web/b.js'), 'const b = 1;\n');
  spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['commit', '-q', '-m', 'feat: supercharge web'], { cwd: repo });

  const unscoped = JSON.parse(run(repo, ['--json']).stdout);
  assert.ok(unscoped.score > 0, 'the commit message must score without --path');

  const scoped = JSON.parse(run(repo, ['--json', '--path', 'packages/api']).stdout);
  assert.equal(scoped.files, 0);
  assert.equal(scoped.score, 0, 'a commit outside the selected path must not score');
});

test('--path with a wildcard folder keeps the files below it', (t) => {
  const repo = makeRepo(t);
  mkdirSync(join(repo, 'packages/api/src'), { recursive: true });
  mkdirSync(join(repo, 'packages/web'), { recursive: true });
  writeFileSync(join(repo, 'packages/api/src/a.js'), 'try {\n  run();\n} catch (e) {}\n');
  writeFileSync(join(repo, 'packages/web/b.js'), 'try {\n  run();\n} catch (e) {}\n');
  spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['commit', '-q', '-m', 'feat: two packages'], { cwd: repo });

  const scoped = JSON.parse(run(repo, ['--all', '--json', '--path', 'packages/*/src']).stdout);
  assert.deepEqual([...new Set(scoped.findings.map((finding) => finding.file))], ['packages/api/src/a.js']);
});