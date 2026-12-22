# Lumina / PhotoClip Pro — public release audit

Date: 2026-12-22. Baseline: db9ed803fcab4bb0322f06d59f850c7457b8355e.
Scope: source, repository history, dependency and licensing review, local server,
desktop navigation, build/release reproducibility and regression tests.

## Disposition

- First-party code: AGPL-3.0-only (owner selected AGPL to retain IMG.LY).
  Commercial use is allowed subject to license terms. Third-party assets and
  code retain their own licenses. Added license, copyright and notices.
- Removed four unverified example photographs, three screenshots and the old
  logo from the new revision. Replaced demo and brand image with original
  procedural graphics. No claim is made about ownership of historical media.
  Historical Git objects and older artifacts are NOT removed; review them
  separately before promoting this repository to a wider audience.
- Reviewed 27 commits, 340 distinct blobs (331 text and 9 binary) using
  secret-pattern scanning and manual review of hits. Six matches were
  known mock test tokens. No actual provider secret identified by this scan.
  This is not a comprehensive secret, privacy or legal clearance audit.
- Security: loopback bind by default, embedded bind fixed to loopback,
  local Host validation, existing UI token and origin validation applied
  to legacy Gemini endpoints, safer provider-error output and restricted
  Electron navigation/external URL handling.
- Packaging: updated Electron 34 to 45.8.2 and electron-builder to 26.18.0;
  npm is authoritative (removed stale bun.lock); Node 24 CI, npm ci,
  all automated suites and packaged MCP verification. CI produces Setup,
  Portable, exact-source zip and SHA256SUMS. Artifacts expire after 7 days.
  License documents and available dependency notices included.
- No credentials or access to Andy Engine required for core editor.
  Optional external providers/models retain their own terms.

## Dependency risks and release gate

Initial npm audit: 23 findings (1 critical, 19 high, 3 moderate).
After updates: 12 findings (0 critical, 7 high, 5 moderate).
Production-only: IMG.LY and its transitive Zod advisory
GHSA-mrhx-c7xc-m3w5 (oversized input memory exhaustion). The package
bundles Zod; changing the lock alone would not demonstrate remediation.
The suggested IMG.LY downgrade would change functionality and is not
accepted blindly. Remaining findings include packaging dependencies.
Do not declare this candidate a stable release before evaluating and
addressing these advisories and testing the actual Windows build.
Regular npm audit and supported dependency updates remain required.

## Verification

Local Linux / Node 24: npm ci, TypeScript, MCP 10/10, Andy bridge
regressions (20 + 12 negative + 9 FIX-03 scenarios), creative agent 15/15,
creative React 14/14, provider tests 31/31, release-security integration
(host, origin, unauthenticated legacy cloud route, invalid token,
authenticated status without a real key) PASS.
The tests use isolated local mock services and no paid AI calls.
Windows packaging, desktop launch/uninstall, SmartScreen, GPU/actual model
performance and real Andy/Gemini/session interoperability require Windows
CI and manual UAT. Binaries are unsigned. No final GitHub Release is
published by the workflow.

## Before stable release

1. Confirm the corresponding-source distribution, including applicable
   third-party source and model notices, and resolve outstanding rights
   and dependency issues. Source archive in CI covers first-party source,
   lockfile and build instructions; upstream source links are in notices.
2. On clean Windows x64, verify installation, portable launch, edit/import/
   export, local AI, optional providers, MCP, persistence and uninstall.
   Verify no cloud traffic without an explicit user action.
3. Review historical public assets and old build artifacts separately;
   history rewriting requires owner coordination and fresh clones.
4. Publish versioned, checksummed binaries only after the above gates.

CI run 51129894899 stopped at MCP: the workflow incorrectly ran the
bundle-dependent test before compilation. Corrected order: compile desktop
first, run all suites, then package the already compiled output. Revalidation
pending.
