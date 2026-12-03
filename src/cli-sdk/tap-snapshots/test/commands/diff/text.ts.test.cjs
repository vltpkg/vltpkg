/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/diff/text.ts > TAP > advisories a version brings in > must match snapshot 1`] = `
vlt-lock.json  ./before.json → ./after.json
changed 2 packages
2 → 2 lockfile entries, 1 workspace

Check first
    unclassified lockfile extra  (none) → 1
    debug 4.3.7  8 advisories that 4.3.4 does not have: critical malware; high CVE-1, CVE-5; medium GHSA-1; low CVE-2; awful CVE-4; grave CVE-3; obfuscatedFile
    ev\\u{1b}[2Jil 1.0.0  1 advisory comes with it: high\\u{7} CVE-\\u{202e}6
    ms 2.1.3  1 advisory that 2.1.2 does not have: high CVE-7
    new 1.0.0  2 advisories come with it: low CVE-8, CVE-9
    one 1.0.0  1 advisory comes with it: medium malware\\u{0}

Direct dependencies
    debug 4.3.4 → 4.3.7  patch, prod, spec 4.3.4 → 4.3.7  root

Transitive
    ms 2.1.2 → 2.1.3  patch  via debug  root

Also
    advisories: 6 packages checked, 13 introduced on 5 packages
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a first lockfile 1`] = `
vlt-lock.json  /dev/null (no lockfile) → ./first-lockfile.json
added 6 packages
0 → 6 lockfile entries, 0 → 1 workspaces

Workspaces
  + root  1 dependency: chalk 4.1.2

Transitive
  + ansi-styles 4.3.0       via chalk  root
  + color-convert 2.0.1     via chalk  root
  + color-name 1.1.4        via chalk  root
  + has-flag 4.0.0          via chalk  root
  + supports-color 7.2.0    via chalk  root
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a git dependency locked to another commit 1`] = `
vlt-lock.json  ./gitdep-added.json → ./gitdep-added.json
changed 1 package
1 → 1 lockfile entries, 1 workspace

Check first
    git github:npm/abbrev-js#v4.0.0  git commit  1f98768 → 7dad0ef
    git github:npm/abbrev-js#v4.0.0  integrity replaced  sha512-JIxpwMbnj8XPsNXKo/nfokfO6e+oIHr5xHXrUJ1eHWVdbTsj+yBbKVrl40iW+AyX4OWQoLMFPp777Ws7i6CTsg== → sha512-C25dU/tOOQctivf9JwXqSUn/b7tulFyi3v675PzS731KlfEd3K/6V30kwkQCoihKb5NM6XyYoKzzyx2D4QM/Cw==
    git github:npm/abbrev-js#v4.0.0  resolved  https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/1f9876814876b6a2b24d72639bd55a2c9ff2763d → https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/7dad0ef8d3f10af8ebd462c3853b73247b5c00d5

Direct dependencies
    abbrev (git github:npm/abbrev-js) 1f98768 → 7dad0ef  other commit, prod  root
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a modifier added 1`] = `
vlt-lock.json  ./before.json → ./after.json
changed 1 package
3 → 3 lockfile entries, 1 workspace

Check first
    option modifiers: #supports-color (missing) → "7.1.0"

Transitive
    supports-color 7.2.0 → 7.1.0  minor downgrade  under chalk  root
    chalk@4.1.2                   its dependencies changed
      supports-color (prod)  spec ^7.1.0 → 7.1.0
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a registry moved 1`] = `
vlt-lock.json  ./before.json → ./after-relock.json
changed 2 packages
2 → 2 lockfile entries, 1 workspace

Check first
    option registries: npm (missing) → "https://registry.npmjs.org/"  (2 packages moved with it)
    artifact format  .tar.br → .tgz, integrity differs with it  2 of 2 lockfile entries: ansi-styles@4.3.0, chalk@4.1.2
    registry url  https://registry.vlt.io/upstream/npm/ → https://registry.npmjs.org/  2 of 2 lockfile entries: ansi-styles@4.3.0, chalk@4.1.2
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a registry moved, all 1`] = `
vlt-lock.json  ./before.json → ./after-relock.json
changed 2 packages
2 → 2 lockfile entries, 1 workspace

Check first
    option registries: npm (missing) → "https://registry.npmjs.org/"  (2 packages moved with it)
    artifact format  .tar.br → .tgz, integrity differs with it  2 of 2 lockfile entries: ansi-styles@4.3.0, chalk@4.1.2
      ansi-styles@4.3.0  integrity sha512-Ks2iWE9HsTYJ1OOF+mZhIsvQgnE/c6qTmGCVEhbms+p3bcDqKA6QH8W7x29aO29LN6yRPhygKerYlvz5XwtsXg== → sha512-zbB9rCJAT1rbjiVDb2hqKFHNYLxgtk8NURxZ3IZwD3F6NtxbXZQCnnSi1Lkx+IDohdPlFp222wVALIheZJQSEg==
      chalk@4.1.2  integrity sha512-h93UASIeCWTn7ymEiL1nAjMwVLecDSwL7ggIiIo5DsSAr8nbkQ0Fm0UCbRHrvHNkUasH5M/GvTZRs3EsV/g0GQ== → sha512-oKnbhFyRIXpUuez8iBMmyEa4nbj4IOQyuhc/wy9kY7/WVPcwIO9VA668Pu8RkO7+0G76SLROeyw9CpQ061i4mA==
    registry url  https://registry.vlt.io/upstream/npm/ → https://registry.npmjs.org/  2 of 2 lockfile entries: ansi-styles@4.3.0, chalk@4.1.2
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a scoped registry added 1`] = `
vlt-lock.json  ./before.json → ./after-relock.json
changed 1 package
1 → 1 lockfile entries, 1 workspace

Check first
    option scoped-registries: @types (missing) → "https://registry.npmjs.org/"  (1 package moved with it)
    @types/minimist@1.2.5  artifact format  .tar.br → .tgz, integrity differs with it
    @types/minimist@1.2.5  registry url  https://registry.vlt.io/upstream/npm/ → https://registry.npmjs.org/
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a scoped registry added, all 1`] = `
vlt-lock.json  ./before.json → ./after-relock.json
changed 1 package
1 → 1 lockfile entries, 1 workspace

Check first
    option scoped-registries: @types (missing) → "https://registry.npmjs.org/"  (1 package moved with it)
    @types/minimist@1.2.5  artifact format  .tar.br → .tgz, integrity differs with it
      @types/minimist@1.2.5  integrity sha512-50oogd6qF/QPhxlYMGAKx3otQGIHrgXTK5uRzL1hexYPXo704QmotR52qzpinzRiZFbr2ABbquODLi835fCqWQ== → sha512-hov8bUuiLiyFPGyFPE1lwWhmzYbirOXQNNo40+y3zow8aFVTeyn3VWL0VFFfdNddA8S4Vf0Tc062rzyNr7Paag==
    @types/minimist@1.2.5  registry url  https://registry.vlt.io/upstream/npm/ → https://registry.npmjs.org/
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a workspace added 1`] = `
vlt-lock.json  ./before.json → ./ws-added.json
added 1 package
2 → 3 lockfile entries, 3 → 4 workspaces

Workspaces
  + packages/c  1 dependency: mri 1.2.0
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a workspace added on locked dependencies 1`] = `
vlt-lock.json  ./before.json → ./ws-added-existing-deps.json
no packages added, removed or changed
2 → 2 lockfile entries, 3 → 4 workspaces

Workspaces
  + packages/e  2 dependencies: minimist 1.2.8, ms 2.1.3
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a workspace moved 1`] = `
vlt-lock.json  ./ws-renamed.json → ./ws-moved.json
no packages added, removed or changed
3 → 3 lockfile entries, 4 workspaces

Workspaces
    packages/c → libs/c  moved (inferred from its dependencies)
`

exports[`test/commands/diff/text.ts > TAP > fixtures > a workspace removed 1`] = `
vlt-lock.json  ./ws-moved.json → ./ws-removed.json
removed 1 package
3 → 2 lockfile entries, 4 → 3 workspaces

Workspaces
  - libs/c  1 dependency: mri 1.2.0
`

exports[`test/commands/diff/text.ts > TAP > fixtures > an integrity replaced by hand 1`] = `
vlt-lock.json  ./after.json → ./after.json
changed 1 package
2 → 2 lockfile entries, 1 workspace

Check first
    debug@4.3.7  integrity replaced  sha512-uPp5DdMDW4y+Y/UOKkISSUpDJk+Wswqw8c+lfT/+M7wyW1/kmYy6Hzskf7xpBselkKn7/poC7w+n8zf2pKgEQQ== → sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==
`

exports[`test/commands/diff/text.ts > TAP > fixtures > catalog entries added and changed 1`] = `
vlt-lock.json  ./before.json → ./unused-entry-added.json
changed 1 package
2 → 2 lockfile entries, 1 workspace

Check first
    option catalog: mri (missing) → "1.2.0"
    option catalog: ms "2.1.2" → "2.1.3"

Direct dependencies
    ms 2.1.2 → 2.1.3  patch, prod  root
`

exports[`test/commands/diff/text.ts > TAP > fixtures > file and remote packages added 1`] = `
vlt-lock.json  ./before.json → ./after.json
added 4 packages
1 → 5 lockfile entries, 1 workspace

Check first
    option registries: acme (missing) → "https://***@npm.example.com/"

Direct dependencies
  + local-a (file local-a)  prod, spec file:./local-a  root  +1 package
  + local-b (file local-b)  prod, spec link:./local-b  root
  + ms-tarball (remote https://***@registry.npmjs.org/ms/-/ms-2.1.2.tgz?token=***)  prod, spec https://***@registry.npmjs.org/ms/-/ms-2.1.2.tgz?token=***  root

Transitive
  + ms 2.1.3    via local-a  root
`

exports[`test/commands/diff/text.ts > TAP > fixtures > nothing changed 1`] = `
vlt-lock.json  ./lockfile.json → ./lockfile.json
No changes.
`

exports[`test/commands/diff/text.ts > TAP > fixtures > vltpkg 5a05caac1: nine workspaces removed 1`] = `
vlt-lock.json  5a05caac1~1 (1ff29f9) → 5a05caa
removed 1 package, and changed 2 packages
3 → 2 lockfile entries, 12 → 3 workspaces

Check first
    integrity  removed  2 of 2 lockfile entries: @eslint/js@9.39.3, @types/node@22.19.11

Workspaces
  - infra/cli-compiled           1 dependency: @vltpkg/infra-build (workspace infra/build) (dev)
  - infra/cli-darwin-arm64       1 dependency: @vltpkg/infra-build (workspace infra/build) (dev)
  - infra/cli-darwin-x64         1 dependency: @vltpkg/infra-build (workspace infra/build) (dev)
  - infra/cli-linux-arm64        1 dependency: @vltpkg/infra-build (workspace infra/build) (dev)
  - infra/cli-linux-x64          1 dependency: @vltpkg/infra-build (workspace infra/build) (dev)
  - infra/cli-win32-x64          1 dependency: @vltpkg/infra-build (workspace infra/build) (dev)
  - src/gui (@vltpkg/gui)        1 dependency: @eslint/js 9.39.3 (dev)
  - src/server (@vltpkg/server)  2 dependencies: @types/mime-types 3.0.1 (dev), @vltpkg/gui (workspace src/gui)
  - src/vsr                      2 dependencies: @types/node 22.19.11 (dev), @vltpkg/gui (workspace src/gui) (dev)

Direct dependencies
  - @vltpkg/server (workspace src/server)  prod, spec workspace:*  src/cli-sdk
`

exports[`test/commands/diff/text.ts > TAP > fixtures > vltpkg 5efc8dbac: a registry migration 1`] = `
vlt-lock.json  5efc8dbac~1 (31c46e3) → 5efc8db
changed 1 package
1 → 1 lockfile entries, 1 workspace

Check first
    option registries: npm "https://registry.npmjs.org/" → (removed)  (1 package moved with it)
    option registry: "https://registry.npmjs.org/" → "https://registry.vlt.io/upstream/npm/"  (1 package moved with it)
    semver@7.8.5  registry url  https://registry.npmjs.org/ → https://registry.vlt.io/upstream/npm/
`

exports[`test/commands/diff/text.ts > TAP > fixtures > vltpkg a56616c7b: a workspace added 1`] = `
vlt-lock.json  a56616c7b~1 (1fed73c) → a56616c
no packages added, removed or changed
10 → 10 lockfile entries, 4 → 5 workspaces

Workspaces
  + src/project (@vltpkg/project)  10 dependencies: @eslint/js 9.39.5 (dev), @types/node 22.20.1 (dev), eslint 9.39.5 (dev), path-scurry 2.0.2, prettier 3.9.6 (dev), promise-call-limit 3.0.2, tap 21.8.0 (dev), typedoc 0.27.9 (dev), typescript 5.7.3 (dev), typescript-eslint 8.67.0 (dev)

Direct dependencies
  + @vltpkg/project (workspace src/project)  prod, spec workspace:*  src/cli-sdk
  - promise-call-limit 3.0.2 (stays locked)  prod, spec catalog:     src/cli-sdk
`

exports[`test/commands/diff/text.ts > TAP > fixtures > vltpkg f274da884..e771c55ea: stored-only 1`] = `
vlt-lock.json  f274da8 → e771c55
no packages added, removed or changed
26 → 26 lockfile entries, 45 workspaces

Also
    26 records stored differently and loading the same (types target) (--all lists them)
`

exports[`test/commands/diff/text.ts > TAP > fixtures > vltpkg f9956d13 1`] = `
vlt-lock.json  f9956d13~1 (18d8636) → f9956d1
added 6 packages, removed 4 packages, and changed 13 packages
80 → 82 lockfile entries, 2 workspaces

Direct dependencies
    @astrojs/check 0.9.9 → 0.9.10  patch, prod  www/docs  +6 -4 packages

Transitive
    ansi-regex 5.0.1 → 6.3.0                        major           via @astrojs/check          www/docs
    ansi-styles 4.3.0 → 6.2.3                       major           via @astrojs/check          www/docs
    cliui 8.0.1 → 9.0.1                             major           via @astrojs/check          www/docs
    emoji-regex 8.0.0 → 10.6.0                      major           via @astrojs/check          www/docs
    string-width 4.2.3 → 7.2.0                      major           via @astrojs/check          www/docs
    string-width 4.2.3 → 8.2.2                      major           for yargs 18.1.0 (was 17.7.3)
    strip-ansi 6.0.1 → 7.2.0                        major           via @astrojs/check          www/docs
    wrap-ansi 7.0.0 → 9.0.2                         major           via @astrojs/check          www/docs
    yargs 17.7.3 → 18.1.0                           major           via @astrojs/check          www/docs
    yargs-parser 21.1.1 → 22.0.0                    major           via @astrojs/check          www/docs
    vscode-languageserver-protocol 3.17.5 → 3.18.2  minor           for @volar/language-server 2.4.28, @volar/language-service 2.4.28  3.17.5 stays
    vscode-languageserver-types 3.17.5 → 3.18.0     minor           for @vscode/emmet-helper 2.11.0, vscode-html-languageservice 5.6.2, yaml-language-server 1.23.0  3.17.5 stays
    yaml 2.8.3 → 2.9.0                              minor           for @astrojs/yaml2ts 0.2.4  2.8.3 stays
    @astrojs/language-server 2.16.12 → 2.16.14      patch           via @astrojs/check          www/docs
    fast-uri 3.1.3 → 3.1.5                          patch           via @astrojs/check          www/docs
    prettier 3.9.5 → 3.9.6                          patch           via @astrojs/check          www/docs
  + vscode-languageserver-protocol 3.18.2           next to 3.17.5  via @astrojs/check          www/docs
  + vscode-languageserver-types 3.18.0              next to 3.17.5  via @astrojs/check          www/docs
  + yaml 2.9.0                                      next to 2.8.3   via @astrojs/check          www/docs
  + get-east-asian-width 1.6.0                                      via @astrojs/check          www/docs
  + string-width 8.2.2                                              via @astrojs/check          www/docs
  + vscode-jsonrpc 9.0.1                                            via @astrojs/check          www/docs
  - color-convert 2.0.1                                             via @astrojs/check          www/docs
  - color-name 1.1.4                                                via @astrojs/check          www/docs
  - is-fullwidth-code-point 3.0.0                                   via @astrojs/check          www/docs
  - require-directory 2.1.1                                         via @astrojs/check          www/docs

Also
    9 packages re-keyed: other instance ids, same version, artifact and dependencies (--all lists them)
`

exports[`test/commands/diff/text.ts > TAP > layout > a cell wraps with a hanging indent 1`] = `
vlt-lock.json  ./before.json →
  ./after.json
changed 2 packages
2 → 2 lockfile entries, 1 workspace

Workspaces
  + a  no dependencies
  + packages/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
      no dependencies
`

exports[`test/commands/diff/text.ts > TAP > layout > wrapped to 40 columns 1`] = `
vlt-lock.json  ./after.json →
  ./after.json
changed 1 package
2 → 2 lockfile entries, 1 workspace

Check first
    debug@4.3.7  integrity replaced
      sha512-uPp5DdMDW4y+Y/UOKkISSUpDJk+Wswqw8c+lfT/+M7wyW1/kmYy6Hzskf7xpBselkKn7/poC7w+n8zf2pKgEQQ==
      →
      sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==
`

exports[`test/commands/diff/text.ts > TAP > rows of results the fixtures do not give > all 1`] = `
vlt-lock.json  ./before.json → ./after.json
changed 2 packages
2 → 40 lockfile entries, 1 workspace

Check first
    unclassified lockfile extra  (none) → 1
    unclassified tuple ~npm~ms@2.1.3  2 differences
      padding  null → (none), slot 11  a → b
    p0@1.0.0  bins  added {"p":"p.js"}
    flags  0 → 8  11 of 40 lockfile entries
      p0@1.0.0, p1@1.0.0, p2@1.0.0, p3@1.0.0, p4@1.0.0, p5@1.0.0, p6@1.0.0, p7@1.0.0, p8@1.0.0, p9@1.0.0, p10@1.0.0
    p0@1.0.0  integrity  removed (was sha512-one==)
    p0@1.0.0  location  ./a → ./b
    p1@1.0.0  location  ./c → ./d
    types target  added node  6 of 40 lockfile entries: p0@1.0.0, p2@1.0.0, p4@1.0.0, p6@1.0.0, p8@1.0.0, p10@1.0.0
    types target  added browser  5 of 40 lockfile entries: p1@1.0.0, p3@1.0.0, p5@1.0.0, p7@1.0.0, p9@1.0.0

Workspaces
  + packages/none (@x/none)              no dependencies
  - packages/old                         3 dependencies: a (unresolved) (peer), b (c@1.0.0), d (git github:x/d#aaaaaaa) (optional)
    packages/from → packages/to (@x/to)  moved (inferred from its dependencies)

Direct dependencies
    debug 4.3.4 → 4.3.7  patch, prod, spec 4.3.4 → 4.3.7  root
      ms (prod)  spec 2.1.2 → ^2.1.3

Transitive
    ms 2.1.2 → 2.1.3  patch  via debug  root  for debug 4.3.7 (was 4.3.4)

Also
    artifacts of the 2 new versions:
      debug@4.3.7  https://registry.vlt.io/upstream/npm/  .tar.br  sha512-uPp5DdMDW4y+Y/UOKkISSUpDJk+Wswqw8c+lfT/+M7wyW1/kmYy6Hzskf7xpBselkKn7/poC7w+n8zf2pKgEQQ==
      ms@2.1.3  https://registry.vlt.io/upstream/npm/  .tar.br  sha512-HIi0+JymwtYoEoGiei07w61t95JkwRnzJs+Sgdjzz859UnhyrCpqMxNBxX7gqWkRQEVC7ZV3Cmh3hkUvzceh1A==
    dependencies of the added and removed packages and instances:
      - packages/old  a (peer) ^1 → (unresolved), b npm:c@^1 → c@1.0.0, d (optional) github:x/d → git github:x/d#aaaaaaa
    stored optional flag added: p0@1.0.0
`

exports[`test/commands/diff/text.ts > TAP > rows of results the fixtures do not give > folded 1`] = `
vlt-lock.json  ./before.json → ./after.json
changed 2 packages
2 → 40 lockfile entries, 1 workspace

Check first
    unclassified lockfile extra  (none) → 1
    unclassified tuple ~npm~ms@2.1.3  2 differences (--all lists them)
    p0@1.0.0  bins  added {"p":"p.js"}
    flags  0 → 8  11 of 40 lockfile entries (--all lists them)
    p0@1.0.0  integrity  removed (was sha512-one==)
    p0@1.0.0  location  ./a → ./b
    p1@1.0.0  location  ./c → ./d
    types target  added node  6 of 40 lockfile entries: p0@1.0.0, p2@1.0.0, p4@1.0.0, p6@1.0.0, p8@1.0.0, p10@1.0.0
    types target  added browser  5 of 40 lockfile entries: p1@1.0.0, p3@1.0.0, p5@1.0.0, p7@1.0.0, p9@1.0.0

Workspaces
  + packages/none (@x/none)              no dependencies
  - packages/old                         3 dependencies: a (unresolved) (peer), b (c@1.0.0), d (git github:x/d#aaaaaaa) (optional)
    packages/from → packages/to (@x/to)  moved (inferred from its dependencies)

Direct dependencies
    debug 4.3.4 → 4.3.7  patch, prod, spec 4.3.4 → 4.3.7  root

Transitive
    ms 2.1.2 → 2.1.3  patch  via debug  root
`

exports[`test/commands/diff/text.ts > TAP > text from a lockfile, a ref or a path prints as data > must match snapshot 1`] = `
vlt-lock.json  ./a\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}.json → topic\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f} (fffffff)
added 1 package, and changed 1 package
2 → 3 lockfile entries, 1 → 2 workspaces

Check first
    unclassified tuple ~npm~ms@2.1.3 slot 11  \\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f} → (none)
    option catalog: ms\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f} (missing) → "^2\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}"
    debug@4.3.7  integrity replaced  sha512-uPp5DdMDW4y+Y/UOKkISSUpDJk+Wswqw8c+lfT/+M7wyW1/kmYy6Hzskf7xpBselkKn7/poC7w+n8zf2pKgEQQ== → sha512-\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}
    debug@4.3.7  stored name  debug → debug\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}
    head lockfile: debug@4.3.7 is stored under the name "debug\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}"
    ev\\u{9b}\\u{202e}\\u{200b}il@1.0.0  url https://registry.vlt.io/upstream/npm/ev%C2%9B%E2%80%AE%E2%80%8Bil/-/ev%C2%9B%E2%80%AE%E2%80%8Bil-1.0.0.tgz is not where its registry serves it

Workspaces
  + packages/w\\u{9b}\\u{202e}\\u{200b}  1 dependency: ev\\u{9b}\\u{202e}\\u{200b}il 1.0.0

Also
    artifacts of the 1 new version:
      ev\\u{9b}\\u{202e}\\u{200b}il@1.0.0  https://registry.vlt.io/upstream/npm/ev%C2%9B%E2%80%AE%E2%80%8Bil/-/  .tgz  https://registry.vlt.io/upstream/npm/ev%C2%9B%E2%80%AE%E2%80%8Bil/-/ev%C2%9B%E2%80%AE%E2%80%8Bil-1.0.0.tgz  sha512-x==
    dependencies of the added and removed packages and instances:
      + packages/w\\u{9b}\\u{202e}\\u{200b}  ev\\u{9b}\\u{202e}\\u{200b}il 1.0.0 → 1.0.0
`

exports[`test/commands/diff/text.ts > TAP > the peer variants of a version print once > must match snapshot 1`] = `
vlt-lock.json  ./after.json → ./after.json
changed 1 package
12 → 12 lockfile entries, 4 workspaces

Check first
    zustand@4.5.5  bins  added {"zustand":"bin/zustand.js"}
    zustand@4.5.5  artifact format  .tgz → .tar.br, integrity differs with it
      zustand@4.5.5  integrity sha512-+0PALYNJNgK6hldkgDq2vLrw5f6g/jCInz52n9RTpropGgeAf/ioFUCdtsjCqu4gNhW9D01rUQBROoRjdzyn2Q== → sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==
    zustand@4.5.5  integrity replaced  sha512-+0PALYNJNgK6hldkgDq2vLrw5f6g/jCInz52n9RTpropGgeAf/ioFUCdtsjCqu4gNhW9D01rUQBROoRjdzyn2Q== → sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==
    zustand@4.5.5  stored name  zustand → zustand-x
    head lockfile: zustand@4.5.5 is stored under the name "zustand-x"
`

exports[`test/commands/diff/text.ts > TAP > under a filter > line 1 names the filter 1`] = `
vlt-lock.json  ./before.json → ./after.json  (--scope=:workspace#docs: 1 of 32 changed packages)
vlt-lock.json  ./before.json → ./after.json  (--target=#yargs: 1 of 32 changed packages)
vlt-lock.json  ./before.json → ./after.json  (--scope=:root --target=:prod: 1 of 32 changed packages)
vlt-lock.json  ./before.json → ./after.json  (--target=#\\u{202e}yargs: 1 of 32 changed packages)
`

exports[`test/commands/diff/text.ts > TAP > under a filter > lines 2 and 3, nothing kept 1`] = `
filtered: nothing the diff changed matches  (unfiltered: added 6 packages, removed 4 packages, and changed 13 packages)
80 → 82 lockfile entries, 2 workspaces
`

exports[`test/commands/diff/text.ts > TAP > under a filter > lines 2 and 3, something kept 1`] = `
filtered: changed 1 package  (unfiltered: added 6 packages, removed 4 packages, and changed 13 packages)
80 → 82 lockfile entries, 2 workspaces
`

exports[`test/commands/diff/text.ts > TAP > under a filter > one package kept prints in full 1`] = `
vlt-lock.json  ./before.json → ./after.json  (--target=#yargs: 1 of 32 changed packages)
filtered: changed 1 package  (unfiltered: added 6 packages, removed 4 packages, and changed 13 packages)
80 → 82 lockfile entries, 2 workspaces

Transitive
    yargs 17.7.3 → 18.1.0  major  via @astrojs/check  www/docs

In full
    yargs  17.7.3 → 18.1.0 (major)
      17.7.3 was on base, reached by
        www/docs: @astrojs/check@^0.9.6 → 0.9.9 > yargs@^17.7.2 → 17.7.3
      18.1.0 is on head, reached by
        www/docs: @astrojs/check@^0.9.6 → 0.9.10 > yargs@^18.0.0 → 18.1.0
      dependencies, 17.7.3 → 18.1.0
        cliui (prod)  spec ^8.0.1 → ^9.0.1
        - require-directory 2.1.1 (prod ^2.1.1)
        string-width (prod)  spec ^4.2.3 → ^8.2.1
        yargs-parser (prod)  spec ^21.1.1 → ^22.0.0
      artifact of 18.1.0
        from https://registry.npmjs.org/
        format .tgz
        integrity sha512-2rAgRKu54VsHkqI0/tYkmluGXHD4KW7yZoycuqDQ15QOTnc2VVfy0nN/1eMhnQLO00A+dwtK20xuCnc1YGeUyg==
`

exports[`test/commands/diff/text.ts > TAP > versions new on head that need a look > must match snapshot 1`] = `
vlt-lock.json  ./before.json → ./after.json
added 7 packages
1 → 8 lockfile entries, 1 workspace

Check first
    head lockfile: color-convert@2.0.1 is stored under the name "colour-convert"
    no integrity  2 of 7 new versions: chalk@4.1.2, color-name@1.1.4
    unknown flag bits in stored flags 12  2 of 7 new versions: has-flag@4.0.0, supports-color@7.2.0
    git github:npm/abbrev-js#v4.0.0  unknown flag bits in stored flags 8
    ansi-styles@4.3.0  url https://mirror.example/ansi-styles-4.3.0.tgz is not where its registry serves it

Direct dependencies
  + abbrev (git github:npm/abbrev-js) v4.0.0  prod, spec github:npm/abbrev-js#v4.0.0  root
  + chalk 4.1.2                               prod, spec 4.1.2                        root  +5 packages

Transitive
  + ansi-styles 4.3.0       via chalk  root
  + color-convert 2.0.1     via chalk  root
  + color-name 1.1.4        via chalk  root
  + has-flag 4.0.0          via chalk  root
  + supports-color 7.2.0    via chalk  root
`
