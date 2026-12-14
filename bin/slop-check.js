#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { enabledRules, loadConfig } from '../src/config.js';
import { findRepoRoot, SlopCheckError } from '../src/git.js';
import { formatJson, formatText } from '../src/report.js';
import { RULES } from '../src/rules.js';
import { runCheck } from '../src/run.js';
import { badgeMarkdown } from '../src/score.js';

const HELP = `Usage: slop-check [base] [options]

Checks the lines your branch added for leftovers of unreviewed AI output.

  slop-check               check the current branch against main
  slop-check <base>        check the current branch against <base>

Options:
  --staged                 check staged changes only
  --commit-msg <file>      check a commit message file (for a commit-msg hook)
  --all                    check every tracked file
  --stdin                  read a unified diff from standard input
  --json                   print JSON instead of text
  --badge                  print a README badge for this score
  --max-score <n>          exit 1 if the score is above n
  --fail-on <level>        exit 1 if any finding is high, medium or low
  --ignore <glob>          skip paths matching glob (repeatable)
  --list-rules             print every rule with its weight and status
  --explain <rule>         explain a rule with examples
  --no-color               plain output (NO_COLOR is also respected)
  -h, --help               show this help
  -v, --version            show the version
`;

const OPTIONS = {
  staged: { type: 'boolean' },
  'commit-msg': { type: 'boolean' },
  all: { type: 'boolean' },
  stdin: { type: 'boolean' },
  json: { type: 'boolean' },
  badge: { type: 'boolean' },
  'max-score': { type: 'string' },
  'fail-on': { type: 'string' },
  ignore: { type: 'string', multiple: true },
  'list-rules': { type: 'boolean' },
  explain: { type: 'string' },
  'no-color': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};

function weightName(weight) {
  if (weight >= 5) {
    return 'high';
  }
  return weight >= 3 ? 'medium' : 'low';
}

function readVersion() {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return packageJson.version;
}

// Outside a repo there is no config file, but --list-rules should still work.
function loadConfigIfInRepo() {
  try {
    return loadConfig(findRepoRoot(process.cwd()));
  } catch {
    return loadConfig(process.cwd());
  }
}

function listRules() {
  const enabled = enabledRules(loadConfigIfInRepo());
  const rows = [];
  for (const rule of RULES) {
    const status = enabled.has(rule.id) ? 'on' : 'off';
    rows.push(`${rule.id.padEnd(24)}${weightName(rule.weight).padEnd(8)}${status.padEnd(5)}${rule.message}`);
  }
  return `${rows.join('\n')}\n`;
}

function explainRule(ruleId) {
  const rule = RULES.find((item) => item.id === ruleId);
  if (!rule) {
    const validIds = RULES.map((item) => item.id).join(', ');
    throw new SlopCheckError(`unknown rule "${ruleId}". Valid rules: ${validIds}`);
  }
  const docs = readFileSync(new URL('../docs/rules.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const heading = `## ${rule.id}\n`;
  const start = docs.startsWith(heading) ? 0 : docs.indexOf(`\n${heading}`);
  if (start === -1) {
    throw new SlopCheckError(`no documentation found for rule "${rule.id}"`);
  }
  const sectionStart = docs.startsWith(heading) ? 0 : start + 1;
  const next = docs.indexOf('\n## ', sectionStart + heading.length);
  const section = (next === -1 ? docs.slice(sectionStart) : docs.slice(sectionStart, next)).trimEnd();
  return `${section}\n`;
}

function parseMaxScore(value) {
  if (value === undefined) {
    return null;
  }
  // Number('') is 0 and Number('0x1e') is 30, so only digits count.
  const text = value.trim();
  const number = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(number) || number < 0 || number > 100) {
    throw new SlopCheckError('--max-score must be a whole number from 0 to 100');
  }
  return number;
}

const VALUE_OPTIONS = new Set(['--max-score', '--ignore', '--fail-on']);

// `--commit-msg` takes the file as a positional so pre-commit can run
// `slop-check --commit-msg <user-args...> <file>`, while still allowing
// `--commit-msg=<file>` on the command line.
function parseCliArgs(argv) {
  const args = [];
  let inlineCommitMsg = null;
  let commitMsgCount = 0;
  let afterDoubleDash = false;
  let expectsValue = false;
  for (const arg of argv) {
    if (afterDoubleDash) {
      args.push(arg);
      continue;
    }
    if (expectsValue) {
      expectsValue = false;
      args.push(arg);
      continue;
    }
    if (arg === '--') {
      afterDoubleDash = true;
      args.push(arg);
      continue;
    }
    if (VALUE_OPTIONS.has(arg)) {
      expectsValue = true;
      args.push(arg);
      continue;
    }
    if (arg === '--commit-msg') {
      commitMsgCount += 1;
      args.push(arg);
      continue;
    }
    if (arg.startsWith('--commit-msg=')) {
      commitMsgCount += 1;
      const file = arg.slice('--commit-msg='.length);
      if (file === '') {
        throw new SlopCheckError('--commit-msg needs a commit message file');
      }
      inlineCommitMsg = file;
      args.push('--commit-msg');
      continue;
    }
    args.push(arg);
  }
  if (commitMsgCount > 1) {
    throw new SlopCheckError('use --commit-msg only once');
  }

  let parsed;
  try {
    parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new SlopCheckError(`${error.message}. Run slop-check --help.`);
  }
  return { flags: parsed.values, positionals: parsed.positionals, inlineCommitMsg };
}

const SEVERITY_RANK = { low: 1, medium: 2, high: 3 };

function parseFailOn(value) {
  if (value === undefined) {
    return null;
  }
  const level = value.trim().toLowerCase();
  // `in` also finds inherited keys, so `--fail-on constructor` used a function as the
  // threshold and the run always passed (codex P2 on #200).
  if (!Object.hasOwn(SEVERITY_RANK, level)) {
    throw new SlopCheckError('--fail-on must be high, medium or low');
  }
  return level;
}

// The worst finding in the run, or null when nothing was flagged.
function worstSeverity(findings) {
  let worst = null;
  for (const finding of findings) {
    const level = finding.weight >= 5 ? 'high' : finding.weight >= 3 ? 'medium' : 'low';
    if (worst === null || SEVERITY_RANK[level] > SEVERITY_RANK[worst]) {
      worst = level;
    }
  }
  return worst;
}

function main() {
  const { flags, positionals, inlineCommitMsg } = parseCliArgs(process.argv.slice(2));

  if (flags.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (flags.version) {
    process.stdout.write(`${readVersion()}\n`);
    return 0;
  }
  if (flags['list-rules']) {
    process.stdout.write(listRules());
    return 0;
  }
  if (flags.explain !== undefined) {
    process.stdout.write(explainRule(flags.explain));
    return 0;
  }
  if (flags.stdin && (flags.staged || flags.all)) {
    throw new SlopCheckError('--stdin cannot be used with --staged or --all');
  }
  if (flags.stdin && flags['commit-msg']) {
    throw new SlopCheckError('--stdin cannot be used with --commit-msg');
  }
  if (flags.stdin && positionals.length > 0) {
    throw new SlopCheckError('--stdin cannot be used with a base');
  }
  const modeCount = [flags.staged, flags.all, flags['commit-msg']].filter(Boolean).length;
  if (modeCount > 1) {
    if (flags.staged && flags.all && !flags['commit-msg']) {
      throw new SlopCheckError('use --staged or --all, not both');
    }
    throw new SlopCheckError('use only one of --staged, --all or --commit-msg');
  }
  let commitMsgFile = null;
  if (flags['commit-msg']) {
    const files = inlineCommitMsg !== null ? [inlineCommitMsg, ...positionals] : positionals;
    if (files.length === 0) {
      throw new SlopCheckError('--commit-msg needs a commit message file');
    }
    if (files.length > 1) {
      throw new SlopCheckError('give one commit message file with --commit-msg');
    }
    commitMsgFile = files[0];
  } else if ((flags.staged || flags.all) && positionals.length > 0) {
    throw new SlopCheckError('a base only works without --staged or --all');
  } else if (positionals.length > 1) {
    throw new SlopCheckError('give at most one base. Run slop-check --help.');
  }

  const flagMaxScore = parseMaxScore(flags['max-score']);
  const flagFailOn = parseFailOn(flags['fail-on']);
  let config;
  if (flags['commit-msg']) {
    config = loadConfigIfInRepo();
  } else {
    const configDir = flags.stdin ? process.cwd() : findRepoRoot(process.cwd());
    config = loadConfig(configDir);
  }
  for (const warning of config.warnings) {
    process.stderr.write(`slop-check: warning: ${warning}\n`);
  }
  for (const error of config.errors) {
    process.stderr.write(`slop-check: error: ${error}\n`);
  }
  if (config.errors.length > 0) {
    return 2;
  }
  if (flags.ignore) {
    config.ignore = [...config.ignore, ...flags.ignore];
  }

  let mode = 'branch';
  if (flags.stdin) {
    mode = 'stdin';
  } else if (flags.staged) {
    mode = 'staged';
  } else if (flags.all) {
    mode = 'all';
  } else if (flags['commit-msg']) {
    mode = 'commit-msg';
  }
  const diffText = flags.stdin ? readFileSync(0, 'utf8') : undefined;
  const result = runCheck({ cwd: process.cwd(), mode, ref: positionals[0], commitMsg: commitMsgFile, config, diffText });
  if (result.baseMissing) {
    process.stderr.write(
      'slop-check: no base branch found, checking uncommitted changes only. Pass a base, for example: slop-check trunk\n',
    );
  }
  const maxScore = flagMaxScore === null ? config.maxScore : flagMaxScore;
  const failOn = flagFailOn === null ? config.failOn : flagFailOn;
  const worst = worstSeverity(result.findings);
  const failOnHit = failOn !== null && worst !== null && SEVERITY_RANK[worst] >= SEVERITY_RANK[failOn];
  const scoreLimitHit = maxScore !== null && result.score > maxScore;
  const passed = !scoreLimitHit && !failOnHit;
  if (failOnHit) {
    process.stderr.write(`slop-check: a ${worst} finding is at or above --fail-on ${failOn}\n`);
  }

  if (flags.json) {
    process.stdout.write(formatJson(result, { maxScore, passed }));
  } else if (flags.badge) {
    process.stdout.write(`${badgeMarkdown(result.score, result.color)}\n`);
  } else {
    const color = Boolean(process.stdout.isTTY) && !flags['no-color'] && !process.env.NO_COLOR;
    process.stdout.write(formatText(result, { color, maxScore, passed, scoreLimitHit }));
  }

  return passed ? 0 : 1;
}

// The reader of a pipe (`| head`, `| grep -m1`) closing early is the reader
// choosing to stop, not a failure. Node reports it as an async 'error' event
// on stdout, so the try/catch below never sees it. macOS reports ENOTCONN
// instead of EPIPE when stdout is a socket, as it is for a child started by
// Node's spawn.
process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE' || error.code === 'ENOTCONN') {
    // Keep the code main() already set, so a score above --max-score still exits 1.
    process.exit();
  }
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(2);
});

try {
  process.exitCode = main();
} catch (error) {
  if (error instanceof SlopCheckError) {
    process.stderr.write(`slop-check: ${error.message}\n`);
  } else {
    // A crash is a bug in slop-check, so keep the stack trace. It still
    // exits 2, because exit 1 means the score was above --max-score.
    process.stderr.write(`${error.stack ?? error}\n`);
  }
  process.exitCode = 2;
}
