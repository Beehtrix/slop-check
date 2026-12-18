import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, appendFileSync, mkdirSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { makePathFilter, runCheck } from '../src/run.js';
import { SlopCheckError } from '../src/git.js';
import { makeTempDir } from './helpers.js';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

test('a wildcard --path does not backtrack on a long path', (t) => {
  // One `.*` per `*` took seconds on a long nonmatching path, and the filter runs
  // before every other one (codex P2 on #176).
  const dir = makeTempDir(t, 'slop-check-path-');
  const filter = makePathFilter(dir, dir, ['**/**/**/**/x.js']);
  const long = `${'a/'.repeat(25)}y.js`;
  const start = performance.now();
  assert.equal(filter(long), false);
  assert.ok(performance.now() - start < 200, `took ${performance.now() - start} ms`);
});

function makeRepo(t) {
  const dir = makeTempDir(t, 'slop-check-run-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'clean.js'), 'const a = 1;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'chore: start');
  return dir;
}

function commitFile(dir, path, content, message = 'feat: change') {
  writeFileSync(join(dir, path), content);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', message);
}

function ruleIds(result) {
  return result.findings.map((finding) => finding.rule);
}

test('branch mode finds only lines added on the branch', (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'old.js', 'debugger;\n');
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'new.js', 'const b = 2;\ndebugger;\n');
  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(result.findings.map((f) => [f.rule, f.file, f.line]), [['debug-leftover', 'new.js', 2]]);
  assert.equal(result.base, 'main');
  assert.equal(result.files, 1);
  assert.equal(result.addedLines, 2);
});

test('branch mode falls back when origin/HEAD points to a deleted branch', (t) => {
  const dir = makeRepo(t);
  git(dir, 'update-ref', 'refs/remotes/origin/master', 'HEAD');
  git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master');
  commitFile(dir, 'old.js', 'debugger;\n');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(dir, 'update-ref', '-d', 'refs/remotes/origin/master');
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'new.js', 'debugger;\n');

  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.equal(result.base, 'origin/main');
  assert.deepEqual(result.findings.map((f) => f.file), ['new.js']);
});

test('branch mode still prefers a valid remote default branch', (t) => {
  const dir = makeRepo(t);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  commitFile(dir, 'old.js', 'debugger;\n');
  git(dir, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'new.js', 'debugger;\n');

  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.equal(result.base, 'origin/trunk');
  assert.deepEqual(result.findings.map((f) => f.file), ['new.js']);
});

test('branch mode includes uncommitted changes to tracked files', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  appendFileSync(join(dir, 'clean.js'), 'debugger;\n');
  assert.deepEqual(ruleIds(runCheck({ cwd: dir, mode: 'branch' })), ['debug-leftover']);
});

test('on main with no changes there is nothing to check', (t) => {
  const dir = makeRepo(t);
  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.equal(result.base, null);
  assert.equal(result.addedLines, 0);
  assert.equal(result.score, 0);
});

test('on main, uncommitted changes are checked against HEAD', (t) => {
  const dir = makeRepo(t);
  appendFileSync(join(dir, 'clean.js'), 'debugger;\n');
  assert.deepEqual(ruleIds(runCheck({ cwd: dir, mode: 'branch' })), ['debug-leftover']);
});

test('staged mode ignores unstaged edits', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, 'staged.js'), 'debugger;\n');
  git(dir, 'add', 'staged.js');
  appendFileSync(join(dir, 'clean.js'), '// Let me check this\n');
  assert.deepEqual(ruleIds(runCheck({ cwd: dir, mode: 'staged' })), ['debug-leftover']);
});

test('focused tests are flagged in branch, staged and all modes', (t) => {
  const dir = makeRepo(t);
  const path = 'cart.test.js';
  commitFile(dir, path, 'const example = `\ncart\n`;\n/* Example:\ncart\n*/\n');
  git(dir, 'checkout', '-q', '-b', 'feature');

  const callees = ['describe.only', 'it.only', 'test.only', 'context.only', 'suite.only',
    'test.describe.only', 'fit', 'fdescribe'];
  const focused = callees.map((callee) => `${callee}('cart', checkCart);`);
  const lines = ['const example = `', focused[0], '`;', '/* Example:', focused[1], '*/', ...focused];
  writeFileSync(join(dir, path), lines.join('\n') + '\n');
  git(dir, 'add', path);

  for (const mode of ['branch', 'staged', 'all']) {
    const result = runCheck({ cwd: dir, mode, ref: mode === 'branch' ? 'main' : undefined });
    assert.deepEqual(result.findings.map(({ rule, file, line, weight }) => [rule, file, line, weight]),
      callees.map((_, index) => ['focused-test', path, index + 7, 5]), mode);
  }
});

test('diff modes read multiline openers on unchanged lines', (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'prompt.js', 'const prompt = `\nWelcome\n`;\n// Let me check\n');
  writeFileSync(join(dir, 'prompt.js'), 'const prompt = `\n// Let me know the total\n`;\n// Let me check\n');
  git(dir, 'add', 'prompt.js');

  const branch = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(branch.findings, []);
  assert.equal(branch.addedLines, 1);

  writeFileSync(join(dir, 'prompt.js'), 'const prompt = 1;\n// Let me know the total\n');
  const staged = runCheck({ cwd: dir, mode: 'staged' });
  assert.deepEqual(staged.findings, []);
  assert.equal(staged.addedLines, 1);
});

test('diff modes read heredoc openers on unchanged lines', (t) => {
  const dir = makeRepo(t);
  const paths = ['notes.rb', 'run.sh', 'run.bash', 'run.zsh', 'Rakefile'];
  for (const path of paths) {
    const open = path.endsWith('.rb') || path === 'Rakefile' ? 'text = <<~EOF' : 'cat <<EOF';
    commitFile(dir, path, `${open}\nWelcome\nEOF\n# Let me check\n`);
  }
  for (const path of paths) {
    const open = path.endsWith('.rb') || path === 'Rakefile' ? 'text = <<~EOF' : 'cat <<EOF';
    writeFileSync(join(dir, path), `${open}\n# Let me check the total\nEOF\n# Let me check\n`);
    git(dir, 'add', path);
  }

  for (const mode of ['branch', 'staged', 'all']) {
    const result = runCheck({ cwd: dir, mode });
    if (mode === 'all') {
      assert.equal(result.findings.length, 5);
      assert.ok(result.findings.every((finding) => finding.line === 4 && finding.rule === 'narration-comment'));
    } else {
      assert.deepEqual(result.findings, []);
      assert.equal(result.addedLines, 5);
    }
  }
});

// A root user can read any file, so the test cannot make one unreadable there.
const canDenyRead = process.platform !== 'win32' && process.getuid?.() !== 0;

test('all mode fails on a tracked file it cannot read instead of leaving it out', { skip: !canDenyRead }, (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'secret.js', 'debugger;\n');
  chmodSync(join(dir, 'secret.js'), 0o000);
  try {
    assert.throws(() => runCheck({ cwd: dir, mode: 'all' }), { code: 'EACCES' });
  } finally {
    chmodSync(join(dir, 'secret.js'), 0o644);
  }
});

test('all mode scans every tracked file', (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'old.js', 'debugger;\n');
  const result = runCheck({ cwd: dir, mode: 'all' });
  assert.deepEqual(ruleIds(result), ['debug-leftover']);
  assert.equal(result.files, 2);
  assert.equal(result.base, null);
});

test('commit messages are checked in branch mode', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'b.js', 'const b = 2;\n', 'feat: supercharge b');
  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].rule, 'buzzword');
  assert.equal(result.findings[0].commit.length, 7);
});

test('ignored and unknown files do not count', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'node_modules', 'x.js'), 'debugger;\n');
  writeFileSync(join(dir, 'notes.xyz'), 'debugger;\n');
  git(dir, 'add', '-f', '.');
  git(dir, 'commit', '-q', '-m', 'chore: add files');
  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.equal(result.files, 0);
  assert.equal(result.addedLines, 0);
  assert.deepEqual(result.findings, []);
});

test('config passed in is used', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'b.js', 'debugger;\n');
  const config = { rules: { 'debug-leftover': 'off' }, ignore: [], maxScore: null, warnings: [] };
  assert.deepEqual(runCheck({ cwd: dir, mode: 'branch', config }).findings, []);
});

test('a renamed file with a space in its new name reports the new path', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  git(dir, 'mv', 'clean.js', 'new name.js');
  appendFileSync(join(dir, 'new name.js'), 'debugger;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'refactor: rename');
  assert.deepEqual(runCheck({ cwd: dir, mode: 'branch' }).findings.map((f) => f.file), ['new name.js']);
});

test('a base commit missing from the clone names fetch-depth', (t) => {
  const dir = makeRepo(t);
  assert.throws(
    () => runCheck({ cwd: dir, mode: 'branch', baseSha: 'deadbeef'.repeat(5) }),
    (error) => error instanceof SlopCheckError && /fetch-depth: 0/.test(error.message),
  );
});

test('outside a git repository it throws a readable error', (t) => {
  const dir = makeTempDir(t, 'slop-check-nogit-');
  assert.throws(
    () => runCheck({ cwd: dir, mode: 'branch' }),
    (error) => error instanceof SlopCheckError && error.message === 'not inside a git repository',
  );
});

test('a repository with no commits throws a readable error', (t) => {
  const dir = makeTempDir(t, 'slop-check-empty-');
  git(dir, 'init', '-q', '-b', 'main');
  assert.throws(
    () => runCheck({ cwd: dir, mode: 'branch' }),
    (error) => error instanceof SlopCheckError && /no commits yet/.test(error.message),
  );
});

test('all mode skips tracked directories such as submodules or symlinks', (t) => {
  const dir = makeRepo(t);
  mkdirSync(join(dir, 'real'));
  writeFileSync(join(dir, 'real', 'x.txt'), 'x\n');
  symlinkSync('real', join(dir, 'linked.js'));
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'chore: link');
  assert.doesNotThrow(() => runCheck({ cwd: dir, mode: 'all' }));
});

test('renamed files are not treated as new even when diff.renames is off', (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'old.js', 'debugger;\n');
  git(dir, 'config', 'diff.renames', 'false');
  git(dir, 'checkout', '-q', '-b', 'feature');
  git(dir, 'mv', 'old.js', 'new.js');
  git(dir, 'commit', '-q', '-m', 'refactor: rename');
  assert.deepEqual(runCheck({ cwd: dir, mode: 'branch' }).findings, []);
});

test('a shallow clone gets a hint about fetching full history', (t) => {
  const origin = makeRepo(t);
  commitFile(origin, 'b.js', 'const b = 2;\n');
  git(origin, 'checkout', '-q', '-b', 'feature');
  commitFile(origin, 'c.js', 'const c = 3;\n');
  commitFile(origin, 'd.js', 'const d = 4;\n');
  git(origin, 'checkout', '-q', 'main');
  commitFile(origin, 'e.js', 'const e = 5;\n');
  const clone = makeTempDir(t, 'slop-check-shallow-');
  git(clone, 'clone', '-q', '--depth', '1', '--no-single-branch', `file://${origin}`, 'repo');
  const repo = join(clone, 'repo');
  git(repo, 'checkout', '-q', 'feature');
  assert.throws(
    () => runCheck({ cwd: repo, mode: 'branch' }),
    (error) => error instanceof SlopCheckError && /shallow/.test(error.message) && /fetch-depth: 0/.test(error.message),
  );
});

test('staged mode works in a repo with no commits yet', (t) => {
  const dir = makeTempDir(t, 'slop-check-first-');
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.js'), 'debugger;\n');
  git(dir, 'add', 'a.js');
  assert.deepEqual(ruleIds(runCheck({ cwd: dir, mode: 'staged' })), ['debug-leftover']);
});

test('branch mode flags empty Go if err != nil block and ignores handled errors', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(
    dir,
    'main.go',
    'package main\n\nfunc run() error {\n\tif err != nil {\n\t}\n\tif err != nil {\n\t\treturn err\n\t}\n\treturn nil\n}\n',
  );
  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(result.findings.map((f) => [f.rule, f.file, f.line]), [['empty-catch', 'main.go', 4]]);
});

test('a Go file with the generated-code header is skipped', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'real.js', 'try {\n  run();\n} catch (e) {}\n');
  commitFile(dir, 'mock_store.go', '// Code generated by MockGen. DO NOT EDIT.\n\npackage store\n\nconst apiKey = "YOUR_API_KEY"\n');

  const branch = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(branch.findings.map((f) => [f.rule, f.file]), [['empty-catch', 'real.js']]);
  assert.equal(branch.files, 1);
  assert.equal(branch.score, 25);

  const all = runCheck({ cwd: dir, mode: 'all' });
  assert.deepEqual(all.findings.map((f) => [f.rule, f.file]), [['empty-catch', 'real.js']]);
  assert.equal(all.files, 2);
});

test('a modified Go file is skipped even when its header is not in the diff', (t) => {
  const dir = makeRepo(t);
  const header = '// Code generated by "stringer -type=Pill"; DO NOT EDIT.\n\npackage main\n';
  commitFile(dir, 'pill_string.go', header);
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'pill_string.go', `${header}\nconst apiKey = "YOUR_API_KEY"\n`);

  const branch = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(branch.findings, []);
  assert.equal(branch.files, 0);
});

test('all and branch modes skip tracked symlinks to source files', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  writeFileSync(join(dir, 'real.js'), 'const a = 1;\ndebugger;\n');
  symlinkSync('real.js', join(dir, 'link.js'));
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'feat: add file and symlink');

  const all = runCheck({ cwd: dir, mode: 'all' });
  assert.deepEqual(all.findings.map((f) => [f.rule, f.file, f.line]), [['debug-leftover', 'real.js', 2]]);
  assert.equal(all.files, 2);
  assert.equal(all.addedLines, 3);

  const branch = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(branch.findings.map((f) => [f.rule, f.file, f.line]), [['debug-leftover', 'real.js', 2]]);
  assert.equal(branch.files, 1);
  assert.equal(branch.addedLines, 2);
});

test('slop-check-ignore skips only named rules when followed by known rule ids', (t) => {
  const dir = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(
    dir,
    'ignore.js',
    [
      'try { load(); } catch (err) {} // slop-check-ignore restating-comment',
      'try { save(); } catch (err) {} // slop-check-ignore empty-catch',
      'debugger; // slop-check-ignore',
      'debugger; // slop-check-ignore: test fixture',
      'try { run(); } catch (err) { debugger; } // slop-check-ignore empty-catch, debug-leftover',
    ].join('\n') + '\n',
  );

  const branch = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(
    branch.findings.map((f) => [f.rule, f.file, f.line]),
    [['empty-catch', 'ignore.js', 1]],
  );
});

const EM_DASH = String.fromCharCode(0x2014);

test('slop-check-ignore supports comma- and space-separated rule ids in commit messages', (t) => {
  const dir = makeRepo(t);
  const config = { rules: { 'em-dash': 'on' }, ignore: [], maxScore: null, warnings: [] };
  git(dir, 'checkout', '-q', '-b', 'feature');

  commitFile(dir, 'a.js', 'const a = 1;\n', `feat: supercharge ${EM_DASH} cache <!-- slop-check-ignore buzzword, em-dash -->`);
  assert.deepEqual(runCheck({ cwd: dir, mode: 'branch', config }).findings, []);

  commitFile(dir, 'b.js', 'const b = 2;\n', `feat: supercharge ${EM_DASH} cache <!-- slop-check-ignore buzzword em-dash -->`);
  assert.deepEqual(runCheck({ cwd: dir, mode: 'branch', config }).findings, []);

  commitFile(dir, 'c.js', 'const c = 3;\n', `feat: supercharge ${EM_DASH} cache <!-- slop-check-ignore em-dash -->`);
  assert.deepEqual(
    runCheck({ cwd: dir, mode: 'branch', config }).findings.map((f) => f.rule),
    ['buzzword'],
  );
});

test('overrides turn rules off only for matching paths in branch, staged and all modes', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, '.slopcheckrc.json'), JSON.stringify({
    rules: { 'em-dash': 'on' },
    overrides: [
      { files: ['docs/**'], rules: { 'em-dash': 'off' } },
      { files: ['tools/dev-server/**'], rules: { 'debug-leftover': 'off' } },
    ],
  }));
  git(dir, 'add', '.slopcheckrc.json');
  git(dir, 'commit', '-q', '-m', 'chore: add config');

  git(dir, 'checkout', '-q', '-b', 'feature');
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  mkdirSync(join(dir, 'tools', 'dev-server'), { recursive: true });

  writeFileSync(join(dir, 'src', 'app.js'), `// hello \u2014 world\ndebugger;\n`);
  writeFileSync(join(dir, 'docs', 'guide.md'), `Supercharge your workflow \u2014 read on.\n`);
  writeFileSync(join(dir, 'tools', 'dev-server', 'index.js'), `// dev \u2014 server\ndebugger;\n`);
  git(dir, 'add', '.');

  const expected = [
    ['buzzword', 'docs/guide.md'],
    ['em-dash', 'src/app.js'],
    ['debug-leftover', 'src/app.js'],
    ['em-dash', 'tools/dev-server/index.js'],
  ];

  const staged = runCheck({ cwd: dir, mode: 'staged' });
  assert.deepEqual(staged.findings.map((f) => [f.rule, f.file]), expected);

  git(dir, 'commit', '-q', '-m', 'feat: add files');
  const branch = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(branch.findings.map((f) => [f.rule, f.file]), expected);

  const all = runCheck({ cwd: dir, mode: 'all' });
  assert.deepEqual(all.findings.map((f) => [f.rule, f.file]), expected);
});

test('later overrides win over earlier ones during runCheck', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, '.slopcheckrc.json'), JSON.stringify({
    rules: { 'em-dash': 'on' },
    overrides: [
      { files: ['docs/**'], rules: { 'em-dash': 'off' } },
      { files: ['docs/strict/**'], rules: { 'em-dash': 'on' } },
    ],
  }));
  git(dir, 'add', '.slopcheckrc.json');
  git(dir, 'commit', '-q', '-m', 'chore: add config');

  git(dir, 'checkout', '-q', '-b', 'feature');
  mkdirSync(join(dir, 'docs', 'strict'), { recursive: true });
  commitFile(dir, 'docs/casual.md', `Plain note \u2014 fine here.\n`);
  commitFile(dir, 'docs/strict/policy.md', `Strict note \u2014 flagged here.\n`);

  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(result.findings.map((f) => [f.rule, f.file]), [['em-dash', 'docs/strict/policy.md']]);
});

test('overrides never apply to commit messages', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, '.slopcheckrc.json'), JSON.stringify({
    rules: { 'em-dash': 'on', buzzword: 'on' },
    overrides: [
      { files: ['**'], rules: { 'em-dash': 'off', buzzword: 'off', 'ai-attribution': 'on' } },
    ],
  }));
  git(dir, 'add', '.slopcheckrc.json');
  git(dir, 'commit', '-q', '-m', 'chore: add config');

  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(
    dir,
    'note.md',
    `Supercharge this note \u2014 quiet in files.\n`,
    `feat: supercharge note \u2014 fast\n\nCo-Authored-By: Claude <noreply@anthropic.com>`,
  );

  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual(
    result.findings.map((f) => [f.rule, Boolean(f.commit), f.file || null]),
    [
      ['em-dash', true, null],
      ['buzzword', true, null],
    ],
  );
});

test('stdin mode checks a diff without a git repo and does not read files from disk (#193)', (t) => {
  const dir = makeTempDir(t, 'slop-check-stdin-run-');
  // A different version on disk with a generated header must not affect the piped diff.
  writeFileSync(join(dir, 'app.go'), '// Code generated by tool. DO NOT EDIT.\npackage main\n');
  const diffText = [
    'diff --git a/app.go b/app.go',
    '--- a/app.go',
    '+++ b/app.go',
    '@@ -1,2 +1,3 @@',
    ' package main',
    '+if err != nil {}',
    '',
  ].join('\n');

  const result = runCheck({ cwd: dir, mode: 'stdin', diffText });
  assert.equal(result.mode, 'stdin');
  assert.equal(result.base, null);
  assert.equal(result.files, 1);
  assert.equal(result.addedLines, 1);
  assert.deepEqual(result.findings.map((f) => [f.rule, f.file, f.line]), [['empty-catch', 'app.go', 2]]);
});

test('stdin --path resolves against the repository root from a subfolder', (t) => {
  const repo = makeRepo(t);
  mkdirSync(join(repo, 'packages/api/src'), { recursive: true });
  const diffText = [
    'diff --git a/packages/api/src/a.js b/packages/api/src/a.js',
    '--- a/packages/api/src/a.js',
    '+++ b/packages/api/src/a.js',
    '@@ -0,0 +1 @@',
    '+debugger;',
    '',
  ].join('\n');

  const result = runCheck({ cwd: join(repo, 'packages/api'), mode: 'stdin', diffText, paths: ['src/a.js'] });
  assert.equal(result.files, 1);
  assert.deepEqual(result.findings.map((f) => [f.rule, f.file, f.line]), [['debug-leftover', 'packages/api/src/a.js', 1]]);
});

test('stdin --path matches an absolute diff filename', (t) => {
  const dir = makeTempDir(t, 'slop-check-stdin-abs-');
  const file = join(dir, 'src/a.js');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(file, 'debugger;\n');
  const diffText = [
    '--- /dev/null',
    `+++ ${file}`,
    '@@ -0,0 +1 @@',
    '+debugger;',
    '',
  ].join('\n');

  const result = runCheck({ cwd: dir, mode: 'stdin', diffText, paths: [file] });
  assert.equal(result.files, 1);
  assert.deepEqual(result.findings.map((f) => [f.rule, f.file, f.line]), [['debug-leftover', file, 1]]);
});

test('stdin mode ignores the file on disk when it decides what a comment line sits in (#193)', (t) => {
  const dir = makeTempDir(t, 'slop-check-stdin-source-');
  // On disk, line 2 is inside a template literal, so branch mode would not call it a comment.
  // The piped diff is the only truth in stdin mode: sourceLines stays null and the line is checked.
  writeFileSync(join(dir, 'app.js'), "const text = `\n// I've added a guard so this doesn't crash\n`;\n");
  const diffText = [
    'diff --git a/app.js b/app.js',
    '--- a/app.js',
    '+++ b/app.js',
    '@@ -1,2 +1,3 @@',
    ' const text = `',
    "+// I've added a guard so this doesn't crash",
    ' `;',
    '',
  ].join('\n');

  const result = runCheck({ cwd: dir, mode: 'stdin', diffText });
  assert.deepEqual(result.findings.map((f) => [f.rule, f.file, f.line]), [['narration-comment', 'app.js', 2]]);
});

test('commit-msg mode checks a commit message file and skips # lines and scissors diff', (t) => {
  const dir = makeRepo(t);
  const msgPath = join(dir, '.git', 'COMMIT_EDITMSG');
  writeFileSync(
    msgPath,
    [
      'fix: keep #123 references and skip comment lines',
      '  # indented supercharge is kept by git',
      '# top-level cutting-edge comment is ignored',
      'feat: delve into details slop-check-ignore',
      '# ------------------------ >8 ------------------------',
      '+// unleash the beast',
    ].join('\n'),
  );

  const result = runCheck({ cwd: dir, mode: 'commit-msg', commitMsg: msgPath });
  assert.equal(result.mode, 'commit-msg');
  assert.equal(result.base, null);
  assert.equal(result.files, 0);
  assert.equal(result.addedLines, 3);
  assert.deepEqual(result.findings.map((f) => [f.rule, f.commit]), [['buzzword', 'message']]);
});

test('commit-msg mode respects core.commentChar for comments and scissors', (t) => {
  const dir = makeRepo(t);
  git(dir, 'config', 'core.commentChar', ';');
  const msgPath = join(dir, '.git', 'COMMIT_EDITMSG');
  writeFileSync(
    msgPath,
    [
      'feat: clean title',
      '# keep markdown heading with supercharge',
      '; skip semicolon comment with cutting-edge',
      '; ------------------------ >8 ------------------------',
      '+// unleash the beast',
    ].join('\n'),
  );

  const result = runCheck({ cwd: dir, mode: 'commit-msg', commitMsg: msgPath });
  assert.equal(result.addedLines, 2);
  assert.deepEqual(result.findings.map((f) => [f.rule, f.commit]), [['buzzword', 'message']]);
});

test('commit-msg mode resolves precedence between core.commentChar and core.commentString', (t) => {
  const dir = makeRepo(t);
  const msgPath = join(dir, '.git', 'COMMIT_EDITMSG');

  git(dir, 'config', 'core.commentChar', '#');
  git(dir, 'config', 'core.commentString', '//');
  writeFileSync(
    msgPath,
    [
      'feat: clean title',
      '// supercharge comment',
      '// ------------------------ >8 ------------------------',
      '+// cutting-edge',
    ].join('\n'),
  );
  const afterCommentString = runCheck({ cwd: dir, mode: 'commit-msg', commitMsg: msgPath });
  assert.equal(afterCommentString.addedLines, 1);
  assert.deepEqual(afterCommentString.findings, []);

  // Re-setting core.commentChar after core.commentString makes core.commentChar win.
  git(dir, 'config', '--unset', 'core.commentChar');
  git(dir, 'config', 'core.commentChar', ';');
  writeFileSync(msgPath, 'feat: clean title\n// supercharge kept\n; cutting-edge skipped\n');
  const afterCommentChar = runCheck({ cwd: dir, mode: 'commit-msg', commitMsg: msgPath });
  assert.equal(afterCommentChar.addedLines, 2);
  assert.deepEqual(afterCommentChar.findings.map((f) => f.rule), ['buzzword']);
});

test('commit-msg mode detects non-# auto comment prefix without scissors', (t) => {
  const dir = makeRepo(t);
  git(dir, 'config', 'core.commentChar', 'auto');
  const msgPath = join(dir, '.git', 'COMMIT_EDITMSG');
  writeFileSync(
    msgPath,
    [
      'feat: clean title',
      '',
      '# keep heading with supercharge',
      '',
      '; Please enter the commit message for your changes.',
      '; On branch main',
      '; cutting-edge comment',
    ].join('\n'),
  );

  const result = runCheck({ cwd: dir, mode: 'commit-msg', commitMsg: msgPath });
  assert.equal(result.addedLines, 2);
  assert.deepEqual(result.findings.map((f) => f.rule), ['buzzword']);
});

// An AI assistant writes a file and runs the check before `git add`, so branch mode has to
// see it. A file git ignores stays out, and --staged stays staged-only (#11).
function makeUntrackedRepo(t, ignoreLine) {
  const dir = makeTempDir(t, 'slop-check-untracked-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'clean.js'), 'const a = 1;\n');
  if (ignoreLine) {
    writeFileSync(join(dir, '.gitignore'), `${ignoreLine}\n`);
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'chore: start');
  writeFileSync(join(dir, 'untracked.js'), 'function f() {\n  debugger;\n}\n');
  return dir;
}

test('branch mode checks untracked files', (t) => {
  const dir = makeUntrackedRepo(t);
  const result = runCheck({ cwd: dir, mode: 'branch' });
  assert.deepEqual([...new Set(result.findings.map((finding) => finding.file))], ['untracked.js']);
  assert.deepEqual(ruleIds(result), ['debug-leftover']);
});

test('branch mode skips untracked files that git ignores', (t) => {
  const dir = makeUntrackedRepo(t, 'untracked.js');
  assert.deepEqual(ruleIds(runCheck({ cwd: dir, mode: 'branch' })), []);
});

test('staged mode still checks staged changes only', (t) => {
  const dir = makeUntrackedRepo(t);
  assert.deepEqual(ruleIds(runCheck({ cwd: dir, mode: 'staged' })), []);});
