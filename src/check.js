// Runs the enabled rules over one file's added lines.

import { BLOCK_LINE_STAR, getBlockCommentSyntax, getComment, readHashBlockLine, readJavaScriptCode, tracksMultilineStrings } from './comments.js';
import { getLanguage, getRuleExtension, isExampleFile, isTestFile } from './languages.js';
import { RULES, withoutJsxTextLines } from './rules.js';

// Very long lines are almost always minified or generated code.
export const MAX_LINE_LENGTH = 1000;
const IGNORE_MARKER = 'slop-check-ignore';
const KNOWN_RULE_IDS = new Set(RULES.map((rule) => rule.id));
// Stops before `-->` so an HTML comment closing without a space keeps the last rule id.
const RULE_WORD = String.raw`([a-z0-9]+(?:-[a-z0-9]+)*)(?=-->|$|[^a-z0-9-])`;
const FIRST_RULE_WORD = new RegExp(`^\\s+${RULE_WORD}`);
const NEXT_RULE_WORD = new RegExp(`^(?:(\\s*,\\s*)|(\\s+))${RULE_WORD}`);

function ignoredRulesFor(text) {
  const idx = text.indexOf(IGNORE_MARKER);
  if (idx === -1) {
    return null;
  }
  let rest = text.slice(idx + IGNORE_MARKER.length);
  const first = FIRST_RULE_WORD.exec(rest);
  if (!first || !KNOWN_RULE_IDS.has(first[1])) {
    return 'all';
  }
  const ids = new Set([first[1]]);
  rest = rest.slice(first[0].length);
  // An unknown word after a comma is skipped, so a typo does not end the list. A space after
  // that word ends it, so a note such as `empty-catch, the debug-leftover is fine` names no rule.
  let afterUnknown = false;
  while (true) {
    const next = NEXT_RULE_WORD.exec(rest);
    if (!next) {
      break;
    }
    const afterComma = Boolean(next[1]);
    if (afterUnknown && !afterComma) {
      break;
    }
    if (!KNOWN_RULE_IDS.has(next[3])) {
      if (!afterComma) {
        break;
      }
      afterUnknown = true;
    } else {
      afterUnknown = false;
      ids.add(next[3]);
    }
    rest = rest.slice(next[0].length);
  }
  return ids;
}

function commentOf(text, style, extension, state) {
  return style === 'text' ? null : getComment(text, style, extension, state);
}

function cleanBlockLine(text) {
  return text.trim().replace(/^\/?\*+/, '').replace(/\*\/\s*$/, '').trim();
}

// The `*` that starts a line, after its indent. Only this one is blanked: a later `*`
// on the line (`* quantity * 2`) is part of the code. A space keeps the columns.
const LEADING_STAR = /^(\s*)\*/;

const PERL_EXTENSIONS = new Set(['pl', 'pm']);
const POD_START = /^=[A-Za-z]/;
const POD_END = /^=cut(?:\s|$)/;
const PERL_END = /^__(?:END|DATA)__[ \t]*$/;

const PYTHON_HEADER = /^(?:async\s+def|def|class)\b/;
const DOCSTRING_OPEN = /^[rRuU]?("""|''')/;
const DOCTEST_PROMPT = /^>>>(?:\s|$)/;
const DOCTEST_CONTINUATION = /^\.\.\.(?:\s|$)/;

function bracketDepth(code) {
  const bare = code.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '');
  return (bare.match(/[([{]/g) || []).length - (bare.match(/[)\]}]/g) || []).length;
}

// Python explains itself in docstrings, not only `#` comments (#38). A triple-quoted
// string right after a `def` or `class` header, or at the top of a module, is read as
// a comment, so the comment rules see it. Doctest lines (`>>>`, and `...` right after
// one) inside it are documentation, so code rules skip them. Any other triple-quoted
// string stays code.
// Returns a step function: the entry for a docstring line, or null for any other line.
function pythonDocstrings() {
  let quote = null;
  let allowed = false;
  let header = false;
  let depth = 0;
  let example = false;
  // A `...` line continues a doctest only right below a `>>>` line; elsewhere it is
  // prose, such as "... rest of the class remains the same".
  function docstringEntry(text) {
    const trimmed = text.trim();
    example = DOCTEST_PROMPT.test(trimmed) || (example && DOCTEST_CONTINUATION.test(trimmed));
    if (trimmed === '' || example) {
      return { comment: null, isCommentLine: false, isDoc: true };
    }
    return { comment: trimmed, isCommentLine: true, isDoc: false, isDocstring: true };
  }

  return (line, contiguous, trimmed, inString) => {
    if (!contiguous) {
      quote = null;
      header = false;
      example = false;
      allowed = line.number === 1;
    }
    if (quote) {
      const end = line.text.indexOf(quote);
      if (end !== -1) {
        quote = null;
      }
      return docstringEntry(end === -1 ? line.text : line.text.slice(0, end));
    }
    if (inString) {
      allowed = false;
      return null;
    }
    const open = allowed ? DOCSTRING_OPEN.exec(trimmed) : null;
    if (open) {
      const rest = trimmed.slice(open[0].length);
      const end = rest.indexOf(open[1]);
      quote = end === -1 ? open[1] : null;
      allowed = false;
      return docstringEntry(end === -1 ? rest : rest.slice(0, end));
    }
    // Blank and `#` lines keep a docstring allowed below them. A header ends where its
    // brackets close; it may span lines, and `class A: pass` holds its body on one line.
    if (trimmed !== '' && !trimmed.startsWith('#')) {
      const code = trimmed.replace(/\s+#.*$/, '');
      if (PYTHON_HEADER.test(trimmed)) {
        header = true;
        depth = 0;
      }
      allowed = false;
      if (header) {
        depth += bracketDepth(code);
        if (depth <= 0) {
          header = false;
          allowed = code.endsWith(':');
        }
      }
    }
    return null;
  };
}

// Works out which lines are comments, following /* ... */ blocks across lines so
// code examples inside doc comments are not read as code. For Perl files, also
// marks POD blocks (=word ... =cut) and lines at/after __END__ or __DATA__ as
// documentation so code rules skip them. For Python, reads docstrings as comments.
function readComments(lines, style, extension = '') {
  const result = [];
  const isPerl = PERL_EXTENSIONS.has(extension);
  const docstring = extension === 'py' ? pythonDocstrings() : null;
  const block = style === 'hash' ? getBlockCommentSyntax(extension) : null;
  const tracksStrings = tracksMultilineStrings(extension);
  let stringState = null;
  let inBlock = false;
  let inPod = false;
  let inEnd = false;
  let previousNumber = null;

  for (const line of lines) {
    const contiguous = previousNumber !== null && line.number === previousNumber + 1;
    if (!contiguous) {
      inBlock = false;
      inPod = false;
      stringState = tracksStrings ? { quote: null, interpolation: [], inBlock: false, heredocs: [], blockDepth: 0 } : null;
    }
    const above = result[result.length - 1];
    const afterCode = contiguous && above.comment === null && !above.isDoc;
    previousNumber = line.number;
    const trimmed = line.text.trim();

    if (stringState?.heredocs.length) {
      const { word, indent } = stringState.heredocs[0];
      let terminator = line.text;
      if (indent && extension === 'rb') {
        terminator = terminator.replace(/^[ \t]*/, '');
      } else if (indent === '-') {
        terminator = terminator.replace(/^\t*/, '');
      }
      if (terminator === word) {
        stringState.heredocs.shift();
      }
      result.push({ comment: null, isCommentLine: false, isDoc: false });
      continue;
    }

    const inString = Boolean(stringState?.quote);
    const docstringLine = docstring && docstring(line, contiguous, trimmed, inString);
    if (docstringLine) {
      result.push(docstringLine);
      continue;
    }

    if (isPerl) {
      if (inEnd) {
        result.push({ comment: null, isCommentLine: false, isDoc: true });
        continue;
      }
      if (inPod) {
        result.push({ comment: null, isCommentLine: false, isDoc: true });
        if (POD_END.test(line.text)) {
          inPod = false;
        }
        continue;
      }
      if (PERL_END.test(line.text)) {
        inEnd = true;
        result.push({ comment: null, isCommentLine: false, isDoc: true });
        continue;
      }
      if (POD_START.test(line.text)) {
        inPod = !POD_END.test(line.text);
        result.push({ comment: null, isCommentLine: false, isDoc: true });
        continue;
      }
    }

    if (block) {
      result.push(readHashBlockLine(line.text, extension, stringState));
      continue;
    }

    if (inBlock) {
      result.push({ comment: cleanBlockLine(line.text), isCommentLine: true, isDoc: false });
      inBlock = !trimmed.includes('*/');
      continue;
    }
    if (!inString && style === 'slash' && trimmed.startsWith('/*')) {
      inBlock = !trimmed.slice(2).includes('*/');
    }

    // Outside a tracked block, a `*` line right below plain code continues that code
    // (`price` then `* quantity`), since a comment block would have opened above it (#34).
    // With no code line above, it may sit inside a block the change did not touch.
    const starIsCode = style === 'slash' && afterCode && trimmed.startsWith('*') && !trimmed.startsWith('*/');
    const comment = commentOf(starIsCode ? line.text.replace(LEADING_STAR, '$1 ') : line.text, style, extension, stringState);
    if (stringState?.inBlock) {
      inBlock = true;
      stringState.inBlock = false;
    }
    const markers = { slash: ['//', '/*'], hash: ['#'], dash: ['--'], text: [] }[style];
    const startsWithMarker = !inString && (markers.some((marker) => trimmed.startsWith(marker))
      || (style === 'slash' && !starIsCode && BLOCK_LINE_STAR.test(trimmed)));
    result.push({ comment, isCommentLine: comment !== null && startsWithMarker, isDoc: false });
  }
  return result;
}

// Rules that read a block (a Ruby rescue with blank lines in it) need more than one
// line below. Only lines this change also added, in an unbroken run, are returned.
const LOOKAHEAD_LINES = 4;

function readLookahead(lines, comments, index) {
  const result = [];
  let expected = lines[index].number + 1;
  for (let i = index + 1; i < lines.length && result.length < LOOKAHEAD_LINES; i += 1) {
    if (lines[i].number !== expected) {
      break;
    }
    result.push({ number: lines[i].number, text: lines[i].text, ...comments[i] });
    expected += 1;
  }
  return result;
}

const RUST_TEST_ATTR = /^#\[(?:cfg\(test\)\]|(?:[A-Za-z_][A-Za-z0-9_]*::)*test\s*(?:\(|\]))/;

// Blanks Rust string and char literals and cuts a line comment, so only real braces are
// counted. A lifetime such as `'a` has no closing quote and is left alone.
function rustBraceCode(text) {
  return text
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\(?:u\{[0-9a-fA-F]+\}|.)|[^'\\])'/g, "''")
    .split('//')[0];
}

// Rust keeps unit tests next to the code, in an item under `#[cfg(test)]` (#148),
// `#[test]`, or a runner attribute like `#[tokio::test]` (#170). Marks the lines from
// that attribute to the item's closing brace, or to its `;` when it has no body
// (`mod tests;`). A gap in the line numbers hides the item's end, so it stops there.
function findRustTestLines(lines, comments) {
  const marked = new Set();
  let active = false;
  let opened = false;
  let depth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (active && lines[i].number !== lines[i - 1].number + 1) {
      active = false;
    }
    const code = comments[i].isCommentLine ? '' : rustBraceCode(lines[i].text);
    if (!active) {
      if (!RUST_TEST_ATTR.test(code.trim())) {
        continue;
      }
      active = true;
      opened = false;
      depth = 0;
    }
    marked.add(i);
    for (const char of code) {
      if (char === '{') {
        depth += 1;
        opened = true;
      } else if (char === '}') {
        depth -= 1;
      } else if (char === ';' && !opened) {
        active = false;
        break;
      }
      if (opened && depth === 0) {
        active = false;
        break;
      }
    }
  }
  return marked;
}

function readAddedLineData(file, info, needsCode) {
  const useSource = file.sourceLines && file.lines.every(({ number, text }) => file.sourceLines[number - 1]?.text === text);
  const lines = useSource ? file.sourceLines : file.lines;
  // Unchanged lines supply lexical context, but are not passed to the rules.
  const data = readComments(lines, info.style, info.extension);
  if (needsCode) {
    const code = readJavaScriptCode(lines, info.extension);
    const jsxCode = withoutJsxTextLines(code, info.extension);
    for (let i = 0; i < lines.length; i += 1) {
      data[i].code = code[i];
      data[i].jsxCode = jsxCode[i];
    }
  }
  return useSource ? file.lines.map(({ number }) => data[number - 1]) : data;
}

export function checkFile(file, enabled) {
  const language = getLanguage(file.path);
  if (!language) {
    return [];
  }

  const info = {
    path: file.path,
    style: language.style,
    extension: getRuleExtension(file.path),
    isTest: isTestFile(file.path),
    isExample: isExampleFile(file.path),
  };
  const docInfo = { ...info, style: 'text' };
  const rules = RULES.filter((rule) => rule.scope === 'line' && enabled.has(rule.id) && rule.appliesTo(info));
  const docRules = rules.filter((rule) => rule.appliesTo(docInfo));
  const comments = readAddedLineData(file, info, rules.some((rule) => rule.needsCode));
  const testInfo = { ...info, isTest: true };
  const testRules = rules.filter((rule) => rule.appliesTo(testInfo));
  const testLines = info.extension === 'rs' && !info.isTest ? findRustTestLines(file.lines, comments) : new Set();
  const findings = [];

  for (let i = 0; i < file.lines.length; i += 1) {
    const line = file.lines[i];
    const ignored = ignoredRulesFor(line.text);
    if (line.text.length > MAX_LINE_LENGTH || ignored === 'all') {
      continue;
    }

    // A rule may only look ahead at a line this change also added, right below.
    const following = file.lines[i + 1];
    let next = null;
    if (following && following.number === line.number + 1) {
      next = { number: following.number, text: following.text, ...comments[i + 1] };
    }

    const previous = file.lines[i - 1];
    // A `#` comment right below a docstring starts its own comment; it does not
    // continue the docstring.
    const belowDocstring = i > 0 && comments[i - 1].isDocstring && !comments[i].isDocstring;
    const previousIsComment = Boolean(previous && previous.number === line.number - 1 && comments[i - 1].isCommentLine && !belowDocstring);
    let activeInfo = comments[i].isDoc ? docInfo : info;
    let activeRules = comments[i].isDoc ? docRules : rules;
    if (testLines.has(i)) {
      activeInfo = testInfo;
      activeRules = testRules;
    }
    const baseCtx = { text: line.text, ...comments[i], previousIsComment, next, lookahead: readLookahead(file.lines, comments, i), file: activeInfo };
    const lineComments = comments[i].comments;
    const contexts = lineComments && lineComments.length > 1
      ? lineComments.map((comment) => ({ ...baseCtx, comment }))
      : [baseCtx];
    for (const rule of activeRules) {
      if (ignored && ignored.has(rule.id)) {
        continue;
      }
      if (contexts.some((ctx) => rule.check(ctx))) {
        findings.push({ rule: rule.id, weight: rule.weight, message: rule.message, file: file.path, line: line.number });
      }
    }
  }

  return findings;
}

// Commit messages are plain text, so only rules that also read markdown apply,
// plus the commit-only rules.
const COMMIT_TEXT = { path: '', style: 'text', extension: '', isTest: false, isExample: false };

export function checkCommit(commit, enabled) {
  const rules = RULES.filter((rule) => {
    if (!enabled.has(rule.id)) {
      return false;
    }
    return rule.scope === 'commit' || rule.appliesTo(COMMIT_TEXT);
  });
  const findings = [];

  for (const text of commit.message.split('\n')) {
    const ignored = ignoredRulesFor(text);
    if (ignored === 'all') {
      continue;
    }
    const ctx = { text, comment: null, isCommentLine: false, previousIsComment: false, next: null, file: COMMIT_TEXT };
    for (const rule of rules) {
      if (ignored && ignored.has(rule.id)) {
        continue;
      }
      if (rule.check(ctx)) {
        findings.push({ rule: rule.id, weight: rule.weight, message: rule.message, commit: commit.sha.slice(0, 7) });
      }
    }
  }

  return findings;
}
