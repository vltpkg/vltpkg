/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/audit-markdown.ts > TAP > findings, incomplete first > must match snapshot 1`] = `
result: fail, 5 packages with security issues (1 critical, 1 high, 1 medium, 2 low)
audit level: low
incomplete: no security data for 1 package
no security data: unknown@1.0.0
audited: 3 packages
not audited: local0@1.0.0, local1@1.0.0, local2@1.0.0, local3@1.0.0, local4@1.0.0, local5@1.0.0, local6@1.0.0, local7@1.0.0, local8@1.0.0, local9@1.0.0, local10@1.0.0, local11@1.0.0, local12@1.0.0, local13@1.0.0, local14@1.0.0, local15@1.0.0, local16@1.0.0, local17@1.0.0, local18@1.0.0, local19@1.0.0, and 2 more
bundled dependencies not audited in: npm@6.14.4

|severity|package|direct|findings|fix|via|
|---|---|---|---|---|---|
|critical|evil@1.0.0|no|malware (AI-flagged) critical||my-project > a > evil (and 2 more)|
|high|lodash@1.0.0|yes|vulnerability high CVE-2026-4800 GHSA-r5fr-rjxr-66jc actively exploited|fix: vlt install lodash@4.18.1; blocked: 4.18.1 is not allowed by x (4.17.15)|my-project > lodash|
|medium|lodahs@1.0.0|yes|possible typosquat medium did you mean lodash?||my-project > lodahs (and possibly more)|
|low|many@1.0.0|yes|vulnerability low CVE-2026-0000; vulnerability low CVE-2026-0001; vulnerability low CVE-2026-0002; vulnerability low CVE-2026-0003; vulnerability low CVE-2026-0004; and 2 more|||
|low|few@1.0.0|yes|vulnerability high||my-project > few (and 1+ more)|
`
