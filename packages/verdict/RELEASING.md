# Releasing harnessbench-verdict

Nothing here has been published yet. Publishing is the owner's call.

1. Make sure `ENGINE_VERSION` in `src/lib/verdict/verdict.ts`, `version` in `packages/verdict/package.json`, and the top entry of `CHANGELOG.md` agree. Bump all three together whenever an output number can change for the same input and seed.
2. From the repository root:

   ```bash
   npm ci
   npm test
   npm run build:verdict
   npm run check:verdict-pack                # packs, installs offline, runs both commands, type-checks a consumer
   npm publish ./packages/verdict --dry-run  # shows exactly what would be uploaded
   ```

3. Check the name is still free: `npm view harnessbench-verdict` should return 404 for the first release.
4. Publish: `npm login`, then `npm publish ./packages/verdict`. `prepublishOnly` runs the pack check again and stops the publish if it fails. `publishConfig.access` is `public`.
5. Change the `## x.y.z (unreleased)` heading in `CHANGELOG.md` to the release date, tag the commit `verdict-vX.Y.Z`, and push the tag.
6. After the first release: point harnesskit at `harnessbench-verdict@^X.Y.Z` instead of its vendored copy, and update "Nothing is published to npm" in `README.md` and `docs/verdict-engine.md`.

Optional: publishing from GitHub Actions with `npm publish --provenance` adds a signed provenance statement. It needs an `NPM_TOKEN` secret and `id-token: write` permission.
