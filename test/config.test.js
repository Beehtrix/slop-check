import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { matchGlob, loadConfig, enabledRules, isIgnored } from '../src/config.js';
import { makeTempDir } from './helpers.js';

function dirWithConfig(t, content) {
  const dir = makeTempDir(t, 'slop-check-config-');
  if (content !== undefined) {
    writeFileSync(join(dir, '.slopcheckrc.json'), content);
  }
  return dir;
}

test('matchGlob handles ** * and ?', () => {
  assert.equal(matchGlob('docs/legacy/**', 'docs/legacy/a/b.md'), true);
  assert.equal(matchGlob('**/*.generated.ts', 'src/x.generated.ts'), true);
  assert.equal(matchGlob('src/?.js', 'src/a.js'), true);
  assert.equal(matchGlob('src/?.js', 'src/ab.js'), false);
  assert.equal(matchGlob('dist/**', 'src/dist.js'), false);
});
test('** crosses folders, **/ also matches no folder, and * stays inside one folder', () => {
  assert.equal(matchGlob('src/**/*.js', 'src/c.js'), true);
  assert.equal(matchGlob('src/**/*.js', 'src/a/b/c.js'), true);
  assert.equal(matchGlob('src/**.js', 'src/a/c.js'), true);
  assert.equal(matchGlob('src/*.js', 'src/a/c.js'), false);
  assert.equal(matchGlob('docs/**', 'docs/a\nb.md'), true);
});

test('a pattern with many wildcards is checked quickly (#169)', () => {
  // Sized so a backtracking matcher fails here in about a second instead of hanging the run.
  const cases = [
    ['**/'.repeat(8) + 'zz', 'a/'.repeat(30) + 'b.js'],
    ['**a'.repeat(6) + 'z', 'a'.repeat(60)],
    ['*a'.repeat(6) + 'z', 'a'.repeat(60)],
  ];
  for (const [pattern, path] of cases) {
    const start = performance.now();
    assert.equal(matchGlob(pattern, path), false);
    assert.ok(performance.now() - start < 100, `${pattern} took too long`);
  }
});

test('folder ignore patterns work with common path formats', () => {
  assert.equal(matchGlob('docs', 'docs/x.js'), true);
  assert.equal(matchGlob('docs/', 'docs/x.js'), true);
  assert.equal(matchGlob('./docs/**', 'docs/x.js'), true);
  assert.equal(matchGlob('/docs/**', 'docs/x.js'), true);
  assert.equal(matchGlob('docs', 'docs'), true);
  assert.equal(matchGlob('docs', 'packages/docs'), true);
});
test('existing ignore patterns continue to work', () => {
  assert.equal(matchGlob('*.generated.ts', 'src/app.generated.ts'), true);
  assert.equal(matchGlob('docs/legacy/**', 'docs/legacy/old.js'), true);
  assert.equal(matchGlob('*.generated.ts', 'src/nested/app.generated.ts'), true);
  assert.equal(matchGlob('*.lock', 'deep/folder.lock/file.js'), false);
});

test('a pattern without a slash matches the file name at any depth', () => {
  assert.equal(matchGlob('*.lock', 'deep/Cargo.lock'), true);
  assert.equal(matchGlob('*.lock', 'lockfile.js'), false);
});

test('dots and other characters are literal', () => {
  assert.equal(matchGlob('a.js', 'abjs'), false);
  assert.equal(matchGlob('a+b.js', 'a+b.js'), true);
});

test('no config file gives defaults', (t) => {
  const config = loadConfig(dirWithConfig(t));
  assert.deepEqual(config, { rules: {}, ignore: [], overrides: [], maxScore: null, failOn: null, warnings: [], errors: [] });
  assert.ok(enabledRules(config).has('empty-catch'));
  assert.ok(!enabledRules(config).has('em-dash'));
  assert.ok(!enabledRules(config).has('ai-attribution'));
});

test('config turns rules on and off and warns about unknown ones', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "rules": { "buzzword": "off", "em-dash": "on", "nope": "off" } }'));
  const enabled = enabledRules(config);
  assert.ok(!enabled.has('buzzword'));
  assert.ok(enabled.has('em-dash'));
  assert.equal(config.warnings.length, 1);
  assert.match(config.warnings[0], /unknown rule "nope"/);
});

test('config reads ignore and maxScore', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "ignore": ["docs/**"], "maxScore": 30 }'));
  assert.deepEqual(config.ignore, ['docs/**']);
  assert.equal(config.maxScore, 30);
  assert.equal(isIgnored('docs/a.md', config), true);
});

test('config reads a UTF-8 BOM without changing string values', (t) => {
  const pattern = 'docs/\uFEFFnotes.md';
  const content = '\uFEFF' + JSON.stringify({ ignore: [pattern], maxScore: 0 });
  const config = loadConfig(dirWithConfig(t, content));
  assert.equal(config.maxScore, 0);
  assert.deepEqual(config.ignore, [pattern]);
  assert.deepEqual(config.warnings, []);
});

test('invalid JSON is an error', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ nope'));
  assert.equal(config.errors.length, 1);
  assert.match(config.errors[0], /\.slopcheckrc\.json/);
  assert.deepEqual(config.rules, {});
});

test('wrong value types warn, except a bad maxScore is an error', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "rules": { "em-dash": "maybe" }, "ignore": "docs", "maxScore": "high" }'));
  assert.equal(config.warnings.length, 2);
  assert.equal(config.errors.length, 1);
  assert.match(config.errors[0], /maxScore/);
  assert.deepEqual(config.ignore, []);
  assert.equal(config.maxScore, null);
});

test('default ignores cover dependencies, builds and lockfiles', (t) => {
  const config = loadConfig(dirWithConfig(t));
  for (const path of ['node_modules/a.js', 'packages/x/node_modules/a.js', 'dist/a.js', 'package-lock.json', 'a/yarn.lock', 'app.min.js', 'a.js.map', 'vendor/x.go']) {
    assert.equal(isIgnored(path, config), true, path);
  }
  assert.equal(isIgnored('src/distance.js', config), false);
});

test('a config that is not an object is an error', (t) => {
  const config = loadConfig(dirWithConfig(t, 'null'));
  assert.equal(config.errors.length, 1);
  assert.deepEqual(config.rules, {});
});

test('"rules" that is not an object gives one warning', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "rules": "off" }'));
  assert.equal(config.warnings.length, 1);
  assert.match(config.warnings[0], /"rules"/);
});

test('generated files are ignored by default', (t) => {
  const config = loadConfig(dirWithConfig(t));
  assert.equal(isIgnored('src/client.gen.ts', config), true);
  assert.equal(isIgnored('src/api.generated.ts', config), true);
  // Toolchains commit these beside the code, so their lines are not a change anyone wrote (#40).
  const generated = [
    'api/user.pb.go', 'api/user_pb2.py', 'api/user_pb2_grpc.py', 'lib/model.g.dart',
    'lib/model.freezed.dart', 'lib/user.pb.dart', 'lib/user.pbenum.dart', 'lib/user.pbgrpc.dart',
    'lib/user.pbjson.dart',
  ];
  for (const path of generated) {
    assert.equal(isIgnored(path, config), true, path);
  }
  assert.equal(isIgnored('api/user.go', config), false);
  assert.equal(isIgnored('lib/model.dart', config), false);
});

test('a wrong-case top-level key gives a warning that names the right key', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "maxscore": 0 }'));
  assert.deepEqual(config.warnings, ['unknown key "maxscore" in .slopcheckrc.json. Did you mean "maxScore"?']);
  assert.equal(config.maxScore, null);
});

test('a misspelled top-level key gets the closest known key as a suggestion', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "ignores": ["a.js"], "rule": { "em-dash": "on" } }'));
  assert.deepEqual(config.warnings, [
    'unknown key "ignores" in .slopcheckrc.json. Did you mean "ignore"?',
    'unknown key "rule" in .slopcheckrc.json. Did you mean "rules"?',
  ]);
  assert.deepEqual(config.ignore, []);
  assert.deepEqual(config.rules, {});
});

test('a made-up top-level key gives a warning without a suggestion', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "colour": "red" }'));
  assert.deepEqual(config.warnings, ['unknown key "colour" in .slopcheckrc.json']);
});

test('known keys and $schema give no warnings', (t) => {
  const content = '{ "$schema": "https://example.com/schema.json", "rules": { "em-dash": "on" }, "ignore": ["a.js"], "maxScore": 10 }';
  const config = loadConfig(dirWithConfig(t, content));
  assert.deepEqual(config.warnings, []);
  assert.equal(config.maxScore, 10);
});

test('a JSON syntax error is reported as an error', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "rules": { "em-dash": "on" },'));
  assert.equal(config.errors.length, 1);
  assert.match(config.errors[0], /\.slopcheckrc\.json/);
  assert.deepEqual(config.warnings, []);
});

test('a string maxScore is reported as an error', (t) => {
  const config = loadConfig(dirWithConfig(t, '{ "maxScore": "high" }'));
  assert.equal(config.errors.length, 1);
  assert.match(config.errors[0], /maxScore/);
  assert.equal(config.maxScore, null);
});

test('overrides turn rules on and off for matching paths using ignore glob rules', (t) => {
  const content = JSON.stringify({
    rules: { 'em-dash': 'on' },
    overrides: [
      { files: ['docs/**'], rules: { 'em-dash': 'off' } },
      { files: ['tools/dev-server/'], rules: { 'debug-leftover': 'off' } },
      { files: ['scripts/?.js', '*.md'], rules: { buzzword: 'off' } },
      { files: ['notes'], rules: { 'placeholder-value': 'off' } },
    ],
  });
  const config = loadConfig(dirWithConfig(t, content));
  assert.deepEqual(config.warnings, []);
  assert.deepEqual(config.errors, []);

  assert.equal(enabledRules(config).has('em-dash'), true);
  assert.equal(enabledRules(config, 'src/app.js').has('em-dash'), true);
  assert.equal(enabledRules(config, 'src/app.js').has('debug-leftover'), true);

  assert.equal(enabledRules(config, 'docs/guide.md').has('em-dash'), false);
  assert.equal(enabledRules(config, 'docs/guide.md').has('buzzword'), false);
  assert.equal(enabledRules(config, 'docs/sub/page.txt').has('em-dash'), false);
  assert.equal(enabledRules(config, 'docs/sub/page.txt').has('buzzword'), true);

  assert.equal(enabledRules(config, 'tools/dev-server/index.js').has('debug-leftover'), false);
  assert.equal(enabledRules(config, 'tools/dev-server/index.js').has('em-dash'), true);
  assert.equal(enabledRules(config, 'tools/dev-server-2/index.js').has('debug-leftover'), true);

  assert.equal(enabledRules(config, 'scripts/a.js').has('buzzword'), false);
  assert.equal(enabledRules(config, 'scripts/ab.js').has('buzzword'), true);
  assert.equal(enabledRules(config, 'packages/notes/a.js').has('placeholder-value'), false);
});

test('later overrides win over earlier ones and over top-level rules', (t) => {
  const content = JSON.stringify({
    rules: { 'em-dash': 'off', 'debug-leftover': 'off' },
    overrides: [
      { files: ['docs/**'], rules: { 'em-dash': 'on', buzzword: 'off' } },
      { files: ['docs/notes/**'], rules: { 'em-dash': 'off' } },
      { files: ['./src/**'], rules: { 'debug-leftover': 'on' } },
    ],
  });
  const config = loadConfig(dirWithConfig(t, content));
  assert.deepEqual(config.warnings, []);

  assert.equal(enabledRules(config, 'docs/guide.md').has('em-dash'), true);
  assert.equal(enabledRules(config, 'docs/guide.md').has('buzzword'), false);

  assert.equal(enabledRules(config, 'docs/notes/draft.md').has('em-dash'), false);
  assert.equal(enabledRules(config, 'docs/notes/draft.md').has('buzzword'), false);

  assert.equal(enabledRules(config, 'src/main.js').has('debug-leftover'), true);
  assert.equal(enabledRules(config, 'lib/main.js').has('debug-leftover'), false);
});

test('overrides validation warns on malformed entries and keeps valid rules', (t) => {
  const nonArray = loadConfig(dirWithConfig(t, '{ "overrides": {} }'));
  assert.equal(nonArray.errors.length, 0);
  assert.equal(nonArray.warnings.length, 1);
  assert.match(nonArray.warnings[0], /"overrides"/);
  assert.deepEqual(nonArray.overrides, []);

  const content = JSON.stringify({
    overrides: [
      'docs/**',
      { rules: { 'em-dash': 'off' } },
      { files: [], rules: { 'em-dash': 'off' } },
      { files: ['docs/**'] },
      { files: ['docs/**'], rules: { 'em-dash': 'off', nope: 'off', buzzword: 'maybe' } },
      { file: ['src/**'], files: ['src/**'], rules: { 'em-dash': 'on' } },
    ],
  });
  const config = loadConfig(dirWithConfig(t, content));
  assert.equal(config.errors.length, 0);
  assert.ok(config.warnings.some((w) => /overrides\[0\]/.test(w) && /object/.test(w)));
  assert.ok(config.warnings.some((w) => /overrides\[1\]/.test(w) && /"files"/.test(w)));
  assert.ok(config.warnings.some((w) => /overrides\[2\]/.test(w) && /"files"/.test(w)));
  assert.ok(config.warnings.some((w) => /overrides\[3\]/.test(w) && /"rules"/.test(w)));
  assert.ok(config.warnings.some((w) => /unknown rule "nope"/.test(w)));
  assert.ok(config.warnings.some((w) => /rule "buzzword".*"on" or "off"/.test(w)));
  assert.ok(config.warnings.some((w) => /unknown key "file".*Did you mean "files"\?/.test(w)));

  // Valid rules in partially invalid entries still take effect.
  assert.equal(config.overrides.length, 2);
  assert.equal(enabledRules(config, 'docs/a.md').has('em-dash'), false);
  assert.equal(enabledRules(config, 'src/a.js').has('em-dash'), true);
});

test('misspelled top-level overrides key gets a suggestion and empty overrides give no warnings', (t) => {
  const typo = loadConfig(dirWithConfig(t, '{ "override": [] }'));
  assert.deepEqual(typo.warnings, ['unknown key "override" in .slopcheckrc.json. Did you mean "overrides"?']);

  const empty = loadConfig(dirWithConfig(t, '{ "overrides": [] }'));
  assert.deepEqual(empty.warnings, []);
  assert.deepEqual(empty.overrides, []);
});

test('enabledRules handles a config object without overrides', () => {
  const enabled = enabledRules({ rules: { 'em-dash': 'on' } }, 'src/app.js');
  assert.equal(enabled.has('em-dash'), true);
});

test('config reads failOn and rejects an unknown level', (t) => {
  const ok = loadConfig(dirWithConfig(t, '{ "failOn": "high" }'));
  assert.equal(ok.failOn, 'high');

  const bad = loadConfig(dirWithConfig(t, '{ "failOn": "severe" }'));
  assert.equal(bad.failOn, null);
  assert.match(bad.errors.join(' '), /failOn/);});
