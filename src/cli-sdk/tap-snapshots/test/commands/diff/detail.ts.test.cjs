/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/diff/detail.ts > TAP > a class of hidden changes, and its members > must match snapshot 1`] = `
= 1 package re-keyed: other instance ids, same
  version, artifact and dependencies

1 PACKAGE
  = use-sync-external-store  1.2.0
`

exports[`test/commands/diff/detail.ts > TAP > a package beside the list, and with the keys > beside the list 1`] = `
▲ yargs  17.7.3 → 18.1.0
major update · transitive

WHY IT IS HERE
  www/docs
  └─ @astrojs/check 0.9.10 › yargs 18.1.0

REACHES
  www/docs

ITS DEPENDENCIES
  ~ cliui  ^8.0.1 → ^9.0.1
  - require-directory  ^2.1.1
  ~ string-width  ^4.2.3 → ^8.2.1
  ~ yargs-parser  ^21.1.1 → ^22.0.0

ALSO MOVED
  ▲ string-width  4.2.3 → 8.2.2

ARTIFACT
  registry.npmjs.org  .tgz
  sha512-2rAgRKu54VsHkqI0/tYkmluGXHD4KW7yZoycuq…
`

exports[`test/commands/diff/detail.ts > TAP > a package beside the list, and with the keys > with the keys 1`] = `
▲ yargs  17.7.3 → 18.1.0
major update · transitive

WHY IT IS HERE
  www/docs
  └─ @astrojs/check 0.9.10 › yargs 18.1.0

REACHES
  www/docs

ITS DEPENDENCIES
  ~ cliui  ^8.0.1 → ^9.0.1
  - require-directory  ^2.1.1
  ~ string-width  ^4.2.3 → ^8.2.1
  ~ yargs-parser  ^21.1.1 → ^22.0.0

ALSO MOVED
  ▲ string-width  4.2.3 → 8.2.2

ARTIFACT
  registry.npmjs.org  .tgz
  sha512-2rAgRKu54VsHkqI0/tYkmluGXHD4KW7yZoycuqD
    Q15QOTnc2VVfy0nN/1eMhnQLO00A+dwtK20xuCnc1YGe
    Uyg==
`

exports[`test/commands/diff/detail.ts > TAP > a row of CHECK FIRST > a sentence, its integrity lines 1`] = `
! artifact format  .tar.br → .tgz,
  integrity differs with it  2 of 2
  lockfile entries: ansi-styles@4.3.0,
  chalk@4.1.2

INTEGRITY
  ansi-styles@4.3.0  integrity sha512-Ks2…
  chalk@4.1.2  integrity sha512-h93UASIeC…
`

exports[`test/commands/diff/detail.ts > TAP > ADVISORIES > a row of SECURITY 1`] = `
! debug  4.3.7
8 advisories this version brings

ADVISORIES
  critical  malware
  high      CVE-1  CVE-5
  medium    GHSA-1
  low       CVE-2
  grave     CVE-3
  unrated   CVE-4
  (none)    obfuscatedFile
  fixes 2   CVE-0  CVE-00

REACHES
  root

ARTIFACT
  registry.vlt.io/upstream/npm  .tar.br
  sha512-uPp5DdMDW4y+Y/UOKkISSUpDJk+Wswqw8c+lfT…
`
