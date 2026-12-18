import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getComment, readJavaScriptCode } from '../src/comments.js';

test('finds a slash comment at the start of a line', () => {
  assert.equal(getComment('// hi', 'slash'), 'hi');
  assert.equal(getComment('    //hi there', 'slash'), 'hi there');
});

test('finds a slash comment after code', () => {
  assert.equal(getComment('x = 1; // hi', 'slash'), 'hi');
});

test('finds comments after regex with quote characters', () => {
  assert.equal(
    getComment(`const quotes = /["']/; // I'll clean this up later`, 'slash'),
    "I'll clean this up later"
  );
});

test('finds comments after regex passed to replace', () => {
  assert.equal(
    getComment(
      `const text = value.replace(/'/g, "x"); // let me escape this`,
      'slash'
    ),
    'let me escape this'
  );
});

test('finds comments after regex with slashes inside character classes', () => {
  assert.equal(
    getComment(`const pattern = /[/"']/; // character class`, 'slash'),
    'character class'
  );
});

test('finds comments after regex with escaped slashes', () => {
  assert.equal(
    getComment(String.raw`const pattern = /foo\/bar/; // escaped slash`, 'slash'),
    'escaped slash'
  );
});

test('finds comments after division', () => {
  assert.equal(
    getComment('const half = total / 2; // division', 'slash'),
    'division'
  );
});

test('finds comments after regex following a comma', () => {
  assert.equal(
    getComment(`const result = fn(value, /["']/); // after comma`, 'slash'),
    'after comma'
  );
});

test('finds comments after regex following a colon', () => {
  assert.equal(
    getComment(`const config = { pattern: /["']/ }; // after colon`, 'slash'),
    'after colon'
  );
});

test('finds comments after regex at the start of a line', () => {
  assert.equal(
    getComment(`/["']/; // line start`, 'slash'),
    'line start'
  );
});

test('finds comments after regex following return', () => {
  assert.equal(
    getComment(`return /["']/; // returned regex`, 'slash'),
    'returned regex'
  );
});

test('does not mistake division after a property named return for regex', () => {
  assert.equal(
    getComment('const half = object.return / 2; // division', 'slash'),
    'division'
  );
});

test('ignores // inside a string', () => {
  assert.equal(getComment('url = "https://a.io"', 'slash'), null);
  assert.equal(getComment("fetch('http://x.io/a') // load", 'slash'), 'load');
});

test('finds block comment lines', () => {
  assert.equal(getComment(' * hi', 'slash'), 'hi');
  assert.equal(getComment('/* hi */', 'slash'), 'hi');
  assert.equal(getComment('/** hi', 'slash'), 'hi');
  assert.equal(getComment('{/* Header */}', 'slash'), 'Header');
  assert.equal(getComment('  {/* ... existing code ... */}  ', 'slash'), '... existing code ...');
});

test('a * glued to a name is code, not a block comment line (#34)', () => {
  assert.equal(getComment('*out = 0 // TODO: implement', 'slash'), 'TODO: implement');
  assert.equal(getComment('\t*p++;', 'slash'), null);
  assert.equal(getComment('*(ptr + 1) = 2;', 'slash'), null);
  // Doc comment lines still read as comments.
  assert.equal(getComment(' * hi', 'slash'), 'hi');
  assert.equal(getComment(' *', 'slash'), '');
  assert.equal(getComment(' **bold** text', 'slash'), 'bold** text');
  assert.equal(getComment(' */', 'slash'), '/');
});

test('finds hash comments and ignores # inside strings', () => {
  assert.equal(getComment('# hi', 'hash'), 'hi');
  assert.equal(getComment('x = 1  # hi', 'hash'), 'hi');
  assert.equal(getComment('color: "#fff"', 'hash'), null);
  assert.equal(getComment('#!/usr/bin/env python', 'hash'), null);
});

test('finds dash comments', () => {
  assert.equal(getComment('-- hi', 'dash'), 'hi');
});

test('returns null when there is no comment', () => {
  assert.equal(getComment('const a = b - c;', 'slash'), null);
  assert.equal(getComment('a = b', 'hash'), null);
});
test('finds comments after regex following expression operators', () => {
  const cases = [
    [`const ok = flag && /["']/.test(s); // after and`, 'after and'],
    [`const ok = flag || /["']/.test(s); // after or`, 'after or'],
    [`const ok = !/["']/.test(s); // after not`, 'after not'],
    [`const f = () => /["']/; // arrow`, 'arrow'],
    [`const p = c ? /["']/ : /x/; // ternary`, 'ternary'],
    [`if (typeof x === "string" && /["']/.test(x)) {} // in if`, 'in if'],
    [`const n = [1, 2][/"'/.test(s) ? 0 : 1]; // index`, 'index'],
  ];

  for (const [code, expected] of cases) {
    assert.equal(getComment(code, 'slash'), expected);
  }
});

test('finds comments after regex following expression keywords', () => {
  const cases = [
    ['typeof /x/.test(s); // typeof', 'typeof'],
    ['case /x/: break; // case', 'case'],
    ['throw /x/; // throw', 'throw'],
    ['yield /x/; // yield', 'yield'],
    ['await /x/; // await', 'await'],
  ];

  for (const [code, expected] of cases) {
    assert.equal(getComment(code, 'slash'), expected);
  }
});

test('finds Rust comments after a lifetime', () => {
  assert.equal(
    getComment("fn first<'a>(items: &'a [u8]) -> &'a u8 { // Updated to use slices", 'slash', 'rs'),
    'Updated to use slices',
  );
  assert.equal(
    getComment("fn get<'static>(key: &'static str) { // load", 'slash', 'rs'),
    'load',
  );
});

test('Rust character literals do not start a comment', () => {
  assert.equal(getComment("let slash = '/'; // divide", 'slash', 'rs'), 'divide');
  assert.equal(getComment(String.raw`let quote = '\''; // escaped`, 'slash', 'rs'), 'escaped');
  assert.equal(getComment("let slash = '/';", 'slash', 'rs'), null);
});

test('finds Zig and Solidity doc and block comments', () => {
  assert.equal(getComment('// ... existing code ...', 'slash', 'zig'), '... existing code ...');
  assert.equal(getComment('/// ... existing code ...', 'slash', 'zig'), '... existing code ...');
  assert.equal(getComment('//! ... existing code ...', 'slash', 'zig'), '... existing code ...');
  assert.equal(getComment('/// @notice ... existing code ...', 'slash', 'sol'), '@notice ... existing code ...');
  assert.equal(getComment('/* ... existing code ... */', 'slash', 'sol'), '... existing code ...');
});

test('finds PowerShell line and <# #> block comments', () => {
  assert.equal(getComment('# ... existing code ...', 'hash', 'ps1'), '... existing code ...');
  assert.equal(getComment('<# ... existing code ... #>', 'hash', 'ps1'), '... existing code ...');
  assert.equal(getComment('$x = 1 <# ... existing code ... #>', 'hash', 'psm1'), '... existing code ...');
  assert.equal(getComment('$x = 1 <# note #> # ... existing code ...', 'hash', 'ps1'), '... existing code ...');
  assert.equal(getComment('$x = 1 <# note #> #', 'hash', 'ps1'), 'note');
  assert.equal(getComment('$s = "<# not a comment #>"', 'hash', 'ps1'), null);
  assert.equal(getComment(String.raw`$path = "C:\temp\" # ... existing code ...`, 'hash', 'ps1'), '... existing code ...');
  assert.equal(getComment('Write-Host `$x # ... existing code ...', 'hash', 'ps1'), '... existing code ...');
  assert.equal(getComment('# <# not a block', 'hash', 'ps1'), '<# not a block');
  assert.equal(getComment('#!/usr/bin/env pwsh', 'hash', 'ps1'), null);
});

test('finds Julia line and nested #= =# block comments', () => {
  assert.equal(getComment('# ... existing code ...', 'hash', 'jl'), '... existing code ...');
  assert.equal(getComment('#= ... existing code ... =#', 'hash', 'jl'), '... existing code ...');
  assert.equal(getComment('x = 1 #= ... existing code ... =#', 'hash', 'jl'), '... existing code ...');
  assert.equal(getComment('x = 1 #= note =# # ... existing code ...', 'hash', 'jl'), '... existing code ...');
  assert.equal(getComment('#=#==#=# x = 1', 'hash', 'jl'), '#==#');
  assert.equal(getComment('#= outer #= inner =# ... existing code ... =#', 'hash', 'jl'), 'outer #= inner =# ... existing code ...');
  assert.equal(getComment('s = "#= not a comment =#"', 'hash', 'jl'), null);
  assert.equal(getComment("y = A' # ... existing code ...", 'hash', 'jl'), '... existing code ...');
  assert.equal(getComment("y = A'' # ... existing code ...", 'hash', 'jl'), '... existing code ...');
});

test('a leading ! is dropped from a Zig doc comment only', () => {
  assert.equal(getComment('//! Let me check', 'slash', 'zig'), 'Let me check');
  assert.equal(getComment('//! Let me check', 'slash', 'rs'), '! Let me check');
  assert.equal(getComment('//! Let me check', 'slash', 'js'), '! Let me check');
  assert.equal(getComment('//! Let me check', 'slash', 'sol'), '! Let me check');
});

test('a backtick in JSX text does not open a template literal', () => {
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  assert.equal(getComment('export const A = () => <p>Press the ` key</p>;', 'slash', 'jsx', state), null);
  assert.equal(state.quote, null);
  assert.equal(getComment('  // Let me check the total', 'slash', 'jsx', state), 'Let me check the total');
});

test('a backtick in JSX text does not hide comments in a .tsx file either', () => {
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  getComment('const A = () => <p>Press the ` key</p>;', 'slash', 'tsx', state);
  assert.equal(state.quote, null);
  assert.equal(getComment('const b = 2; // let me check this', 'slash', 'tsx', state), 'let me check this');
});

test("an arrow function's > does not make a template literal JSX text", () => {
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  getComment('const f = () => `first', 'slash', 'tsx', state);
  assert.equal(state.quote, '`', 'the template literal after => must open');
  assert.equal(getComment('second`; // keep me', 'slash', 'tsx', state), 'keep me');
});

test('a backtick in JSX text pairs across lines', () => {
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  assert.equal(getComment('const A = () => <p>Press the ` key', 'slash', 'tsx', state), null);
  assert.equal(state.quote, null);
  assert.equal(getComment('and the ` key again</p>;', 'slash', 'tsx', state), null);
  assert.equal(state.quote, null, 'the paired backtick must not open a string');
  assert.equal(getComment('const b = 2; // let me check this', 'slash', 'tsx', state), 'let me check this');
});

test('a template literal inside a JSX expression is not JSX text', () => {
  // `{` switches into JavaScript, so the backtick opens a template and the text
  // inside it is not a comment (codex P2 on #184).
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  assert.equal(getComment('const A = <p>{\` // Let me check\`}</p>;', 'slash', 'jsx', state), null);
  assert.equal(state.quote, null);
});

test('a JSX text pair does not eat the next template literal', () => {
  // Both backticks sit in JSX text, so the pending flag has to clear when the
  // pair completes (codex P2 on #184).
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  assert.equal(getComment('const A = <p>Use `npm test`</p>;', 'slash', 'jsx', state), null);
  assert.equal(state.quote, null);
  assert.equal(getComment('const t = `a', 'slash', 'jsx', state), null);
  assert.equal(state.quote, '`', 'the template in code must open');
  assert.equal(getComment('// inside`; // keep me', 'slash', 'jsx', state), 'keep me');
});

test('a TypeScript type argument is not a JSX tag', () => {
  // `<string>` follows an identifier, so the backtick opens a template literal
  // and its contents are not a comment (codex P2 on #184).
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  assert.equal(getComment('const xs = Array.of<string>(` // Let me check`);', 'slash', 'tsx', state), null);
  assert.equal(state.quote, null);
});

test('a comment marker inside JSX text is text too', () => {
  // The backticks are text, so the marker between them is text as well
  // (codex P2 on #184).
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  assert.equal(getComment('const A = <p>Example: `const x = 1; // Let me check`</p>;', 'slash', 'tsx', state), null);
  assert.equal(state.quote, null);
});

test('a tag inside a JavaScript string is not JSX text', () => {
  // The `<span>` sits in a string, so the comment after it is a real comment
  // (codex P2 on #184).
  assert.equal(getComment('const tag = "<span>"; // Let me check', 'slash', 'jsx'), 'Let me check');
});

test('an apostrophe in JSX text opens no string', () => {
  // The apostrophe and the backticks are text, so the comment after the closing
  // tag is a real comment (codex P2 on #184).
  assert.equal(getComment("const el = <p>it's fine</p>; // Let me check", 'slash', 'jsx'), 'Let me check');
  assert.equal(getComment("const A = <p>Use `it's` here</p>; // Let me check", 'slash', 'jsx'), 'Let me check');
});

test('a position inside a tag is not JSX text', () => {
  // The attribute holds a backtick; a position inside the opening tag must not
  // read as text, or the next template literal is taken for plain text and its
  // comment is dropped (codex P2 on #184).
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  assert.equal(getComment('const A = <p title="`">x</p>;', 'slash', 'tsx', state), null);
  assert.equal(getComment('const t = ` // Let me check`;', 'slash', 'tsx', state), null);
});

test('a block comment opener in JSX text stays text', () => {
  // The `/*` is rendered JSX text, not a JavaScript block comment; the real trailing
  // comment must stay visible (codex P2 on #184).
  assert.equal(
    getComment("const A = <p>Use `/*` for comments</p>; // Let me check", 'slash', 'jsx'),
    'Let me check',
  );
});

test('a commented brace inside a JSX expression does not end it early', () => {
  // The `}` inside the block comment must not be counted as the expression close,
  // or the real trailing comment is classified as JSX text (codex P2 on #184).
  assert.equal(
    getComment('const A = <p>{value /* } */ + 1 // Let me check', 'slash', 'jsx'),
    'Let me check',
  );
  // A regex literal containing a brace is skipped while balancing too.
  assert.equal(
    getComment('const A = <p>{/}/.test(x) + 1</p>; // Let me check', 'slash', 'jsx'),
    'Let me check',
  );
});

test('a comparison is not an opening tag', () => {
  // `a <b && b > 0` is code: the `&&` makes the body no attribute list, so the
  // trailing comment is a real comment (codex P2 on #184).
  assert.equal(getComment('const ok = a <b && b > 0; // Let me check', 'slash', 'jsx'), 'Let me check');
});

test('a JSX child tag name may start with _, $, or a Unicode letter', () => {
  // These are valid JSX identifier starts, so the child opening tag must balance
  // its closing tag and leave the parent text intact (codex P2 on #184).
  for (const name of ['_Child', '$Child', '\u00c9l\u00e8ve']) {
    const line = `const A = <p>" <${name}>child</${name}> "</p>; // Let me check`;
    assert.equal(getComment(line, 'slash', 'jsx'), 'Let me check', name);
  }
});

test('a JSX expression opener is kept in the code stream', () => {
  const code = readJavaScriptCode([{ number: 1, text: "render(<p>{fdescribe('suite', fn)}</p>);" }], 'jsx');
  assert.match(code[0], /\{fdescribe\("", fn\)/);
});

test('a closed child keeps its parent text', () => {
  // `<br />` ends the child, not the parent, so the apostrophe after it is text
  // and the comment after `</p>` is real (codex P2 on #184).
  assert.equal(
    getComment("const A = <p>Use <br />it's fine</p>; // Let me check", 'slash', 'jsx'),
    'Let me check',
  );
});

test('a block comment with a tag example hides no real comment', () => {
  // The commented `<p>` is not an open element, so the trailing comment is real
  // (codex P2 on #184).
  assert.equal(getComment('const n = 1; /* <p> */ // Let me check', 'slash', 'jsx'), 'Let me check');
  assert.equal(getComment('const n = 1; /* <p> */ // Let me check', 'slash', 'tsx'), 'Let me check');
});

test('a completed element leaves JavaScript, not text', () => {
  // After `/>` or `</span>` the element is closed, so the template literal is
  // code and its contents are not a comment (codex P2 on #184).
  for (const line of [
    'const xs = [<span />, ` // Let me check`];',
    'const xs = [<span>hi</span>, ` // Let me check`];',
  ]) {
    const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
    assert.equal(getComment(line, 'slash', 'tsx', state), null, line);
    assert.equal(state.quote, null, line);
  }
});

test('a template literal in code still carries to the next line', () => {
  const state = { quote: null, interpolation: [], inBlock: false, heredocs: [] };
  assert.equal(getComment('const text = `a ${b} c', 'slash', 'tsx', state), null);
  assert.equal(state.quote, '`');
  assert.equal(getComment('end`; // keep me', 'slash', 'tsx', state), 'keep me');});
