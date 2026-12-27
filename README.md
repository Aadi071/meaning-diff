# meaning-diff

See what a changed regex or cron schedule now does differently, with real examples.

A pull request shows that some characters in a regex changed. It does not show which text matched yesterday and fails today. `meaning-diff` finds the changed ones, compares the old with the new, and gives examples.

```
$ npx meaning-diff --base main

src/validate.js:1 > ZIP
  - /^\d{5}$/
  + /^\d{5}(-\d{4})?$/
  Looser: everything that matched before still matches.
  Now matches: "12345-7890", "00040-2123", "00052-8313"
  Note: Captured groups changed: none before, 1 now. Code that reads them may be affected.
  Certainty: exact

src/validate.js:2 > EMAIL
  - /^[^@\s]+@[^@\s]+$/
  + /^[\w.+-]+@[\w-]+\.[\w.]{2,}$/
  Stricter: everything that matches now also matched before.
  No longer matches: "user@localhost", "a@c", "a@."
  Certainty: exact

.github/workflows/backup.yml:3 > schedule
  - 0 2 * * *
  + 0 2 * * 1
  Before: at 02:00. Now: at 02:00, only on Monday. Runs in the next 28 days: 28 → 4 (UTC).
  No longer runs: Sat 26 Dec 02:00, Sun 27 Dec 02:00, Tue 29 Dec 02:00
  Certainty: exact

2 regexes and 1 cron schedule changed: 3 with a difference.
```

It is also a way to check a rewrite. For a regex that was only tidied up, it can say "Matches exactly the same text".

## Use it

You need Node 22.12 or newer. Your project does not have to be installed: its files are only read, never run.

```sh
npx meaning-diff --base main
```

Or compare two values directly:

```sh
npx meaning-diff regex '^\d{5}$' '^\d{5}(-\d{4})?$'
npx meaning-diff cron '0 2 * * *' '0 2 * * 1'
```

A regex with flags is written as `'/text/i'`. Git Bash on Windows changes values that start with `/`, so put `MSYS_NO_PATHCONV=1` in front of the command there.

| Option | Meaning |
|---|---|
| `[folder]` | Any folder in the repo. Default: the current one |
| `-b, --base` | Branch, tag or commit to compare with, from the point where the branches split |
| `--head` | Check this branch, tag or commit instead of the working folder |
| `-f, --format` | `text`, `json`, or `github` (job summary and pull request comment) |
| `-p, --plugin` | Also use this plugin file. Can be given more than once |

JSON output follows [`schema/report.schema.json`](schema/report.schema.json). The exit code is 0 when the check finished, whether or not something changed, and 2 when it could not finish.

### In GitHub Actions

```yaml
name: Regex and cron changes
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  meaning-diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npx meaning-diff --format github
        env:
          GITHUB_TOKEN: ${{ github.token }}
```

This keeps one comment up to date, and makes none when no regex or schedule changed. Pull requests from forks may not write comments, so for those the result is in the job summary only. Use the `pull_request` trigger; `pull_request_target` is refused.

## How sure is it?

Every result says how it was found.

| Certainty | Meaning |
|---|---|
| **exact** | Proven for any text. For example, "stricter" means that no new text can match |
| **sampled** | Up to 5,000 texts were tried. The differences shown are real, but there may be others |
| **not known** | It could not be compared, and the reason is given |

- Every example was tried with JavaScript's own regex engine, in both versions.
- The exact comparison uses [`@gruhn/regex-utils`](https://github.com/gruhn/regex-utils). Syntax that it cannot handle safely goes to samples: backreferences, `\b`, `\p{...}`, `^` or `$` in the middle, and the flags `m`, `u`, `v` and `y`. So do regexes that would take too long.
- Samples are made from both regexes, with small edits, and from strings in your tests that mention the same name. They do not change between runs.
- A regex that hangs is stopped, and the report names it with the text it was trying.

## What it finds

- **Regexes** in JavaScript and TypeScript files: `/literals/`, and `new RegExp(...)` with texts and constants.
- **Cron schedules** in GitHub Actions workflows and Kubernetes CronJobs, with their time zones. When both day fields are set, a day needs to match only one of them, and the report warns about that.

Constants are read from the code, also when they are imported from another file in the repo. So when only `TAGS` changed in `tags.ts`, a `new RegExp(TAGS.join("|"))` in another file is compared too, and the report names the constant. Nothing from the project is run for this.

Old and new are paired by file and name, so code can move within a file, and files can be renamed. When several have changed under one name, the most alike ones are paired. When that is not clear, their place in the code decides, and the report says so.

## Limits

- A regex with parts that are only known when the code runs, such as the input of a function, is reported as changed, but not compared. The same goes for constants from packages, and for import paths that need a setting, such as `@/tags`.
- A constant list counts as fixed when the file that defines it and the file that uses it do not change it. A third file that changes it while the code runs is not noticed.
- What captured groups contain is not compared. The report says when their number or names changed.
- Files over 1 MB and `.min.js` files are skipped. The first are listed as "Not checked".
- Kubernetes files with templates, such as Helm charts, are listed as "Not checked" when they cannot be read.
- Numbers of runs do not count the hour that is skipped or repeated when the clocks change.
- For a step such as `*/2` in a day field together with the other day field, GitHub does not say what it does. The report mentions it.

## Plugins

A plugin adds another format, such as IP ranges. See [Writing a plugin](docs/plugins.md). A plugin is code that runs, so only use one that you trust. A repo cannot turn one on by itself.

## Contributing

Ideas, bug reports and plugins are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
