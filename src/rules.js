// Every rule slop-check knows. Each rule looks at one added line (or one line of a
// commit message) and answers yes or no. Weights: high 5, medium 3, low 1.

export const EM_DASH = String.fromCharCode(0x2014);

const HIGH = 5;
const MEDIUM = 3;
const LOW = 1;

const TYPESCRIPT_EXTENSIONS = ['ts', 'tsx', 'mts', 'cts'];
const JAVASCRIPT_EXTENSIONS = ['js', 'jsx', 'mjs', 'cjs', ...TYPESCRIPT_EXTENSIONS];

// A test that cannot fail tests nothing (#186). The assertions name the literal
// `true`; `expect(result).toBe(true)` and `assert result` compare a real value
// and stay clean, and `it.todo` is Jest's own way to list a planned test.
// A quoted name may hold escapes, but the two alternatives must not both eat a
// backslash or a long escaped name backtracks exponentially (codex P1 on #199).
const PLACEHOLDER_TEST_ASSERTIONS = [
  // The matcher argument has to be the whole `true` literal: `true?` also matched a
  // variable named `tru`, which can be false (codex P2 on #199).
  /\b(?:expect|assert)\s*\(\s*true\s*\)\.(?:toBe|toEqual|toBeTruthy)\s*\(\s*true\s*\)/,
  /\bexpect\s*\(\s*true\s*\)\.toBeTruthy\s*\(\s*\)/,
];

// The tracked code view replaces string titles with `""`; a template title with `${...}`
// keeps interpolation tokens after that placeholder until the closing `}`. Bound the
// title scan so it cannot cross the separator into the test body (codex P2 on #199).
const EMPTY_TEST_CALLBACK = /^\s*(?:async\s*)?(?:\(\s*\)\s*=>\s*\{\s*\}|function\s*\(\s*\)\s*\{\s*\})\s*,?\s*\)/;

function hasPlaceholderTestCall(code) {
  for (const match of code.matchAll(/\b(?:it|test|specify)\s*\(\s*/g)) {
    const start = match.index + match[0].length;
    if (!code.startsWith('""', start)) {
      continue;
    }
    let depth = 0;
    let separator = -1;
    for (let i = start + 2; i < code.length; i += 1) {
      const char = code[i];
      if (char === '"' && code[i + 1] === '"') {
        i += 1;
        continue;
      }
      if (char === '(' || char === '[' || char === '{') {
        depth += 1;
      } else if (char === ')' || char === ']' || char === '}') {
        if (depth === 0) {
          if (char === ')') {
            break;
          }
          continue;
        }
        depth -= 1;
      } else if (char === ',' && depth === 0) {
        separator = i;
        break;
      }
    }
    if (separator !== -1 && EMPTY_TEST_CALLBACK.test(code.slice(separator + 1))) {
      return true;
    }
  }
  return false;
}

// Python: a body that is only `assert True`, or a one-line test that only
// `pass`es. Both are read in test files only, where the corpus shows them, so a
// control-flow `assert True` in ordinary code stays quiet.
const PLACEHOLDER_TEST_LINES = [
  /^\s*assert True\s*$/,
  /^\s*def test_\w*\s*\([^)]*\)\s*(?:->\s*[^:]+)?:\s*pass\s*$/,
];

const PLACEHOLDER_CODE = [
  /^(?:\.{3}|…)\s*[([]?\s*(?:existing|rest of|remaining|other|previous|unchanged|keep (?:the )?rest)\b/i,
  // The same leftover worded as a sentence or a bracketed tag (#36). The sentence must end
  // after "the same" or "unchanged", so "rest of the code runs after login" stays quiet.
  /^(?:the\s+)?rest of (?:the|this|your)\s+(?:code|file|component|function|implementation|class|module|method|logic|body|script|page|template)\s+(?:remains|stays|is|are)\s+(?:the same|unchanged|as[- ]is|as before)\s*[.)]?$/i,
  /^[([]\s*(?:(?:\.{3}|…)\s*)?(?:existing|previous|unchanged|other|remaining) code\s*(?:(?:\.{3}|…)\s*)?[)\]]$/i,
  /^todo:?\s*implement(?:\s+(?:this|me|it|here))?\s*\.?$/i,
  /\byour code (?:goes )?here\b/i,
  /\bimplementation goes here\b/i,
];

const DEBUG_OUTPUT = [
  /^\s*debugger\s*;?\s*$/,
  /\bbreakpoint\(\)/,
  /\bpdb\.set_trace\(\)/,
  /\bconsole\.debug\(/,
  /\bconsole\.log\(\s*(['"`])[A-Za-z]\w*:\s*\1\s*,/,
  /\bconsole\.log\(\s*(['"`])[^'"`]*(?:\bdebug\b|\bhere\b|\btesting\b|\btest\b|>>>)/i,
];

const DEBUG_BY_EXTENSION = {
  // Python debug prints live inside string literals: the f-string `=` form
  // (`f"{x=}"`) and words such as `here` or `debug` in the printed text.
  py: /\bprint\s*\(\s*(?:f["'][^"']*\{[A-Za-z_][\w.]*(![rs])?\s*=\s*(?::[^}]*)?\}|f?(["'])[^"']*(?:\bdebug\b|\bhere\b|\btesting\b|\btest\b|>>>))/i,
  rs: /\bdbg!\s*[(\[{]/,
  rb: /(?:^|[;\s])(?:binding\.(?:pry|irb)|byebug)(?=\s*(?:$|;|#|if\b|unless\b))/,
  php: /(?<!\bfunction\s+)(?<![\w$>:])\b(?:var_dump|dd|dump)\s*\(/i,
};

// Plain print calls whose first string starts with a debugging word. For `debug`
// and `here`, only a string that is just the word (`"here"`, `"HERE 2"`,
// `"debug {}"`) or the word followed by `:` or `=` (`"debug: " + user`) counts,
// so `"Run the test suite here"` stays clean. `test` and `testing` count only on
// their own (`"testing"`, `"test 2"`): test runners print `"Testing {}"` and
// `"test {} ... "` as real output.
const DEBUG_PRINT_CALLS = {
  java: String.raw`System\.(?:out|err)\.print(?:ln|f)?`,
  kt: String.raw`(?:System\.(?:out|err)\.)?print(?:ln)?`,
  go: String.raw`(?:(?:fmt|log)\.Print(?:ln|f)?|println|print)`,
  cs: String.raw`Console\.(?:Error\.)?Write(?:Line)?`,
  rb: String.raw`(?:puts|print|pp?)`,
  rs: String.raw`e?print(?:ln)?!`,
  php: String.raw`(?:echo|print|printf|error_log)`,
};
const DEBUG_PRINT_TEXT = String.raw`[$@]*(["'` + '`' + String.raw`])\s*(?:>>>|(?:debug|here)\b(?:\s*[:=]|(?:\\.|[^A-Za-z\\"'` + '`' + String.raw`])*\1)|(?:testing|test)\b(?:\s*\d+)?[!.]*(?:\\n)?\1)`;
const DEBUG_PRINT_BY_EXTENSION = Object.fromEntries(
  Object.entries(DEBUG_PRINT_CALLS).map(([extension, calls]) => [
    extension,
    new RegExp(String.raw`(?<![\w$.>:])(?:${calls})\s*\(?\s*${DEBUG_PRINT_TEXT}`, 'i'),
  ]),
);

const TYPESCRIPT_ESCAPES = [/\bas any\b/, /:\s*any\b(?![\w$])/];

const LINT_ESCAPE_EXTENSIONS = [...JAVASCRIPT_EXTENSIONS, 'py', 'go', 'java', 'kt', 'kts', 'cs'];
const ESLINT_BARE_DISABLE = /^eslint-disable(?:-(?:next-)?line)?(?:\s+--.*)?$/;
const PYTHON_BARE_LINT_DISABLE = /^(?:noqa(?:\s*:)?\s*$|pylint:\s*disable\s*=\s*all(?:\s|$|,))/i;
const GO_BARE_NOLINT = /^nolint(?::all)?(?:\s*\/\/.*)?$/;
const JVM_SUPPRESS_ALL = /@SuppressWarnings\s*\(\s*(?:value\s*=\s*)?\{?\s*"all"\s*\}?\s*\)/i;
const CSHARP_BARE_PRAGMA = /^\s*#pragma\s+warning\s+disable\s*$/;

const HISTORY_CHANGE = /^(?:updated|changed|modified|refactored|replaced)\s+(?:to|from)\b/i;
// A past participle also describes the state of a value ("Converted to UTC before we compare"),
// so these three count as an edit only when they name what the edit is for.
const HISTORY_SWAP = /^(?:switched|moved|converted)\s+(?:to|from)\s+(?:use|using|the new)\b/i;
const HISTORY_VERB = /^(?:updated|changed|modified|added|removed|replaced|refactored|fixed)\s+([a-z]\S*)(?:\s+(\S+))?/i;
const HISTORY_NEXT_WORDS = [
  'the', 'a', 'an', 'this', 'that', 'support', 'proper', 'missing', 'new', 'unused', 'extra',
  'redundant', 'old',
];

const NARRATION_PAST_VERBS = 'added|updated|fixed|removed|changed|implemented|created|refactored|modified|replaced|moved|adjusted|ensured|handled|wrapped|extracted|simplified|cleaned|restored|rewritten|switched|introduced|made|renamed|converted|included|optimized|corrected|improved';
const NARRATION_FUTURE_VERBS = 'add|update|fix|remove|change|implement|create|refactor|modify|replace|move|adjust|ensure|handle|wrap|extract|simplify|clean|restore|rewrite|switch|introduce|make|rename|convert|include|optimize|correct|improve';
// The assistant often puts a word such as "also" or "now" before the verb.
const NARRATION_FILLER = String.raw`(?:(?:also|now|just|gone ahead and)\s+)?`;
// Chat-answer openers are kept narrow: "here's the updated function" is narration,
// but "here's the thing ..." and "here is the complete description" are ordinary
// writing. "Sure," alone also starts a wrapped line such as "(make) sure, ...".
const NARRATION = new RegExp(
  String.raw`^(?:let me\b|now let[’']s|as requested|as you requested|(?:i[’']ve|i have)\s+${NARRATION_FILLER}(?:${NARRATION_PAST_VERBS})\b|i[’']ll\s+${NARRATION_FILLER}(?:${NARRATION_FUTURE_VERBS})\b|here(?:[’']s| is) the (?:updated|fixed|corrected|complete|full|final|refactored) (?:code|version|function|file|implementation|component|class|method|script|snippet)\b|sure(?:!|,\s+here\b)|certainly[!,]|hope this helps\b|feel free to (?:modify|adjust|change)\b)`,
  'i',
);

const DISCLAIMERS = [
  /\bin a real(?:[- ]world)? (?:app|application|project|scenario|system|implementation)\b/i,
  /\bfor (?:demo|demonstration|illustration|illustrative|example) purposes\b/i,
  /\bthis is a (?:simplified|basic|simple|naive) (?:version|implementation|example)\b/i,
  /\byou (?:may|might) want to (?:add|harden|replace)\b/i,
  /\bin production,? you (?:would|should|might)\b/i,
];
// A test file labels its fake with these words, which is why the rule skips them there.
// The same words in production code are still a disclaimer.
const TEST_DISCLAIMERS = [/\bthis is a (?:mock|placeholder)\b/i];

const PLACEHOLDER_VALUES = [
  /your[-_ ]?(?:api[-_ ]?key|secret|token|password)[-_ ]?here/i,
  /(?<![A-Za-z0-9])(?:INSERT|ENTER|PUT|ADD)[-_][A-Z_-]*(?:KEY|TOKEN|SECRET|PASSWORD)[-_]HERE(?![A-Za-z0-9_])/,
  /(?<![A-Za-z0-9])YOUR[-_][A-Z_-]*(?:KEY|TOKEN|SECRET|PASSWORD|ID|URL)(?:[-_]HERE)?(?![A-Za-z0-9_])/,
  /(['"`])<your[-_ ][^>]+>\1/i,
  /\bREPLACE_ME\b/,
  /(['"`])changeme\1/i,
];

// A placeholder is a value someone was meant to replace: "your-api-key-here",
// `Bearer YOUR_API_KEY`, 'changeme'. Only the words written with spaces, such as
// placeholder="Paste in your API key here", can be a sentence the user reads.
// They are copy when another word comes right before them.
const ASSIGNED = /[=:(\[,]\s*$/;
const PROSE_BEFORE = /[A-Za-z]{2,}[.!?,]?\s+$/;

function isPlaceholderValue(text) {
  for (const pattern of PLACEHOLDER_VALUES) {
    const match = pattern.exec(text);
    if (match === null) {
      continue;
    }
    const before = text.slice(0, match.index);
    const inSentence = match[0].includes(' ') && !ASSIGNED.test(before) && PROSE_BEFORE.test(before);
    if (!inSentence) {
      return true;
    }
  }
  return false;
}

// The copyright, registered and trademark signs count as pictographic in Unicode.
const EMOJI = /(?![©®™])\p{Extended_Pictographic}/u;
const EMOJI_AT_START = /^(?![©®™])\p{Extended_Pictographic}/u;
const LOG_CALL = /\b(?:console\.(?:log|info|warn|error|debug)|logger\.\w+|log\.\w+|print|println|fmt\.Print\w*)\s*\(/;
const CONFIG_EXTENSIONS = ['yml', 'yaml', 'toml'];

const BUZZWORDS = [
  /\bdelv(?:e|es|ed|ing) into\b/i,
  /\btapestry\b/i,
  /\bit[’']s worth noting\b/i,
  /\bin today[’']s fast[- ]paced\b/i,
  /\bgame[- ]changer\b/i,
  /\bunleash(?:es|ed|ing)? the\b/i,
  /\belevate your\b/i,
  /\bembark(?:s|ed|ing)? on\b/i,
  /\btestament to\b/i,
  /\bever[- ]evolving\b/i,
  /\bcutting[- ]edge\b/i,
  /\bsupercharg(?:e|es|ed|ing)\b/i,
  /\bnavigat(?:e|ing) the complexities\b/i,
];

// `catch {}` without a name and `except ImportError: pass` are deliberate choices
// in human code, so only a named catch or a broad Python except counts.
const EMPTY_CATCH_SAME_LINE = /(?<!\.\s*)\bcatch\s*\(([^)]*)\)\s*\{\s*\}/;
const CATCH_OPENS_BLOCK = /(?<!\.\s*)\bcatch\s*\(([^)]*)\)\s*\{\s*$/;
const CATCH_NO_BRACE = /(?<!\.\s*)\bcatch\s*\(([^)]*)\)\s*$/;
const PROMISE_CATCH_OPENS = String.raw`(?:\)\s*\??|^\s*)\.\s*catch\s*\(\s*(?:async\s*)?(?:(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>|function(?:\s+[A-Za-z_$][\w$]*)?\s*\([^()]*\))\s*\{`;
const EMPTY_PROMISE_CATCH = new RegExp(String.raw`${PROMISE_CATCH_OPENS}\s*\}\s*,?\s*\)`);
const PROMISE_CATCH_OPENS_BLOCK = new RegExp(String.raw`${PROMISE_CATCH_OPENS}\s*$`);
const PROMISE_CATCH_CLOSES_BLOCK = /^\}\s*,?\s*\)/;
const PROMISE_RESULT_USED = /^\s*(?:return|yield)\b|[^=!<>]=(?![=>])|=>/;
const JS_COMMENT_MARKER = /\/\/|\/\*/;
const GO_EMPTY_ERR_SAME_LINE = /\bif\s+(?:err\s*(?::=|=)[^;]+;\s*)?err\s*!=\s*nil\s*\{\s*\}/;
const GO_ERR_OPENS_BLOCK = /\bif\s+(?:err\s*(?::=|=)[^;]+;\s*)?err\s*!=\s*nil\s*\{\s*$/;
const BROAD_EXCEPT = String.raw`except(?:\s+(?:Exception|BaseException)(?:\s+as\s+\w+)?)?`;
const PYTHON_EXCEPT_PASS = new RegExp(String.raw`^\s*${BROAD_EXCEPT}\s*:\s*pass\s*$`);
const PYTHON_BROAD_EXCEPT_OPENS = new RegExp(String.raw`^\s*${BROAD_EXCEPT}\s*:\s*$`);
const PYTHON_EXCEPT_OPENS = /^\s*except\b([^:]*):\s*$/;

// Ruby `rescue` with no class, or only StandardError or Exception, catches every
// error. A named class such as `rescue LoadError` is a deliberate choice, like
// `except ImportError: pass`. `x rescue nil` is not a block, `rescue => @error`
// saves the error on the object, and a comment explains why it is dropped.
const RUBY_BROAD_RESCUE = String.raw`rescue(?:\s+(?:::)?(?:StandardError|Exception))?(?:\s*=>\s*\w+)?`;
const RUBY_RESCUE_OPENS = new RegExp(String.raw`^\s*${RUBY_BROAD_RESCUE}\s*$`);
const RUBY_RESCUE_SAME_LINE = new RegExp(String.raw`(?:^|[\s;])${RUBY_BROAD_RESCUE}\s*;\s*end\b`);
const RUBY_END_LINE = /^end\s*(?:#.*)?$/;

const RETHROW_SAME_LINE = /\bcatch\s*\(\s*(\w+)\s*\)\s*\{\s*throw\s+(\w+)\s*;?\s*\}/;
const RETHROW_BARE_SAME_LINE = /\bcatch\s*\([^)]*\)\s*\{\s*throw\s*;\s*\}/;
const CATCH_NAME_OPENS = /\bcatch\s*\([^)]*?(\w+)\s*\)\s*\{\s*$/;
const CATCH_NAME_NO_BRACE = /\bcatch\s*\([^)]*?(\w+)\s*\)\s*$/;
const NEXT_CATCH_LINE = /^\}?\s*catch\b/;
const NEXT_CATCH_SAME_LINE = /\{\s*throw\b[^}]*\}\s*catch\b/;

const AI_ATTRIBUTION = [
  /^co-authored-by:.*\b(?:claude|copilot|cursor|chatgpt|openai|gemini|codeium|windsurf|devin)\b/i,
  /^co-authored-by:.*noreply@anthropic\.com/i,
  /\bgenerated (?:with|by) \[?(?:claude|chatgpt|copilot|cursor|gemini|codex|windsurf)/i,
  /^(?:created|written|authored|powered) (?:with|by) \[?(?:claude|chatgpt|copilot|cursor|gemini|codex)/i,
];

const STOP_WORDS = ['the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'then', 'all', 'was'];
// Comments holding code (commented-out lines, examples) are not prose.
const CODE_IN_COMMENT = /[=(){}[\];`]/;
// Section banners such as `# ---- USERS ----` label a block, they do not restate a line.
const BANNER = /[─-╿]|[-=*#~_]{3,}|^[-=*#~_]{2,}.*[-=*#~_]{2,}$/;
const SCRIPT_FOLDERS = ['scripts', 'script', 'bin', 'tools', 'cli'];

// Code says some verbs with symbols, so `// increment the counter` matches `counter++`.
const SYMBOL_WORDS = [
  [/\+\+/, 'increment'],
  [/--/, 'decrement'],
  [/\bif\s*\(/, 'check'],
  [/[^=!<>]=[^=>]/, 'set'],
  [/\bnew\s/, 'create'],
];

function matchesAny(text, patterns) {
  for (const pattern of patterns) {
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}

function isCodeFile(file) {
  return file.style !== 'text';
}

// Command line scripts print on purpose.
function isScriptFile(file) {
  const folders = file.path.split('/').slice(0, -1);
  return folders.some((folder) => SCRIPT_FOLDERS.includes(folder));
}

// Blank out string contents so `'pick: any'` is not read as a type.
function withoutStrings(text) {
  return text.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
}

const JSX_EXTENSIONS = ['jsx', 'tsx'];
const JSX_TAG_START = /[A-Za-z/>]/;
const JSX_NOT_A_TAG_CLOSER = new Set(['=', '-', '!', '<', '>']);
const JSX_NOT_IN_A_TAG_BODY = new Set(['&', '|', '?', ';', '%', '<']);

// Finds the closing `}` of a `{...}` JSX expression, skipping strings, comments, and regexes.
function skipJsxBraces(text, open) {
  let depth = 0;
  let quote = null;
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
    if (char === '/' && /[=(,:[!?;{]/.test(text.slice(0, i).trimEnd().slice(-1))) {
      let inClass = false;
      let end = -1;
      for (let j = i + 1; j < text.length; j += 1) {
        if (text[j] === '\\') {
          j += 1;
        } else if (text[j] === '[') {
          inClass = true;
        } else if (text[j] === ']') {
          inClass = false;
        } else if (text[j] === '/' && !inClass) {
          end = j;
          break;
        }
      }
      if (end !== -1) {
        i = end;
        continue;
      }
    }
    if (char === '"' || char === "'" || char === '`') {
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

// A TSX generic arrow header (`<T,>(value: T) => value`, `<T extends U>(...) => ...`)
// is not a JSX tag (codex P2 on #199).
function isTsxGenericArrow(text, open) {
  let close = -1;
  let quote = null;
  for (let i = open + 1; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
    } else if (char === '>') {
      close = i;
      break;
    } else if (char === '<' || char === ';' || char === '=') {
      return false;
    }
  }
  if (close === -1) {
    return false;
  }
  const header = text.slice(open + 1, close).trim();
  if (!/^[A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*\s*,?$/.test(header)
    && !/^[A-Za-z_$][\w$]*\s+extends\s+\S.*$/.test(header)) {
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
    if (char === '"' || char === "'" || char === '`') {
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
  return text.startsWith('=>', i);
}

// Reads a JSX opening or closing tag at `open`; returns null for comparisons, type arguments,
// and other `<` operators. An opening tag that reaches the line end is pending and
// continues on the next source line (codex P2 on #199).
function readJsxTag(text, open) {
  if (text[open] !== '<') {
    return null;
  }
  const next = text[open + 1] ?? '';
  if (!JSX_TAG_START.test(next) || isTsxGenericArrow(text, open)) {
    return null;
  }
  if (next !== '/' && open > 0 && /[\w$]/.test(text[open - 1])) {
    return null;
  }
  let quote = null;
  for (let i = open + 1; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') {
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') {
      i = skipJsxBraces(text, i) - 1;
      continue;
    }
    if (char === '>') {
      if (JSX_NOT_A_TAG_CLOSER.has(text[i - 1])) {
        return null;
      }
      return { end: i, closing: next === '/', selfClosing: text[i - 1] === '/' };
    }
    if (JSX_NOT_IN_A_TAG_BODY.has(char)) {
      return null;
    }
  }
  return { pending: true, closing: next === '/', selfClosing: false };
}

function filterJsxLine(code, state) {
  let out = '';
  let i = 0;
  while (i < code.length) {
    if (state.pendingTag) {
      const pending = state.pendingTag;
      const char = code[i];
      if (pending.quote) {
        out += char;
        i += 1;
        if (char === '\\' && i < code.length) {
          out += code[i];
          i += 1;
        } else if (char === pending.quote) {
          pending.quote = null;
        }
        continue;
      }
      if (char === '"' || char === "'" || char === '`') {
        pending.quote = char;
        out += char;
        i += 1;
        continue;
      }
      if (char === '{') {
        const end = skipJsxBraces(code, i);
        out += code.slice(i, end);
        i = end;
        continue;
      }
      if (char === '>') {
        out += code.slice(i, i + 1);
        i += 1;
        if (pending.closing) {
          state.open = Math.max(0, state.open - 1);
        } else if (code[i - 2] !== '/') {
          state.open += 1;
        }
        state.pendingTag = null;
        continue;
      }
      out += char;
      i += 1;
      continue;
    }
    const tag = readJsxTag(code, i);
    if (tag) {
      if (tag.pending) {
        out += code.slice(i);
        state.pendingTag = { closing: tag.closing, quote: null };
        i = code.length;
        continue;
      }
      out += code.slice(i, tag.end + 1);
      i = tag.end + 1;
      if (tag.closing) {
        state.open = Math.max(0, state.open - 1);
      } else if (!tag.selfClosing) {
        state.open += 1;
      }
      continue;
    }
    if (state.open > 0) {
      if (code[i] === '{') {
        const end = skipJsxBraces(code, i);
        const inner = code.slice(i, end);
        out += filterJsxLine(inner, { open: 0, pendingTag: null });
        i = end;
        continue;
      }
      out += ' ';
      i += 1;
      continue;
    }
    out += code[i];
    i += 1;
  }
  return out;
}

// JSX text renders to the user rather than executing, so a placeholder shown as text is
// not a test that cannot fail. `{...}` expressions stay executable and are kept, with
// nested JSX inside them filtered too. Preserve open-element depth and unfinished
// opening tags across source lines so multiline JSX is elided too.
export function withoutJsxTextLines(codes, extension) {
  if (!JSX_EXTENSIONS.includes(extension)) {
    return codes;
  }
  const state = { open: 0, pendingTag: null };
  return codes.map((code) => filterJsxLine(code, state));
}

function withoutJsxText(code, extension) {
  return withoutJsxTextLines([code], extension)[0];
}

// Cuts off a trailing comment but keeps string contents, so `"debug: #{x}"` in
// Ruby is not read as the start of a comment.
function codeBeforeComment(text, marker) {
  const blanked = text.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, (literal) => literal[0].repeat(literal.length));
  const index = blanked.indexOf(marker);
  return index === -1 ? text : text.slice(0, index);
}

function isHistoryComment(comment) {
  if (/^new:/i.test(comment) || HISTORY_CHANGE.test(comment) || HISTORY_SWAP.test(comment)) {
    return true;
  }
  const match = HISTORY_VERB.exec(comment);
  if (!match) {
    return false;
  }
  const nextWords = [match[1], match[2] || ''].map((word) => word.toLowerCase());
  if (HISTORY_NEXT_WORDS.includes(nextWords[0])) {
    return true;
  }
  return nextWords[1].endsWith('ing');
}

// True when only blank lines sit between `rescue` and `end`. A comment or any
// expression (such as `nil`) means the rescue explains or returns something.
function rubyBodyIsEmpty(lookahead) {
  for (const line of lookahead) {
    const text = line.text.trim();
    if (RUBY_END_LINE.test(text)) {
      return true;
    }
    if (text !== '') {
      return false;
    }
  }
  return false;
}

function isEmptyRubyRescue(ctx, code) {
  if (RUBY_RESCUE_SAME_LINE.test(code)) {
    return true;
  }
  return RUBY_RESCUE_OPENS.test(code) && rubyBodyIsEmpty(ctx.lookahead || []);
}

function promiseResultIsUsed(code) {
  const catchAt = code.search(/\.\s*catch\s*\(/);
  return catchAt >= 0 && PROMISE_RESULT_USED.test(code.slice(0, catchAt));
}

const CPP_EXTS = new Set(['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'h']);

// Empties each template or generic argument list to `<>`, so a comma and its space
// inside `<...>` do not read as a second token (#149). Nesting is kept track of. When
// the brackets do not balance, as with a shift in `Error<1 << 2> e`, the text is kept.
function withoutGenericArguments(text) {
  let out = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '<') {
      if (depth === 0) {
        out += ch;
      }
      depth += 1;
    } else if (ch === '>' && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        out += ch;
      }
    } else if (depth === 0) {
      out += ch;
    }
  }
  return depth === 0 ? out : text;
}

// A name right after the closing `>`, as in `std::pair<int, int>e`, still names the error.
const NAME_AFTER_GENERIC = />\w/;

function isTypeOnlyCatch(error, ext) {
  if (ext === 'php') {
    return !error.includes('$');
  }
  if (ext === 'cs') {
    const type = withoutGenericArguments(error);
    return !/\s/.test(type) && !NAME_AFTER_GENERIC.test(type);
  }
  if (CPP_EXTS.has(ext)) {
    // `std::exception&e` names its error even without a space after the & or * (#144).
    const type = withoutGenericArguments(error.replace(/^const\s+/, ''));
    return error === '...' || /[&*]$/.test(error) || (!/[\s&*]/.test(type) && !NAME_AFTER_GENERIC.test(type));
  }
  return false;
}

// A catch that names its error `_`, `_error`, `ignore` or `ignored` says the same thing as
// `catch {}`: the error is dropped on purpose. Java writes the type first (`IOException ignored`)
// and Kotlin writes the type after a colon (`_: IOException`).
function isDeliberateCatchName(params, ext) {
  // Dart can also name the stack trace (`catch (e, stack)`), and the error is
  // the first name, so read that one instead of the last. Only Dart has a second
  // name; elsewhere a comma sits inside a type such as `std::pair<int, int>` (#141).
  const error = (ext === 'dart' ? params.split(',')[0] : params).trim();
  if (error === '' || isTypeOnlyCatch(error, ext)) {
    return true;
  }
  const withoutType = error.split(/(?<!:):(?!:)/)[0].trim();
  const tokens = withoutType.split(/\s+/);
  const name = tokens[tokens.length - 1].replace(/^[$&*]+/, '');
  return name === 'ignore' || name === 'ignored' || name.startsWith('_');
}

function isEmptyCatch(ctx) {
  if (ctx.isCommentLine) {
    return false;
  }
  const code = withoutStrings(ctx.text);
  const nextLine = ctx.next ? ctx.next.text.trim() : '';
  if (ctx.file.extension === 'py') {
    return PYTHON_EXCEPT_PASS.test(code) || (PYTHON_BROAD_EXCEPT_OPENS.test(code) && nextLine === 'pass');
  }
  if (ctx.file.extension === 'go') {
    return GO_EMPTY_ERR_SAME_LINE.test(code) || (GO_ERR_OPENS_BLOCK.test(code) && nextLine === '}');
  }
  if (ctx.file.extension === 'rb') {
    return isEmptyRubyRescue(ctx, code);
  }
  if (JAVASCRIPT_EXTENSIONS.includes(ctx.file.extension) && !ctx.previousIsComment && !JS_COMMENT_MARKER.test(code) &&
      !promiseResultIsUsed(code)) {
    if (EMPTY_PROMISE_CATCH.test(code) || (PROMISE_CATCH_OPENS_BLOCK.test(code) &&
        PROMISE_CATCH_CLOSES_BLOCK.test(nextLine) && !JS_COMMENT_MARKER.test(withoutStrings(nextLine)))) {
      return true;
    }
  }
  const sameLine = EMPTY_CATCH_SAME_LINE.exec(code);
  if (sameLine && !isDeliberateCatchName(sameLine[1], ctx.file.extension)) {
    return true;
  }
  const opensBlock = CATCH_OPENS_BLOCK.exec(code);
  if (opensBlock !== null && !isDeliberateCatchName(opensBlock[1], ctx.file.extension) && nextLine.startsWith('}')) {
    return true;
  }
  // Allman style: `catch (...)` with `{` on the next line.
  const noBrace = CATCH_NO_BRACE.exec(code);
  if (noBrace !== null && !isDeliberateCatchName(noBrace[1], ctx.file.extension)) {
    const afterBrace = ctx.lookahead && ctx.lookahead[1] ? ctx.lookahead[1].text.trim() : '';
    return nextLine === '{' && afterBrace.startsWith('}');
  }
  return false;
}

function isCatchRethrow(ctx) {
  if (ctx.isCommentLine) {
    return false;
  }
  const code = withoutStrings(ctx.text);
  const nextLine = ctx.next ? ctx.next.text.trim() : '';
  if (ctx.file.extension === 'py') {
    const opens = PYTHON_EXCEPT_OPENS.exec(code);
    if (!opens) {
      return false;
    }
    // A re-raise before a sibling except lets that error skip the broader handler.
    const following = ctx.lookahead.slice(1).find((line) => line.text.trim() && !line.isCommentLine);
    const sameIndent = following && following.text.search(/\S/) === ctx.text.search(/\S/);
    if (sameIndent && /^except\b/.test(following.text.trimStart())) {
      return false;
    }
    const name = /\bas\s+(\w+)\s*$/.exec(opens[1]);
    return nextLine === 'raise' || (name !== null && nextLine === `raise ${name[1]}`);
  }
  if (!rethrowsTheSameError(ctx, code, nextLine)) {
    return false;
  }
  // A catch that only rethrows still matters when another catch follows it:
  // it lets this error type skip the broader handler below.
  return !anotherCatchFollows(ctx, code);
}

function rethrowsTheSameError(ctx, code, nextLine) {
  const sameLine = RETHROW_SAME_LINE.exec(code);
  if (sameLine) {
    return sameLine[1] === sameLine[2];
  }
  if (RETHROW_BARE_SAME_LINE.test(code)) {
    return true;
  }
  const opens = CATCH_NAME_OPENS.exec(code);
  if (opens !== null) {
    return isRethrowOf(nextLine, opens[1]);
  }
  const allman = CATCH_NAME_NO_BRACE.exec(code);
  const following = ctx.lookahead || [];
  if (allman !== null && nextLine === '{' && following[1]) {
    return isRethrowOf(following[1].text.trim(), allman[1]);
  }
  return false;
}

function isRethrowOf(line, name) {
  return line === 'throw;' || new RegExp(`^throw\\s+${name}\\s*;?$`).test(line);
}

function anotherCatchFollows(ctx, code) {
  if (NEXT_CATCH_SAME_LINE.test(code)) {
    return true;
  }
  const following = ctx.lookahead || [];
  return following.some((line) => NEXT_CATCH_LINE.test(line.text.trim()));
}

function commentWords(comment) {
  const words = comment.toLowerCase().split(/[^a-z]+/);
  return words.filter((word) => word.length >= 3 && !STOP_WORDS.includes(word));
}

function codeWords(code) {
  const words = new Set();
  const identifiers = code.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
  for (const word of identifiers) {
    words.add(word);
  }
  for (const [pattern, word] of SYMBOL_WORDS) {
    if (pattern.test(code)) {
      words.add(word);
    }
  }
  return words;
}

// Go requires doc comments to start with the name they describe.
function isGoDocComment(ctx) {
  if (ctx.file.extension !== 'go') {
    return false;
  }
  const firstWord = ctx.comment.split(/\s+/)[0].replace(/\W/g, '');
  return firstWord !== '' && new RegExp(`\\b${firstWord}\\b`).test(ctx.next.text);
}

function isRestatingComment(ctx) {
  if (!ctx.isCommentLine || ctx.previousIsComment || ctx.next === null || ctx.next.isCommentLine) {
    return false;
  }
  // A Python docstring documents the function's API, so a short one such as
  // """Set spans.""" above `self._spans = spans` is expected, not a restatement.
  if (ctx.isDocstring) {
    return false;
  }
  if (CODE_IN_COMMENT.test(ctx.comment) || BANNER.test(ctx.comment) || isGoDocComment(ctx)) {
    return false;
  }
  // Single-word section labels such as `// render` are a common human habit.
  const words = commentWords(ctx.comment);
  if (words.length < 2 || words.length > 6) {
    return false;
  }
  const code = codeWords(withoutStrings(ctx.next.text));
  let matched = 0;
  for (const word of words) {
    if (code.has(word) || code.has(word.replace(/s$/, ''))) {
      matched += 1;
    }
  }
  return matched / words.length >= 0.75;
}

function isLintEscape(ctx) {
  const ext = ctx.file.extension;
  if (JAVASCRIPT_EXTENSIONS.includes(ext)) {
    return ctx.comment !== null && ESLINT_BARE_DISABLE.test(ctx.comment);
  }
  if (ext === 'py') {
    return ctx.comment !== null && PYTHON_BARE_LINT_DISABLE.test(ctx.comment);
  }
  if (ext === 'go') {
    return ctx.comment !== null && GO_BARE_NOLINT.test(ctx.comment);
  }
  if (ctx.isCommentLine) {
    return false;
  }
  const code = codeBeforeComment(ctx.text, '//').replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
  if (ext === 'cs') {
    return CSHARP_BARE_PRAGMA.test(code);
  }
  return JVM_SUPPRESS_ALL.test(code);
}

const FOCUSED_CALL = /(?<![\p{ID_Continue}$\u200c\u200d])(?:(?:test\s*\.\s*describe|describe|it|test|context|suite)(?:\s*\.\s*(?:concurrent|serial|parallel))*\s*\.\s*only(?:\s*\.\s*each)?|(fit|fdescribe))\s*\(/gu;

// Jasmine's fit('name', fn) is a statement that opens with a quoted name. A test of a
// library that exports its own fit(), such as `const scale = fit(box)`, is not a focus.
function isJasmineFocus(code, match) {
  const before = code.slice(0, match.index).trimEnd();
  const after = code.slice(match.index + match[0].length).trimStart();
  const startsStatement = before === '' || /[;{}]$/.test(before);
  return startsStatement && (after === '' || after.startsWith('""'));
}

function isFocusedTest({ code }) {
  for (const match of code.matchAll(FOCUSED_CALL)) {
    const before = code.slice(0, match.index).trimEnd();
    if (before.endsWith('.') || before.endsWith('#')) {
      continue;
    }
    if (match[1] && !isJasmineFocus(code, match)) {
      continue;
    }
    return true;
  }
  return false;
}

export const RULES = [
  {
    id: 'empty-catch',
    weight: HIGH,
    defaultOn: true,
    scope: 'line',
    message: 'Error swallowed. Log it, handle it, or let it throw.',
    appliesTo: isCodeFile,
    check: isEmptyCatch,
  },
  {
    id: 'focused-test',
    weight: HIGH,
    defaultOn: true,
    scope: 'line',
    needsCode: true,
    message: 'Remove the test focus so the other tests run too.',
    appliesTo: (file) => isCodeFile(file) && file.isTest && JAVASCRIPT_EXTENSIONS.includes(file.extension),
    check: isFocusedTest,
  },
  {
    id: 'placeholder-code',
    weight: HIGH,
    defaultOn: true,
    scope: 'line',
    message: 'Unfinished code pasted from a chat.',
    appliesTo: isCodeFile,
    check: (ctx) => ctx.comment !== null && matchesAny(ctx.comment, PLACEHOLDER_CODE),
  },
  {
    id: 'placeholder-test',
    weight: MEDIUM,
    defaultOn: true,
    scope: 'line',
    needsCode: true,
    message: 'This test cannot fail, so it checks nothing.',
    appliesTo: (file) => file.isTest && (JAVASCRIPT_EXTENSIONS.includes(file.extension) || file.extension === 'py'),
    check: (ctx) => {
      if (ctx.isCommentLine && !JAVASCRIPT_EXTENSIONS.includes(ctx.file.extension)) {
        return false;
      }
      if (ctx.file.extension === 'py') {
        // A trailing `# smoke test` annotation must not hide the placeholder
        // (codex P2 on #199).
        return matchesAny(codeBeforeComment(ctx.text, '#'), PLACEHOLDER_TEST_LINES);
      }
      // A fixture string or a trailing comment can hold the same text, and neither
      // is a test that cannot fail (codex P2 on #199). The tracked JavaScript code
      // view also elides lines inside a multiline template fixture, not just
      // same-line strings (codex P2 on #199). Leading block comments can also leave
      // executable code on the same line, so inspect the tracked view there too
      // (codex P2 on #199).
      const code = ctx.jsxCode ?? withoutJsxText(ctx.code ?? codeBeforeComment(ctx.text, '//'), ctx.file.extension);
      if (matchesAny(withoutStrings(code), PLACEHOLDER_TEST_ASSERTIONS)) {
        return true;
      }
      return hasPlaceholderTestCall(code);
    },
  },
  {
    id: 'catch-rethrow',
    weight: MEDIUM,
    defaultOn: true,
    scope: 'line',
    message: 'This try/catch does nothing. Remove it.',
    appliesTo: isCodeFile,
    check: isCatchRethrow,
  },
  {
    id: 'debug-leftover',
    weight: MEDIUM,
    defaultOn: true,
    scope: 'line',
    message: 'Debug output left behind.',
    // An example prints to show its output, so its `console.log` is the point (#73).
    appliesTo: (file) => isCodeFile(file) && !file.isTest && !file.isExample && !isScriptFile(file),
    check: (ctx) => {
      if (ctx.isCommentLine) {
        return false;
      }
      if (matchesAny(ctx.text, DEBUG_OUTPUT)) {
        return true;
      }
      const marker = ctx.file.extension === 'rb' ? '#' : '//';
      const printCall = DEBUG_PRINT_BY_EXTENSION[ctx.file.extension];
      if (printCall && printCall.test(codeBeforeComment(ctx.text, marker))) {
        return true;
      }
      const pattern = DEBUG_BY_EXTENSION[ctx.file.extension];
      if (!pattern) {
        return false;
      }
      // Python debug prints live inside string literals, so the pattern reads
      // the raw line with only the trailing comment removed. Blanked-out
      // strings would hide the `=` in `f"{x=}"` and the words in `print("here")`.
      if (ctx.file.extension === 'py') {
        return pattern.test(ctx.text.split('#')[0]);
      }
      const code = withoutStrings(ctx.text).split(marker)[0];
      return pattern.test(code);
    },
  },
  {
    id: 'type-escape',
    weight: MEDIUM,
    defaultOn: true,
    scope: 'line',
    message: 'The type checker was silenced instead of satisfied.',
    appliesTo: (file) => !file.isTest && (TYPESCRIPT_EXTENSIONS.includes(file.extension) || file.extension === 'py'),
    check: (ctx) => {
      if (ctx.file.extension === 'py') {
        return ctx.comment !== null && /^type:\s*ignore\s*$/.test(ctx.comment);
      }
      if (ctx.comment !== null && ctx.comment.startsWith('@ts-ignore')) {
        return true;
      }
      return !ctx.isCommentLine && matchesAny(withoutStrings(ctx.text), TYPESCRIPT_ESCAPES);
    },
  },
  {
    id: 'lint-escape',
    weight: LOW,
    defaultOn: true,
    scope: 'line',
    message: 'Linter silenced without naming a rule. Name the rule or fix the warning.',
    appliesTo: (file) => !file.isTest && LINT_ESCAPE_EXTENSIONS.includes(file.extension),
    check: isLintEscape,
  },
  {
    id: 'change-history-comment',
    weight: MEDIUM,
    defaultOn: true,
    scope: 'line',
    message: 'Comments describe the code, not your edit. Put history in the commit.',
    appliesTo: isCodeFile,
    // A docstring may record API history on purpose, such as the text under a
    // Sphinx `.. versionchanged::` line.
    check: (ctx) => ctx.comment !== null && !ctx.isDocstring && !ctx.previousIsComment && isHistoryComment(ctx.comment),
  },
  {
    id: 'narration-comment',
    weight: MEDIUM,
    defaultOn: true,
    scope: 'line',
    message: 'The AI is talking to you, not to the next reader.',
    appliesTo: isCodeFile,
    check: (ctx) => ctx.comment !== null && NARRATION.test(ctx.comment),
  },
  {
    id: 'disclaimer-comment',
    weight: MEDIUM,
    defaultOn: true,
    scope: 'line',
    message: 'If it matters in production, do it now or open an issue.',
    appliesTo: isCodeFile,
    check: (ctx) => ctx.comment !== null && (matchesAny(ctx.comment, DISCLAIMERS)
      || (!ctx.file.isTest && matchesAny(ctx.comment, TEST_DISCLAIMERS))),
  },
  {
    id: 'placeholder-value',
    weight: MEDIUM,
    defaultOn: true,
    scope: 'line',
    message: 'Placeholder value left in real code.',
    appliesTo: (file) => isCodeFile(file) && !file.isTest && !file.isExample,
    check: (ctx) => !ctx.isCommentLine && isPlaceholderValue(ctx.text),
  },
  {
    id: 'restating-comment',
    weight: LOW,
    defaultOn: true,
    scope: 'line',
    message: 'Comment repeats the next line. Say why, or delete it.',
    appliesTo: isCodeFile,
    check: isRestatingComment,
  },
  {
    id: 'emoji-in-code',
    weight: LOW,
    defaultOn: true,
    scope: 'line',
    message: 'Emoji in code or logs.',
    appliesTo: (file) => isCodeFile(file) && !file.isTest && !CONFIG_EXTENSIONS.includes(file.extension),
    check: (ctx) => {
      if (ctx.comment !== null && EMOJI_AT_START.test(ctx.comment)) {
        return true;
      }
      return !ctx.isCommentLine && LOG_CALL.test(ctx.text) && EMOJI.test(ctx.text);
    },
  },
  {
    id: 'em-dash',
    weight: LOW,
    defaultOn: false,
    scope: 'line',
    message: 'The em dash is the best-known sign of unedited AI text.',
    appliesTo: () => true,
    check: (ctx) => ctx.text.includes(EM_DASH),
  },
  {
    id: 'buzzword',
    weight: LOW,
    defaultOn: true,
    scope: 'line',
    message: 'Marketing words where plain words would do.',
    appliesTo: () => true,
    check: (ctx) => {
      const text = ctx.file.style === 'text' ? ctx.text : ctx.comment;
      return text !== null && matchesAny(text, BUZZWORDS);
    },
  },
  {
    id: 'ai-attribution',
    weight: HIGH,
    defaultOn: false,
    scope: 'commit',
    message: 'Tool credit in the commit message.',
    appliesTo: () => false,
    check: (ctx) => matchesAny(ctx.text.trim(), AI_ATTRIBUTION),
  },
];
