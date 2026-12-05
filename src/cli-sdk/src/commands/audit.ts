import {
  asAuditLevel,
  auditFails,
  auditJSON,
  auditProject,
  formatAuditSummary,
  incompleteReason,
} from '@vltpkg/audit'
import { error } from '@vltpkg/error-cause'
import { commandUsage } from '../config/usage.ts'
import { auditMarkdown } from '../audit-markdown.ts'
import { stderr } from '../output.ts'
import { isVerbose } from '../verbose-log.ts'
import type { AuditResult } from '@vltpkg/audit'
import type { CommandFn, CommandUsage } from '../index.ts'
import type { Views } from '../view.ts'

export const needsRegistry = 'read'

export const usage: CommandUsage = () =>
  commandUsage({
    command: 'audit',
    usage: [
      '',
      '[--audit-level=<level>] [--target=<query>] [--view=<view>]',
    ],
    description: `Check installed dependencies for malware, known
      vulnerabilities, possible vulnerabilities and typosquats.

      Security data comes from Socket for every package installed from
      the npm registry. Other packages (git, tarball, \`file:\` and
      other registries) are listed as not audited.

      The human and json views print every finding; the markdown view
      lists up to five per package and says how many more there are.
      The command exits with 1 when a finding is at or above
      \`--audit-level\`, when a package that should have security data
      has none, or when packages come from a registry that bare names
      resolve through and that is not audited.`,
    examples: {
      '': {
        description: 'Audit all installed dependencies',
      },
      '--audit-level=high': {
        description:
          'Fail on high and critical findings, or an incomplete audit',
      },
      '--view=json': {
        description: 'Print the report as JSON',
      },
      '-w packages/app': {
        description: 'Audit one workspace and what it depends on',
      },
      [`--target=':prod'`]: {
        description:
          'Audit only what something depends on as a production dependency',
      },
    },
    options: {
      'audit-level': {
        value:
          '[info | low | moderate | medium | high | critical | none]',
        description: `The lowest severity that makes the command exit
                      with 1. Defaults to \`low\`. It does not filter
                      the report, and an incomplete audit fails at
                      every level but \`none\`. \`medium\` is the same
                      as \`moderate\`, \`info\` the same as \`low\`, and
                      \`none\` fails on neither findings nor an
                      incomplete audit (an error, such as a usage error
                      or an install it refuses, still exits with 1).`,
      },
      target: {
        value: '<query>',
        description: `Audit only the packages this DSS query selects.
                      Routes and remediation still go through the rest
                      of the audited graph. The query cannot use
                      security selectors, and must select a package.`,
      },
      view: {
        value: '[human | json | count | markdown]',
        description: `Output format. Defaults to human-readable or json if
                      no tty. Count prints the number of packages with
                      findings, and warns on stderr when the audit is
                      incomplete; it is the one view that does not name
                      the target or the selected workspaces.`,
      },
    },
  })

/** The views that print remediation lines. */
const remediationViews = new Set<unknown>([
  'human',
  'markdown',
  'inspect',
])

export const command: CommandFn<AuditResult> = async conf => {
  // warnings are diagnostics: `--loglevel=silent` or `error` drops them
  const { loglevel } = conf.values
  const warn = (message: string) => {
    if (loglevel !== 'silent' && loglevel !== 'error') stderr(message)
  }
  if (conf.positionals.length > 0) {
    throw error('Unexpected argument', {
      code: 'EUSAGE',
      found: conf.positionals[0],
    })
  }
  // cli and env only, as `vlt update` reads them: a `target` or
  // `scope` in vlt.json config is not meant for the audit. A parent vlt
  // process passes its own on, so --scope is ignored, not refused.
  const { scope, target } = conf.explicit
  if (scope) {
    warn(
      'Warning: vlt audit ignores --scope, use --target to choose the audited packages',
    )
  }
  const auditLevel = asAuditLevel(conf.values['audit-level'])
  const result = await auditProject({
    ...conf.options,
    auditLevel,
    target,
    workspace: conf.values.workspace,
    'workspace-group': conf.values['workspace-group'],
    // remediation is looked up for the views that print it
    remediation: remediationViews.has(conf.values.view),
    warn,
    verbose: message => {
      if (isVerbose(conf.values.loglevel)) stderr(message)
    },
  })
  if (auditFails(result)) process.exitCode = 1
  // a count says nothing about what could not be audited
  const incomplete = incompleteReason(result)
  if (incomplete && conf.values.view === 'count') {
    warn(`Warning: audit incomplete: ${incomplete}`)
  }
  return result
}

export const views = {
  human: (result, { colors } = {}) =>
    formatAuditSummary(result, { colors }),
  json: auditJSON,
  markdown: auditMarkdown,
  count: result => result.total,
} as const satisfies Views<AuditResult>
