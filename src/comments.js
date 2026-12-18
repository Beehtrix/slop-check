// Finds the comment part of a line, optionally carrying multiline string state.
// A marker counts only outside quotes and at the line start or after whitespace,
// so "https://x.io" and color: "#fff" are not comments.

const MARKERS = { slash: '//', hash: '#', dash: '--' };

// A line inside a /* ... */ block starts with `*` and then a space, another `*`, the `/`
// that closes it, or nothing. A `*` glued to a name or a paren is code: a pointer write
// such as `*out = 0` (#34).
export const BLOCK_LINE_STAR = /^\*(?:[\s*/]|$)/;
const SHELL_EXTENSIONS = new Set(['sh', 'bash', 'zsh']);
const POWERSHELL_EXTENSIONS = new Set(['ps1', 'psm1']);
const POWERSHELL_BLOCK = { open: '<#', close: '#>', nest: false };
const JULIA_BLOCK = { open: '#=', close: '=#', nest: true };
const HEREDOC_EXTENSIONS = new Set(['rb', ...SHELL_EXTENSIONS]);
// Ruby heredocs take no space after `<<`, since `a << b` is a shift. Shell allows one,
// and a backslash before the word, as in `cat << EOF` and `cat <<\EOF`.
const RUBY_HEREDOC = /^<<([-~]?)(?:'(\w+)'|"(\w+)"|([A-Za-z_]\w*))/;
const SHELL_HEREDOC = /^<<(-?)[ \t]*(?:'(\w+)'|"(\w+)"|\\?([A-Za-z_]\w*))/;
const BACKTICK_EXTENSIONS = new Set(['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'go']);

export function getBlockCommentSyntax(extension) {
  if (POWERSHELL_EXTENSIONS.has(extension)) {
    return POWERSHELL_BLOCK;
  }
  if (extension === 'jl') {
    return JULIA_BLOCK;
  }
  return null;
}

// Tracks block nesting where supported so inner close markers do not end an outer comment early.
function scanBlockComment(text, start, block, initialDepth = 1) {
  let depth = initialDepth;
  for (let i = start; i < text.length; i += 1) {
    if (block.nest && text.startsWith(block.open, i)) {
      depth += 1;
      i += block.open.length - 1;
    } else if (text.startsWith(block.close, i)) {
      depth -= 1;
      if (depth === 0) {
        return { closeAt: i, depth: 0 };
      }
      i += block.close.length - 1;
    }
  }
  return { closeAt: -1, depth };
}

export function tracksMultilineStrings(extension) {
  return extension === 'py' || extension === 'jl' || POWERSHELL_EXTENSIONS.has(extension)
    || BACKTICK_EXTENSIONS.has(extension) || HEREDOC_EXTENSIONS.has(extension);
}

const QUOTES = ['"', "'", '`'];
const JSX_EXTENSIONS = new Set(['jsx', 'tsx']);
const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'typeof',
  'void',
  'delete',
  'yield',
  'await',
  'instanceof',
  'in',
  'of',
]);

function cleanBlockComment(text) {
  return text.replace(/^\/\*+/, '').replace(/^\*+/, '').replace(/\*\/\s*$/, '').trim();
}

function isRegexStart(text, index) {
  let previous = index - 1;

  while (previous >= 0 && /\s/.test(text[previous])) {
    previous -= 1;
  }

  if (previous < 0) {
    return true;
  }

  const previousTwo = text.slice(
    Math.max(0, previous - 1),
    previous + 1
  );

  if (['&&', '||', '=>'].includes(previousTwo)) {
    return true;
  }

  if (['=', '(', ',', ':', '[', '!', '?', ';', '{'].includes(text[previous])) {
    return true;
  }

  const previousWord = text
    .slice(0, previous + 1)
    .match(/[A-Za-z_$][\w$]*$/)?.[0];

  if (!REGEX_PREFIX_KEYWORDS.has(previousWord)) {
    return false;
  }

  const beforeWord = previous - previousWord.length;

  return beforeWord < 0 || !/[\w$.]/.test(text[beforeWord]);
}

function skipRegexLiteral(text, start) {
  let inCharacterClass = false;

  for (let i = start + 1; i < text.length; i += 1) {
    const char = text[i];

    if (char === '\\') {
      i += 1;
      continue;
    }

    if (char === '[') {
      inCharacterClass = true;
      continue;
    }

    if (char === ']') {
      inCharacterClass = false;
      continue;
    }

    if (char === '/' && !inCharacterClass) {
      return i;
    }
  }

  return -1;
}

// A Rust lifetime such as 'a or 'static has no closing quote, so it is not
// the start of a character literal. A character literal such as 'a' or '/'
// does close, and still hides any marker inside it.
function isRustLifetime(text, index) {
  const match = /^'[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(index));
  return match !== null && text[index + match[0].length] !== "'";
}

// A `<<` that shifts bits instead of opening a heredoc: `a<<b` in Ruby, and anything
// inside `((...))` arithmetic in shell, such as `$((1<<n))`.
function isShift(text, index, extension) {
  if (extension === 'rb') {
    return /[\w)\]}]/.test(text[index - 1] || '');
  }
  const before = text.slice(0, index);
  return before.lastIndexOf('((') > before.lastIndexOf('))');
}

// Between the `>` that closes a tag and the next `<` is JSX text, where quotes and
// backticks are shown, not parsed (#181). A `>` that belongs to an operator (`=>`,
// `>=`, `>>`, `->`) closes no tag, and a `<` starts one only before a name, `/` or
// `>`, so `a < b` is a comparison (codex P2 on #184).
const JSX_TAG_START = /[\p{ID_Start}$_/>]/u;
const NOT_A_TAG_CLOSER = new Set(['=', '-', '!', '<', '>']);
// An identifier right before `<` makes it a TypeScript type argument
// (`Array.of<string>(...)`), not an element (codex P2 on #184).
const IDENTIFIER_CHAR = /[\w$]/;

// Characters that cannot appear in a tag's attribute list outside braces or a
// string. Their presence in a tag body makes it a comparison or a ternary
// (`a <b && b > 0`), not an element (codex P2 on #184).
const NOT_IN_A_TAG_BODY = new Set(['&', '|', '?', ';', '%']);

// Whether a `<T>` header starts in TypeScript type position: after `type X =`,
// inside a type literal/interface on the same line, or after a `:` annotation.
// Generic function types and call signatures need no comma or constraint.
function isTypeHeaderContext(text, open) {
  const line = text.slice(0, open);
  const trimmed = line.trimEnd();
  if (/\btype\s+[\w$]+\s*=\s*$/.test(trimmed) || trimmed.endsWith(':')) {
    return true;
  }
  const decl = /\b(?:type\s+[\w$]+\s*=\s*\{|interface\s+[\w$]+[^{]*\{)/.exec(line);
  if (!decl) {
    return false;
  }
  let depth = 1;
  for (const char of line.slice(decl.index + decl[0].length)) {
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
    }
  }
  return depth > 0;
}

// A TSX generic arrow header such as `<T,>(x: T) => ...` follows an expression
// start and ends in an arrow after its parenthesized parameters, so it is not a tag.
// A generic function type (`type F = <T>(x: T) => T`) or call signature
// (`type F = { <T>(x: T): T }`) in type position is also not a tag (codex P2 on #184).
function isGenericArrowHeader(text, open) {
  const before = text.slice(0, open).trimEnd();
  const typeContext = isTypeHeaderContext(text, open);
  if (before !== '' && !typeContext && !/[=(,:;!?&|[{]$/.test(before) && !/\breturn$/.test(before)) {
    return false;
  }
  let depth = 0;
  let quote = null;
  let close = -1;
  for (let i = open; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (QUOTES.includes(char)) {
      quote = char;
    } else if (char === '<') {
      depth += 1;
    } else if (char === '>') {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) {
    return false;
  }
  const header = text.slice(open + 1, close);
  if (!/^[A-Za-z_$][\w$]*/.test(header) || (!typeContext && !/[=,]|\bextends\b/.test(header))) {
    return false;
  }
  let i = close + 1;
  while (text[i] === ' ') {
    i += 1;
  }
  if (text[i] !== '(') {
    return false;
  }
  let parens = 0;
  quote = null;
  for (; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (QUOTES.includes(char)) {
      quote = char;
    } else if (char === '(') {
      parens += 1;
    } else if (char === ')') {
      parens -= 1;
      if (parens === 0) {
        i += 1;
        break;
      }
    }
  }
  while (text[i] === ' ') {
    i += 1;
  }
  return text.startsWith('=>', i) || (typeContext && text[i] === ':');
}

// Reads a tag that starts at `open`, such as `<p>`, `<br />` or `</p>`. A `>` of an
// operator, a comparison, or a type argument closes no tag, so that case is null.
function readJsxTag(text, open, insideText = false) {
  const next = text[open + 1] ?? '';
  // Only an opening tag can be a type argument (`Array.of<string>`); a closing one
  // always ends an element, even right after a word (codex P2 on #184).
  const afterIdentifier = next !== '/' && open > 0 && IDENTIFIER_CHAR.test(text[open - 1]);
  // A colon before `<` in rendered JSX text is text, not a TypeScript type position
  // (`<p>Signature: <code>...`), so do not apply the type-header shortcut there.
  if (!JSX_TAG_START.test(next) || afterIdentifier || (!insideText && isGenericArrowHeader(text, open))) {
    return null;
  }
  const close = text.indexOf('>', open + 1);
  if (close === -1 || NOT_A_TAG_CLOSER.has(text[close - 1]) || isOperatorBody(text, open + 1, close)) {
    return null;
  }
  return {
    end: close,
    closing: next === '/',
    selfClosing: text[close - 1] === '/',
  };
}

// Whether the body of a supposed tag holds an operator. A brace expression and a
// quoted attribute value may hold any of them, so both are skipped.
function isOperatorBody(text, from, to) {
  let quote = null;
  for (let i = from; i < to; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (QUOTES.includes(char)) {
      quote = char;
    } else if (char === '{') {
      i = skipJsxExpression(text, i) - 1;
    } else if (NOT_IN_A_TAG_BODY.has(char)) {
      return true;
    }
  }
  return false;
}

// The index after the `}` that closes the expression opened at `open`, where
// braces and quotes nest (codex P2 on #184).
function skipJsxExpression(text, open) {
  let depth = 0;
  let quote = null;
  const interpolation = [];
  for (let i = open; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') {
        i += 1;
      } else if (quote === '`' && text.startsWith('${', i)) {
        interpolation.push(1);
        i += 1;
        quote = null;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (interpolation.length > 0) {
      const last = interpolation.length - 1;
      if (char === '{') {
        interpolation[last] += 1;
        continue;
      }
      if (char === '}') {
        interpolation[last] -= 1;
        if (interpolation[last] === 0) {
          interpolation.pop();
          quote = '`';
        }
        continue;
      }
    }
    if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) {
        return text.length;
      }
      i = end + 1;
      continue;
    }
    if (char === '/' && text[i + 1] === '/') {
      return text.length;
    }
    if (char === '/' && isRegexStart(text, i)) {
      const regexEnd = skipRegexLiteral(text, i);
      if (regexEnd !== -1) {
        i = regexEnd;
        continue;
      }
    }
    if (QUOTES.includes(char)) {
      quote = char;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return text.length;
}

// Walks the line from its start so a `<` inside a JavaScript string is not read as
// a tag: `const tag = "<span>"; // Let me check` keeps its comment (codex P2 on #184).
// The walk also tells a text quote from a string opener, so an apostrophe in JSX text
// does not open a string that eats the rest of the line (codex P2 on #184).
function isJsxText(text, index) {
  // Each open element is one entry, so closing a child returns to its parent's
  // text instead of ending it (codex P2 on #184).
  const open = [];
  let quote = null;

  for (let i = 0; i < index; i += 1) {
    const char = text[i];

    if (quote) {
      if (char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }

    // A block comment in JavaScript is a comment, not JSX text: `<p>` inside it must
    // not open an element and hide a real comment later on the line (codex P2 on
    // #184). Inside open JSX text a `/*` is rendered text, not a JavaScript comment.
    if (open.length === 0 && char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) {
        break;
      }
      i = end + 1;
      continue;
    }

    if (open.length > 0) {
      if (char === '{') {
        const end = skipJsxExpression(text, i);
        // `{` switches back to JavaScript, so positions inside the expression are
        // not JSX text (codex P2 on #184).
        if (index < end) {
          return false;
        }
        i = end - 1;
        continue;
      }
      if (char === '<') {
        const tag = readJsxTag(text, i, true);
        if (tag) {
          // A position inside a tag is not text, even for a child element.
          if (index <= tag.end) {
            return false;
          }
          i = tag.end;
          if (tag.closing) {
            open.pop();
          } else if (!tag.selfClosing) {
            open.push(true);
          }
        }
      }
      continue;
    }

    if (QUOTES.includes(char)) {
      quote = char;
    } else if (char === '<') {
      const tag = readJsxTag(text, i);
      if (tag) {
        if (index <= tag.end) {
          return false;
        }
        i = tag.end;
        if (!tag.closing && !tag.selfClosing) {
          open.push(true);
        }
      }
    }
  }

  // A `{` at this position opens a JavaScript expression inside JSX children;
  // keep that opener in the extracted code stream (codex P2 on #184).
  return open.length > 0 && text[index] !== '{';
}

function findInlineMarker(text, marker, extension, state, code) {
  let quote = state?.quote ?? null;
  // Each open ${...} expression has its own brace depth; a nested template
  // can start another expression before the outer one ends.
  const interpolation = state?.interpolation;
  let continuedQuote = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (quote) {
      // A backslash is plain text in a Go raw string and in shell single quotes.
      const literal = (extension === 'go' && quote === '`') || (quote === "'" && SHELL_EXTENSIONS.has(extension));
      if (char === '\\' && !literal) {
        continuedQuote = i === text.length - 1;
        i += 1;
      } else if (text.startsWith(quote, i)) {
        i += quote.length - 1;
        quote = null;
      } else if (interpolation && quote === '`' && BACKTICK_EXTENSIONS.has(extension) && extension !== 'go' && text.startsWith('${', i)) {
        interpolation.push(1);
        i += 1;
        quote = null;
      }
      continue;
    }

    if (interpolation?.length) {
      const last = interpolation.length - 1;
      if (char === '{') {
        interpolation[last] += 1;
      } else if (char === '}') {
        interpolation[last] -= 1;
        if (interpolation[last] === 0) {
          interpolation.pop();
          quote = '`';
        }
      }
    }

    if (state && HEREDOC_EXTENSIONS.has(extension)) {
      if (char === '\\') {
        i += 1;
        continue;
      }
      if (text.startsWith('<<', i) && text[i - 1] !== '<' && text[i + 2] !== '<' && !isShift(text, i, extension)) {
        const match = (extension === 'rb' ? RUBY_HEREDOC : SHELL_HEREDOC).exec(text.slice(i));
        if (match) {
          state.heredocs.push({ word: match[2] || match[3] || match[4], indent: match[1] });
          i += match[0].length - 1;
          continue;
        }
      }
    }

    // Recognized JSX text is shown to the user, not executed, so it is not code
    // either. Skip it before the quote and code paths, so a backtick in text opens
    // no template and a call-looking string in text never reaches the rules (#181,
    // codex P2 on #184). A text node that spills onto the next line has no tag on
    // that line to prove it, so the skipped backtick is remembered until its
    // partner is skipped too.
    if (JSX_EXTENSIONS.has(extension) && isJsxText(text, i)) {
      if (state && char === '`') {
        state.jsxBacktick = !state.jsxBacktick;
      }
      continue;
    }

    if (QUOTES.includes(char)) {
      code?.push('""');
      if (char === "'" && extension === 'rs' && isRustLifetime(text, i)) {
        continue;
      }
      if (char === '`' && state?.jsxBacktick) {
        state.jsxBacktick = false;
        continue;
      }
      const triple = char.repeat(3);
      if (state && extension === 'py' && char !== '`' && text.startsWith(triple, i)) {
        quote = triple;
        i += 2;
      } else {
        quote = char;
        if (state) {
          state.jsxBacktick = false;
        }
      }
      continue;
    }

    const startsHere = text.startsWith(marker, i);
    const afterSpace = i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t';

    // In shell, # inside a word (including $#) is not a comment marker.
    const shellWord = HEREDOC_EXTENSIONS.has(extension) && extension !== 'rb'
      && !afterSpace && !/[;|&()<>]/.test(text[i - 1]);
    // A comment the rules do not read can still contain a delimiter we must ignore.
    if (startsHere && !shellWord && (afterSpace || state)) {
      if (state) {
        state.quote = null;
      }
      return afterSpace ? i : -1;
    }

    if (state && marker === '//' && text.startsWith('/*', i)) {
      code?.push(' ');
      const end = text.indexOf('*/', i + 2);
      if (end === -1) {
        state.inBlock = true;
        break;
      }
      i = end + 1;
      continue;
    }

    if (marker === '//' && extension !== 'go' && char === '/' && isRegexStart(text, i)) {
      const regexEnd = skipRegexLiteral(text, i);

      if (regexEnd !== -1) {
        code?.push('""');
        i = regexEnd;
        continue;
      }
    }
    code?.push(char);
  }

  if (state) {
    // Ruby quotes stay on one line: a quote in a regex such as /["']/ would otherwise
    // hide every comment below it. Shell strings have no such literal, so they carry.
    const multiline = (quote && SHELL_EXTENSIONS.has(extension))
      || (quote === '`' && BACKTICK_EXTENSIONS.has(extension)) || quote?.length === 3;
    state.quote = multiline || (code && continuedQuote) ? quote : null;
  }
  return -1;
}

function lastNonEmpty(items) {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (items[i] !== '') {
      return items[i];
    }
  }
  return '';
}

function scanHashLine(text, extension, state) {
  const block = getBlockCommentSyntax(extension);
  const isPowerShell = POWERSHELL_EXTENSIONS.has(extension);
  let quote = state?.quote ?? null;
  let blockDepth = state?.blockDepth ?? 0;
  const comments = [];
  const codeParts = [];
  let codeStart = 0;
  let sawBlock = false;
  let i = 0;

  if (blockDepth > 0) {
    const { closeAt, depth } = scanBlockComment(text, 0, block, blockDepth);
    if (closeAt === -1) {
      if (state) {
        state.blockDepth = depth;
      }
      const comment = text.trim();
      return { comment, comments: [comment], codeText: '', isCommentLine: true, sawBlock: true };
    }
    const before = text.slice(0, closeAt).trim();
    if (before !== '') {
      comments.push(before);
    }
    sawBlock = true;
    blockDepth = 0;
    i = closeAt + block.close.length;
    codeStart = i;
  }

  for (; i < text.length; i += 1) {
    const char = text[i];

    if (quote) {
      // Backslash is plain text in PowerShell strings; double-quoted strings escape with backtick.
      const literal = quote === "'" && isPowerShell;
      const escapeChar = isPowerShell && quote === '"' ? '`' : '\\';
      if (char === escapeChar && !literal) {
        i += 1;
      } else if (text.startsWith(quote, i)) {
        i += quote.length - 1;
        quote = null;
      }
      continue;
    }

    // PowerShell uses backtick as its escape character rather than a quote delimiter.
    if (isPowerShell && char === '`') {
      i += 1;
      continue;
    }

    if (QUOTES.includes(char)) {
      // In Julia, ' right after a value, bracket, or transpose is transpose rather than a char literal.
      if (char === "'" && extension === 'jl' && /[\w)\]}']/.test(text[i - 1] || '')) {
        continue;
      }
      const triple = char.repeat(3);
      if (state && extension === 'jl' && char !== "'" && text.startsWith(triple, i)) {
        quote = triple;
        i += 2;
      } else {
        quote = char;
      }
      continue;
    }

    if (text.startsWith(block.open, i)) {
      codeParts.push(text.slice(codeStart, i));
      const { closeAt, depth } = scanBlockComment(text, i + block.open.length, block, 1);
      sawBlock = true;
      if (closeAt === -1) {
        const inner = text.slice(i + block.open.length).trim();
        if (inner !== '') {
          comments.push(inner);
        }
        blockDepth = depth;
        codeStart = text.length;
        break;
      }
      const inner = text.slice(i + block.open.length, closeAt).trim();
      if (inner !== '') {
        comments.push(inner);
      }
      i = closeAt + block.close.length - 1;
      codeStart = i + 1;
      continue;
    }

    if (char === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
      codeParts.push(text.slice(codeStart, i));
      const inlineText = text.slice(i + 1).replace(/^[/#-]+/, '').trim();
      comments.push(inlineText);
      codeStart = text.length;
      quote = null;
      break;
    }
  }

  if (codeStart < text.length) {
    codeParts.push(text.slice(codeStart));
  }
  if (state) {
    state.quote = quote?.length === 3 ? quote : null;
    state.blockDepth = blockDepth;
  }

  const codeText = codeParts.join(' ').trim();
  const hasCode = codeText !== '';
  const comment = comments.length > 0 ? lastNonEmpty(comments) : (sawBlock && !hasCode ? '' : null);
  const isCommentLine = !hasCode && (comments.length > 0 || sawBlock);
  return { comment, comments, codeText, isCommentLine, sawBlock };
}

export function readHashBlockLine(text, extension, state) {
  const trimmed = text.trimStart();
  if (!state.quote && !state.blockDepth && trimmed.startsWith('#!')) {
    return { comment: null, isCommentLine: false, isDoc: false };
  }
  const { comment, comments, codeText, isCommentLine, sawBlock } = scanHashLine(trimmed, extension, state);
  const entry = { comment, comments, isCommentLine, isDoc: false };
  if (sawBlock && !isCommentLine) {
    entry.text = codeText;
  }
  return entry;
}

export function getComment(text, style, extension = '', state = null) {
  const trimmed = text.trimStart();

  if (style === 'slash' && !state?.quote) {
    const endTrimmed = trimmed.trimEnd();
    if (endTrimmed.startsWith('{/*') && endTrimmed.endsWith('*/}')) {
      return cleanBlockComment(endTrimmed.slice(1, -1).trim());
    }
    if (trimmed.startsWith('/*') || BLOCK_LINE_STAR.test(trimmed)) {
      return cleanBlockComment(trimmed);
    }
  }
  if (style === 'hash' && !state?.quote && !state?.blockDepth && trimmed.startsWith('#!')) {
    return null;
  }
  if (style === 'hash' && getBlockCommentSyntax(extension)) {
    return scanHashLine(trimmed, extension, state).comment;
  }

  const marker = MARKERS[style];
  const index = findInlineMarker(trimmed, marker, extension, state);
  if (index === -1) {
    return null;
  }
  // Zig `//!` is a doc comment, so its `!` is dropped. Other languages keep their reading.
  const leading = style === 'slash' && extension === 'zig' ? /^[/!#-]+/ : /^[/#-]+/;
  return trimmed.slice(index + marker.length).replace(leading, '').trim();
}

// Unlike comment text, code can resume on the same line after a block comment.
export function readJavaScriptCode(lines, extension) {
  let state;
  return lines.map(({ number, text }, index) => {
    if (number !== lines[index - 1]?.number + 1) {
      state = { quote: null, interpolation: [], inBlock: false };
    }
    if (state.inBlock) {
      const end = text.indexOf('*/');
      if (end === -1) {
        return '';
      }
      text = text.slice(end + 2);
      state.inBlock = false;
    }
    const code = state.quote ? ['""'] : [];
    findInlineMarker(text, '//', extension, state, code);
    return code.join('');
  });
}
