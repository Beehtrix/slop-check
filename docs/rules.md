# slop-check rules

Every rule looks at one added line, sometimes with the line right below it, and
answers yes or no. Weights feed the score: high = 5, medium = 3, low = 1.

Turn any rule on or off in `.slopcheckrc.json`:

```json
{ "rules": { "em-dash": "on", "restating-comment": "off" } }
```

This file is full of bad examples on purpose, so the repo's own config ignores it.

---

## empty-catch

High. On by default.

Catches a named `catch` block with nothing in it, an empty `.catch()` handler
on a discarded promise chain in JavaScript or TypeScript, a broad Python `except` (`except:`,
`except Exception:`) that only says `pass`, an empty Go
`if err != nil` block, or a broad Ruby `rescue` (`rescue`, `rescue => e`,
`rescue StandardError => e`, `rescue Exception`) followed directly by `end`.

Why: the error disappears. When it fails in production there is no trace of it.

```js
// Bad
try { await save(user); } catch (error) {}

// Good
try {
  await save(user);
} catch (error) {
  logger.error('user.save_failed', { userId: user.id, error });
  throw error;
}
```

```js
// Bad
fetchUser(id).catch(() => {});

// Good
fetchUser(id).catch(handleError);
```

A comment immediately before or on an empty promise handler can explain a
deliberate ignore. A handler that returns a fallback value, such as
`() => null`, is also allowed.

The promise check skips held receivers and results after an assignment,
`return`, `yield` or an earlier arrow on the line. Calls inside an arrow
callback and `.catch()` on a held promise can therefore pass silently.

```go
// Bad
if err != nil {
}

// Good
if err != nil {
	return err
}
```

```ruby
# Bad
begin
  charge(card)
rescue => e
end

# Good
begin
  charge(card)
rescue => e
  logger.error(e)
  raise
end
```

Not flagged: `catch {}` without a name, a catch whose name says the error is
dropped on purpose (`_`, `_error`, `ignored`, as in `catch (ignored) {}`,
`catch (IOException ignored) {}` or `catch (_: IOException) {}`),
`except ImportError: pass`, and a Ruby
`rescue` with a specific error class (such as `rescue LoadError`) or a comment
explaining why the error is ignored. These are usually deliberate choices.

## focused-test

High. On by default.

Catches `describe.only()`, `it.only()`, `test.only()`, `context.only()`,
`suite.only()`, `test.describe.only()`, `fit()` and `fdescribe()` in JavaScript
and TypeScript test files. Skipped and to-do tests aren't flagged.

Why: focusing a test or suite can make CI pass without running the other tests.

```js
// Bad
it.only('empties the cart', checkEmptyCart);

// Good
it('empties the cart', checkEmptyCart);
```

## placeholder-code

High. On by default.

Catches comments such as `// ... existing code ...`, `// ... rest of the code`,
`// ... (rest of the code remains the same)`, `// Rest of the code remains unchanged`,
`// [existing code]`, `// ... keep the rest as is`, `// TODO: implement`,
`// your code here` and `# implementation goes here`.

Why: these come from pasting a chat answer that only showed part of the file. The
real code is missing.

```js
// Bad
export function saveUser(user) {
  // ... existing code ...
}

// Good
export function saveUser(user) {
  return db.users.save(user);
}
```

## placeholder-test

Medium. On by default. Test files only, in JavaScript, TypeScript and Python.

Catches a test whose body cannot fail:

- an assertion on the literal `true`: `expect(true).toBe(true)`,
  `expect(true).toEqual(true)`, `expect(true).toBeTruthy()`;
- an empty test body: `it('removes an item', () => {})`,
  `test('adds', async () => {})`;
- Python: a body that is only `assert True`, or a test that only `pass`es, such as
  `def test_total(): pass`.

Why: when an agent cannot make a test pass, it sometimes replaces the check with
one that cannot fail, or empties the test. The suite stays green and the feature
is not tested.

```js
// Bad
it('removes an item', () => {
  expect(true).toBe(true);
});

// Good
it('removes an item', () => {
  expect(cart.items).toEqual([]);
});
```

`expect(result).toBe(true)`, `assert result` and `it.todo('...')` are not
flagged: the first two compare a real value, and the third is Jest's own way to
list a planned test. Dart is out of scope on purpose: `expect(true, isTrue)` is
how many published Dart tests mark that a point was reached.

## catch-rethrow

Medium. On by default.

Catches a catch block whose only statement throws the same error again.

Why: it does nothing except add noise and a stack frame.

```js
// Bad
try { run(); } catch (e) { throw e; }

// Good
run();
```

```python
# Bad
try:
    run()
except ValueError as e:
    raise
```

In C#, a bare `throw;` counts as throwing the same error again.

Not flagged: a catch that only rethrows when another catch of the same `try`
follows it, such as Python `except PermissionError: raise` before
`except OSError:`, or Java `catch (FileNotFoundException e) { throw e; }` before
`catch (IOException e)`. It lets that error skip the broader handler.

## debug-leftover

Medium. On by default. Skips test files, example files and files in `scripts/`,
`script/`, `bin/`, `tools/` and `cli/`.

Catches `debugger`, `breakpoint()`, `pdb.set_trace()`, `console.debug(...)`,
`console.log('label:', value)` and `console.log` calls whose text says `debug`,
`here`, `test` or `>>>`.

In Rust it flags the `dbg!` macro. In Ruby it flags `binding.pry`, `binding.irb`
and `byebug`. In PHP it flags calls to `var_dump`, `dd` and `dump`.
In Python it flags `print(f"{x=}")` and `print` calls whose text says `debug`,
`here`, `test` or `>>>`, such as `print("here")` and `print("debug:", user)`.
In Java, Go, C#, Kotlin, Ruby, Rust and PHP it flags plain print calls
(`System.out.println`, `fmt.Println`, `fmt.Printf`, `log.Println`,
`Console.WriteLine`, `println`, `puts`, `p`, `println!`, `eprintln!`, `echo`,
`error_log` and similar) whose first string starts with `>>>`, consists of
`debug` or `here`, or starts with `debug:` or a similar `debug`/`here` label.
Bare `test` and `testing` messages can include a number or punctuation, such
as `"test 2"` or `"TEST!"`.
For example, replace `let size = dbg!(items.len());` with `let size = items.len();`.

Why: debug output in a pull request means the change was not cleaned up.

```js
// Bad
console.log('user:', user);
console.log('here');
debugger;

// Good
logger.info('user.loaded', { userId: user.id });
```

```python
# Bad
print(f"{user=}")
print("here")
```

```go
// Bad
fmt.Println("here")
fmt.Printf("debug: %v\n", user)
```

Not flagged: `print(result)` and `print(f"Saved {count} files")` are ordinary
output, not debugging. Neither are `fmt.Println(result)`,
`System.out.println("Saved " + count)` and
`System.out.println("Run the test suite here")`.

## type-escape

Medium. On by default. TypeScript and Python files only. Skips test files.

Catches `as any`, `: any`, `// @ts-ignore` and Python `# type: ignore` with no
error code.

Why: the type checker found a problem and was told to be quiet.

```ts
// Bad
export function saveUser(user: any) {}
const id = (request as any).user.id;

// Good
export function saveUser(user: User) {}
```

`# type: ignore[attr-defined]` is not flagged: naming the error shows it was a
choice. `as unknown as T` is not flagged either.

## lint-escape

Low. On by default. JavaScript, TypeScript, Python, Go, Java, Kotlin and C#
files only. Skips test files.

Catches lint suppressions that name no rule: bare `// eslint-disable-next-line`,
`// eslint-disable-line` and `/* eslint-disable */` in JavaScript and TypeScript,
bare `# noqa` and `# pylint: disable=all` in Python, bare `//nolint` in Go,
`@SuppressWarnings("all")` in Java and Kotlin, and bare `#pragma warning disable`
in C#.

Why: silencing every lint rule at once hides unrelated bugs alongside the warning
you meant to skip.

```js
// Bad
// eslint-disable-next-line
const config = require(configPath);

// Good
// eslint-disable-next-line global-require
const config = require(configPath);
```

```python
# Bad
from cart import *  # noqa

# Good
from cart import *  # noqa: F403
```

Not flagged: any suppression that names a rule or warning id, such as
`// eslint-disable-next-line no-console`, `# noqa: E501`, `//nolint:errcheck`,
`@SuppressWarnings("unchecked")` and `#pragma warning disable CS0168`.

## change-history-comment

Medium. On by default.

Catches comments that start by describing the edit: `// Updated to use ...`,
`// Changed from ...`, `// Added error handling`, `// Fixed the bug where ...`,
`// New: ...`. `// Switched`, `// Moved` and `// Converted` count only together with
what the edit is for (`// Converted to use ...`), because `// Converted to UTC before
we compare` describes the value.

Why: the next reader needs to know what the code does, not what it used to do.
That history belongs in the commit message.

```js
// Bad
// Updated to use the new cache API
const user = cache.get(id);

// Good
// The cache is filled at login, so this never hits the database.
const user = cache.get(id);
```

## narration-comment

Medium. On by default.

Catches comments where the assistant talks to the person who prompted it:
`// Let me ...`, `// I've added ...`, `// I'll add ...`, `// As requested, ...`,
`// Now let's ...`, `// Here's the updated ...`, `// Hope this helps`.

Why: the comment was written for the chat, not for the next reader.

```js
// Bad
// I've added a guard so this doesn't crash
if (!user) return null;

// Good
// Deleted accounts resolve to null before session lookup.
if (!user) return null;
```

"Let's" and "here we" alone are not flagged. Human code uses them all the time.
`I've`, `I have` and `I'll` count only when an edit verb follows, as in
`I've added` or `I'll update`. So `I have to ...`, `I have no idea ...` and
`I'll keep ...` are not flagged.

## disclaimer-comment

Medium. On by default.

Catches comments such as `// In a real application you would ...`,
`// For demonstration purposes`, `// This is a simplified version`,
`// You may want to add ...`, `// In production you would ...`. `// You may want to
call ...` without a word such as `add`, `harden` or `replace` is advice to the caller,
and `// This is a mock ...` in a test file labels a fake, so neither is flagged.

Why: this is production code. If the thing matters, do it now or open an issue.

```js
// Bad
// In a real application you would hash this password
user.password = input.password;

// Good
user.passwordHash = await hashPassword(input.password);
```

## placeholder-value

Medium. On by default. Skips markdown, test files, example files and files such
as `.env.example` or `config.sample.json`. An example file is one named
`*.example.*` or `*.sample.*`, or any file inside an `example`, `examples`,
`sample`, `samples`, `demo`, `demos` or `fixtures` folder. Folders under `java/`,
`kotlin/`, `scala/` or `groovy/` are a package name, so `com/example/demo` is not one.

Catches values like `your-api-key-here`, `YOUR_API_KEY`, `"<your-server-url>"`,
`REPLACE_ME` and `"changeme"` in code.

Why: a placeholder that reaches main is a bug waiting for the first request.

```js
// Bad
const apiKey = 'your-api-key-here';

// Good
const apiKey = process.env.PAYMENTS_API_KEY;
```

## restating-comment

Low. On by default.

Catches a short comment (2 to 6 words) whose words almost all appear in the line
right below it.

Why: it repeats the code. A comment should say why, or not be there.

```js
// Bad
// get user by id
const user = getUserById(id);

// Good
// Admins can open any profile, so skip the ownership check.
const user = getUserById(id);
```

Not flagged: one-word section labels, banners such as `// ---- users ----`,
commented-out code, Go doc comments that start with the name they describe, and
lines in the middle of a longer comment.

## emoji-in-code

Low. On by default. Skips test files and YAML or TOML config.

Catches an emoji at the start of a comment, or inside a logging call such as
`console.log`, `logger.info` or `print`.

Why: emoji in logs break log search and look out of place in production output.

```js
// Bad
console.log('✅ User saved');
// 🚀 fast path

// Good
logger.info('user.saved', { userId: user.id });
// Skip validation when the token signature was already verified.
```

Emoji used as data (`const icon = '🦄'`) is not flagged.

## buzzword

Low. On by default. Reads comments, markdown and commit messages.

Catches phrases such as "delve into", "tapestry", "it's worth noting",
"in today's fast-paced", "game-changer", "unleash the", "elevate your",
"embark on", "a testament to", "ever-evolving", "cutting-edge", "supercharge"
and "navigate the complexities".

Why: plain words are clearer and do not read like a brochure.

```text
Bad:  feat: supercharge user caching
Good: feat: cache users for 5 minutes
```

## em-dash

Low. **Off by default.**

Catches the em dash character (—) in code, markdown and commit messages. Points
stop at 5 per file and 5 per commit.

Why it is off: plenty of careful human writers use em dashes. In calibration,
every em dash in express, requests and ky was written by a person. Turn it on if
your team has decided not to use them.

In the Bad line, `<U+2014>` stands for the em dash character itself.

```text
Bad:  // Retry once <U+2014> wait 5s
Good: // Retry once, then wait 5s
```

## ai-attribution

High. **Off by default.**

Catches tool credit in commit messages, such as `Co-Authored-By: Claude`,
`Generated with Claude Code`, or Copilot, Cursor and ChatGPT credit lines.

Why it is off: many teams require this disclosure, and that is a fair policy.
Turn it on only if your team has decided commits carry no tool credit.

```text
Bad:  Co-Authored-By: Claude <noreply@anthropic.com>
Good: fix: handle missing base branch
```
