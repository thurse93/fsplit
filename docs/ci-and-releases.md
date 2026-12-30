# CI and releases

This document describes pull-request checks and the staged release process.
Workflow YAML and scripts remain the executable source of truth.

## Pull request CI

Pull requests run `PR-CI` with:

- Go and frontend formatting;
- Go vet;
- frontend lint and TypeScript checks;
- Go tests with race detection;
- Vitest unit tests; and
- Chromium Playwright tests against the built binary.

The workflow is concurrency-limited per pull request. Direct pushes do not run
this workflow.

A successful pull-request run does not replace the full release candidate:
PostgreSQL and WebKit tests run only in the candidate workflow.

## Release candidate

The maintainer starts **Release Candidate** manually from the default branch
and supplies a final semantic version such as `v1.2.3`.

The candidate workflow:

1. verifies the default branch and version format;
2. runs lint and all Go, web, PostgreSQL, Chromium, and WebKit tests;
3. builds a Linux amd64 and arm64 image;
4. publishes a staging tag;
5. smokes-tests the published amd64 image;
6. verifies the manifest; and
7. uploads a candidate proof artifact.

The staging tag follows:

```text
staging-<github-run-id>-<attempt>
```

A candidate is usable only after all steps succeed.

## Staging verification

Deploy the candidate by manifest digest, not by a movable tag:

```bash
docker pull ghcr.io/thurse93/fsplit@sha256:<manifest-digest>
```

Use the digest and commit recorded in the candidate summary. Verify:

- `/healthz`;
- the application UI;
- critical create/edit/share journeys;
- offline behavior;
- SQLite or PostgreSQL configuration; and
- HTTPS and reverse-proxy headers.

The staging image and proof artifact must remain available until promotion.

## Release promotion

The **Release** workflow requires:

- the candidate run ID;
- the successful candidate attempt.

It verifies:

- the candidate run is successful and belongs to the default branch;
- the proof artifact is current;
- the commit remains in default-branch history;
- the staging tag resolves to the proof manifest; and
- no version or `latest` tag would be moved backward or to a mismatch.

Promotion does not rebuild or retest the image. It promotes the existing
manifest and creates:

- the immutable semantic-version Git tag;
- the `latest` container tag;
- the GitHub release; and
- release license and checksum artifacts.

## Package and staging authentication

The workflows use `GITHUB_TOKEN` and do not require a personal write token.

A private GHCR package requires a token with `read:packages` for the staging
server. Keep credentials in a Docker credential store or secret manager and
never embed them in source or shell history.

Public packages may be pulled anonymously.

Before package deletion, inspect every tag attached to the package version.
Deleting a package version can remove release, staging, and `latest` tags
together.

## Dependencies

Dependabot checks Go modules, npm dependencies, Docker, and GitHub Actions
weekly. Patch and minor updates may be grouped.

Base images and Actions should remain pinned. Docker and test images outside
the Dockerfile require separate update and security review.

Container CVE scanning is not yet part of the release workflow.

## Repository maintenance

Where repository settings permit:

- protect force-pushes;
- require the pull-request CI status;
- use a narrow maintainer bypass if direct maintainer pushes are intentionally
  retained;
- review package visibility after a repository becomes public; and
- monitor Actions, package storage, artifact retention, and billing limits.

Rulesets and GitHub billing capabilities differ by repository visibility and
plan. A workflow is not an authorization or cost guarantee.
