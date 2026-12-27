# Contributing

Thank you for helping. Small pull requests are the easiest to review.

## Set up

```sh
npm ci
npm test
npm run typecheck
npm run build && node dist/cli.js path/to/a/repo --base main
```

Tests and type checks build first, because the tests run the built code.

## The one rule

**Never claim more than was checked.** An example is only shown after JavaScript's own engine confirmed it. "Exact" needs a full comparison. Anything else is "sampled" or "not known", with the reason.

## Where things are

| File | Job |
|---|---|
| `src/run.ts` | The steps of a check, in order |
| `src/git.ts` | Base commit, changed files, and both versions of them |
| `src/pair.ts` | Finds the old version of each item |
| `src/imports.ts` | Which files import a changed one |
| `src/regex/find.ts` | Finds regexes in code |
| `src/regex/scopes.ts` | What each name in a file stands for, and whether the code changes it |
| `src/regex/constants.ts` | Works out the constants that a regex is built from. A value that is not certain must stay unknown |
| `src/regex/syntax.ts` | Decides what can be compared exactly, and writes it so that the library reads it correctly |
| `src/regex/exact.ts` | The exact comparison, checked with JavaScript at every step |
| `src/regex/samples.ts` | Makes texts to try |
| `src/regex/compare.ts`, `src/regex/worker.ts` | Run both in another thread with a time limit, and put the result together |
| `src/cron/` | Finds, reads and compares schedules |
| `src/report.ts`, `src/github.ts` | Text, comment and job summary |

## Tests

`test/requirements.test.ts` has the promises of the tool, one by one. `test/fuzz.test.ts` compares random regexes, and tries every short text on them. It runs random programs to see whether constants really have the value that was read from the code. It also checks the number of cron runs against another library. A bug fix needs a test that fails without it.

Add syntax to the exact comparison only when it also gets into `test/random-regex.ts`. The library can read syntax wrongly without an error, and that is how it was noticed.

## Good first contributions

- A result that is wrong or hard to understand
- A [plugin](docs/plugins.md) for another format
- `\b`, or `$` in the middle, in the exact comparison. They are the most common reasons for samples
