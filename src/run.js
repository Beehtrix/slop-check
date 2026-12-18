// The whole check in one call. The CLI and the GitHub Action both start here.

import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { checkCommit, checkFile, MAX_LINE_LENGTH } from './check.js';
import { tracksMultilineStrings } from './comments.js';
import { enabledRules, isIgnored, loadConfig } from './config.js';
import { parseDiff } from './diff.js';
import { hasGoGeneratedHeader } from './generated.js';
import { defaultBaseRef, findBase, findBaseFromSha, findRepoRoot, getAllFiles, getCommentPrefix, getCommitFiles, getCommits, getDiffText, getUntrackedFiles, readCommitMessage, readSourceLines, requireCommits, SlopCheckError } from './git.js';
import { getExtension, getLanguage, getRuleExtension } from './languages.js';
import { scoreFindings } from './score.js';

// Enough for a licence block and a `//go:build` line ahead of the marker.
const HEADER_LINES = 40;

// The lines to look for a generated-code header in. A Go file a change modifies keeps its
// header above the diff, so it is read from the working tree; a file that is gone from it
// still has the lines the diff added.
function headerLines(root, file) {
  try {
    return readFileSync(join(root, file.path), 'utf8').split('\n', HEADER_LINES);
  } catch {
    return file.lines;
  }
}

function countScannedLines(files) {
  let count = 0;
  for (const file of files) {
    for (const line of file.lines) {
      if (line.text.trim() !== '' && line.text.length <= MAX_LINE_LENGTH) {
        count += 1;
      }
    }
  }
  return count;
}

function runCommitMessageCheck(options) {
  if (!options.commitMsg) {
    throw new SlopCheckError('--commit-msg needs a commit message file');
  }
  let config = options.config;
  if (!config) {
    try {
      config = loadConfig(findRepoRoot(options.cwd));
    } catch {
      config = loadConfig(options.cwd);
    }
  }
  const enabled = enabledRules(config);
  const commentPrefix = getCommentPrefix(options.cwd);
  const message = readCommitMessage(resolve(options.cwd, options.commitMsg), options.commitMsg, commentPrefix);
  const findings = checkCommit({ sha: 'message', message }, enabled);
  const addedLines = message.split('\n').filter((line) => line.trim() !== '').length;
  const score = scoreFindings(findings, addedLines);
  return {
    base: null,
    baseMissing: false,
    mode: 'commit-msg',
    files: 0,
    addedLines,
    findings,
    score: score.score,
    label: score.label,
    color: score.color,
  };
}

// `--path` values are read from the folder the command runs in, then compared with the
// repo-relative names the report shows. A `*` stands for any run of characters.
//
// A regular expression with one `.*` per `*` backtracks exponentially on a long
// nonmatching path, and `inPaths` runs before every other filter, so a short path could
// stall the whole scan. The star is matched with the usual linear two-pointer scan
// instead (codex P2 on #176).
function wildcardMatch(pattern, path) {
  let p = 0;
  let s = 0;
  let star = -1;
  let mark = 0;

  while (s < path.length) {
    if (p < pattern.length && pattern[p] === path[s]) {
      p += 1;
      s += 1;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p;
      mark = s;
      p += 1;
    } else if (star !== -1) {
      mark += 1;
      s = mark;
      p = star + 1;
    } else {
      return false;
    }
  }

  while (p < pattern.length && pattern[p] === '*') {
    p += 1;
  }

  return p === pattern.length;
}

// A matched folder covers everything below it, so each ancestor of the path is tried
// too: `packages/*/src` selects `packages/api/src/a.js`, not only a file named `src`.
function patternSelects(pattern, path) {
  if (!pattern.includes('*')) {
    return path === pattern || path.startsWith(`${pattern}/`);
  }

  let candidate = path;
  for (;;) {
    if (wildcardMatch(pattern, candidate)) {
      return true;
    }
    const cut = candidate.lastIndexOf('/');
    if (cut <= 0) {
      return false;
    }
    candidate = candidate.slice(0, cut);
  }
}

export function makePathFilter(root, cwd, paths = []) {
  const patterns = paths.map((value) => {
    const target = resolve(cwd, value);
    const rel = relative(root, target).split(sep).join('/');
    // `--path .` at the repository root gives an empty pattern, and an ancestor folder
    // contains the whole repository too. Both name the whole tree.
    if (rel === '' || rel === '..' || rel.startsWith('../')) {
      const fromTarget = relative(target, root);
      if (fromTarget === '' || (!fromTarget.startsWith('..') && !isAbsolute(fromTarget))) {
        return '';
      }
    }
    return rel;
  });
  if (patterns.length === 0) return () => true;
  if (patterns.includes('')) return () => true;
  return (path) => patterns.some((pattern) => patternSelects(pattern, path));
}
export function runCheck(options) {
  if (options.mode === 'commit-msg') {
    return runCommitMessageCheck(options);
  }
  const isStdin = options.mode === 'stdin';
  const root = isStdin ? options.cwd : findRepoRoot(options.cwd);
  const config = options.config || loadConfig(root);
  const enabled = enabledRules(config);
  // A stdin diff names files relative to the repository root. Resolve `--path` from the
  // working folder against that same root, so running from a package subfolder still
  // selects its files; outside a repository the working folder is the best root we have.
  let scopeRoot = root;
  if (isStdin) {
    try {
      scopeRoot = findRepoRoot(options.cwd);
    } catch {
      scopeRoot = options.cwd;
    }
  }
  const inPaths = makePathFilter(scopeRoot, options.cwd, options.paths);
  const isChecked = (path) => inPaths(path) && !isIgnored(path, config) && getLanguage(path) !== null;

  let base = null;
  let baseMissing = false;
  let files;
  let commits = [];

  if (isStdin) {
    files = parseDiff(options.diffText || '').filter((file) => isChecked(file.path));
  } else if (options.mode === 'all') {
    files = getAllFiles(root, isChecked);
  } else if (options.mode === 'staged') {
    files = parseDiff(getDiffText(root, { mode: 'staged' })).filter((file) => isChecked(file.path));
  } else {
    requireCommits(root);
    if (options.baseSha) {
      base = findBaseFromSha(root, options.baseSha);
    } else if (options.ref) {
      base = findBase(root, options.ref);
    } else {
      const detected = defaultBaseRef(root);
      if (detected === null) {
        baseMissing = true;
      } else {
        base = findBase(root, detected);
      }
    }
    const diffText = getDiffText(root, { mode: 'branch', base: base ? base.sha : null });
    files = parseDiff(diffText).filter((file) => isChecked(file.path));
    // A branch run reads the diff, so a file that was never added was not checked at all.
    const seen = new Set(files.map((file) => file.path));
    files = [...files, ...getUntrackedFiles(root, isChecked).filter((file) => !seen.has(file.path))];
    commits = base ? getCommits(root, base.sha) : [];
  }

  // A generated Go file is named by a comment line, not by its path, so the skip comes after
  // the paths are known and the header has been read (#152).
  files = files.filter((file) => {
    if (getExtension(file.path) !== 'go') {
      return true;
    }
    const lines = options.mode === 'all' || isStdin ? file.lines : headerLines(root, file);
    return !hasGoGeneratedHeader(lines);
  });

  const hasOverrides = Boolean(config.overrides?.length);
  const findings = [];
  for (const file of files) {
    const sourceLines = options.mode !== 'all' && !isStdin && tracksMultilineStrings(getRuleExtension(file.path))
      ? readSourceLines(root, file.path, options.mode === 'staged')
      : null;
    const fileEnabled = hasOverrides ? enabledRules(config, file.path) : enabled;
    findings.push(...checkFile({ ...file, sourceLines }, fileEnabled));
  }
  // A commit outside the selected paths is not this package's business: its message is
  // scored only when it touched a selected file (codex P2 on #176).
  const hasPaths = (options.paths || []).length > 0;
  for (const commit of commits) {
    if (hasPaths && !getCommitFiles(root, commit.sha).some(inPaths)) {
      continue;
    }
    findings.push(...checkCommit(commit, enabled));
  }

  const addedLines = countScannedLines(files);
  const score = scoreFindings(findings, addedLines);
  return {
    base: base ? base.name : null,
    baseMissing,
    mode: options.mode,
    files: files.length,
    addedLines,
    findings,
    score: score.score,
    label: score.label,
    color: score.color,
  };
}
