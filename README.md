# slop-check

[![slop score](https://img.shields.io/badge/slop_score-0-brightgreen)](https://github.com/tisankanj/slop-check)
[![ci](https://github.com/tisankanj/slop-check/actions/workflows/ci.yml/badge.svg)](https://github.com/tisankanj/slop-check/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@tisankan/slop-check)](https://www.npmjs.com/package/@tisankan/slop-check)
[![socket](https://socket.dev/api/badge/npm/package/@tisankan/slop-check)](https://socket.dev/npm/package/@tisankan/slop-check)
[![marketplace](https://img.shields.io/badge/marketplace-slop--check-blue?logo=github)](https://github.com/marketplace/actions/slop-check)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![sponsor](https://img.shields.io/badge/sponsor-tisankanj-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/tisankanj)

**Catch AI slop in your diff before your reviewer does.**

slop-check is a free, zero-dependency linter for the leftovers of AI-generated
code. AI writes code fast, and it leaves things behind: swallowed errors,
`// ... existing code ...` pasted from a chat, comments that narrate the edit,
`as any`, debug logs. slop-check reads only the lines your git diff adds, flags
those leftovers with a one-line reason, and gives the change one number: the
slop score.

Run it as a command line tool, a GitHub Action or a pre-commit hook. It works the
same whether the code came from Claude Code, Cursor, GitHub Copilot, ChatGPT or a
person.

![slop-check output on a 16-line change: 10 findings, slop score 100, Pure slop](docs/demo.png)

<details>
<summary>The 16 lines behind this screenshot</summary>

```ts
import { db } from './db';

// Get user by id
export async function getUserById(id: string) {
  try {
    const user = await db.users.find(id);
    console.log('user:', user);
    return user;
  } catch (error) {}
}

// Updated to use the new cache API
export function saveUser(user: any) {
  // ... existing code ...
  console.log('✅ User saved');
}

// In a real application you would rotate this key
const apiKey = 'your-api-key-here';
```

Commit message: `feat: supercharge user caching`. <!-- slop-check-ignore -->

</details>

If slop-check is useful to you, a star helps other developers find it. To support the
work, you can sponsor it on [GitHub Sponsors](https://github.com/sponsors/tisankanj)
or [Buy Me a Coffee](https://buymeacoffee.com/tisankanj).

## Try it

Run it inside any git repo, on any branch. No config, no dependencies, no API keys.

```bash
npx @tisankan/slop-check
```

It compares your branch with `main` (or `master`, or `origin/HEAD`) and includes
uncommitted changes to tracked files. New files count once you `git add` them.
If it finds none of these bases, it says so on stderr and checks only uncommitted
changes. Pass the base to check the branch: `slop-check trunk`.
Needs Node.js 20 or newer. To install it once: `npm i -g @tisankan/slop-check`,
then run `slop-check`.

```bash
npx @tisankan/slop-check --all       # every tracked file
npx @tisankan/slop-check --staged    # staged changes, for a git hook
npx @tisankan/slop-check develop     # compare with another base
```

## What's your repo's slop score?

```bash
npx @tisankan/slop-check --all --badge
```

That prints a badge for your README, like the one at the top of this page:

```markdown
[![slop score](https://img.shields.io/badge/slop_score-0-brightgreen)](https://github.com/tisankanj/slop-check)
```

| Score | Label |
| --- | --- |
| 0 | Hand-written |
| 1 to 10 | Mostly human |
| 11 to 30 | Needs a once-over |
| 31 to 60 | Sloppy |
| 61 to 100 | Pure slop |

The score is slop points per 100 added lines, capped at 100. A high finding is
worth 5 points, a medium one 3, a low one 1. Changes under 20 lines count as 20,
so one small slip does not score like a disaster. Any change with a finding scores
at least 1, so `--max-score 0` always catches it.

## GitHub Action: check every pull request

```yaml
# .github/workflows/slop-check.yml
name: slop-check
on: [pull_request, merge_group]

permissions:
  contents: read
  pull-requests: write

jobs:
  slop-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: tisankanj/slop-check@v1
        with:
          max-score: 30
```

The action writes the report to the job summary, prints inline annotations on
the diff, and keeps one comment on the pull request up to date. It is also listed
on the [GitHub Marketplace](https://github.com/marketplace/actions/slop-check).

| Input | Default | What it does |
| --- | --- | --- |
| `scope` | `diff` | What to check. `diff` checks the changes since the base, as on a pull request. `all` checks every tracked file, which a `schedule` or `workflow_dispatch` run needs, since there is no diff there. |
| `max-score` | empty | Fail the job when the score is above this whole number from 0 to 100. An empty input uses `maxScore` from `.slopcheckrc.json` if set. With neither limit set, scores do not fail the job. |
| `working-directory` | empty | Folder inside the workspace that holds the repository to check, for a repository checked out with `actions/checkout` `path:`. It does not narrow the check to part of a repository: the whole repository that holds the folder is checked. A path outside the workspace fails the job. |
| `comment` | `true` | Post one PR comment and update it on every push. Use `on-findings` to skip creating a comment on clean PRs while updating earlier reports, or `false` to disable comments. Takes `true`, `false` or `on-findings`, in any case; any other value fails the job. |
| `annotations` | `true` | Show findings as inline annotations on the diff. Takes `true` or `false`, in any case; any other value fails the job. |
| `github-token` | `github.token` | Token used for the comment. |

Outputs: `score`, `findings` (the number of findings) and `label` (for example
`Mostly human`). Give the step an `id`, such as `id: slop`, to read them in later
steps as `${{ steps.slop.outputs.score }}`. Pull requests from forks get a
read-only token, so they get the job summary but no comment.

On `push`, a branch other than the default branch is compared with its merge base with
the default branch, so every push scores the whole branch, not only the new commits.
That needs the default branch in the checkout: use `actions/checkout` with
`fetch-depth: 0`. A push to the default branch is compared with the commit before the push.

### Under `pull_request_target`

Some teams use `pull_request_target` so fork PRs get a token that can comment. That event runs
from the base branch, and `actions/checkout` checks the base branch out by default, so there would
be nothing to check. slop-check stops with an error in that case instead of reporting a clean PR.
Check out the PR head commit:

```yaml
on: pull_request_target

permissions:
  contents: read
  pull-requests: write

jobs:
  slop-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
          persist-credentials: false
      - uses: tisankanj/slop-check@v1
```

slop-check only reads files and never runs the PR's code. Do not add steps to this workflow that
build, test or run anything from the PR, because that code would run with a token that can write.

The Action exits 1 when the score exceeds the configured limit and 2 for
invalid inputs, Git errors, or a broken `.slopcheckrc.json`.

## Rules: what slop-check flags

| Rule | Weight | Catches |
| --- | --- | --- |
| `empty-catch` | high | `catch (e) {}`, `except: pass`, `if err != nil {}` and empty Ruby `rescue` |
| `focused-test` | high | Focused calls such as `it.only()`, `test.describe.only()`, `fit()` and `fdescribe()` in JavaScript and TypeScript test files |
| `placeholder-code` | high | `// ... existing code ...`, `// TODO: implement` |
| `catch-rethrow` | medium | A catch block that only rethrows |
| `debug-leftover` | medium | `debugger`, `console.log('user:', user)`, `breakpoint()`, `dbg!`, `binding.pry`, `var_dump()`, `print(f"{x=}")` |
| `type-escape` | medium | `as any`, `: any`, `@ts-ignore`, bare `# type: ignore` |
| `lint-escape` | low | Bare `eslint-disable`, `# noqa`, `# pylint: disable=all`, `//nolint`, `@SuppressWarnings("all")`, `#pragma warning disable` |
| `change-history-comment` | medium | `// Updated to use ...`, `// Added error handling` |
| `narration-comment` | medium | `// Let me ...`, `// I've added ...`, `// As requested` |
| `disclaimer-comment` | medium | `// In a real application you would ...` |
| `placeholder-value` | medium | `'your-api-key-here'`, `YOUR_API_KEY`, `REPLACE_ME` |
| `restating-comment` | low | `// get user by id` above `getUserById(id)` |
| `emoji-in-code` | low | Emoji in log calls and at the start of comments |
| `buzzword` | low | Brochure phrases in comments, docs and commit messages |
| `em-dash` | low | The em dash character. **Off by default.** |
| `ai-attribution` | high | Tool credit lines in commits. **Off by default.** |

Every rule, with bad and good examples: [docs/rules.md](docs/rules.md).

## Supported languages

slop-check checks these languages and file types:

| Comment style | Languages |
| --- | --- |
| `//` | JavaScript, TypeScript, Java, Kotlin, Scala, Go, Rust, Swift, Dart, C, C++, C#, PHP, Groovy, Zig, Solidity |
| `#` | Python, Ruby, Shell (sh, bash, zsh), PowerShell, YAML, TOML, Terraform, R, Perl, Elixir, Julia, Dockerfile |
| `--` | SQL, Lua, Haskell |
| Text | Markdown, MDX and plain text, checked for buzzwords only |

A few rules need to understand the code itself. `empty-catch` knows
`catch (e) {}` in JavaScript, TypeScript, Java, Kotlin, C#, C++, Dart and PHP,
empty handlers on discarded promise chains in JavaScript and TypeScript,
Python `except`, Go `if err != nil {}` and Ruby `rescue`. `type-escape`
covers TypeScript and Python. `debug-leftover` also knows Rust `dbg!`, Ruby
`binding.pry`, `binding.irb` and `byebug`, PHP `var_dump`, `dd` and `dump`, and
Python `print(f"{x=}")` and `print("here")`. It also flags plain print calls
with debug-only messages in Java, Go, C#, Kotlin, Ruby, Rust and PHP.
Ruby checks also cover `Rakefile`, `Gemfile`, `.rake`, `.gemspec` and `.ru`
files, and PHP checks also cover `.phtml` templates. Files in other languages
are skipped.

## Quiet on human code

Before release, every rule ran against express, requests, cobra and ky: about
83,000 lines of code written by people. Any rule that fired on normal human code
more than once in ten was narrowed or switched off. On those four repos the
default rules now report 19 findings in total, almost all of them real restating
comments and real `as any` casts.

To repeat that run on the pinned commits, run `npm run calibrate` from a clone
of this repo (or `npm run calibrate -- --rule <id>` to inspect each finding).
See [scripts/calibrate.js](scripts/calibrate.js) and
[CONTRIBUTING.md](CONTRIBUTING.md#adding-or-changing-a-rule).

If slop-check flags something a careful person wrote on purpose, that is a bug.
Please [open an issue](https://github.com/tisankanj/slop-check/issues) with the line.

## Anti-slop, not anti-AI

slop-check does not try to guess whether AI wrote your code, and it does not care.
It flags leftovers a reviewer would ask you to remove, whoever typed them. That is
also why AI credit lines in commits are off by default: many teams require them.

## Config

Optional `.slopcheckrc.json` in the repo root. Command line flags win over it. A broken config (bad JSON, a non-object, or an invalid `maxScore`) is a usage error: slop-check exits `2` instead of running with defaults. Unknown keys, unknown rule names, and a wrong type for `rules`, `ignore` or `overrides` only give a warning.

```json
{
  "rules": { "em-dash": "on", "restating-comment": "off" },
  "ignore": ["docs/legacy/**", "**/*.generated.ts"],
  "overrides": [
    { "files": ["docs/**"], "rules": { "em-dash": "off" } },
    { "files": ["tools/dev-server/**"], "rules": { "debug-leftover": "off" } }
  ],
  "maxScore": 30
}
```

`ignore` supports `**`, `*` and `?` glob patterns. You can use folder names such as
`docs` or `docs/` to ignore a folder and its contents, or explicit patterns
such as `./docs/**` and `/docs/**`. A pattern without a slash matches that name
at any depth.

`overrides` turns rules `"on"` or `"off"` for matching paths without ignoring the
rest of the rules on those files. Each entry takes `files` (using the same glob
patterns as `ignore`) and `rules`. Later entries win over earlier ones, and every
matching entry wins over the top-level `rules`. Commit messages have no path, so
`overrides` never applies to them.

On the command line, `--ignore <glob>` adds a pattern on top of this list. Repeat
it to add more: `npx @tisankan/slop-check --ignore docs --ignore "**/*.generated.ts"`.

Dependencies, build output, lockfiles, minified files and generated code (`*.pb.go`, `*_pb2.py`, `*_pb2_grpc.py`, `*.g.dart`, `*.freezed.dart`, `*.pb.dart`, `*.pbenum.dart`, `*.pbgrpc.dart`, `*.pbjson.dart`) are skipped already.
A Go file whose header holds the [generated-code marker](https://go.dev/s/generatedcode) (`// Code generated ... DO NOT EDIT.`) is skipped too, whatever its name.
Add `slop-check-ignore` anywhere on a line to skip that line, or list rule ids after it (`slop-check-ignore empty-catch` or `slop-check-ignore empty-catch, restating-comment`) to skip only those rules. Separate rule ids with commas or spaces. Any other text after the marker (such as `slop-check-ignore: test fixture`) still skips the whole line.

## Git pre-commit hook

```bash
# .git/hooks/pre-commit
npx --yes @tisankan/slop-check --staged --max-score 30
```

To check the commit message before the commit is created, add a `commit-msg` hook too:

```bash
# .git/hooks/commit-msg
npx --yes @tisankan/slop-check --commit-msg "$1" --max-score 0
```

## pre-commit framework

To use slop-check with the [pre-commit](https://pre-commit.com) framework, add this to `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: https://github.com/tisankanj/slop-check
    rev: v1.4.0
    hooks:
      - id: slop-check
        args: [--max-score, '30']
```

To check commit messages too, add the `slop-check-commit-msg` hook under `hooks`. It
ships in the first release after v1.4.0, so set `rev` to that tag or a later one:

```yaml
      - id: slop-check-commit-msg
        args: [--max-score, '0']
```

Run `pre-commit install --hook-type commit-msg` so pre-commit also runs the
`slop-check-commit-msg` hook on commit messages (it skips Git comment lines,
respecting `core.commentChar` and `core.commentString`, and checks commit rules
such as `buzzword` and, when enabled, `ai-attribution`).

The `slop-check` hook checks the staged diff itself, so it does not need filenames passed by pre-commit.
With these arguments, each hook blocks the commit when the score exceeds its limit. Without a
score limit in the hook arguments or project configuration, it only reports findings,
and because the hook then always exits 0, pre-commit hides its output. To see the
findings without a score limit, set `verbose: true` on the hook:

```yaml
repos:
  - repo: https://github.com/tisankanj/slop-check
    rev: v1.4.0
    hooks:
      - id: slop-check
        verbose: true
```

## All options

```text
slop-check [base]          check the current branch against base
  --staged                 check staged changes only
  --commit-msg <file>      check a commit message file (for a commit-msg hook)
  --all                    check every tracked file
  --stdin                  read a unified diff from standard input
  --json                   print JSON instead of text
  --badge                  print a README badge for this score
  --gitlab                 print a GitLab Code Quality report (JSON)
  --max-score <n>          exit 1 if the score is above n
  --ignore <glob>          skip paths matching glob (repeatable)
  --list-rules             print every rule with its weight and status
  --explain <rule>         explain a rule with examples
  --no-color               plain output (NO_COLOR is also respected)
  -h, --help               show help
  -v, --version            show the version
```

Exit codes: `0` done, `1` score above `--max-score`, `2` usage, git error, or a broken `.slopcheckrc.json`.

`--json` prints `{ score, label, maxScore, passed, base, mode, files, addedLines, findings }`.
`maxScore` is the active score limit (`number` or `null`) and `passed` is `true` when the
score does not exceed it. Each finding has `rule`, `weight`, `message`, and either `file`
and `line` or `commit`.

## GitLab Code Quality report

`--gitlab` prints a [Code Quality](https://docs.gitlab.com/ee/ci/testing/code_quality.html) report: one
entry per file finding, with `description`, `check_name` (the rule id), `fingerprint` (a SHA-256 of rule,
file, line and message, so GitLab keeps the same finding across runs), `severity` (`major` for weight 5 and
above, `minor` for 2 and above, else `info`) and `location.path` with `location.lines.begin`.

```yaml
slop-check:
  image: node:20
  script:
    - npx @tisankan/slop-check origin/main --gitlab > gl-code-quality-report.json
  artifacts:
    reports:
      codequality: gl-code-quality-report.json
```

Commit-level findings have no file and line, so they are not in the report. `--gitlab` and `--json` are
both plain JSON on stdout; use one of them per run.

## FAQ

### What is AI slop in code?

AI slop is what unreviewed AI-generated code leaves behind: empty catch blocks
that hide errors, `// ... existing code ...` placeholders, debug logs, `as any`
casts, and comments that talk about the edit instead of explaining the code. Each
one is small, but a reviewer has to find and remove every one.

### Does slop-check detect AI-generated code?

No. It does not guess who wrote a line. It flags leftovers a reviewer would ask
you to remove, whether a person or a tool typed them.

### Does it work with Claude Code, Cursor, GitHub Copilot and ChatGPT?

Yes. slop-check reads your git diff, so it works with any editor and any coding
assistant. Run it after an AI session, in a git hook, or on every pull request.

### Which languages does slop-check support?

JavaScript, TypeScript, Python, Go, Java, Kotlin, Ruby, Rust, C#, PHP, Swift and
20 more languages and file types, plus Markdown. The full list is in
[Supported languages](#supported-languages).

### How is slop-check different from ESLint?

ESLint checks JavaScript and TypeScript files for style and correctness.
slop-check looks only at the lines a change adds, works across many languages
with one config, and looks for the leftovers of AI-assisted edits. It gives the
change one score you can gate a pull request on. Use it next to ESLint, not
instead of it.

### Can I fail a pull request when the slop score is too high?

Yes. Set `max-score` in the GitHub Action, or pass `--max-score` on the command
line. The check fails when the score is above that number.

### Does slop-check send my code anywhere?

No. The command line tool runs on your machine and makes no network calls. The
GitHub Action calls only the GitHub API, to post and update its pull request
comment.

### Is slop-check free?

Yes. It is open source under the MIT license, with no account, API key or paid
plan.

## Contributing

False positives are the most useful thing you can report.
[CONTRIBUTING.md](CONTRIBUTING.md) explains how to run the tests and add a rule,
and there are [good first issues](https://github.com/tisankanj/slop-check/labels/good%20first%20issue)
ready to pick up. Questions, feature ideas and stories about how you use
slop-check go in [Discussions](https://github.com/tisankanj/slop-check/discussions).

A new rule is one object in [src/rules.js](src/rules.js), a test file with
"flags" and "does not flag" cases, a section in [docs/rules.md](docs/rules.md), and
a run against a few human-written repos to show it stays quiet. `node --test` runs
everything. Zero dependencies is on purpose; please keep it that way.

This repo checks itself on every pull request with `max-score: 0`. Its test
fixtures and `docs/rules.md` are full of slop on purpose, so
[.slopcheckrc.json](.slopcheckrc.json) ignores them.

## Contributors

Thank you to everyone who has made slop-check better:
[Dillon](https://github.com/flipcyde101),
[Haseem Ajaz](https://github.com/haseemajaz),
[Subhash](https://github.com/kr-subh),
[Prakash Chand Jain](https://github.com/Prakash-codeMaker),
[JELLY](https://github.com/chenxiaokeng666-prog),
[Rishav Raj](https://github.com/rishav-raj-genx),
[Tejas Dadhich](https://github.com/Tejaa11),
[Abid Hasan](https://github.com/hasan2733),
[Danish Dev](https://github.com/Dani-Google),
[Shreeyassh](https://github.com/s1reyash),
[Haekal Sandewang](https://github.com/kalongol),
[viditsharma1405](https://github.com/viditsharma1405),
[90053Ayush2007](https://github.com/90053Ayush2007),
[Ammar Elkhateeb](https://github.com/AmmarBasha2011),
[isodev](https://github.com/iyazici00),
[Panda](https://github.com/PandaHUN777),
[Mrityunjay Tiwari](https://github.com/mrityunjay5004),
[Rachita Laad](https://github.com/RACHITALAAD),
[MOHAMED NDOUMGHAR](https://github.com/mndoumghar),
[RyZe](https://github.com/ryzetv7505),
[Belal Embaby](https://github.com/Bembaby),
[Lucas Longo](https://github.com/monchorox),
[yztutu](https://github.com/yztutu),
[Shahid Shamim Shah](https://github.com/imshah-id),
[KiranSinha](https://github.com/KiranSinha872),
[Tanveer Singh](https://github.com/tanveerchana),
[Tira](https://github.com/dongheun89),
[LittlePhantom20](https://github.com/Phantom6Paradise7),
[Hemino](https://github.com/miscos330),
[Beehtrix](https://github.com/Beehtrix),
[sync_riyansh](https://github.com/Riyanshverma),
[Divyansh Gupta](https://github.com/Divyanshgupta2580),
[Shivang Shukla](https://github.com/amshivang) and
[Polly Labs](https://github.com/pollychen-lab).

Want your name here? Pick up a [good first issue](https://github.com/tisankanj/slop-check/labels/good%20first%20issue).
If you have already contributed, starring the repo also helps other developers find it.

## License

[MIT](LICENSE). Made by [Tisankan Jeyakumar](https://github.com/tisankanj).
