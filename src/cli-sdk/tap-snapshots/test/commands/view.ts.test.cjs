/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/view.ts > TAP > markdown view > caps > must match snapshot 1`] = `
@scope/caps@11.0.0
truncated: 10 of 12 dist-tags; \`vlt view @scope/caps@11.0.0 dist-tags\` prints the field
truncated: 10 of 11 engines; \`vlt view @scope/caps@11.0.0 engines\` prints the field
truncated: 10 of 11 bin; \`vlt view @scope/caps@11.0.0 bin\` prints the field
truncated: 30 of 32 dependencies; \`vlt view @scope/caps@11.0.0 dependencies\` prints the field
truncated: 30 of 31 peerDependencies; \`vlt view @scope/caps@11.0.0 peerDependencies\` prints the field
truncated: 5 of 6 optionalDependencies; \`vlt view @scope/caps@11.0.0 optionalDependencies\` prints the field
truncated: 10 of 12 major versions; \`vlt view @scope/caps@11.0.0 versions\` prints the field
truncated: 10 of 11 alert types; \`vlt view @scope/caps@11.0.0 security.alerts\` prints the field
truncated: 10 of 11 keywords; \`vlt view @scope/caps@11.0.0 keywords\` prints the field

dist-tags: latest 11.0.0, tag-00 1.0.0, tag-01 1.0.0, tag-02 1.0.0, tag-03 1.0.0, tag-04 1.0.0, tag-05 1.0.0, tag-06 1.0.0, tag-07 1.0.0, tag-08 1.0.0 (+2 more)
engines: engine-00 >=1, engine-01 >=1, engine-02 >=1, engine-03 >=1, engine-04 >=1, engine-05 >=1, engine-06 >=1, engine-07 >=1, engine-08 >=1, engine-09 >=1 (+1 more)
bin: bin-00, bin-01, bin-02, bin-03, bin-04, bin-05, bin-06, bin-07, bin-08, bin-09 (+1 more)
dependencies: dep-00@^1.0.0, dep-01@^1.0.0, dep-02@^1.0.0, dep-03@^1.0.0, dep-04@^1.0.0, dep-05@^1.0.0, dep-06@^1.0.0, dep-07@^1.0.0, dep-08@^1.0.0, dep-09@^1.0.0, dep-10@^1.0.0, dep-11@^1.0.0, dep-12@^1.0.0, dep-13@^1.0.0, dep-14@^1.0.0, dep-15@^1.0.0, dep-16@^1.0.0, dep-17@^1.0.0, dep-18@^1.0.0, dep-19@^1.0.0, dep-20@^1.0.0, dep-21@^1.0.0, dep-22@^1.0.0, dep-23@^1.0.0, dep-24@^1.0.0, dep-25@^1.0.0, dep-26@^1.0.0, dep-27@^1.0.0, dep-28@^1.0.0, dep-29@^1.0.0 (+2 more)
peerDependencies: peer-00@^3.0.0, peer-01@^3.0.0, peer-02@^3.0.0, peer-03@^3.0.0, peer-04@^3.0.0, peer-05@^3.0.0, peer-06@^3.0.0, peer-07@^3.0.0, peer-08@^3.0.0, peer-09@^3.0.0, peer-10@^3.0.0, peer-11@^3.0.0, peer-12@^3.0.0, peer-13@^3.0.0, peer-14@^3.0.0, peer-15@^3.0.0, peer-16@^3.0.0, peer-17@^3.0.0, peer-18@^3.0.0, peer-19@^3.0.0, peer-20@^3.0.0, peer-21@^3.0.0, peer-22@^3.0.0, peer-23@^3.0.0, peer-24@^3.0.0, peer-25@^3.0.0, peer-26@^3.0.0, peer-27@^3.0.0, peer-28@^3.0.0, peer-29@^3.0.0 (+1 more)
optionalDependencies: opt-00@^2.0.0, opt-01@^2.0.0, opt-02@^2.0.0, opt-03@^2.0.0, opt-04@^2.0.0 (+1 more)
versions: 12 (12 stable); newest per major: 11.0.0, 10.0.0, 9.0.0, 8.0.0, 7.0.0, 6.0.0, 5.0.0, 4.0.0, 3.0.0, 2.0.0 (+2 more)
security: 85/100 (license 90, maintenance 80, quality 85, supply chain 90, vulnerability 80)
alerts: 1 type00 (low), 1 type01 (low), 1 type02 (low), 1 type03 (low), 1 type04 (low), 1 type05 (low), 1 type06 (low), 1 type07 (low), 1 type08 (low), 1 type09 (low) (+1 more)
keywords: kw-00, kw-01, kw-02, kw-03, kw-04, kw-05, kw-06, kw-07, kw-08, kw-09 (+1 more)
`

exports[`test/commands/view.ts > TAP > markdown view > field mode: versions > must match snapshot 1`] = `
mixed: 11 versions, 7 stable (listed, newest first, a line per major), 2 prerelease (not listed), 2 not semver (not listed)

2.1.0, 2.0.0
1.1.0, 1.0.0, 1.0.0+build.1, 1.0.0+build.2
0.1.0
`

exports[`test/commands/view.ts > TAP > markdown view > full mode > must match snapshot 1`] = `
test-pkg@2.0.0

license: MIT
published: 2024-06-15
description: A test package
dist-tags: latest 2.0.0, next 3.0.0-beta.1
dependencies: express@^4.0.0, lodash@^4.0.0
versions: 2 (2 stable); newest per major: 2.0.0, 1.0.0
security: 85/100 (license 90, maintenance 80, quality 85, supply chain 90, vulnerability 80)
alerts: 1 supplyChainRisk (low)
homepage: https://test-pkg.example.com
repository: https://github.com/test/test-pkg
author: Test Author
keywords: test, example
`

exports[`test/commands/view.ts > TAP > markdown view > optional parts > object fields, a non-ISO time 1`] = `
@scope/tool@1.0.0

deprecated: use other
description: A tool
engines: node >=18
bin: tool
peerDependencies: react@^18
versions: 1 (1 stable); newest per major: 1.0.0
homepage: https://x.test
repository: git+https://x.test/r
author: Ann
keywords: one
`

exports[`test/commands/view.ts > TAP > usage > must match snapshot 1`] = `
Usage:

\`\`\`
vlt view <pkg>[@<version>] [<field>]
vlt view <pkg>[@<version>] [--view=human | json | markdown]
\`\`\`

View registry information about a package.

Fetches and displays packument and manifest data for a given package from the registry.

When a specific field is provided, only that field value is displayed. Use dot-prop syntax to access nested fields (e.g., \`dist-tags.latest\`, \`dependencies.lodash\`).

Security data from the vlt security archive is shown when available, including scores and alerts.

Use \`.\` (or no args) for the package in the current directory (nearest package.json), \`.@<version>\` to pick a version. Private packages show local package.json info.

## Aliases

\`\`\`
info, show
\`\`\`

## Examples

View info about the latest version of express

\`\`\`
vlt view express
\`\`\`

View info about a specific version

\`\`\`
vlt view express@4.18.2
\`\`\`

List all published versions

\`\`\`
vlt view express versions
\`\`\`

Show all dist-tags

\`\`\`
vlt view express dist-tags
\`\`\`

Show dependencies of the latest version

\`\`\`
vlt view express dependencies
\`\`\`

Show the latest dist-tag value

\`\`\`
vlt view express dist-tags.latest
\`\`\`

View the package in the current directory

\`\`\`
vlt view .
\`\`\`

Show the latest published version of the current package

\`\`\`
vlt view . version
\`\`\`

## Options

### view

Output format. Defaults to human-readable or json if no tty.

\`\`\`
--view=[human | json | markdown]
\`\`\`

`
