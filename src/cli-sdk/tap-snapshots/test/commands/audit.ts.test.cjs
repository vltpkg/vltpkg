/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/audit.ts > TAP > usage > must match snapshot 1`] = `
Usage:
  vlt audit
  vlt audit [--audit-level=<level>] [--target=<query>] [--view=<view>]

Check installed dependencies for malware, known vulnerabilities, possible
vulnerabilities and typosquats.

Security data comes from Socket for every package installed from the npm
registry. Other packages (git, tarball, \`file:\` and other registries) are listed
as not audited.

Every finding is printed. The command exits with 1 when a finding is at or above
\`--audit-level\`, when a package that should have security data has none, or when
packages come from a registry that bare names resolve through and that is not
audited.

  Examples

    Audit all installed dependencies

    ​vlt audit

    Fail only on high and critical findings

    ​vlt audit --audit-level=high

    Print the report as JSON

    ​vlt audit --view=json

    Audit one workspace and what it depends on

    ​vlt audit -w packages/app

    Audit only what something depends on as a production dependency

    ​vlt audit --target=':prod'

  Options

    audit-level
      The lowest severity that makes the command exit with 1. Defaults to \`low\`.
      It does not filter the report. \`medium\` is the same as \`moderate\`, \`info\`
      the same as \`low\`, and \`none\` always exits with 0.

      ​--audit-level=[info | low | moderate | high | critical | none]

    target
      Audit only the packages this DSS query selects. Routes and remediation
      still go through the rest of the audited graph.

      ​--target=<query>

    view
      Output format. Defaults to human-readable or json if no tty. Count prints
      the number of packages with findings, and warns on stderr when the audit
      is incomplete.

      ​--view=[human | json | count | markdown]

`
