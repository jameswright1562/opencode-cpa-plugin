# Releases

[Back to the README](../README.md)

## Automatic releases from main

Push your changes to `main`. [Release to npm](../.github/workflows/release.yml)
then performs the complete release:

1. Installs the locked dependencies and determines the next patch version above
   the highest stable version in the development manifest, Git tags, and npm.
   For example, `0.1.0` becomes `0.1.1`.
2. Creates a release commit containing the updated package version and an
   annotated `v` tag, both based on the exact source commit that triggered the run.
3. Runs formatting, lint, type checks, tests, both builds, and package validation.
4. Pushes the validated tag, publishes the exact verified archive to npm
   **`latest`**, and checks the public registry to confirm the version and tag.
5. Creates a GitHub release with generated notes.

The release commit is stored under the version tag, **not pushed back to main**.
This avoids release-only commits, recursive workflows, and branch-protection
bypasses. The package version on `main` is a development baseline; the tag and
published archive contain the actual release version. You do not need to bump
it manually for ordinary patch releases. To start a new minor or major release
line, set the baseline accordingly before pushing; automatic publishing still
increments its patch number.

Runs are serialized in one release queue. The workflow uses GitHub's
`queue: max` to retain queued pushes, with GitHub's limit of 100 waiting runs.
It does not cancel a publication already in progress. Tags and releases created
with `GITHUB_TOKEN` do not trigger another release workflow.

If a delayed job reaches the queue after a newer source commit has already been
released, it stops with an obsolete-source error instead of publishing older
code as the new `latest`. Divergent history after a force push is also rejected;
resolve the history or use an intentional, explicitly versioned manual release.

If a run fails after pushing its tag, rerun that workflow. An annotation linking
its tag to the source SHA makes it reuse the same version. A version already on
npm is not published again. The workflow can restore the expected distribution
tag, and refuses to move stable `latest` backwards when a newer stable version
has already been published. Registry lookup failures stop the run instead of
risking a duplicate or guessed version.

[CI](../.github/workflows/ci.yml) separately checks pull requests, pushes to
`main`, and manual runs. It never publishes.

## One-time repository and npm setup

The repository's GitHub Actions token needs **Read and write permissions** to
create tags and GitHub releases. The release job explicitly requests
`contents: write`. If repository or organisation rules restrict tag creation,
allow the Actions identity to create the release tags. It does not need permission
to update protected `main`.

Prefer [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/).
Configure a GitHub Actions trusted publisher in the npm package settings:

- **Owner:** `jameswright1562`
- **Repository:** `opencode-cpa-plugin`
- **Workflow filename:** `release.yml`, without a directory prefix
- **Environment:** leave blank; the workflow does not declare one
- **Allowed action:** enable direct `npm publish`
- **Distribution tags:** enable **Allow npm dist-tag** for retry repair

The job uses Node 24, pins npm 12.2.3, and grants `id-token: write`. The package
checker accepts both npm 11 array reports and npm 12 package-name map reports.
Verify both report formats when changing the pinned npm version. npm uses the
configured GitHub identity instead of requiring a long-lived token. Provenance
requires a public source repository. Fully automatic releases require direct
publishing permission, not an npm configuration that stages each release for
manual approval.

An existing publishing token in repository Actions secrets as **`NPM_TOKEN`**
remains an optional fallback. It is passed only to npm write steps. Its
permissions and npm's token policies must allow noninteractive publication;
trusted publishing is the preferred path. Never commit a token.

## Manual validation, recovery, and prereleases

The same workflow retains two entry points:

- Publishing a GitHub release for an existing version tag.
- Starting **Release to npm** manually with an existing tag. **dry_run** defaults
  to checked and runs validation and packaging without publishing.

Tags must match the package version in the tagged commit, with a `v` prefix.
Stable versions publish to `latest`; versions such as `0.2.0-beta.1` publish to
`next` and must be marked as prereleases on GitHub. An old stable release cannot
replace a newer npm `latest`.

For an intentional prerelease, prepare its explicit version in the manifest,
commit and tag that version outside `main`, then use a manual run or publish its
GitHub prerelease. Ordinary pushes to `main` always create a new stable patch.
A tag push alone is not a publishing trigger.

When recovering an automatic release, prefer rerunning the original failed
workflow so the source-to-tag association is retained. The Actions summary and
verification logs show the archive, version, and npm distribution tag. A failure
in tag creation usually indicates repository permissions or tag rules. A publish
failure usually indicates npm's trusted-publisher identity or direct-publishing
permission.

## Descriptions and README updates

npm takes the description and README from the published package. Editing them in
Git alone does not update an already-published npm version. The next successful
push release includes metadata and documentation changes. GitHub's About
description is a separate repository setting.

Source entry points and the GUI bundle are shipped. Browser builds, tests,
workflow files, and local configuration are excluded. Published npm versions
cannot be replaced.

## Local packaging

```sh
bun install
bun run check
bun test
bun run package:check
npm pack
```

The `prepack` script builds the GUI before manual `npm pack` or `npm publish`,
so Bun and development dependencies are required. CI uses the already-built
bundle and validates the packed file list before publishing.

The release rules are covered by [release tests](../test/release.test.ts).
Version selection, retry identity, and registry verification live in
[release-automation.ts](../scripts/release-automation.ts).
