// Everything slop-check asks git: where the repo is, what the base is, what changed.

import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE_CANDIDATES = ['origin/main', 'origin/master', 'main', 'master'];
const MAX_FILE_BYTES = 1024 * 1024;

// The exact diff format slop-check parses, whatever the user's git config says.
const DIFF_OPTIONS = [
  '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/',
];
const SHALLOW_HINT = 'this is a shallow clone, so the base commit is missing. Use actions/checkout with fetch-depth: 0, or run git fetch --unshallow.';

export class SlopCheckError extends Error {}

export function git(args, cwd) {
  try {
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = String(error.stderr || error.message);
    if (stderr.includes('not a git repository')) {
      throw new SlopCheckError('not inside a git repository');
    }
    throw new SlopCheckError(`git ${args[0]} failed: ${stderr.trim().split('\n')[0]}`);
  }
}

function refExists(cwd, ref) {
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
    return true;
  } catch {
    // rev-parse exits non-zero for a missing ref; that is the answer, not an error.
    return false;
  }
}

export function findRepoRoot(cwd) {
  return git(['rev-parse', '--show-toplevel'], cwd).trim();
}

export function requireCommits(cwd) {
  if (!refExists(cwd, 'HEAD')) {
    throw new SlopCheckError('this repository has no commits yet');
  }
}

export function commitExists(cwd, sha) {
  return refExists(cwd, sha);
}

// True when `ancestor` is HEAD or in its history. A commit this clone does not have is not an ancestor.
export function headContains(cwd, ancestor) {
  if (!refExists(cwd, ancestor)) {
    return false;
  }
  try {
    git(['merge-base', '--is-ancestor', ancestor, 'HEAD'], cwd);
    return true;
  } catch {
    // merge-base exits 1 when it is not an ancestor; that is the answer, not an error.
    return false;
  }
}

export function isShallowRepository(cwd) {
  return git(['rev-parse', '--is-shallow-repository'], cwd).trim() === 'true';
}

// merge-base fails in a shallow clone when history stops before the fork point.
function mergeBase(cwd, ref) {
  try {
    return git(['merge-base', 'HEAD', ref], cwd).trim();
  } catch (error) {
    if (isShallowRepository(cwd)) {
      throw new SlopCheckError(SHALLOW_HINT);
    }
    throw error;
  }
}

export function defaultBaseRef(cwd) {
  try {
    const originHead = git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], cwd).trim();
    if (refExists(cwd, originHead)) {
      return originHead.replace('refs/remotes/', '');
    }
  } catch {
    // No origin/HEAD is normal for local-only repos.
  }
  for (const candidate of BASE_CANDIDATES) {
    if (refExists(cwd, candidate)) {
      return candidate;
    }
  }
  return null;
}

// Returns { sha, name } for the merge base, or null when HEAD is the base itself.
export function findBase(cwd, ref) {
  const name = ref || defaultBaseRef(cwd);
  if (!name) {
    return null;
  }
  if (!refExists(cwd, name)) {
    throw new SlopCheckError(`unknown base "${name}"`);
  }
  const sha = mergeBase(cwd, name);
  const head = git(['rev-parse', 'HEAD'], cwd).trim();
  if (sha === head) {
    return null;
  }
  return { sha, name };
}

export function findBaseFromSha(cwd, baseSha) {
  if (!refExists(cwd, baseSha)) {
    throw new SlopCheckError(
      `base commit ${baseSha.slice(0, 7)} is not in this clone. Use actions/checkout with fetch-depth: 0.`,
    );
  }
  const sha = mergeBase(cwd, baseSha);
  return { sha, name: baseSha.slice(0, 7) };
}

export function getDiffText(cwd, options) {
  if (options.mode === 'staged') {
    return git(['diff', '--cached', ...DIFF_OPTIONS], cwd);
  }
  return git(['diff', options.base || 'HEAD', ...DIFF_OPTIONS], cwd);
}

export function getCommits(cwd, base) {
  if (!base) {
    return [];
  }
  const output = git(['log', '--no-merges', '--format=%H%x00%B%x1e', `${base}..HEAD`], cwd);
  const commits = [];
  for (const entry of output.split('\x1e')) {
    const [sha, message] = entry.trim().split('\x00');
    if (sha) {
      commits.push({ sha, message: (message || '').trim() });
    }
  }
  return commits;
}

const AUTO_COMMENT_CHARS = '#;@!$%^&|:';
const SCISSORS_BODY = /^ -+ >8 -+[ \t]*$/;
const GIT_COMMENT_HINT = /^([#;@!$%^&|:]) (?:Please enter the commit message|On branch |HEAD detached |Changes to be committed:|Changes not staged|Untracked files:|Conflicts:|All conflicts fixed|You are currently |Interactive rebase |Initial commit|No changes)/;

// Git treats core.commentChar and core.commentString as aliases where the last
// matching entry across config files wins.
export function getCommentPrefix(cwd) {
  let raw;
  try {
    raw = git(['config', '--get-regexp', '--null', '^core\\.comment(char|string)$'], cwd);
  } catch {
    // Unset exits 1; outside a repo or without config, Git defaults to `#`.
    return '#';
  }
  const entries = raw.split('\0').filter(Boolean);
  const last = entries[entries.length - 1];
  const nl = last ? last.indexOf('\n') : -1;
  const value = nl === -1 ? '' : last.slice(nl + 1).replace(/\r$/, '');
  return value === '' ? '#' : value;
}

// Under core.commentChar=auto, Git picks a character from AUTO_COMMENT_CHARS
// that did not start any message line before appending its comment block.
function resolveAutoCommentPrefix(lines) {
  for (const line of lines) {
    if (line.length > 1 && AUTO_COMMENT_CHARS.includes(line[0]) && SCISSORS_BODY.test(line.slice(1))) {
      return line[0];
    }
  }
  for (const line of lines) {
    const match = GIT_COMMENT_HINT.exec(line);
    if (match) {
      return match[1];
    }
  }
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line.trim() === '') {
      continue;
    }
    if (AUTO_COMMENT_CHARS.includes(line[0]) && (line.length === 1 || line[1] === ' ' || line[1] === '\t')) {
      return line[0];
    }
    break;
  }
  return '#';
}

// Drops the comment lines git adds to COMMIT_EDITMSG (respecting core.commentChar
// and core.commentString), and everything below a `git commit -v` scissors line.
export function stripCommitComments(text, commentPrefix = '#') {
  const lines = text.replace(/^\uFEFF/, '').split('\n').map((line) => line.replace(/\r$/, ''));
  let prefix = commentPrefix || '#';
  if (prefix === 'auto') {
    prefix = resolveAutoCommentPrefix(lines);
  }
  const kept = [];
  for (const line of lines) {
    if (line.startsWith(prefix) && SCISSORS_BODY.test(line.slice(prefix.length))) {
      break;
    }
    if (line.startsWith(prefix)) {
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}

export function readCommitMessage(filePath, label = filePath, commentPrefix = '#') {
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new SlopCheckError(`could not read commit message file "${label}": ${error.message}`);
  }
  return stripCommitComments(raw, commentPrefix);
}

// The paths a commit changed, so a `--path` filter can leave out a commit that touches
// nothing it selects (codex P2 on #176).
export function getCommitFiles(cwd, sha) {
  return git(['show', '--no-commit-id', '--name-only', '--format=', sha], cwd)
    .split('\n')
    .filter(Boolean);}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

// Reads a whole file, or null when there is nothing to read. In staged mode it reads the
// staged copy. A file that exists but cannot be read is an error, so `--all` never leaves
// it out of the score without a word.
export function readSourceLines(cwd, path, staged = false) {
  let text;
  if (staged) {
    try {
      text = git(['show', `:0:${path}`], cwd);
    } catch {
      // Only context for the staged lines: without it they are read on their own.
      return null;
    }
    if (Buffer.byteLength(text) > MAX_FILE_BYTES || text.slice(0, 8000).includes('\0')) {
      return null;
    }
  } else {
    const fullPath = join(cwd, path);
    let stats;
    try {
      stats = lstatSync(fullPath);
    } catch {
      // Tracked but deleted in the working tree: nothing to read.
      return null;
    }
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) {
      return null;
    }
    const buffer = readFileSync(fullPath);
    if (isBinary(buffer)) {
      return null;
    }
    text = buffer.toString('utf8');
  }
  return text.split('\n').map((line, index) => ({ number: index + 1, text: line.replace(/\r$/, '') }));
}

// Reads tracked files from disk as if every line were added. `keep` filters paths first.
export function getAllFiles(cwd, keep) {
  const paths = git(['ls-files', '-z'], cwd).split('\0').filter(Boolean);
  const files = [];
  for (const path of paths) {
    if (!keep(path)) {
      continue;
    }
    const lines = readSourceLines(cwd, path);
    if (lines) {
      files.push({ path, lines });
    }
  }
  return files;
}

// Untracked files git does not ignore, so a file an agent just wrote is still checked (#11).
export function getUntrackedFiles(cwd, keep) {
  const paths = git(['ls-files', '--others', '--exclude-standard', '-z'], cwd).split('\0').filter(Boolean);
  const files = [];
  for (const path of paths) {
    if (!keep(path)) {
      continue;
    }
    // A file the working tree lost between the listing and the read is skipped, not
    // reported as unreadable.
    const lines = readSourceLines(cwd, path);
    if (lines) {
      files.push({ path, lines });
    }
  }
  return files;
}
