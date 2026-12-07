# Releasing

The Git tag triggers an npm publish and a GitHub release.

1. Set the same version in [package.json](package.json) and [src/version.ts](src/version.ts). Date the version's
   heading in the changelog.
2. Merge to `main` and wait for CI to pass.
3. Tag the tested commit with `v` followed by the version, then push that tag. For version 0.1.0, run
   `git tag v0.1.0` followed by `git push origin v0.1.0`.

The [release workflow](.github/workflows/release.yml) runs the Docker tests, checks the version and publishes the
npm package with provenance. It attaches the packed tarball to the GitHub release.

## What the repository needs

- Give the `npm` GitHub environment a granular `NPM_TOKEN` that can publish `pdigger-outdoors-sdk`. Required
  environment reviewers can review each publish.
- Protect `main` with the CI checks required for release.
- The GitHub release uses the workflow’s own token.

## Publish on GitHub only

Before pushing the tag, set the repository Actions variable `SDK_GITHUB_ONLY_TAG` to the full tag name, including
the leading `v`. The workflow tests the tag and saves the npm tarball in the `package` artifact. Download the
tarball and attach it when you publish the GitHub release. Version 0.1.0 was released this way: it is not on npm.
