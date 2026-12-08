/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/diff/app.ts > TAP > a workspace narrows the list > www/docs and direct only, at 120x36 > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed
 +6 added   -4 removed   13 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━
  in www/docs   direct only  esc clears

 1 UPGRADED ──────────────────────────────────────────────────────── │ ↑ @astrojs/check  0.9.9 → 0.9.10
> ↑ @astrojs/check  0.9.9 → 0.9.10                    direct         │ patch update · direct dependency
                                                                     │
                                                                     │ REACHES
                                                                     │   www/docs
                                                                     │
                                                                     │ BRINGS
                                                                     │   +6 -4 packages
                                                                     │
                                                                     │ ITS DEPENDENCIES
                                                                     │   ~ yargs  ^17.7.2 → ^18.0.0
                                                                     │
                                                                     │ ARTIFACT
                                                                     │   registry.npmjs.org  .tgz
                                                                     │   sha512-zgx/UQMozdjOa3bOxjgeCFdtpE3c9rRX6xHwa+2…
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
                                                                     │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                                1/1
`

exports[`test/commands/diff/app.ts > TAP > advisories > complete > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed 
 +6 added   -4 removed   13 changed   5 advisories   1 fixed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 4 SECURITY ──────────────────────────────────────────────────────── │ ! yaml  2.9.0
  ! yaml                    2.9.0              1 advisory         1! │ 1 advisory this version brings
  ! ansi-regex              6.3.0              2 advisories       2! │
  ! @astrojs/check          0.9.10             1 advisory         1! │ ADVISORIES
  ! prettier                3.9.6              1 advisory         1! │   critical  malware
                                                                     │
 9 MAJOR VERSIONS ────────────────────────────────────────────────── │ WHY IT IS HERE
  ▲ ansi-regex              5.0.1 → 6.3.0      www/docs           2! │   www/docs
  ▲ ansi-styles             4.3.0 → 6.2.3      www/docs              │   └─ @astrojs/check 0.9.10 ›
  ▲ cliui                   8.0.1 → 9.0.1      www/docs              │      @astrojs/language-server 2.16.14 ›
  ▲ emoji-regex             8.0.0 → 10.6.0     www/docs              │      @astrojs/yaml2ts 0.2.4 › yaml 2.9.0
  ▲ string-width            4.2.3 → 7.2.0      www/docs              │
  ▲ strip-ansi              6.0.1 → 7.2.0      www/docs              │ REACHES
  ▾ 3 more                                                           │   www/docs
                                                                     │
 4 REMOVED ───────────────────────────────────────────────────────── │ ARTIFACT
  - color-convert           2.0.1              www/docs              │   registry.npmjs.org  .tgz
  - color-name              1.1.4              www/docs              │   sha512-2AvhNX3mb8zd6Zy7INTtSpl1F15HW6Wnqj0srWl…
  - is-fullwidth-code-point 3.0.0              www/docs              │
  - require-directory       2.1.1              www/docs              │
                                                                     │
 6 ADDED ─────────────────────────────────────────────────────────── │
  + get-east-asian-width    1.6.0              www/docs              │
  + string-width            8.2.2              www/docs              │
  + vscode-jsonrpc          9.0.1              www/docs              │
  + vscode-languageserver-… 3.18.2             www/docs              │
  + vscode-languageserver-… 3.18.0             www/docs              │
  + yaml                    2.9.0              www/docs           1! │
                                                                     │
 4 UPGRADED ──────────────────────────────────────────────────────── │
  ↑ @astrojs/check          0.9.9 → 0.9.10     www/docs           1! │
  ↑ @astrojs/language-serv… 2.16.12 → 2.16.14  www/docs              │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                               1/28 
`

exports[`test/commands/diff/app.ts > TAP > advisories > complete, none brought in > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed 
 +6 added   -4 removed   13 changed   no new advisories   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ────────────────────────────────────────────────── │ ▲ ansi-regex  5.0.1 → 6.3.0
  ▲ ansi-regex              5.0.1 → 6.3.0      www/docs              │ major update · transitive
  ▲ ansi-styles             4.3.0 → 6.2.3      www/docs              │
  ▲ cliui                   8.0.1 → 9.0.1      www/docs              │ WHY IT IS HERE
  ▲ emoji-regex             8.0.0 → 10.6.0     www/docs              │   www/docs
  ▲ string-width            4.2.3 → 7.2.0      www/docs              │   └─ @astrojs/check 0.9.10 › yargs 18.1.0 ›
  ▲ strip-ansi              6.0.1 → 7.2.0      www/docs              │      cliui 9.0.1 › strip-ansi 7.2.0 ›
  ▾ 3 more                                                           │      ansi-regex 6.3.0
                                                                     │
 4 REMOVED ───────────────────────────────────────────────────────── │ REACHES
  - color-convert           2.0.1              www/docs              │   www/docs
  - color-name              1.1.4              www/docs              │
  - is-fullwidth-code-point 3.0.0              www/docs              │ ARTIFACT
  - require-directory       2.1.1              www/docs              │   registry.npmjs.org  .tgz
                                                                     │   sha512-WpDfL7NO6j7tH88IDBNVdUJxDh9nmCteAVW9dse…
 6 ADDED ─────────────────────────────────────────────────────────── │
  + get-east-asian-width    1.6.0              www/docs              │
  + string-width            8.2.2              www/docs              │
  + vscode-jsonrpc          9.0.1              www/docs              │
  + vscode-languageserver-… 3.18.2             www/docs              │
  + vscode-languageserver-… 3.18.0             www/docs              │
  + yaml                    2.9.0              www/docs              │
                                                                     │
 4 UPGRADED ──────────────────────────────────────────────────────── │
  ↑ @astrojs/check          0.9.9 → 0.9.10     www/docs              │
  ↑ @astrojs/language-serv… 2.16.12 → 2.16.14  www/docs              │
  ↑ fast-uri                3.1.3 → 3.1.5      www/docs              │
  ↑ prettier                3.9.5 → 3.9.6      www/docs              │
                                                                     │
 3 RE-RESOLVED ───────────────────────────────────────────────────── │
  → vscode-languageserver-… 3.17.5 → 3.18.0    for @vscode/emme…     │
  → vscode-languageserver-… 3.17.5 → 3.18.2    for @volar/langu…     │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                               1/24 
`

exports[`test/commands/diff/app.ts > TAP > advisories > complete, nothing checked > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed 
 +6 added   -4 removed   13 changed   advisories: 0 of 2 packages checked   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ────────────────────────────────────────────────── │ ▲ ansi-regex  5.0.1 → 6.3.0
  ▲ ansi-regex              5.0.1 → 6.3.0      www/docs              │ major update · transitive
  ▲ ansi-styles             4.3.0 → 6.2.3      www/docs              │
  ▲ cliui                   8.0.1 → 9.0.1      www/docs              │ WHY IT IS HERE
  ▲ emoji-regex             8.0.0 → 10.6.0     www/docs              │   www/docs
  ▲ string-width            4.2.3 → 7.2.0      www/docs              │   └─ @astrojs/check 0.9.10 › yargs 18.1.0 ›
  ▲ strip-ansi              6.0.1 → 7.2.0      www/docs              │      cliui 9.0.1 › strip-ansi 7.2.0 ›
  ▾ 3 more                                                           │      ansi-regex 6.3.0
                                                                     │
 4 REMOVED ───────────────────────────────────────────────────────── │ REACHES
  - color-convert           2.0.1              www/docs              │   www/docs
  - color-name              1.1.4              www/docs              │
  - is-fullwidth-code-point 3.0.0              www/docs              │ ARTIFACT
  - require-directory       2.1.1              www/docs              │   registry.npmjs.org  .tgz
                                                                     │   sha512-WpDfL7NO6j7tH88IDBNVdUJxDh9nmCteAVW9dse…
 6 ADDED ─────────────────────────────────────────────────────────── │
  + get-east-asian-width    1.6.0              www/docs              │
  + string-width            8.2.2              www/docs              │
  + vscode-jsonrpc          9.0.1              www/docs              │
  + vscode-languageserver-… 3.18.2             www/docs              │
  + vscode-languageserver-… 3.18.0             www/docs              │
  + yaml                    2.9.0              www/docs              │
                                                                     │
 4 UPGRADED ──────────────────────────────────────────────────────── │
  ↑ @astrojs/check          0.9.9 → 0.9.10     www/docs              │
  ↑ @astrojs/language-serv… 2.16.12 → 2.16.14  www/docs              │
  ↑ fast-uri                3.1.3 → 3.1.5      www/docs              │
  ↑ prettier                3.9.5 → 3.9.6      www/docs              │
                                                                     │
 3 RE-RESOLVED ───────────────────────────────────────────────────── │
  → vscode-languageserver-… 3.17.5 → 3.18.0    for @vscode/emme…     │
  → vscode-languageserver-… 3.17.5 → 3.18.2    for @volar/langu…     │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                               1/24 
`

exports[`test/commands/diff/app.ts > TAP > advisories > failed > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed 
 +6 added   -4 removed   13 changed   advisory lookup failed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ────────────────────────────────────────────────── │ ▲ ansi-regex  5.0.1 → 6.3.0
  ▲ ansi-regex              5.0.1 → 6.3.0      www/docs              │ major update · transitive
  ▲ ansi-styles             4.3.0 → 6.2.3      www/docs              │
  ▲ cliui                   8.0.1 → 9.0.1      www/docs              │ WHY IT IS HERE
  ▲ emoji-regex             8.0.0 → 10.6.0     www/docs              │   www/docs
  ▲ string-width            4.2.3 → 7.2.0      www/docs              │   └─ @astrojs/check 0.9.10 › yargs 18.1.0 ›
  ▲ strip-ansi              6.0.1 → 7.2.0      www/docs              │      cliui 9.0.1 › strip-ansi 7.2.0 ›
  ▾ 3 more                                                           │      ansi-regex 6.3.0
                                                                     │
 4 REMOVED ───────────────────────────────────────────────────────── │ REACHES
  - color-convert           2.0.1              www/docs              │   www/docs
  - color-name              1.1.4              www/docs              │
  - is-fullwidth-code-point 3.0.0              www/docs              │ ARTIFACT
  - require-directory       2.1.1              www/docs              │   registry.npmjs.org  .tgz
                                                                     │   sha512-WpDfL7NO6j7tH88IDBNVdUJxDh9nmCteAVW9dse…
 6 ADDED ─────────────────────────────────────────────────────────── │
  + get-east-asian-width    1.6.0              www/docs              │
  + string-width            8.2.2              www/docs              │
  + vscode-jsonrpc          9.0.1              www/docs              │
  + vscode-languageserver-… 3.18.2             www/docs              │
  + vscode-languageserver-… 3.18.0             www/docs              │
  + yaml                    2.9.0              www/docs              │
                                                                     │
 4 UPGRADED ──────────────────────────────────────────────────────── │
  ↑ @astrojs/check          0.9.9 → 0.9.10     www/docs              │
  ↑ @astrojs/language-serv… 2.16.12 → 2.16.14  www/docs              │
  ↑ fast-uri                3.1.3 → 3.1.5      www/docs              │
  ↑ prettier                3.9.5 → 3.9.6      www/docs              │
                                                                     │
 3 RE-RESOLVED ───────────────────────────────────────────────────── │
  → vscode-languageserver-… 3.17.5 → 3.18.0    for @vscode/emme…     │
  → vscode-languageserver-… 3.17.5 → 3.18.2    for @volar/langu…     │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                               1/24 
`

exports[`test/commands/diff/app.ts > TAP > advisories > partial > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed 
 +6 added   -4 removed   13 changed   5 advisories   advisories: 17 of 20 packages checked   32 hidden

 4 SECURITY ──────────────────────────────────────────────────────── │ ! yaml  2.9.0
  ! yaml                    2.9.0              1 advisory         1! │ 1 advisory this version brings
  ! ansi-regex              6.3.0              2 advisories       2! │
  ! @astrojs/check          0.9.10             1 advisory         1! │ ADVISORIES
  ! prettier                3.9.6              1 advisory         1! │   critical  malware
                                                                     │
 9 MAJOR VERSIONS ────────────────────────────────────────────────── │ WHY IT IS HERE
  ▲ ansi-regex              5.0.1 → 6.3.0      www/docs           2! │   www/docs
  ▲ ansi-styles             4.3.0 → 6.2.3      www/docs              │   └─ @astrojs/check 0.9.10 ›
  ▲ cliui                   8.0.1 → 9.0.1      www/docs              │      @astrojs/language-server 2.16.14 ›
  ▲ emoji-regex             8.0.0 → 10.6.0     www/docs              │      @astrojs/yaml2ts 0.2.4 › yaml 2.9.0
  ▲ string-width            4.2.3 → 7.2.0      www/docs              │
  ▲ strip-ansi              6.0.1 → 7.2.0      www/docs              │ REACHES
  ▾ 3 more                                                           │   www/docs
                                                                     │
 4 REMOVED ───────────────────────────────────────────────────────── │ ARTIFACT
  - color-convert           2.0.1              www/docs              │   registry.npmjs.org  .tgz
  - color-name              1.1.4              www/docs              │   sha512-2AvhNX3mb8zd6Zy7INTtSpl1F15HW6Wnqj0srWl…
  - is-fullwidth-code-point 3.0.0              www/docs              │
  - require-directory       2.1.1              www/docs              │
                                                                     │
 6 ADDED ─────────────────────────────────────────────────────────── │
  + get-east-asian-width    1.6.0              www/docs              │
  + string-width            8.2.2              www/docs              │
  + vscode-jsonrpc          9.0.1              www/docs              │
  + vscode-languageserver-… 3.18.2             www/docs              │
  + vscode-languageserver-… 3.18.0             www/docs              │
  + yaml                    2.9.0              www/docs           1! │
                                                                     │
 4 UPGRADED ──────────────────────────────────────────────────────── │
  ↑ @astrojs/check          0.9.9 → 0.9.10     www/docs           1! │
  ↑ @astrojs/language-serv… 2.16.12 → 2.16.14  www/docs              │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                               1/28 
`

exports[`test/commands/diff/app.ts > TAP > advisories > timeout > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed 
 +6 added   -4 removed   13 changed   2 advisories   advisory lookup timed out   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 1 SECURITY ──────────────────────────────────────────────────────── │ ! ansi-regex  6.3.0
  ! ansi-regex              6.3.0              2 advisories       2! │ 2 advisories this version brings
                                                                     │
 9 MAJOR VERSIONS ────────────────────────────────────────────────── │ ADVISORIES
  ▲ ansi-regex              5.0.1 → 6.3.0      www/docs           2! │   high     CVE-2026-1001
  ▲ ansi-styles             4.3.0 → 6.2.3      www/docs              │   low      CVE-2026-1002
  ▲ cliui                   8.0.1 → 9.0.1      www/docs              │
  ▲ emoji-regex             8.0.0 → 10.6.0     www/docs              │ WHY IT IS HERE
  ▲ string-width            4.2.3 → 7.2.0      www/docs              │   www/docs
  ▲ strip-ansi              6.0.1 → 7.2.0      www/docs              │   └─ @astrojs/check 0.9.10 › yargs 18.1.0 ›
  ▾ 3 more                                                           │      cliui 9.0.1 › strip-ansi 7.2.0 ›
                                                                     │      ansi-regex 6.3.0
 4 REMOVED ───────────────────────────────────────────────────────── │
  - color-convert           2.0.1              www/docs              │ REACHES
  - color-name              1.1.4              www/docs              │   www/docs
  - is-fullwidth-code-point 3.0.0              www/docs              │
  - require-directory       2.1.1              www/docs              │ ARTIFACT
                                                                     │   registry.npmjs.org  .tgz
 6 ADDED ─────────────────────────────────────────────────────────── │   sha512-WpDfL7NO6j7tH88IDBNVdUJxDh9nmCteAVW9dse…
  + get-east-asian-width    1.6.0              www/docs              │
  + string-width            8.2.2              www/docs              │
  + vscode-jsonrpc          9.0.1              www/docs              │
  + vscode-languageserver-… 3.18.2             www/docs              │
  + vscode-languageserver-… 3.18.0             www/docs              │
  + yaml                    2.9.0              www/docs              │
                                                                     │
 4 UPGRADED ──────────────────────────────────────────────────────── │
  ↑ @astrojs/check          0.9.9 → 0.9.10     www/docs              │
  ↑ @astrojs/language-serv… 2.16.12 → 2.16.14  www/docs              │
  ↑ fast-uri                3.1.3 → 3.1.5      www/docs              │
  ↑ prettier                3.9.5 → 3.9.6      www/docs              │
                                                                     │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                               1/25 
`

exports[`test/commands/diff/app.ts > TAP > frames > 120x36 > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed
 +6 added   -4 removed   13 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ────────────────────────────────────────────────── │ ▲ ansi-regex  5.0.1 → 6.3.0
> ▲ ansi-regex                  5.0.1 → 6.3.0      www/docs          │ major update · transitive
  ▲ ansi-styles                 4.3.0 → 6.2.3      www/docs          │
  ▲ cliui                       8.0.1 → 9.0.1      www/docs          │ WHY IT IS HERE
  ▲ emoji-regex                 8.0.0 → 10.6.0     www/docs          │   www/docs
  ▲ string-width                4.2.3 → 7.2.0      www/docs          │   └─ @astrojs/check 0.9.10 › yargs 18.1.0 ›
  ▲ strip-ansi                  6.0.1 → 7.2.0      www/docs          │      cliui 9.0.1 › strip-ansi 7.2.0 ›
  ▾ 3 more                                                           │      ansi-regex 6.3.0
                                                                     │
 4 REMOVED ───────────────────────────────────────────────────────── │ REACHES
  - color-convert               2.0.1              www/docs          │   www/docs
  - color-name                  1.1.4              www/docs          │
  - is-fullwidth-code-point     3.0.0              www/docs          │ ARTIFACT
  - require-directory           2.1.1              www/docs          │   registry.npmjs.org  .tgz
                                                                     │   sha512-WpDfL7NO6j7tH88IDBNVdUJxDh9nmCteAVW9dse…
 6 ADDED ─────────────────────────────────────────────────────────── │
  + get-east-asian-width        1.6.0              www/docs          │
  + string-width                8.2.2              www/docs          │
  + vscode-jsonrpc              9.0.1              www/docs          │
  + vscode-languageserver-prot… 3.18.2             www/docs          │
  + vscode-languageserver-types 3.18.0             www/docs          │
  + yaml                        2.9.0              www/docs          │
                                                                     │
 4 UPGRADED ──────────────────────────────────────────────────────── │
  ↑ @astrojs/check              0.9.9 → 0.9.10     www/docs          │
  ↑ @astrojs/language-server    2.16.12 → 2.16.14  www/docs          │
  ↑ fast-uri                    3.1.3 → 3.1.5      www/docs          │
  ↑ prettier                    3.9.5 → 3.9.6      www/docs          │
                                                                     │
 3 RE-RESOLVED ───────────────────────────────────────────────────── │
  → vscode-languageserver-types 3.17.5 → 3.18.0    for @vscode/emme… │
  → vscode-languageserver-prot… 3.17.5 → 3.18.2    for @volar/langu… │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                               1/24
`

exports[`test/commands/diff/app.ts > TAP > frames > 120x36, colour > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                        23 packages changed 
 +6 added   -4 removed   13 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ────────────────────────────────────────────────── │ ▲ ansi-regex  5.0.1 → 6.3.0
  ▲ ansi-regex                  5.0.1 → 6.3.0      www/docs          │ major update · transitive
  ▲ ansi-styles                 4.3.0 → 6.2.3      www/docs          │
  ▲ cliui                       8.0.1 → 9.0.1      www/docs          │ WHY IT IS HERE
  ▲ emoji-regex                 8.0.0 → 10.6.0     www/docs          │   www/docs
  ▲ string-width                4.2.3 → 7.2.0      www/docs          │   └─ @astrojs/check 0.9.10 › yargs 18.1.0 ›
  ▲ strip-ansi                  6.0.1 → 7.2.0      www/docs          │      cliui 9.0.1 › strip-ansi 7.2.0 ›
  ▾ 3 more                                                           │      ansi-regex 6.3.0
                                                                     │
 4 REMOVED ───────────────────────────────────────────────────────── │ REACHES
  - color-convert               2.0.1              www/docs          │   www/docs
  - color-name                  1.1.4              www/docs          │
  - is-fullwidth-code-point     3.0.0              www/docs          │ ARTIFACT
  - require-directory           2.1.1              www/docs          │   registry.npmjs.org  .tgz
                                                                     │   sha512-WpDfL7NO6j7tH88IDBNVdUJxDh9nmCteAVW9dse…
 6 ADDED ─────────────────────────────────────────────────────────── │
  + get-east-asian-width        1.6.0              www/docs          │
  + string-width                8.2.2              www/docs          │
  + vscode-jsonrpc              9.0.1              www/docs          │
  + vscode-languageserver-prot… 3.18.2             www/docs          │
  + vscode-languageserver-types 3.18.0             www/docs          │
  + yaml                        2.9.0              www/docs          │
                                                                     │
 4 UPGRADED ──────────────────────────────────────────────────────── │
  ↑ @astrojs/check              0.9.9 → 0.9.10     www/docs          │
  ↑ @astrojs/language-server    2.16.12 → 2.16.14  www/docs          │
  ↑ fast-uri                    3.1.3 → 3.1.5      www/docs          │
  ↑ prettier                    3.9.5 → 3.9.6      www/docs          │
                                                                     │
 3 RE-RESOLVED ───────────────────────────────────────────────────── │
  → vscode-languageserver-types 3.17.5 → 3.18.0    for @vscode/emme… │
  → vscode-languageserver-prot… 3.17.5 → 3.18.2    for @volar/langu… │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                               1/24 
`

exports[`test/commands/diff/app.ts > TAP > frames > 200x60 > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                                                                                                        23 packages changed
 +6 added   -4 removed   13 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │ ▲ ansi-regex  5.0.1 → 6.3.0
> ▲ ansi-regex                      5.0.1 → 6.3.0      www/docs                                                                        │ major update · transitive
  ▲ ansi-styles                     4.3.0 → 6.2.3      www/docs                                                                        │
  ▲ cliui                           8.0.1 → 9.0.1      www/docs                                                                        │ WHY IT IS HERE
  ▲ emoji-regex                     8.0.0 → 10.6.0     www/docs                                                                        │   www/docs
  ▲ string-width                    4.2.3 → 7.2.0      www/docs                                                                        │   └─ @astrojs/check 0.9.10 › yargs 18.1.0 › cliui 9.0.1 ›
  ▲ strip-ansi                      6.0.1 → 7.2.0      www/docs                                                                        │      strip-ansi 7.2.0 › ansi-regex 6.3.0
  ▾ 3 more                                                                                                                             │
                                                                                                                                       │ REACHES
 4 REMOVED ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │   www/docs
  - color-convert                   2.0.1              www/docs                                                                        │
  - color-name                      1.1.4              www/docs                                                                        │ ARTIFACT
  - is-fullwidth-code-point         3.0.0              www/docs                                                                        │   registry.npmjs.org  .tgz
  - require-directory               2.1.1              www/docs                                                                        │   sha512-WpDfL7NO6j7tH88IDBNVdUJxDh9nmCteAVW9dsep846XdwF4naCBK…
                                                                                                                                       │
 6 ADDED ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
  + get-east-asian-width            1.6.0              www/docs                                                                        │
  + string-width                    8.2.2              www/docs                                                                        │
  + vscode-jsonrpc                  9.0.1              www/docs                                                                        │
  + vscode-languageserver-protocol  3.18.2             www/docs          next to 3.17.5                                                │
  + vscode-languageserver-types     3.18.0             www/docs          next to 3.17.5                                                │
  + yaml                            2.9.0              www/docs          next to 2.8.3                                                 │
                                                                                                                                       │
 4 UPGRADED ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
  ↑ @astrojs/check                  0.9.9 → 0.9.10     www/docs          direct                                                        │
  ↑ @astrojs/language-server        2.16.12 → 2.16.14  www/docs                                                                        │
  ↑ fast-uri                        3.1.3 → 3.1.5      www/docs                                                                        │
  ↑ prettier                        3.9.5 → 3.9.6      www/docs                                                                        │
                                                                                                                                       │
 3 RE-RESOLVED ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
  → vscode-languageserver-types     3.17.5 → 3.18.0    for @vscode/emme…                                                               │
  → vscode-languageserver-protocol  3.17.5 → 3.18.2    for @volar/langu…                                                               │
  → yaml                            2.8.3 → 2.9.0      for @astrojs/yam…                                                               │
                                                                                                                                       │
 1 WORKSPACES ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
  · www/docs                        1 direct           26 changes                                                                      │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                                                                                                               1/24
`

exports[`test/commands/diff/app.ts > TAP > frames > 200x60, colour > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                                                                                                                                        23 packages changed 
 +6 added   -4 removed   13 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │ ▲ ansi-regex  5.0.1 → 6.3.0
  ▲ ansi-regex                      5.0.1 → 6.3.0      www/docs                                                                        │ major update · transitive
  ▲ ansi-styles                     4.3.0 → 6.2.3      www/docs                                                                        │
  ▲ cliui                           8.0.1 → 9.0.1      www/docs                                                                        │ WHY IT IS HERE
  ▲ emoji-regex                     8.0.0 → 10.6.0     www/docs                                                                        │   www/docs
  ▲ string-width                    4.2.3 → 7.2.0      www/docs                                                                        │   └─ @astrojs/check 0.9.10 › yargs 18.1.0 › cliui 9.0.1 ›
  ▲ strip-ansi                      6.0.1 → 7.2.0      www/docs                                                                        │      strip-ansi 7.2.0 › ansi-regex 6.3.0
  ▾ 3 more                                                                                                                             │
                                                                                                                                       │ REACHES
 4 REMOVED ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │   www/docs
  - color-convert                   2.0.1              www/docs                                                                        │
  - color-name                      1.1.4              www/docs                                                                        │ ARTIFACT
  - is-fullwidth-code-point         3.0.0              www/docs                                                                        │   registry.npmjs.org  .tgz
  - require-directory               2.1.1              www/docs                                                                        │   sha512-WpDfL7NO6j7tH88IDBNVdUJxDh9nmCteAVW9dsep846XdwF4naCBK…
                                                                                                                                       │
 6 ADDED ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
  + get-east-asian-width            1.6.0              www/docs                                                                        │
  + string-width                    8.2.2              www/docs                                                                        │
  + vscode-jsonrpc                  9.0.1              www/docs                                                                        │
  + vscode-languageserver-protocol  3.18.2             www/docs          next to 3.17.5                                                │
  + vscode-languageserver-types     3.18.0             www/docs          next to 3.17.5                                                │
  + yaml                            2.9.0              www/docs          next to 2.8.3                                                 │
                                                                                                                                       │
 4 UPGRADED ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
  ↑ @astrojs/check                  0.9.9 → 0.9.10     www/docs          direct                                                        │
  ↑ @astrojs/language-server        2.16.12 → 2.16.14  www/docs                                                                        │
  ↑ fast-uri                        3.1.3 → 3.1.5      www/docs                                                                        │
  ↑ prettier                        3.9.5 → 3.9.6      www/docs                                                                        │
                                                                                                                                       │
 3 RE-RESOLVED ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
  → vscode-languageserver-types     3.17.5 → 3.18.0    for @vscode/emme…                                                               │
  → vscode-languageserver-protocol  3.17.5 → 3.18.2    for @volar/langu…                                                               │
  → yaml                            2.8.3 → 2.9.0      for @astrojs/yam…                                                               │
                                                                                                                                       │
 1 WORKSPACES ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
  · www/docs                        1 direct           26 changes                                                                      │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
                                                                                                                                       │
 ↑↓ move   ⏎ read   / find   d direct   i hidden   ? legend   q quit                                                                                                                               1/24 
`

exports[`test/commands/diff/app.ts > TAP > frames > 60x10 > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./aft…  23 packages changed
 +6 added   -4 removed   13 changed   32 hidden

 9 MAJOR VERSIONS ─────────────────────────────────────────
> ▲ ansi-regex         5.0.1 → 6.3.0      www/docs
  ▲ ansi-styles        4.3.0 → 6.2.3      www/docs
  ▲ cliui              8.0.1 → 9.0.1      www/docs
  ▲ emoji-regex        8.0.0 → 10.6.0     www/docs
  ▲ string-width       4.2.3 → 7.2.0      www/docs
 ↑↓ move   ⏎ open   / find   ? legend   q quit         1/24
`

exports[`test/commands/diff/app.ts > TAP > frames > 60x10, colour > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./aft…  23 packages changed 
 +6 added   -4 removed   13 changed   32 hidden

 9 MAJOR VERSIONS ─────────────────────────────────────────
  ▲ ansi-regex         5.0.1 → 6.3.0      www/docs          
  ▲ ansi-styles        4.3.0 → 6.2.3      www/docs          
  ▲ cliui              8.0.1 → 9.0.1      www/docs          
  ▲ emoji-regex        8.0.0 → 10.6.0     www/docs          
  ▲ string-width       4.2.3 → 7.2.0      www/docs          
 ↑↓ move   ⏎ open   / find   ? legend   q quit         1/24 
`

exports[`test/commands/diff/app.ts > TAP > frames > 80x24 > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                23 packages changed
 +6 added   -4 removed   13 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ─────────────────────────────────────────────────────────────
> ▲ ansi-regex                    5.0.1 → 6.3.0      www/docs
  ▲ ansi-styles                   4.3.0 → 6.2.3      www/docs
  ▲ cliui                         8.0.1 → 9.0.1      www/docs
  ▲ emoji-regex                   8.0.0 → 10.6.0     www/docs
  ▲ string-width                  4.2.3 → 7.2.0      www/docs
  ▲ strip-ansi                    6.0.1 → 7.2.0      www/docs
  ▾ 3 more

 4 REMOVED ────────────────────────────────────────────────────────────────────
  - color-convert                 2.0.1              www/docs
  - color-name                    1.1.4              www/docs
  - is-fullwidth-code-point       3.0.0              www/docs
  - require-directory             2.1.1              www/docs

 6 ADDED ──────────────────────────────────────────────────────────────────────
  + get-east-asian-width          1.6.0              www/docs
  + string-width                  8.2.2              www/docs
  + vscode-jsonrpc                9.0.1              www/docs
  + vscode-languageserver-protoc… 3.18.2             www/docs
 ↑↓ move   ⏎ open   / find   d direct   i hidden   ? legend   q quit       1/24
`

exports[`test/commands/diff/app.ts > TAP > frames > 80x24, colour > must match snapshot 1`] = `
 LOCKFILE DIFF  ./before.json → ./after.json                23 packages changed 
 +6 added   -4 removed   13 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━

 9 MAJOR VERSIONS ─────────────────────────────────────────────────────────────
  ▲ ansi-regex                    5.0.1 → 6.3.0      www/docs                   
  ▲ ansi-styles                   4.3.0 → 6.2.3      www/docs          
  ▲ cliui                         8.0.1 → 9.0.1      www/docs          
  ▲ emoji-regex                   8.0.0 → 10.6.0     www/docs          
  ▲ string-width                  4.2.3 → 7.2.0      www/docs          
  ▲ strip-ansi                    6.0.1 → 7.2.0      www/docs          
  ▾ 3 more

 4 REMOVED ────────────────────────────────────────────────────────────────────
  - color-convert                 2.0.1              www/docs          
  - color-name                    1.1.4              www/docs          
  - is-fullwidth-code-point       3.0.0              www/docs          
  - require-directory             2.1.1              www/docs          

 6 ADDED ──────────────────────────────────────────────────────────────────────
  + get-east-asian-width          1.6.0              www/docs          
  + string-width                  8.2.2              www/docs          
  + vscode-jsonrpc                9.0.1              www/docs          
  + vscode-languageserver-protoc… 3.18.2             www/docs          
 ↑↓ move   ⏎ open   / find   d direct   i hidden   ? legend   q quit       1/24 
`
