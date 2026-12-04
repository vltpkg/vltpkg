import t from 'tap'
import { severityLevel, vulnLevel } from '../src/alert-level.ts'
import type { PackageAlert } from '@vltpkg/security-archive'

const alert = (over: Partial<PackageAlert> & { type: string }) =>
  ({
    key: over.type,
    category: 'vulnerability',
    ...over,
  }) as PackageAlert

t.test('the stated severity first, then the type', async t => {
  const levels = (a: PackageAlert) => [severityLevel(a), vulnLevel(a)]
  t.strictSame(
    levels(alert({ type: 'cve', severity: 'low' })),
    [3, 3],
  )
  t.strictSame(
    levels(
      alert({ type: 'mediumCVE', severity: 'middle' as 'medium' }),
    ),
    [2, 2],
    '`middle` is medium',
  )
  t.strictSame(
    levels(alert({ type: 'highCVE', severity: 'medium' })),
    [2, 2],
  )
  t.strictSame(
    levels(alert({ type: 'criticalCVE', severity: 'critical' })),
    [0, 0],
  )
  t.strictSame(
    levels(alert({ type: 'highCVE', severity: 'weird' as 'low' })),
    [1, 1],
    'an unknown severity falls back to the type',
  )
  t.strictSame(
    levels(alert({ type: 'unknownCVE', severity: 'weird' as 'low' })),
    [undefined, undefined],
    'and a type that implies none has no level',
  )
})

t.test('which alerts each grades', async t => {
  const supplyChain = (type: string, props?: object) =>
    alert({
      type,
      severity: 'high',
      category: 'supplyChainRisk',
      props: props as PackageAlert['props'],
    })
  t.equal(severityLevel(supplyChain('gptSecurity')), undefined)
  t.equal(vulnLevel(supplyChain('gptSecurity')), 1)
  t.equal(vulnLevel(supplyChain('gptAnomaly')), 1)
  t.equal(
    severityLevel(alert({ type: 'other', severity: 'low' })),
    3,
    ':severity covers the Vulnerability category',
  )
  t.equal(
    vulnLevel(
      supplyChain('other', {
        lastPublish: '',
        cveId: 'CVE-2026-0001',
      }),
    ),
    1,
    ':vuln covers any alert with a CVE id',
  )
  t.equal(vulnLevel(supplyChain('installScripts')), undefined)
})
