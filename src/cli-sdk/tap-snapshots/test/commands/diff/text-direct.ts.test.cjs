/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/diff/text-direct.ts > TAP > fixtures > add-prod-dep 1`] = `

Direct dependencies
  + chalk 4.1.2  prod, spec 4.1.2  root  +5 packages
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > add-prod-dep, all 1`] = `

Direct dependencies
  + chalk 4.1.2  prod, spec 4.1.2  root  +5 packages
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > add-prod-dep, swapped 1`] = `

Direct dependencies
  - chalk 4.1.2  prod, spec 4.1.2  root  -5 packages
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > add-prod-dep, swapped, all 1`] = `

Direct dependencies
  - chalk 4.1.2  prod, spec 4.1.2  root  -5 packages
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > downgrade-major 1`] = `

Direct dependencies
    debug 4.3.7 → 3.2.7  major downgrade, prod, spec 4.3.7 → 3.2.7  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > downgrade-major, all 1`] = `

Direct dependencies
    debug 4.3.7 → 3.2.7  major downgrade, prod, spec 4.3.7 → 3.2.7  root
      ms (prod)  spec ^2.1.3 → ^2.1.1
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: before to file-added 1`] = `

Direct dependencies
  + local-a (file local-a)  prod, spec file:./local-a  root  +1 package
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: before to file-added, all 1`] = `

Direct dependencies
  + local-a (file local-a)  prod, spec file:./local-a  root  +1 package
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: file-added to link-added 1`] = `

Direct dependencies
  + local-b (file local-b)  prod, spec link:./local-b  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: file-added to link-added, all 1`] = `

Direct dependencies
  + local-b (file local-b)  prod, spec link:./local-b  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: link-added to remote-added 1`] = `

Direct dependencies
  + ms-tarball (remote https://registry.npmjs.org/ms/-/ms-2.1.2.tgz)  prod, spec https://registry.npmjs.org/ms/-/ms-2.1.2.tgz  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: link-added to remote-added, all 1`] = `

Direct dependencies
  + ms-tarball (remote https://registry.npmjs.org/ms/-/ms-2.1.2.tgz)  prod, spec https://registry.npmjs.org/ms/-/ms-2.1.2.tgz  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: remote-added to remote-moved 1`] = `

Direct dependencies
    ms-tarball  remote https://registry.npmjs.org/ms/-/ms-2.1.2.tgz → remote https://registry.npmjs.org/ms/-/ms-2.1.3.tgz  prod, spec https://registry.npmjs.org/ms/-/ms-2.1.2.tgz → https://registry.npmjs.org/ms/-/ms-2.1.3.tgz  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: remote-added to remote-moved, all 1`] = `

Direct dependencies
    ms-tarball  remote https://registry.npmjs.org/ms/-/ms-2.1.2.tgz → remote https://registry.npmjs.org/ms/-/ms-2.1.3.tgz  prod, spec https://registry.npmjs.org/ms/-/ms-2.1.2.tgz → https://registry.npmjs.org/ms/-/ms-2.1.3.tgz  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: remote-moved to file-to-link 1`] = `

Direct dependencies
    local-a (file local-a)  prod, spec file:./local-a → link:./local-a  root  -1 package
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > file-link-remote: remote-moved to file-to-link, all 1`] = `

Direct dependencies
    local-a (file local-a)  prod, spec file:./local-a → link:./local-a  root  -1 package
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > gitdep: a tag moved 1`] = `

Direct dependencies
    abbrev (git github:npm/abbrev-js) 1f98768 → 7dad0ef  other commit, prod, spec github:npm/abbrev-js#v4.0.0 → github:npm/abbrev-js#v5.0.0  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > gitdep: a tag moved, all 1`] = `

Direct dependencies
    abbrev (git github:npm/abbrev-js) 1f98768 → 7dad0ef  other commit, prod, spec github:npm/abbrev-js#v4.0.0 → github:npm/abbrev-js#v5.0.0  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > multi-version-two-to-three 1`] = `

Direct dependencies
    ms 0.7.2 → 0.7.3  patch, prod, spec 0.7.2 → 0.7.3  packages/a
    ms 2.1.2 → 2.1.3  patch, prod, spec 2.1.2 → 2.1.3  packages/b
  + ms 1.0.0          prod, spec 1.0.0                 packages/c
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > multi-version-two-to-three, all 1`] = `

Direct dependencies
    ms 0.7.2 → 0.7.3  patch, prod, spec 0.7.2 → 0.7.3  packages/a
    ms 2.1.2 → 2.1.3  patch, prod, spec 2.1.2 → 2.1.3  packages/b
  + ms 1.0.0          prod, spec 1.0.0                 packages/c
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > npm-alias: alias-added to alias-retargeted 1`] = `

Direct dependencies
    foo  ms 2.1.3 → mri 1.2.0  prod, spec npm:ms@2.1.3 → npm:mri@1.2.0  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > npm-alias: alias-added to alias-retargeted, all 1`] = `

Direct dependencies
    foo  ms 2.1.3 → mri 1.2.0  prod, spec npm:ms@2.1.3 → npm:mri@1.2.0  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > npm-alias: alias-retargeted to alias-version-moved 1`] = `

Direct dependencies
    foo (mri) 1.2.0 → 1.1.6  minor downgrade, prod, spec npm:mri@1.2.0 → npm:mri@1.1.6  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > npm-alias: alias-retargeted to alias-version-moved, all 1`] = `

Direct dependencies
    foo (mri) 1.2.0 → 1.1.6  minor downgrade, prod, spec npm:mri@1.2.0 → npm:mri@1.1.6  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > npm-alias: before to alias-added 1`] = `

Direct dependencies
  + foo (ms) 2.1.3  prod, spec npm:ms@2.1.3  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > npm-alias: before to alias-added, all 1`] = `

Direct dependencies
  + foo (ms) 2.1.3  prod, spec npm:ms@2.1.3  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-set-rekey-single 1`] = `

Direct dependencies
    react 17.0.2 → 18.2.0  major, prod, spec 17.0.2 → 18.2.0  root  -1 package
      now the peer of use-sync-external-store 1.2.0
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-set-rekey-single, all 1`] = `

Direct dependencies
    react 17.0.2 → 18.2.0  major, prod, spec 17.0.2 → 18.2.0  root  -1 package
      now the peer of use-sync-external-store 1.2.0
      - object-assign 4.1.1 (prod ^4.1.1)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-set-rekey-workspaces: after to split 1`] = `

Direct dependencies
    react 18.2.0 → 16.14.0  major downgrade, prod, spec 18.2.0 → 16.14.0  packages/b  +3 packages
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-set-rekey-workspaces: after to split, all 1`] = `

Direct dependencies
    react 18.2.0 → 16.14.0  major downgrade, prod, spec 18.2.0 → 16.14.0  packages/b  +3 packages
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-set-rekey-workspaces: before to after 1`] = `

Direct dependencies
    react 17.0.2 → 18.2.0  major, prod, spec 17.0.2 → 18.2.0  packages/a  -1 package
      now the peer of use-sync-external-store 1.2.0
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-set-rekey-workspaces: before to after, all 1`] = `

Direct dependencies
    react 17.0.2 → 18.2.0  major, prod, spec 17.0.2 → 18.2.0  packages/a  -1 package
      now the peer of use-sync-external-store 1.2.0
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-variants-regrouped: after to regrouped 1`] = `

Direct dependencies
  + immer 10.1.1 (already locked)  prod, spec 10.1.1  packages/a

Also
    1 package with more or fewer peer variants: zustand@4.5.5 (-1)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-variants-regrouped: after to regrouped, all 1`] = `

Direct dependencies
  + immer 10.1.1 (already locked)  prod, spec 10.1.1  packages/a

Also
    1 package with more or fewer peer variants: zustand@4.5.5 (-1)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-variants-regrouped: before to after 1`] = `

Direct dependencies
  + @types/react 18.3.3             prod, spec 18.3.3  packages/c  +2 packages
  + react 18.2.0 (already locked)   prod, spec 18.2.0  packages/c
  + zustand 4.5.5 (already locked)  prod, spec 4.5.5   packages/c

Also
    1 package with more or fewer peer variants: zustand@4.5.5 (+1)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-variants-regrouped: before to after, all 1`] = `

Direct dependencies
  + @types/react 18.3.3             prod, spec 18.3.3  packages/c  +2 packages
  + react 18.2.0 (already locked)   prod, spec 18.2.0  packages/c
  + zustand 4.5.5 (already locked)  prod, spec 4.5.5   packages/c

Also
    1 package with more or fewer peer variants: zustand@4.5.5 (+1)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-variants-regrouped: regrouped to merged 1`] = `

Direct dependencies
  - @types/react 18.3.3            prod, spec 18.3.3  packages/c  -2 packages
  + immer 10.1.1 (already locked)  prod, spec 10.1.1  packages/c

Also
    1 package with more or fewer peer variants: zustand@4.5.5 (-1)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > peer-variants-regrouped: regrouped to merged, all 1`] = `

Direct dependencies
  - @types/react 18.3.3            prod, spec 18.3.3  packages/c  -2 packages
  + immer 10.1.1 (already locked)  prod, spec 10.1.1  packages/c

Also
    1 package with more or fewer peer variants: zustand@4.5.5 (-1)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > prod-to-dev 1`] = `

Direct dependencies
    chalk 4.1.2  prod → dev  root

Also
    6 packages now dev-only (--all lists them)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > prod-to-dev, all 1`] = `

Direct dependencies
    chalk 4.1.2  prod → dev  root

Also
    6 packages now dev-only
      ansi-styles@4.3.0, chalk@4.1.2, color-convert@2.0.1, color-name@1.1.4, has-flag@4.0.0, supports-color@7.2.0
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > prod-to-dev, swapped 1`] = `

Direct dependencies
    chalk 4.1.2  dev → prod  root

Also
    6 packages no longer dev-only: ansi-styles@4.3.0, chalk@4.1.2, color-convert@2.0.1, color-name@1.1.4, has-flag@4.0.0, supports-color@7.2.0
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > prod-to-dev, swapped, all 1`] = `

Direct dependencies
    chalk 4.1.2  dev → prod  root

Also
    6 packages no longer dev-only: ansi-styles@4.3.0, chalk@4.1.2, color-convert@2.0.1, color-name@1.1.4, has-flag@4.0.0, supports-color@7.2.0
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > remove-prod-dep 1`] = `

Direct dependencies
  - chalk 4.1.2  prod, spec 4.1.2  root  -3 packages
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > remove-prod-dep, all 1`] = `

Direct dependencies
  - chalk 4.1.2  prod, spec 4.1.2  root  -3 packages
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > spec-range-only 1`] = `

Direct dependencies
    ms 2.1.3  prod, spec ^2.1.3 → ~2.1.3  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > spec-range-only, all 1`] = `

Direct dependencies
    ms 2.1.3  prod, spec ^2.1.3 → ~2.1.3  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > transitive-promoted-to-direct 1`] = `

Direct dependencies
  + supports-color 7.2.0 (already locked)  prod, spec ^7.1.0  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > transitive-promoted-to-direct, all 1`] = `

Direct dependencies
  + supports-color 7.2.0 (already locked)  prod, spec ^7.1.0  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > transitive-promoted-to-direct, swapped 1`] = `

Direct dependencies
  - supports-color 7.2.0 (stays locked)  prod, spec ^7.1.0  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > transitive-promoted-to-direct, swapped, all 1`] = `

Direct dependencies
  - supports-color 7.2.0 (stays locked)  prod, spec ^7.1.0  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > upgrade-patch 1`] = `

Direct dependencies
    debug 4.3.4 → 4.3.7  patch, prod, spec 4.3.4 → 4.3.7  root
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > upgrade-patch, all 1`] = `

Direct dependencies
    debug 4.3.4 → 4.3.7  patch, prod, spec 4.3.4 → 4.3.7  root
      ms (prod)  spec 2.1.2 → ^2.1.3
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > vltpkg f274da884..e771c55ea 1`] = `

Also
    26 records stored differently and loading the same (types target) (--all lists them)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > vltpkg f274da884..e771c55ea, all 1`] = `

Also
    26 records stored differently and loading the same (types target)
      @types/debug@4.1.13, @types/esrecurse@4.3.1, @types/estree-jsx@1.0.5, @types/estree@1.0.9, @types/hast@3.0.5, @types/istanbul-lib-coverage@2.0.6, @types/json-schema@7.0.15, @types/json5@0.0.29, @types/mdast@4.0.4, @types/mdx@2.0.14, @types/ms@2.1.0, @types/node-fetch@2.6.13, @types/node@22.20.1, @types/npm-package-arg@6.1.4, @types/npm-registry-fetch@8.0.9, @types/npmlog@7.0.0, @types/pacote@11.1.8, @types/promise-retry@1.1.6, @types/react-dom@19.3.0, @types/react@19.3.0, @types/retry@0.12.5, @types/semver@7.8.0, @types/ssri@7.1.5, @types/unist@2.0.11, @types/unist@3.0.3, @types/validate-npm-package-name@4.0.2
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > vltpkg-7b624ae1d 1`] = `

Direct dependencies
    @typescript-eslint/utils 8.67.0      dev, spec ^8.49.0 → ^8.56.0         root  +11 -25 packages
    eslint-plugin-jsdoc 61.7.1 → 62.9.0  major, dev, spec ^61.5.0 → ^62.7.0  root

Also
    1 package with more or fewer peer variants: @eslint-community/eslint-utils@4.10.1 (-1)
    2 dependency links moved between instances of one version (--all lists them)
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > vltpkg-7b624ae1d, all 1`] = `

Direct dependencies
    @typescript-eslint/utils 8.67.0      dev, spec ^8.49.0 → ^8.56.0         root  +11 -25 packages
    eslint-plugin-jsdoc 61.7.1 → 62.9.0  major, dev, spec ^61.5.0 → ^62.7.0  root
      @es-joy/jsdoccomment (prod)  spec ~0.78.0 → ~0.86.0
      comment-parser (prod)  spec 1.4.1 → 1.4.6
      eslint (peer)  spec ^7.0.0 || ^8.0.0 || ^9.0.0 → ^7.0.0 || ^8.0.0 || ^9.0.0 || ^10.0.0
      espree (prod)  spec ^11.0.0 → ^11.2.0
      semver (prod)  spec ^7.7.3 → ^7.7.4

Also
    1 package with more or fewer peer variants: @eslint-community/eslint-utils@4.10.1 (-1)
    2 dependency links moved between instances of one version
      @eslint-community/eslint-utils@4.10.1  for eslint@10.14.0
      @eslint-community/eslint-utils@4.10.1  for @typescript-eslint/utils@8.67.0
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > vltpkg-a56616c7b 1`] = `

Direct dependencies
  + @vltpkg/project (workspace src/project)  prod, spec workspace:*  src/cli-sdk
  - promise-call-limit 3.0.2 (stays locked)  prod, spec catalog:     src/cli-sdk
`

exports[`test/commands/diff/text-direct.ts > TAP > fixtures > vltpkg-a56616c7b, all 1`] = `

Direct dependencies
  + @vltpkg/project (workspace src/project)  prod, spec workspace:*  src/cli-sdk
  - promise-call-limit 3.0.2 (stays locked)  prod, spec catalog:     src/cli-sdk
`

exports[`test/commands/diff/text-direct.ts > TAP > rows of results the fixtures do not give > all 1`] = `

Direct dependencies
  - @types/react 18.3.3            prod, spec 18.3.3    2 workspaces: packages/a, packages/c  -2 packages
  + immer 10.1.1 (already locked)  prod, spec 10.1.1    2 workspaces
    ms 1.0.0+a → 1.0.0+b           other version, prod  all 4 workspaces: root, packages/a, packages/b, packages/c  +1 package
    semver 0.1.0 → 0.2.1           minor, outside ^0.1.0, prod → peer, spec ^0.1.0 → ^0.2.0  2 workspaces
      now the peer of p0 1.0.0, p1 1.0.0, p10 1.0.0, p11 1.0.0, p2 1.0.0, p3 1.0.0, p4 1.0.0, p5 1.0.0, p6 1.0.0, p7 1.0.0, p8 1.0.0, p9 1.0.0
      a (prod → optional)  (unresolved) → a 1.0.0
      b (prod → dev)
      + c (unresolved) (peer ^1)

Also
    1 package with more or fewer peer variants: zustand@4.5.5 (-1)
    2 dependency links moved between instances of one version
      semver@0.2.1  for packages/a, packages/c
    1 package now dev-only
      s@2.0.0
    13 packages no longer dev-only: d0@1.0.0, d10@1.0.0, d11@1.0.0, d1@1.0.0, d2@1.0.0, d3@1.0.0, d4@1.0.0, d5@1.0.0, d6@1.0.0, d7@1.0.0, d8@1.0.0, d9@1.0.0, r@2.0.0
`

exports[`test/commands/diff/text-direct.ts > TAP > rows of results the fixtures do not give > folded 1`] = `

Direct dependencies
  - @types/react 18.3.3            prod, spec 18.3.3    2 workspaces      -2 packages
  + immer 10.1.1 (already locked)  prod, spec 10.1.1    2 workspaces
    ms 1.0.0+a → 1.0.0+b           other version, prod  all 4 workspaces  +1 package
    semver 0.1.0 → 0.2.1           minor, outside ^0.1.0, prod → peer, spec ^0.1.0 → ^0.2.0  2 workspaces
      now the peer of p0 1.0.0, p1 1.0.0, p10 1.0.0, p11 1.0.0, p2 1.0.0, p3 1.0.0, p4 1.0.0, p5 1.0.0, p6 1.0.0, p7 1.0.0 and 2 more (--all lists them)

Also
    1 package with more or fewer peer variants: zustand@4.5.5 (-1)
    2 dependency links moved between instances of one version (--all lists them)
    1 package now dev-only (--all lists them)
    13 packages no longer dev-only: d0@1.0.0, d10@1.0.0, d11@1.0.0, d1@1.0.0, d2@1.0.0, d3@1.0.0, d4@1.0.0, d5@1.0.0, d6@1.0.0, d7@1.0.0 and 3 more (--all lists them)
`

exports[`test/commands/diff/text-direct.ts > TAP > text from a lockfile prints as data > must match snapshot 1`] = `

Direct dependencies
  + ch\\u{9b}\\u{202e}\\u{200b}alk (chalk) 4.1.2  prod, spec file:./^4\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}  packages/w\\u{9b}\\u{202e}\\u{200b}  +5 packages, adds bin ch\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}alk

Also
    1 package re-keyed: other instance ids, same version, artifact and dependencies
      re\\u{9b}\\u{202e}\\u{200b}keyed@1\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > complete 1`] = `
advisories: 4 packages checked
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > complete, with counts 1`] = `
advisories: 4 packages checked, 2 introduced on 2 packages, 3 fixed, 2 carried (--all lists what was fixed)
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > complete, with counts, --all 1`] = `
advisories: 4 packages checked, 3 fixed
fixed: ms@2.1.2 → 2.1.3 (high CVE-1, malware)
fixed: old@1.0.0 (high CVE-2)
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > failed 1`] = `
advisories were not looked up: the request failed (1 package not checked)
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > more not checked than a line names 1`] = `
advisories: 0 packages checked; not checked: 11 with an invalid name or version (--all lists them)
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > more not checked than a line names, --all 1`] = `
advisories: 0 packages checked; not checked: 11 with an invalid name or version: p0 1.0.0 (head), p1 1.0.0 (head), p10 1.0.0 (head), p2 1.0.0 (head), p3 1.0.0 (head), p4 1.0.0 (head), p5 1.0.0 (head), p6 1.0.0 (head), p7 1.0.0 (head), p8 1.0.0 (head), p9 1.0.0 (head)
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > partial 1`] = `
advisories: 3 packages checked; not checked: 2 not from a registry: a 1.0.0 (base), a 1.0.0 (head); 1 with no report yet: ms 2.1.3 (head)
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > timeout 1`] = `
advisories were not looked up: the request timed out (2 packages not checked); not checked: 1 not from the public npm registry: b 1.0.0 (head)
`

exports[`test/commands/diff/text-direct.ts > TAP > the outcome of a lookup of advisories > timeout, some reports from the cache 1`] = `
advisories: 1 package checked; not checked: 1 timed out: ms 2.1.3 (head)
`
