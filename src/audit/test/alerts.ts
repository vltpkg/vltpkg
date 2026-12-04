import t from 'tap'
import {
  alertKind,
  alertKinds,
  alertSeverity,
  asAuditLevel,
} from '../src/alerts.ts'
import { alert } from './fixtures/audit.ts'
import type { FindingKind } from '../src/alerts.ts'

t.test('asAuditLevel', async t => {
  t.equal(asAuditLevel('info'), 'low')
  t.equal(asAuditLevel('low'), 'low')
  t.equal(asAuditLevel('moderate'), 'medium')
  t.equal(asAuditLevel('medium'), 'medium')
  t.equal(asAuditLevel('high'), 'high')
  t.equal(asAuditLevel('critical'), 'critical')
  t.equal(asAuditLevel('none'), 'none')
  t.equal(asAuditLevel(undefined), 'low')
})

t.test('alertKind', async t => {
  const kinds: Record<string, FindingKind> = {
    malware: 'malware',
    gptMalware: 'malware',
    cve: 'vulnerability',
    mildCVE: 'vulnerability',
    mediumCVE: 'vulnerability',
    highCVE: 'vulnerability',
    criticalCVE: 'vulnerability',
    potentialVulnerability: 'possible-vulnerability',
    gptSecurity: 'possible-vulnerability',
    didYouMean: 'typosquat',
    gptDidYouMean: 'typosquat',
  }
  t.strictSame(Object.fromEntries(alertKinds), kinds)
  for (const [type, kind] of Object.entries(kinds)) {
    t.equal(alertKind(alert(type)), kind, type)
    t.equal(
      alertKind(alert(type, { action: 'warn' })),
      kind,
      `${type} with action warn`,
    )
  }
  for (const type of [
    'malware',
    'gptMalware',
    'cve',
    'criticalCVE',
  ]) {
    t.equal(
      alertKind(alert(type, { action: 'ignore' })),
      kinds[type],
      `${type} is reported whatever the feed's action`,
    )
  }
  for (const type of [
    'potentialVulnerability',
    'gptSecurity',
    'didYouMean',
    'gptDidYouMean',
  ]) {
    t.equal(
      alertKind(alert(type, { action: 'ignore' })),
      undefined,
      `${type} honours action ignore`,
    )
  }
  for (const type of [
    'gptAnomaly',
    'squatting',
    'troll',
    'deprecated',
    'installScripts',
    'constructor',
    '__proto__',
  ]) {
    t.equal(
      alertKind(alert(type)),
      undefined,
      `${type} is not reported`,
    )
  }
})

t.test('alertSeverity', async t => {
  const level = (type: string, severity: unknown) =>
    alertSeverity(
      alert(type, { severity: severity as 'low' }),
      alertKind(alert(type))!,
    )
  for (const severity of [
    'low',
    'middle',
    'high',
    undefined,
    'weird',
    'constructor',
  ]) {
    t.equal(
      level('malware', severity),
      'critical',
      `malware graded ${severity} is critical`,
    )
    t.equal(level('gptMalware', severity), 'critical')
  }
  t.equal(level('cve', 'low'), 'low')
  t.equal(level('cve', 'middle'), 'medium')
  t.equal(level('cve', 'medium'), 'medium')
  t.equal(level('cve', 'high'), 'high')
  t.equal(level('cve', 'critical'), 'critical')

  // unrecognized: the level the type implies
  for (const severity of [
    undefined,
    '',
    'severe',
    5,
    'constructor',
    '__proto__',
    // not one of the feed's spellings, so not trusted as a level
    'moderate',
    'CRITICAL',
    'LOW',
    ' low',
  ]) {
    t.equal(level('criticalCVE', severity), 'critical')
    t.equal(level('highCVE', severity), 'high')
    t.equal(level('cve', severity), 'high')
    t.equal(level('mediumCVE', severity), 'medium')
    t.equal(level('potentialVulnerability', severity), 'medium')
    t.equal(level('mildCVE', severity), 'low')
    // and critical when the type implies nothing
    t.equal(level('gptSecurity', severity), 'critical')
    t.equal(level('didYouMean', severity), 'critical')
    t.equal(level('gptDidYouMean', severity), 'critical')
  }
})
