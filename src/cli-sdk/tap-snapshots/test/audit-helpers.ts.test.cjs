/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/audit-helpers.ts > TAP > formatAuditSummary > clean, with what was not audited > must match snapshot 1`] = `
0 packages with security issues
12 packages audited
11 packages not audited (not from the npm registry or \`registries.npm\`):
  local0@1.0.0
  local10@1.0.0
  local1@1.0.0
  local2@1.0.0
  local3@1.0.0
  local4@1.0.0
  local5@1.0.0
  local6@1.0.0
  local7@1.0.0
  local8@1.0.0
  and 1 more
bundled dependencies are not audited: p0@1.0.0, p10@1.0.0, p11@1.0.0, p1@1.0.0, p2@1.0.0, p3@1.0.0, p4@1.0.0, p5@1.0.0, p6@1.0.0, p7@1.0.0, and 2 more
`

exports[`test/audit-helpers.ts > TAP > formatAuditSummary > findings > without colors 1`] = `
critical  direct@1.0.0
            vulnerability: critical  CVE-2026-0001 (https://nvd.nist.gov/vuln/detail/CVE-2026-0001)  GHSA-xxjr-mmjv-4gpg (https://github.com/advisories/GHSA-xxjr-mmjv-4gpg)  CVSS 9.8  CWE-79 (https://cwe.mitre.org/data/definitions/79.html)  actively exploited
              Bad thing
              affects < 1.0.1 -- patched in 1.0.1
            possible vulnerability (AI-flagged): medium
            fix: vlt update direct (installs 1.5.0)
            via my-project > direct

high      deep@1.0.0
            vulnerability: high  CVE-2026-0002 (https://nvd.nist.gov/vuln/detail/CVE-2026-0002)  github.com (https://github.com/advisories/GHSA-x)
              affects < 1.0.1 -- patched in 1.0.1
            reachable: 1.0.1 is allowed by every dependent, \`vlt update deep\` installs 1.5.0
            via my-project > direct > deep (and 1 more path)

medium    lodahs@1.0.0
            possible typosquat: medium
              did you mean lodash?
            via my-project > lodahs

low       many@1.0.0
            vulnerability: low
              finding 0
            vulnerability: low
              finding 1
            vulnerability: low
              finding 2
            vulnerability: low
              finding 3
            vulnerability: low
              finding 4
            vulnerability: low
              finding 5
            vulnerability: low
              finding 6
            vulnerability: low
              finding 7
            vulnerability: low
              finding 8
            vulnerability: low
              finding 9
            vulnerability: low
              finding 10
            vulnerability: low
              finding 11
            vulnerability: low
              finding 12
            vulnerability: low
              finding 13
            vulnerability: low
              finding 14
            vulnerability: low
              finding 15
            vulnerability: low
              finding 16
            vulnerability: low
              finding 17
            vulnerability: low
              finding 18
            vulnerability: low
              finding 19
            vulnerability: low
              finding 20
            vulnerability: low
              finding 21
            vulnerability: low
              finding 22
            vulnerability: low
              finding 23
            vulnerability: low
              finding 24
            vulnerability: low
              finding 25
            vulnerability: low
              finding 26
            vulnerability: low
              finding 27
            vulnerability: low
              finding 28
            vulnerability: low
              finding 29
            vulnerability: low
              finding 30
            vulnerability: low
              finding 31
            vulnerability: low
              finding 32
            vulnerability: low
              finding 33
            vulnerability: low
              finding 34
            vulnerability: low
              finding 35
            vulnerability: low
              finding 36
            vulnerability: low
              finding 37
            vulnerability: low
              finding 38
            vulnerability: low
              finding 39
            vulnerability: low
              finding 40
            vulnerability: low
              finding 41
            vulnerability: low
              finding 42
            vulnerability: low
              finding 43
            vulnerability: low
              finding 44
            vulnerability: low
              finding 45
            vulnerability: low
              finding 46
            vulnerability: low
              finding 47
            vulnerability: low
              finding 48
            vulnerability: low
              finding 49
            vulnerability: low
              finding 50
            vulnerability: low
              finding 51
            via my-project > many

4 packages with security issues
3 vulnerable, 1 possibly vulnerable, 1 typosquat
1 critical, 1 high, 1 medium, 1 low
1 actively exploited
3 direct dependencies, 1 transitive

4 packages audited
audit incomplete: no security data for 1 package:
  mid@1.0.0
`

exports[`test/audit-helpers.ts > TAP > formatAuditSummary > incomplete > must match snapshot 1`] = `
critical  pkg@1.0.0
            malware: critical
            via my-project > pkg

1 package with security issues
1 malware
1 critical
1 direct dependency, 0 transitive

1 package audited
audit incomplete: no security data for 1 package:
  unknown@1.0.0
`
