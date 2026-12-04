# Publishing checklist

Nothing in this repository publishes automatically except the release workflow, which only runs when a maintainer pushes a `v*` tag.

## 1. Pre-flight

```bash
npm ci
npm run check          # typecheck + lint + format check + tests + build
npm run coverage
npm pack --dry-run     # inspect the file list: dist/, README*, LICENSE, CHANGELOG.md
```

Install the packed tarball locally and smoke-test it:

```bash
npm pack
npm install -g ./ai-window-scheduler-0.1.0.tgz
aiws --version
aiws doctor
```

## 2. Package name

Check that the name is still free right before the first publish (a 404 means it is unclaimed):

```bash
npm view ai-window-scheduler
```

If it is taken, change `name` in `package.json` (a scoped name such as `@your-scope/ai-window-scheduler` works). The `bin` name `aiws` can stay.

## 3. GitHub repository (first time)

```bash
gh repo create Takup23/ai-window-scheduler --public --source . --remote origin --push
```

Then, in the repository settings:

- **Security → Private vulnerability reporting:** enable it (referenced by `SECURITY.md` and the issue templates).
- **Branches:** protect `main` and require the CI workflow to pass.
- **About:** add a description and topics (e.g. `claude-code`, `codex`, `macos`, `launchd`, `cli`).

## 4. npm credentials for the release workflow

`.github/workflows/release.yml` publishes with provenance. Use one of:

- **Trusted Publishing (recommended):** on npmjs.com, add this repository and the `release.yml` workflow as a trusted publisher. No secret is needed. (The package must exist first, so publish 0.1.0 manually or with a token if npm requires it.)
- **Token:** create a granular automation token on npmjs.com and save it as the repository secret `NPM_TOKEN`.

## 5. Version and changelog

- Set the version in **both** `package.json` and `src/version.ts` (a test enforces they match).
- In `CHANGELOG.md`, move entries from *Unreleased* to the new version with today's date.
- Commit the change.

## 6. Release

```bash
git tag v0.1.0
git push origin main v0.1.0
```

The release workflow checks that the tag matches `package.json`, runs `npm run check` and runs `npm publish --provenance --access public`. Afterwards, create a GitHub release for the tag with the changelog entry:

```bash
gh release create v0.1.0 --title v0.1.0 --notes-file <(sed -n '/^## \[0.1.0\]/,/^## \[/p' CHANGELOG.md | sed '1d;$d')
```

To publish from a laptop instead, run `npm publish --access public` (without `--provenance`, which only works in CI). `prepublishOnly` runs `npm run check` automatically.
