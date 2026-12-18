import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES } from '../src/rules.js';
import { checkFile } from '../src/check.js';

const EM_DASH = String.fromCharCode(0x2014);
const DEFAULT_RULES = new Set(RULES.filter((rule) => rule.defaultOn).map((rule) => rule.id));
const ALL_RULES = new Set(RULES.map((rule) => rule.id));

function ruleIds(path, lines, enabled = ALL_RULES) {
  const file = { path, lines: lines.map((text, index) => ({ number: index + 1, text })) };
  return checkFile(file, enabled).map((finding) => finding.rule);
}

function assertFlags(rule, path, line) {
  assert.ok(ruleIds(path, [line]).includes(rule), `expected ${rule} on: ${line}`);
}

function assertClean(rule, path, line) {
  assert.ok(!ruleIds(path, [line]).includes(rule), `did not expect ${rule} on: ${line}`);
}

describe('placeholder-code', () => {
  test('flags pasted placeholders', () => {
    assertFlags('placeholder-code', 'a.js', '// ... existing code ...');
    assertFlags('placeholder-code', 'a.js', '  // ... rest of the code');
    assertFlags('placeholder-code', 'a.ts', '// TODO: implement');
    assertFlags('placeholder-code', 'a.js', '// your code here');
    assertFlags('placeholder-code', 'a.py', '# implementation goes here');
    // A pointer write starts with *, but it is code, not a block comment line (#34).
    assertFlags('placeholder-code', 'a.go', '*out = 0 // TODO: implement');
    assertFlags('placeholder-code', 'a.c', '\t*out = 0; // TODO: implement');
  });
  test('flags other wordings of the same leftover (#36)', () => {
    assertFlags('placeholder-code', 'a.js', '// ... (rest of the code remains the same)');
    assertFlags('placeholder-code', 'a.js', '// Rest of the code remains unchanged');
    assertFlags('placeholder-code', 'a.js', '// [existing code]');
    assertFlags('placeholder-code', 'a.js', '// ... keep the rest as is');
    assertFlags('placeholder-code', 'a.py', '# rest of the file stays the same');
    assertFlags('placeholder-code', 'a.ts', '// The rest of the component is unchanged.');
    assertFlags('placeholder-code', 'a.js', '// [... existing code ...]');
    assertFlags('placeholder-code', 'a.js', '// (previous code)');
  });
  test('leaves normal comments alone', () => {
    assertClean('placeholder-code', 'a.js', '// TODO: cache this');
    assertClean('placeholder-code', 'a.js', '// TODO: implement pagination');
    assertClean('placeholder-code', 'a.js', 'const rest = code.slice(1)');
    assertClean('placeholder-code', 'a.js', '// rest of the list is sorted below');
    assertClean('placeholder-code', 'a.js', '// The rest of the code runs after login.');
    assertClean('placeholder-code', 'a.js', '// keep the rest of the queue as is for retries');
    assertClean('placeholder-code', 'a.js', '// [existing users] are migrated in step 2');
    assertClean('placeholder-code', 'a.js', '// Rest of the request stays the same size, see #12');
  });
});

describe('focused-test', () => {
  test('flags each focused call once and only in JavaScript and TypeScript tests', () => {
    for (const callee of ['describe.only', 'it.only', 'test.only', 'context.only', 'suite.only',
      'test.describe.only', 'fit', 'fdescribe']) {
      const line = `${callee}('cart', checkCart);`;
      for (const path of ['test/cart.js', 'cart.spec.ts']) {
        assert.deepEqual(ruleIds(path, [line], DEFAULT_RULES), ['focused-test']);
      }
      assertClean('focused-test', 'src/cart.js', line);
      assertClean('focused-test', 'test/cart.py', line);
    }
    assertFlags('focused-test', 'cart.test.ts', "test . describe . only ('cart', checkCart);");
    assertFlags('focused-test', 'cart.test.ts', "/* cart */ it.only('cart', checkCart);");
    assert.deepEqual(ruleIds('cart.test.js', ['/*', "*/ fit('cart', checkCart);"]), ['focused-test']);
  });

  test('flags focus modifiers such as only.each and concurrent.only', () => {
    for (const line of [
      "it.only.each([[1]])('cart %i', checkCart);",
      "describe.only.each([[1]])('cart %i', checkCart);",
      "test.only.each([[1]])('cart %i', checkCart);",
      "test.concurrent.only('cart', checkCart);",
      "it.concurrent.only.each([[1]])('cart %i', checkCart);",
      "test.describe.serial.only('cart', checkCart);",
    ]) {
      assertFlags('focused-test', 'cart.test.js', line);
    }
    assertClean('focused-test', 'cart.test.js', "it.each([[1]])('cart %i', checkCart);");
  });

  test('leaves a bare fit() under test alone, and keeps Jasmine fit and fdescribe (#185)', () => {
    for (const line of [
      'const scale = fit({ width: 10 }, box);',
      'expect(fit(box)).toEqual(box);',
      'const result = await fit(box);',
      'return fit(box).then(done);',
      'const placed = ready ? fit(a) : fit(b);',
    ]) {
      assertClean('focused-test', 'cart.test.js', line);
    }
    assertFlags('focused-test', 'cart.test.js', "describe('cart', () => { fit('empties', checkCart); });");
    assertFlags('focused-test', 'cart.test.js', 'fit(');
    assertFlags('focused-test', 'cart.test.js', 'fdescribe(`cart`, checkCart);');
  });

  test('ignores text in JavaScript strings continued onto the next line', () => {
    const lines = ['const message = "see \\', 'it.only() in Mocha";'];
    assert.deepEqual(ruleIds('cart.test.js', lines), []);
  });

  test('ignores skipped tests, other methods, strings and comments', () => {
    for (const line of [
      "xit('cart', checkCart);",
      "it.skip('cart', checkCart);",
      "it.todo('cart');",
      'fit() {',
      'class Model { fit(x = initial()) { return x; } }',
      'model.fit(x);',
      'model . fit(x);',
      'model?.fit(x);',
      'model.test.describe.only(x);',
      'const message = "use it.only() like Mocha";',
      'const pattern = /test.only(x)/;',
      '// describe.only(x);',
      'cart();/* fit(x); */ release();',
      'cart();// fdescribe(x);',
    ]) {
      assertClean('focused-test', 'cart.test.js', line);
    }
  });
});

describe('debug-leftover', () => {
  test('recognizes Ruby debug calls in task, dependency and Rack files', () => {
    for (const path of ['tasks/build.rake', 'pkg/Rakefile', 'Gemfile', 'pkg.gemspec', 'config.ru']) {
      assertFlags('debug-leftover', path, 'binding.pry # inspect');
      assertClean('debug-leftover', path, 'work # binding.pry');
      assertClean('debug-leftover', path, 'puts "binding.pry"');
    }
  });
  test('recognizes PHP debug calls in phtml templates', () => {
    assertFlags('debug-leftover', 'views/item.phtml', '<?php var_dump($item); ?>');
    assertClean('debug-leftover', 'views/item.phtml', '<?php $name = "var_dump($item)"; ?>');
  });
  test('leaves example files alone, because an example prints to show its output', () => {
    for (const path of ['examples/basic/index.js', 'demo/app.js', 'fixtures/config.js', 'samples/a.js']) {
      assertClean('debug-leftover', path, "console.log('here');");
    }
    assertFlags('debug-leftover', 'src/app.js', "console.log('here');");
    assertFlags('debug-leftover', 'src/examples-list.js', "console.log('here');");
  });
  test('flags debug output', () => {
    assertFlags('debug-leftover', 'a.js', '  debugger;');
    assertFlags('debug-leftover', 'a.py', 'breakpoint()');
    assertFlags('debug-leftover', 'a.py', 'import pdb; pdb.set_trace()');
    assertFlags('debug-leftover', 'a.js', 'console.debug(x)');
    assertFlags('debug-leftover', 'a.js', "console.log('user:', user)");
    assertFlags('debug-leftover', 'a.js', 'console.log("debug", x)');
    assertFlags('debug-leftover', 'a.js', "console.log('here')");
    assertFlags('debug-leftover', 'a.py', 'print(f"{user=}")');
    assertFlags('debug-leftover', 'a.py', 'print("here")');
    assertFlags('debug-leftover', 'a.py', 'print("debug:", user)');
  });
  test('flags language-specific debugging calls only in their own files', () => {
    const cases = {
      py: ['print(f"{user=}")'],
      rs: ['let item = dbg!(value);'],
      rb: ['binding.pry', 'binding.irb', 'byebug'],
      php: ['var_dump($value);', 'dd($value);', 'dump($value);'],
    };
    for (const [extension, lines] of Object.entries(cases)) {
      for (const line of lines) {
        assertFlags('debug-leftover', 'a.' + extension, line);
        for (const other of ['js', 'py', 'rs', 'rb', 'php'].filter((ext) => ext !== extension)) {
          assertClean('debug-leftover', 'a.' + other, line);
        }
      }
    }
    // Ruby and PHP also have print, so only JavaScript and Rust skip these.
    for (const line of ['print("here")', 'print("debug:", user)']) {
      assertFlags('debug-leftover', 'a.py', line);
      assertFlags('debug-leftover', 'a.rb', line);
      assertFlags('debug-leftover', 'a.php', line);
      assertClean('debug-leftover', 'a.js', line);
      assertClean('debug-leftover', 'a.rs', line);
    }
    assertClean('debug-leftover', 'a.php', '$cache->dump($key);');
    assertClean('debug-leftover', 'a.php', 'function dump($value) {');
    assertClean('debug-leftover', 'a.rb', "require 'byebug'");
    assertClean('debug-leftover', 'a.php', 'echo "dd($value)";');
    assertClean('debug-leftover', 'a.rs', 'let size = 1; // dbg!(size)');
    assertClean('debug-leftover', 'a.rb', 'process(item) # binding.irb');
  });
  test('flags print("here") style calls in Java, Go, C#, Kotlin, Ruby, Rust and PHP', () => {
    const cases = {
      java: ['System.out.println("here");', 'System.out.println("DEBUG: " + user);', 'System.err.print("testing");'],
      go: ['\tfmt.Println("here")', '\tfmt.Printf("debug: %v\\n", user)', '\tlog.Println("testing")', '\tfmt.Println(`here`)', '\tfmt.Println("test 2")'],
      cs: ['Console.WriteLine("here");', 'Console.WriteLine($"debug: {user}");', 'Console.Write("HERE 2");'],
      kt: ['  println("here")', '  println("debug: $user")', '  System.out.println(">>> user")'],
      rb: ['puts "here"', 'puts "debug: #{user}"', "p('testing')", 'puts "here" # remove later'],
      rs: ['    println!("here");', '    eprintln!("debug {}", user);', '    print!("here\\n");'],
      php: ['echo "here";', 'error_log("debug");', "echo 'debug: ' . $user;"],
    };
    for (const [extension, lines] of Object.entries(cases)) {
      for (const line of lines) {
        assertFlags('debug-leftover', 'src/a.' + extension, line);
      }
    }
  });
  test('leaves real print calls alone in Java, Go, C#, Kotlin, Ruby, Rust and PHP', () => {
    assertClean('debug-leftover', 'a.go', 'fmt.Println(result)');
    assertClean('debug-leftover', 'a.go', 'fmt.Printf("Test results: %d passed\\n", passed)');
    assertClean('debug-leftover', 'a.go', 'x := 1 // fmt.Println("here")');
    assertClean('debug-leftover', 'a.java', 'System.out.println("Saved " + count);');
    assertClean('debug-leftover', 'a.java', 'System.out.println("Run the test suite here");');
    assertClean('debug-leftover', 'a.java', 'log.println("here");');
    assertClean('debug-leftover', 'a.cs', 'Console.WriteLine("Debug mode is on");');
    assertClean('debug-leftover', 'a.kt', 'println("Testing connection to $host")');
    assertClean('debug-leftover', 'a.rb', 'puts "Here are the results:"');
    assertClean('debug-leftover', 'a.rb', 'output.puts "here"');
    assertClean('debug-leftover', 'a.rs', 'println!("{}", value);');
    // Test runners print these as real output.
    assertClean('debug-leftover', 'a.rs', 'println!("Testing {}", id);');
    assertClean('debug-leftover', 'a.rs', 'print!("test {} ... ", id);');
    assertClean('debug-leftover', 'a.rs', 'print!("test ");');
    assertClean('debug-leftover', 'a.go', 'fmt.Printf("test=Hello CGI\\r\\n")');
    assertClean('debug-leftover', 'a.php', 'echo $here;');
    assertClean('debug-leftover', 'src/test/java/AppTest.java', 'System.out.println("here");');
    assertClean('debug-leftover', 'scripts/build.go', 'fmt.Println("here")');
    assertClean('debug-leftover', 'a.js', 'System.out.println("here");');
  });
  test('leaves real output and tests alone', () => {
    assertClean('debug-leftover', 'a.js', 'console.log(output)');
    assertClean('debug-leftover', 'a.js', "console.log('Saved 3 files')");
    assertClean('debug-leftover', 'a.py', 'print(result)');
    assertClean('debug-leftover', 'a.py', 'print(f"Saved {count} files")');
    assertClean('debug-leftover', 'src/a.test.js', 'debugger;');
  });
  test('leaves format strings and doc examples alone (calibration)', () => {
    assertClean('debug-leftover', 'a.js', "verbose && console.log('\\n   %s:', name);");
    assertClean('debug-leftover', 'scripts/report.js', "console.log('Rows found:', rows.length);");
    assertClean('debug-leftover', 'src/server.js', "console.log('Listening on port:', port);");
    assertClean('debug-leftover', 'src/a.js', "console.log('============');");
    assertClean('debug-leftover', 'src/a.js', "console.log('\\n--- summary ---');");
    const docExample = ['/**', '@example', "console.log('Ky error occurred:', error.message);", '*/'];
    assert.ok(!ruleIds('a.ts', docExample).includes('debug-leftover'));
  });
});

describe('type-escape', () => {
  test('flags silenced types', () => {
    assertFlags('type-escape', 'a.ts', 'const x = y as any;');
    assertFlags('type-escape', 'a.ts', 'const f = (a: any) => a;');
    assertFlags('type-escape', 'a.ts', '// @ts-ignore');
    assertFlags('type-escape', 'a.py', 'x = f()  # type: ignore');
  });
  test('leaves typed code alone', () => {
    assertClean('type-escape', 'a.py', 'x = f()  # type: ignore[attr-defined]');
    assertClean('type-escape', 'a.js', 'const x = y as any;');
    assertClean('type-escape', 'a.ts', 'const company = getCompany();');
    assertClean('type-escape', 'a.ts', "const label = 'pick: any';");
    assertClean('type-escape', 'a.tsx', 'const t = y as unknown as T;');
    assertClean('type-escape', 'test/hooks.ts', 'parent.extend((options: any) => {');
  });
});

describe('lint-escape', () => {
  test('flags bare lint suppressions (#189)', () => {
    assertFlags('lint-escape', 'a.js', '// eslint-disable-next-line');
    assertFlags('lint-escape', 'a.ts', '// eslint-disable-line');
    assertFlags('lint-escape', 'a.js', '/* eslint-disable */');
    assertFlags('lint-escape', 'a.tsx', '// eslint-disable-next-line -- legacy');
    assertFlags('lint-escape', 'a.py', 'from cart import *  # noqa');
    assertFlags('lint-escape', 'a.py', 'import os  # NOQA');
    assertFlags('lint-escape', 'a.py', '# pylint: disable=all');
    assertFlags('lint-escape', 'a.go', 'x := run() //nolint');
    assertFlags('lint-escape', 'a.go', 'x := run() // nolint // legacy');
    assertFlags('lint-escape', 'a.go', 'x := run() //nolint:all');
    assertFlags('lint-escape', 'A.java', '@SuppressWarnings("all")');
    assertFlags('lint-escape', 'A.java', '@SuppressWarnings({"all"})');
    assertFlags('lint-escape', 'A.kt', '@SuppressWarnings("ALL")');
    assertFlags('lint-escape', 'A.cs', '#pragma warning disable');
    assertFlags('lint-escape', 'A.cs', '  #pragma warning disable // temporary');
  });
  test('leaves named suppressions, other languages and tests alone (#189)', () => {
    assertClean('lint-escape', 'a.js', '// eslint-disable-next-line no-console');
    assertClean('lint-escape', 'a.ts', '// eslint-disable-line @typescript-eslint/no-explicit-any');
    assertClean('lint-escape', 'a.js', '/* eslint-disable no-undef */');
    assertClean('lint-escape', 'a.js', '/* eslint-enable */');
    assertClean('lint-escape', 'a.py', 'from cart import *  # noqa: F403');
    assertClean('lint-escape', 'a.py', 'x = 1  # noqa: E501');
    assertClean('lint-escape', 'a.py', '# pylint: disable=too-many-arguments');
    assertClean('lint-escape', 'a.go', 'x := run() //nolint:errcheck');
    assertClean('lint-escape', 'A.java', '@SuppressWarnings("unchecked")');
    assertClean('lint-escape', 'A.java', '// @SuppressWarnings("all")');
    assertClean('lint-escape', 'A.cs', '#pragma warning disable CS0168');
    assertClean('lint-escape', 'A.cs', '#pragma warning restore');
    assertClean('lint-escape', 'A.cs', '// #pragma warning disable');
    assertClean('lint-escape', 'test/a.js', '// eslint-disable-next-line');
    assertClean('lint-escape', 'test/a.py', 'from cart import *  # noqa');
    assertClean('lint-escape', 'a.rb', '# noqa');
  });
});

describe('change-history-comment', () => {
  test('flags comments about the edit', () => {
    assertFlags('change-history-comment', 'a.js', '// Updated to use the new API');
    assertFlags('change-history-comment', 'a.js', '// Changed from map to set');
    assertFlags('change-history-comment', 'a.js', '// Added error handling');
    assertFlags('change-history-comment', 'a.py', '# Fixed the bug where');
    assertFlags('change-history-comment', 'a.js', '// New: retry');
    assertFlags('change-history-comment', 'a.js', '// Converted to use the shared clock');
    assertClean('change-history-comment', 'a.js', '// Converted to UTC before we compare');
    assertClean('change-history-comment', 'a.js', '// Moved to the end of the queue');
    assertClean('change-history-comment', 'a.js', '// Switched from polling to events once the socket is open');
  });
  test('leaves comments about the code alone', () => {
    assertClean('change-history-comment', 'a.js', '// Added items stay in the queue until flush');
    assertClean('change-history-comment', 'a.js', '// Fixed / variable rates use the base price');
    assertClean('change-history-comment', 'a.js', '// Fixed string length for the id column');
    assertClean('change-history-comment', 'a.js', '// Updated mapping table lives in the cache');
    assertClean('change-history-comment', 'a.js', "// Added to each user's roles; roles already there stay.");
    const continued = ruleIds('a.js', ['// The proxy check runs once the middleware is', '// added to the chain.']);
    assert.ok(!continued.includes('change-history-comment'));
  });
});

describe('narration-comment', () => {
  test('flags the AI talking', () => {
    assertFlags('narration-comment', 'a.js', '// Let me check');
    assertFlags('narration-comment', 'a.js', '// As requested, retry twice');
    assertFlags('narration-comment', 'a.js', "// I've added a guard so this does not crash");
    assertFlags('narration-comment', 'a.js', '// I have updated the cache key');
    assertFlags('narration-comment', 'a.js', "// I'll update the timeout handler next");
    assertFlags('narration-comment', 'a.js', "// I've also added a null check");
    assertFlags('narration-comment', 'a.js', '// I have now renamed the handler');
    assertFlags('narration-comment', 'a.js', "// Here's the updated function");
    assertFlags('narration-comment', 'a.js', '// Sure! Here is the fixed version');
    assertFlags('narration-comment', 'a.js', '// Certainly, this handles the edge case');
    assertFlags('narration-comment', 'a.js', '// Hope this helps');
    assertFlags('narration-comment', 'a.py', '# Here is the corrected code');
    assertFlags('narration-comment', 'a.js', '// Feel free to modify this as needed');
    assertFlags('narration-comment', 'a.js', "// I'll now add the retry");
  });
  test('leaves normal comments alone', () => {
    assertClean('narration-comment', 'a.js', '// lets the caller retry');
    assertClean('narration-comment', 'a.js', '// I have to parse this by hand because the library drops the sign');
    assertClean('narration-comment', 'a.js', "// I'll keep the old route until v3 ships");
    assertClean('narration-comment', 'a.js', '// I have no idea why this offset is needed, but the tests need it');
    assertClean('narration-comment', 'a.js', "// I've also seen this fail on Windows");
    assertClean('narration-comment', 'Overloads.java', '// Let method M be the most specific overload');
    assertClean('narration-comment', 'Overloads.java', '// Let metadata stay empty until the header is read.');
  });
  test('leaves common human phrasing alone (calibration)', () => {
    assertClean('narration-comment', 'a.go', "// Let's add the --help and --version flag ourselves");
    assertClean('narration-comment', 'a.js', '// here we validate the API key,');
    assertClean('narration-comment', 'a.go', '// Here we are validating the existing type');
    assertClean('narration-comment', 'a.js', '// Now we save');
    assertClean('narration-comment', 'build.sh', '# Step 1: build');
    assertClean('narration-comment', 'a.js', '// Step 1: parse');
    assertClean('narration-comment', 'a.js', "// Here's the thing about timezones");
    // The second line of a wrapped "make sure" / "not sure", and plain documentation (#161).
    assertClean('narration-comment', 'aom_codec.h', '// sure, DO NOT use experimental features.');
    assertClean('narration-comment', 'Bounds.h', '/// sure, this function returns "false".');
    assertClean('narration-comment', 'gstdio.h', '* Sure, it would be nicer to use a struct here');
    assertClean('narration-comment', 'extractdoc.go', '// Here is the complete description of the tool.');
  });
});

describe('disclaimer-comment', () => {
  test('flags disclaimers', () => {
    assertFlags('disclaimer-comment', 'a.js', '// In a real application you would cache this');
    assertFlags('disclaimer-comment', 'a.js', '// For demonstration purposes');
    assertFlags('disclaimer-comment', 'a.js', '// This is a simplified version');
    assertFlags('disclaimer-comment', 'a.js', '// You may want to add logging');
    assertFlags('disclaimer-comment', 'a.js', '// In production you would use a queue');
    assertFlags('disclaimer-comment', 'a.js', '// This is a mock of the payment API');
    assertClean('disclaimer-comment', 'a.js', '// You may want to call close() afterwards');
    assertClean('disclaimer-comment', 'a.js', '// This is a simple wrapper around fetch');
    assertClean('disclaimer-comment', 'a.test.js', '// This is a mock of the payment API');
  });
  test('leaves explanations alone (calibration)', () => {
    assertClean('disclaimer-comment', 'a.js', '// Without this you would need to');
    assertClean('disclaimer-comment', 'a.py', "# For simplicity, we're going to assume that the client cert is");
  });
});

describe('placeholder-value', () => {
  test('flags placeholder values in code', () => {
    assertFlags('placeholder-value', 'a.js', 'const key = "your-api-key-here";');
    assertFlags('placeholder-value', 'a.js', "token: 'YOUR_API_KEY',");

    assertFlags('placeholder-value', 'a.js', 'const key = YOUR_API_KEY;');
    assertFlags('placeholder-value', 'a.js', 'const token = PUT_YOUR_TOKEN_HERE;');

    assertFlags('placeholder-value', 'a.js', "const a = 'YOUR-API-KEY';");
    assertFlags('placeholder-value', 'a.js', "const b = 'ENTER_YOUR_API_KEY';");
    assertFlags('placeholder-value', 'a.js', "const c = 'YOUR_KEY_HERE';");
    assertFlags('placeholder-value', 'a.js', "const d = 'INSERT_API_KEY_HERE';");

    assertFlags('placeholder-value', 'a.js', 'const url = "<your-server-url>";');
    assertFlags('placeholder-value', 'a.py', 'password = "changeme"');
    assertFlags('placeholder-value', 'a.js', 'const secret = REPLACE_ME;');

    // A placeholder after a word is still a value, not a sentence.
    assertFlags('placeholder-value', 'a.js', "const headers = { Authorization: 'Bearer YOUR_API_KEY' };");
    assertFlags('placeholder-value', 'a.sh', 'curl -H "Authorization: Bearer YOUR_API_TOKEN" https://api.example.com');
    assertFlags('placeholder-value', 'a.js', "  return 'changeme';");
    assertFlags('placeholder-value', 'a.py', 'PASSWORD = os.environ.get("DB_PASSWORD") or "changeme"');
  });
  test('leaves docs, examples and tests alone', () => {
    assertClean('placeholder-value', 'README.md', 'export TOKEN=YOUR_API_KEY');
    assertClean('placeholder-value', '.env.example', 'TOKEN=YOUR_API_KEY');
    assertClean('placeholder-value', 'test/a.js', "token: 'YOUR_API_KEY',");
    // A file inside an examples, demo or fixtures folder is example code too (#73).
    for (const path of ['examples/basic/index.js', 'demo/app.js', 'fixtures/config.js']) {
      assertClean('placeholder-value', path, "const apiKey = 'YOUR_API_KEY';");
    }
    assertFlags('placeholder-value', 'src/examples-list.js', "const apiKey = 'YOUR_API_KEY';");
    assertFlags('placeholder-value', 'src/main/java/com/example/demo/DemoApplication.java', 'String apiKey = "YOUR_API_KEY";');

    assertClean('placeholder-value', 'a.js', 'const API_KEY_HERE_ENV = process.env.API_KEY;');
    assertClean('placeholder-value', 'a.js', "const hint = 'Add your key in settings';");

    assertClean('placeholder-value', 'a.js', 'const ENTER_KEY = 13;');
    assertClean('placeholder-value', 'a.js', 'const input_key = readKey();');
    assertClean('placeholder-value', 'a.js', "export const ADD_TOKEN = 'auth/addToken';");

    // The same words inside a sentence are copy the user reads, not a value
    // left behind (openslop's provider form and its feature mock-ups).
    assertClean('placeholder-value', 'a.jsx', 'placeholder="Paste in your API key here"');
    assertClean('placeholder-value', 'a.py', 'c.text(x, y, "Paste in your API key here", 9, t["muted"])');
  });
});

describe('emoji-in-code', () => {
  test('flags emoji in code', () => {
    assertFlags('emoji-in-code', 'a.js', 'console.log("✅ done")');
    assertFlags('emoji-in-code', 'a.js', "logger.info('🚀 started', { port })");
    assertFlags('emoji-in-code', 'a.py', 'print("✅ done")');
    assertFlags('emoji-in-code', 'a.js', '// 🚀 fast path');
  });
  test('leaves data, docs, tests and CI files alone (calibration)', () => {
    assertClean('emoji-in-code', '.github/workflows/ci.yml', 'group: "${{ github.workflow }} ✨ ${{ github.ref }}"');
    assertClean('emoji-in-code', '.github/workflows/codeql.yml', '# 📚 See https://docs.github.com/en/actions');
    assertClean('emoji-in-code', 'test/body-size.ts', "t.is(getBodySize('😀'), 4);");
    assertClean('emoji-in-code', 'source/ky.ts', "//=> `{data: '🦄'}`");
    assertClean('emoji-in-code', 'src/a.js', "const icon = '🦄';");
  });
  test('leaves markdown and copyright signs alone', () => {
    assertClean('emoji-in-code', 'README.md', '## Done ✅');
    assertClean('emoji-in-code', 'a.js', '// Copyright © 2026');
  });
});

describe('em-dash', () => {
  test('is off by default (calibration)', () => {
    assert.ok(!ruleIds('README.md', [`Fast ${EM_DASH} and safe.`], DEFAULT_RULES).includes('em-dash'));
  });
  test('flags em dashes in code and markdown when on', () => {
    assertFlags('em-dash', 'a.js', `// fast ${EM_DASH} and safe`);
    assertFlags('em-dash', 'README.md', `Fast ${EM_DASH} and safe.`);
  });
  test('gives one finding per line', () => {
    const ids = ruleIds('README.md', [`a ${EM_DASH} b ${EM_DASH} c`]);
    assert.equal(ids.filter((id) => id === 'em-dash').length, 1);
  });
});

describe('buzzword', () => {
  test('flags buzzwords in comments and markdown', () => {
    assertFlags('buzzword', 'a.js', '// delve into the data');
    assertFlags('buzzword', 'a.py', '# a testament to good design');
    assertFlags('buzzword', 'README.md', "It's worth noting that this is fast.");
  });
  test('leaves code alone', () => {
    assertClean('buzzword', 'a.js', 'const seamlessMode = true;');
    assertClean('buzzword', 'a.js', 'const mode = "seamless";');
  });
  test('leaves normal prose and names alone (calibration)', () => {
    assertClean('buzzword', 'a.js', ' * work seamlessly within Express.');
    assertClean('buzzword', 'README.md', '- [Delve](https://github.com/derekparker/delve)');
  });
});

describe('every line', () => {
  test('skips lines longer than 1000 characters', () => {
    const long = 'debugger; ' + 'x'.repeat(1000);
    assert.deepEqual(ruleIds('a.js', [long]), []);
  });
  test('skips lines marked slop-check-ignore', () => {
    assert.deepEqual(ruleIds('a.js', ['debugger; // slop-check-ignore']), []);
    assert.deepEqual(ruleIds('a.js', ['debugger; // slop-check-ignore: test fixture']), []);
  });
  test('skips comma- or space-separated rule ids after slop-check-ignore', () => {
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore debug-leftover empty-catch']),
      [],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore debug-leftover, empty-catch']),
      [],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore debug-leftover empty-catch, restating-comment']),
      [],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore debug-leftover,']),
      ['empty-catch'],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore debug-leftover, empty-catch,']),
      [],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore empty-catch fixture data']),
      ['debug-leftover'],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore empty-catch because of a fixture']),
      ['debug-leftover'],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore empty-catch unknown-rule debug-leftover']),
      ['debug-leftover'],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore empty-catch, typo-rule, debug-leftover']),
      [],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore empty-catch, the debug-leftover is fine']),
      ['debug-leftover'],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore empty-catch, typo-rule debug-leftover']),
      ['debug-leftover'],
    );
    assert.deepEqual(
      ruleIds('a.js', ['try { console.debug(1); } catch (e) {} // slop-check-ignore empty-catch,typo,debug-leftover']),
      [],
    );
    assert.deepEqual(
      ruleIds('a.md', [`supercharge ${EM_DASH} text <!-- slop-check-ignore buzzword em-dash -->`]),
      [],
    );
    assert.deepEqual(
      ruleIds('a.md', [`supercharge ${EM_DASH} text <!-- slop-check-ignore buzzword em-dash-->`]),
      [],
    );
    assert.deepEqual(
      ruleIds('a.md', [`supercharge ${EM_DASH} text <!-- slop-check-ignore buzzword-->`]),
      ['em-dash'],
    );
    assert.deepEqual(
      ruleIds('a.md', [`supercharge ${EM_DASH} text <!-- slop-check-ignore-->`]),
      [],
    );
  });
  test('skips files of unknown type', () => {
    assert.deepEqual(ruleIds('a.xyz', ['debugger;']), []);
  });
  test('findings carry file, line, weight and message', () => {
    const file = { path: 'a.js', lines: [{ number: 7, text: 'debugger;' }] };
    assert.deepEqual(checkFile(file, DEFAULT_RULES), [
      { rule: 'debug-leftover', weight: 3, message: 'Debug output left behind.', file: 'a.js', line: 7 },
    ]);
  });
});

describe('speed', () => {
  test('an unclosed quote followed by many escapes finishes fast', () => {
    const line = `const USAGE: &'static str = "Usage:${'\\n  -x'.repeat(22)}`;
    const start = performance.now();
    ruleIds('main.rs', [line]);
    assert.ok(performance.now() - start < 100, `took ${performance.now() - start} ms`);
  });
});

describe('placeholder-test', () => {
  test('flags a test that cannot fail (#186)', () => {
    assertFlags('placeholder-test', 'test/cart.test.js', '  expect(true).toBe(true);');
    assertFlags('placeholder-test', 'test/cart.test.ts', 'expect(true).toEqual(true)');
    assertFlags('placeholder-test', 'test/cart.test.js', 'expect(true).toBeTruthy();');
    assertFlags('placeholder-test', 'test/cart.test.js', "it('removes an item', () => {});");
    assertFlags('placeholder-test', 'test/cart.test.js', "test('adds', async () => {})");
    assertFlags('placeholder-test', 'test/test_cart.py', '    assert True');
    assertFlags('placeholder-test', 'test/test_cart.py', 'def test_total(): pass');
    // A trailing Python comment is an annotation, not a second statement (codex P2 on #199).
    assertFlags('placeholder-test', 'test/test_cart.py', '    assert True  # smoke test');
    assertFlags('placeholder-test', 'test/test_cart.py', 'def test_total(): pass  # pending');
    // Executable code after a leading block comment must still be inspected (codex P2 on #199).
    assertFlags('placeholder-test', 'test/cart.test.js', "/* note */ it('x', () => {});");
    assertFlags('placeholder-test', 'test/cart.test.js', '/* note */ expect(true).toBe(true);');
    assertClean('placeholder-test', 'test/cart.test.js', '/* note */ expect(result).toBe(true);');
    assertClean('placeholder-test', 'test/cart.test.js', '/* expect(true).toBe(true); */');
  });

  test('does not stall on a test name full of escapes (#186)', () => {
    // Two alternatives in the name group could each eat a backslash, so a long
    // escaped name backtracked exponentially before the fix (codex P1).
    const name = `${'\\\\'.repeat(72)}`;
    const line = `it('${name}', () => { go(); });`;
    const start = performance.now();
    ruleIds('test/cart.test.js', [line]);
    assert.ok(performance.now() - start < 1000, `took ${performance.now() - start} ms`);
  });

  test('ignores a placeholder inside a fixture string or a trailing comment (#186)', () => {
    assertClean('placeholder-test', 'test/cart.test.js', "const input = 'expect(true).toBe(true)';");
    assertClean(
      'placeholder-test',
      'test/cart.test.js',
      'expect(result).toBe(true); // unlike expect(true).toBe(true)',
    );
    assertClean('placeholder-test', 'test/cart.test.js', 'const doc = "it(\'x\', () => {})";');
  });

  test('ignores placeholder assertions shown as JSX text but checks JSX expressions', () => {
    assertClean('placeholder-test', 'test/cart.test.tsx', 'render(<pre>expect(true).toEqual(true)</pre>);');
    assertClean('placeholder-test', 'test/cart.test.jsx', "render(<pre>it('x', () => {})</pre>);");
    assertFlags('placeholder-test', 'test/cart.test.tsx', 'render(<pre>{expect(true).toEqual(true)}</pre>);');
  });

  test('filters nested JSX text inside expression containers (codex P2 on #199)', () => {
    assertClean('placeholder-test', 'test/cart.test.tsx', 'render(<div>{ready && <pre>expect(true).toEqual(true)</pre>}</div>);');
    assertFlags('placeholder-test', 'test/cart.test.tsx', 'render(<div>{ready && expect(true).toEqual(true)}</div>);');
  });

  test('carries unfinished JSX opening tags across source lines (codex P2 on #199)', () => {
    const source = [
      'render(',
      '  <pre',
      '    className="example">',
      '    expect(true).toEqual(true)',
      '  </pre>',
      ');',
    ];
    const file = {
      path: 'test/cart.test.tsx',
      lines: source.slice(3, 4).map((text, index) => ({ number: index + 4, text })),
      sourceLines: source.map((text, index) => ({ number: index + 1, text })),
    };
    assert.deepEqual(checkFile(file, DEFAULT_RULES), []);
  });

  test('excludes TSX generic arrows from opening-tag detection (codex P2 on #199)', () => {
    const source = [
      'const identity = <T,>(value: T) => value;',
      "it('empty', () => {});",
      'expect(true).toBe(true);',
    ];
    const file = {
      path: 'test/cart.test.tsx',
      lines: source.map((text, index) => ({ number: index + 1, text })),
      sourceLines: source.map((text, index) => ({ number: index + 1, text })),
    };
    const findings = checkFile(file, DEFAULT_RULES).map((finding) => `${finding.line}:${finding.rule}`);
    assert.ok(findings.includes('2:placeholder-test'), `expected empty test finding, got ${findings}`);
    assert.ok(findings.includes('3:placeholder-test'), `expected placeholder assertion finding, got ${findings}`);
  });

  test('preserves JSX delimiters before stripping JavaScript strings (codex P2 on #199)', () => {
    const source = ["render(<button>Don't click</button>);", 'expect(true).toBe(true);'];
    const file = {
      path: 'test/cart.test.tsx',
      lines: source.map((text, index) => ({ number: index + 1, text })),
      sourceLines: source.map((text, index) => ({ number: index + 1, text })),
    };
    const findings = checkFile(file, DEFAULT_RULES).map((finding) => `${finding.line}:${finding.rule}`);
    assert.ok(findings.includes('2:placeholder-test'), `expected placeholder assertion finding, got ${findings}`);
  });

  test('JSX tag scanning stays linear on long comparison chains (codex P1 on #199)', () => {
    const line = `const result = a${' <a'.repeat(16000)};`;
    const start = Date.now();
    assertClean('placeholder-test', 'test/cart.test.tsx', line);
    assert.ok(Date.now() - start < 1000, 'JSX preprocessing took too long on a long line');
  });

  test('preserves JSX nesting across source lines (codex P2 on #199)', () => {
    const source = [
      'render(',
      '  <pre>',
      '    expect(true).toEqual(true)',
      '  </pre>',
      ');',
    ];
    const file = {
      path: 'test/cart.test.tsx',
      lines: source.slice(2, 3).map((text, index) => ({ number: index + 3, text })),
      sourceLines: source.map((text, index) => ({ number: index + 1, text })),
    };
    assert.deepEqual(checkFile(file, DEFAULT_RULES), []);
  });

  test('flags empty tests whose title is an interpolated template literal', () => {
    assertFlags('placeholder-test', 'test/cart.test.js', 'it(`case ${name}`, () => {});');
    assertFlags('placeholder-test', 'test/cart.test.js', 'test(`a ${x} b ${y}`, async function () {});');
    assertClean('placeholder-test', 'test/cart.test.js', 'it(`case ${name}`, () => { run(); });');
    assertClean('placeholder-test', 'test/cart.test.js', 'it(name, () => {});');
    // A real test body with an empty callback must not be mistaken for the test callback.
    assertClean('placeholder-test', 'test/cart.test.js', "it('checks cart', () => { expect(result).toBe(true); visit({}, () => {}); });");
    assertClean('placeholder-test', 'test/cart.test.js', 'it(`case ${name}`, () => { expect(result).toBe(true); visit({}, () => {}); });');
  });

  test('ignores a placeholder inside a multiline template fixture (codex P2 on #199)', () => {
    const source = [
      'const fixture = `',
      'expect(true).toBe(true);',
      "it('x', () => {});",
      '`;',
    ];
    const file = {
      path: 'test/cart.test.js',
      lines: source.slice(1, 3).map((text, index) => ({ number: index + 2, text })),
      sourceLines: source.map((text, index) => ({ number: index + 1, text })),
    };
    assert.deepEqual(checkFile(file, DEFAULT_RULES), []);
  });

  test('stays quiet on a real assertion, a todo and a plain file (#186)', () => {
    assertClean('placeholder-test', 'test/cart.test.js', "expect(result).toBe(true);");
    // `true?` used to accept a variable named `tru`, whose value can be false
    // (codex P2 on #199).
    assertClean('placeholder-test', 'test/cart.test.js', 'expect(true).toBe(tru);');
    assertClean('placeholder-test', 'test/cart.test.js', 'expect(true).toEqual(truthy);');
    assertClean('placeholder-test', 'test/test_cart.py', 'assert result');
    assertClean('placeholder-test', 'test/cart.test.js', "it.todo('removes an item');");
    assertClean('placeholder-test', 'src/cart.py', 'assert True');
    assertClean('placeholder-test', 'src/cart.py', 'def test_total(): pass');
    assertClean('placeholder-test', 'src/cart.js', '  expect(true).toBe(true);');
    assertClean('placeholder-test', 'test/cart.test.js', "expect(value).toBeTruthy();");
  });
});
