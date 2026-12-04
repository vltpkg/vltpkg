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

The human and json views print every finding; the markdown view lists up to five
per package and says how many more there are. The command exits with 1 when a
finding is at or above \`--audit-level\`, when a package that should have security
data has none, or when packages come from a registry that bare names resolve
through and that is not audited.

  Examples

    Audit all installed dependencies

    ​vlt audit

    Fail on high and critical findings, or an incomplete audit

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
      It does not filter the report, and an incomplete audit fails at every
      level but \`none\`. \`medium\` is the same as \`moderate\`, \`info\` the same as
      \`low\`, and \`none\` fails on neither findings nor an incomplete audit (an
      error, such as a usage error or an install it refuses, still exits with
      1).

      ​--audit-level=[info | low | moderate | medium | high | critical | none]

    target
      Audit only the packages this DSS query selects. Routes and remediation
      still go through the rest of the audited graph. The query cannot use
      security selectors, and must select a package.

      ​--target=<query>

    view
      Output format. Defaults to human-readable or json if no tty. Count prints
      the number of packages with findings, and warns on stderr when the audit
      is incomplete; it is the one view that does not name the target or the
      selected workspaces.

      ​--view=[human | json | count | markdown]

`
