import t from 'tap'
import { baseDepID, joinDepIDTuple } from '@vltpkg/dep-id'
import { Graph } from '@vltpkg/graph'
import { Spec } from '@vltpkg/spec'
import { formatAuditSummary } from '../src/human-view.ts'
import {
  auditFails,
  auditJSON,
  findFixTargets,
  incompleteReason,
  maxFixRounds,
} from '../src/result.ts'
import {
  alert,
  audit,
  cve,
  controlBytes,
  newGraph,
  onlyPackage,
  packages,
  place,
  placeOther,
  scriptedLookup,
  specOptions,
} from './fixtures/audit.ts'
import type { Node } from '@vltpkg/graph'
import type {
  PackageAlert,
  PackageReportData,
} from '@vltpkg/security-archive'
import type { AuditLevel } from '../src/alerts.ts'
import type { LookupScript } from './fixtures/audit.ts'

t.test('coverage', async t => {
  const graph = newGraph()
  const audited = place(graph, graph.mainImporter, 'audited', '1.0.0')
  const noData = place(graph, graph.mainImporter, 'no-data', '1.0.0')
  place(graph, noData, 'no-data-child', '2.0.0')
  placeOther(graph, 'local', { version: '1.0.0' })
  place(graph, graph.mainImporter, 'priv', '1.0.0', {
    spec: 'custom:priv@^1.0.0',
  })
  placeOther(graph, 'unversioned', { git: true })
  // declared but not installed: nothing to audit
  graph.addEdge(
    'prod',
    Spec.parse('missing', '^1.0.0', specOptions),
    graph.mainImporter,
  )
  const bundler = place(
    graph,
    graph.mainImporter,
    'bundler',
    '14.0.0',
    {
      manifest: { bundleDependencies: ['a'] },
    },
  )
  const bundler2 = place(
    graph,
    graph.mainImporter,
    'bundler2',
    '1.0.0',
    {
      manifest: { bundledDependencies: true },
    },
  )
  const notBundling = place(
    graph,
    graph.mainImporter,
    'nb',
    '1.0.0',
    {
      manifest: { bundleDependencies: [] },
    },
  )

  const result = await audit(
    graph,
    new Map<Node, unknown[]>([
      [audited, []],
      [bundler, []],
      [bundler2, []],
      [notBundling, []],
    ]),
  )
  t.equal(result.scannedCount, 4)
  t.strictSame(result.noData, [
    'no-data-child@2.0.0',
    'no-data@1.0.0',
  ])
  t.strictSame(result.notAudited, [
    'local@1.0.0',
    'priv@1.0.0',
    'unversioned',
  ])
  t.strictSame(result.bundled, ['bundler2@1.0.0', 'bundler@14.0.0'])
  t.equal(result.total, 0)
  t.equal(auditFails(result), true, 'no data fails the audit')
  t.equal(auditFails({ ...result, auditLevel: 'critical' }), true)
  t.equal(auditFails({ ...result, auditLevel: 'none' }), false)
  t.equal(
    auditFails({ ...result, noData: [] }),
    false,
    'packages that cannot be audited do not fail it',
  )
})

t.test('reported packages', async t => {
  const graph = newGraph()
  const a = place(graph, graph.mainImporter, 'a', '1.0.0')
  const b = place(graph, a, 'b', '1.0.0')
  const notFlagged = place(graph, graph.mainImporter, 'nf', '1.0.0')
  const noAlerts = place(
    graph,
    graph.mainImporter,
    'no-alerts',
    '1.0.0',
  )
  const odd = place(graph, graph.mainImporter, 'odd', '1.0.0')
  const ignoredOnly = place(graph, graph.mainImporter, 'ign', '1.0.0')
  // two peer contexts of one package are one package
  const peerId = (extra: string) =>
    joinDepIDTuple(['registry', '', 'peer@1.0.0', extra])
  const peer1 = graph.addNode(peerId('ctx1'), {
    name: 'peer',
    version: '1.0.0',
  })
  const peer2 = graph.addNode(peerId('ctx2'), {
    name: 'peer',
    version: '1.0.0',
  })
  graph.addEdge('prod', Spec.parse('peer@^1.0.0'), a, peer1)
  graph.addEdge('prod', Spec.parse('peer@^1.0.0'), b, peer2)

  const repeated = cve('CVE-2026-0001')
  const warnings: string[] = []
  const result = await audit(
    graph,
    new Map<Node, unknown[] | undefined>([
      [
        a,
        [
          alert('mildCVE', { severity: 'low' }),
          repeated,
          repeated,
          // the same key on another type is another alert
          alert('gptDidYouMean', {
            severity: 'low',
            key: repeated.key,
          }),
        ],
      ],
      [b, [alert('malware', { severity: 'low', key: '' })]],
      [notFlagged, [alert('malware')]],
      [noAlerts, undefined],
      [odd, [null, 'x', { type: 5 }, alert('deprecated')]],
      [ignoredOnly, [alert('gptSecurity', { action: 'ignore' })]],
      [
        peer1,
        [
          alert('cve', {
            severity: 'weird' as 'low',
            type: 'highCVE',
          }),
        ],
      ],
    ]),
    {
      flagged: [a, b, noAlerts, odd, ignoredOnly, peer1],
      warn: m => warnings.push(m),
    },
  )
  t.strictSame(
    packages(result).map(p => [p.name, p.severity, p.direct]),
    [
      ['b', 'critical', false],
      ['a', 'high', true],
      ['peer', 'high', false],
    ],
  )
  t.equal(result.total, 3)
  t.equal(result.directCount, 1)
  t.equal(result.indirectCount, 2)
  t.equal(result.scannedCount, 7)
  const pa = packages(result).find(p => p.name === 'a')!
  t.strictSame(
    pa.findings.map(f => [f.kind, f.severity]),
    [
      ['vulnerability', 'high'],
      ['vulnerability', 'low'],
      ['typosquat', 'low'],
    ],
    'same alert listed twice is one finding, most severe first',
  )
  t.equal(pa.path, 'my-project > a')
  t.equal(pa.pathCount, 1)
  const pp = packages(result).find(p => p.name === 'peer')!
  t.equal(pp.pathCount, 2, 'paths of every peer context')
  t.equal(pp.pathCountTruncated, false)
  t.strictSame(warnings, [
    'peer@1.0.0: unrecognized severity "weird" on a highCVE alert, using high',
  ])

  t.test(
    'an alert listed twice counts at its most severe',
    async t => {
      for (const order of [
        ['low', 'critical'],
        ['critical', 'low'],
      ] as const) {
        const result = await audit(
          graph,
          new Map<Node, unknown[]>([
            [
              b,
              order.map(severity =>
                alert('cve', { key: 'same', severity }),
              ),
            ],
          ]),
        )
        const pkg = onlyPackage(result)
        t.equal(pkg.severity, 'critical', order.join(' then '))
        t.equal(pkg.findings.length, 1)
      }
    },
  )

  t.test('workspace importers', async t => {
    const result = await audit(
      graph,
      new Map<Node, unknown[]>([[b, [alert('malware')]]]),
      { importers: [a] },
    )
    t.equal(
      onlyPackage(result).direct,
      true,
      'direct for the importer',
    )
  })

  t.test('no path', async t => {
    const graph = newGraph()
    const orphan = graph.addNode(
      joinDepIDTuple(['registry', '', 'orphan@1.0.0']),
      { name: 'orphan', version: '1.0.0' },
    )
    const result = await audit(
      graph,
      new Map<Node, unknown[]>([[orphan, [alert('malware')]]]),
    )
    const pkg = onlyPackage(result)
    t.equal(pkg.path, undefined)
    t.equal(pkg.pathCount, 0)
    t.notMatch(formatAuditSummary(result), /via/)
  })
})

t.test('aliases', async t => {
  const graph = newGraph()
  const lodash = place(
    graph,
    graph.mainImporter,
    'lodash',
    '4.17.4',
    {
      as: 'lodash-old',
      spec: 'npm:lodash@4.17.4',
    },
  )
  graph.addEdge(
    'prod',
    Spec.parse('lodash', '4.17.4', specOptions),
    graph.mainImporter,
    lodash,
  )
  const result = await audit(
    graph,
    new Map([[lodash, [alert('malware')]]]),
  )
  const pkg = onlyPackage(result)
  t.strictSame(pkg.aliases, ['lodash-old'])
  t.match(
    formatAuditSummary(result),
    /^critical {2}lodash@4\.17\.4 \(as lodash-old\)$/m,
  )
  t.strictSame(
    onlyPackage(
      await audit(graph, new Map([[lodash, [alert('malware')]]]), {
        subgraph: {
          within: new Set([lodash]),
          importers: new Set([graph.mainImporter]),
        },
      }),
    ).aliases,
    undefined,
    'only names inside the audited part of the graph',
  )
})

t.test('remediation', async t => {
  const fix = async (
    build: (graph: Graph) => { node: Node; alerts: PackageAlert[] },
    lookup: LookupScript = {},
  ) => {
    const graph = newGraph()
    const { node, alerts } = build(graph)
    return onlyPackage(
      await audit(graph, new Map([[node, alerts]]), { lookup }),
    ).remediation
  }
  // declared at the installed version, so `vlt update` alone cannot
  // fix it and the `fix:` line shows the version picked
  const direct = (
    alerts: PackageAlert[],
    version = '1.0.0',
    lookup: LookupScript = {},
  ) =>
    fix(
      graph => ({
        node: place(graph, graph.mainImporter, 'pkg', version, {
          spec: version,
        }),
        alerts,
      }),
      lookup,
    )

  t.strictSame(
    await direct([
      cve('CVE-2026-0001', {
        vulnerableVersionRange: '< 1.0.1',
        firstPatchedVersionIdentifier: '1.0.1',
      }),
      cve('CVE-2026-0002', {
        vulnerableVersionRange: '>= 1.0.0 < 1.2.0; >= 2.0.0 < 2.0.3',
        firstPatchedVersionIdentifier: '1.2.0',
      }),
      alert('gptSecurity'),
    ]),
    ['fix: vlt install pkg@^1.2.0'],
    'the highest patched version, once',
  )
  t.equal(
    await direct([
      cve('CVE-2026-0001', {
        vulnerableVersionRange: '< 1.0.1',
        firstPatchedVersionIdentifier: '1.0.1',
      }),
      cve('CVE-2026-0002', {
        vulnerableVersionRange: '< 1.2.0',
        firstPatchedVersionIdentifier: undefined,
      }),
    ]),
    undefined,
    'no fix when one vulnerability has no patched version',
  )
  t.strictSame(
    await direct([
      cve('CVE-2026-0001', {
        vulnerableVersionRange: '< 2.0.0-beta.1',
        firstPatchedVersionIdentifier: '2.0.0-beta.1',
      }),
    ]),
    ['fix (semver-major): vlt install pkg@^2.0.0'],
    'a release, never a prerelease',
  )
  t.strictSame(
    await direct([
      cve('CVE-2026-0001', {
        vulnerableVersionRange: '< 1.0.1',
        firstPatchedVersionIdentifier: '1.0.1',
      }),
      cve('CVE-2026-0002', {
        vulnerableVersionRange: '>= 1.0.0 < 1.5.0',
        firstPatchedVersionIdentifier: '1.0.1',
      }),
    ]),
    ['fix: vlt install pkg@^1.5.0'],
    'the lowest published version outside every advisory range',
  )
  t.strictSame(
    await direct(
      [
        cve('CVE-2026-0001', {
          vulnerableVersionRange: '< 1.0.1',
          firstPatchedVersionIdentifier: '1.0.1',
        }),
      ],
      '1.0.0',
      { fail: 'resolve' },
    ),
    ['fix: vlt install pkg@1.0.1'],
    'the version itself when what its range resolves to is unknown',
  )
  t.strictSame(
    await fix(graph => ({
      node: place(graph, graph.mainImporter, 'pkg', '1.0.0', {
        spec: '*',
      }),
      alerts: [cve('CVE-2026-0001')],
    })),
    ['fix (semver-major): vlt update pkg (installs 4.18.1)'],
    'an update past a major version is marked',
  )
  t.equal(
    await direct(
      [
        cve('CVE-2026-0001', {
          vulnerableVersionRange: '< 1.0.1',
          firstPatchedVersionIdentifier: '1.0.1',
        }),
      ],
      '1.0.0',
      { published: ['1.0.0', '2.0.0-beta.1'] },
    ),
    undefined,
    'no fix when no published release is outside the ranges',
  )
  for (const range of [
    'whatever',
    ' ; ',
    undefined,
    '< 1.0.1, junk',
  ]) {
    t.equal(
      await direct([
        cve('CVE-2026-0001', {
          vulnerableVersionRange: range,
          firstPatchedVersionIdentifier: '1.0.1',
        }),
      ]),
      undefined,
      `no fix when the range ${JSON.stringify(range)} cannot be read`,
    )
  }
  t.equal(
    await direct(
      [
        cve('CVE-2026-0001', {
          vulnerableVersionRange: '>= 5.0.0-alpha.1 < 5.0.0-beta.3',
          firstPatchedVersionIdentifier: '4.19.2',
        }),
      ],
      '5.0.0-beta.1',
    ),
    undefined,
    'no fix that is a downgrade',
  )
  t.equal(
    await direct([alert('malware'), cve('CVE-2026-0001')]),
    undefined,
    'no fix for malware',
  )
  t.equal(
    await direct([alert('didYouMean'), cve('CVE-2026-0001')]),
    undefined,
    'no fix for a typosquat',
  )
  t.equal(
    await direct([alert('gptSecurity')]),
    undefined,
    'no fix without a vulnerability',
  )
  t.equal(
    await direct([alert('cve', { props: undefined })]),
    undefined,
  )
  t.equal(
    await fix(graph => ({
      node: place(graph, graph.mainImporter, 'lodash', '4.17.15', {
        as: 'foo',
        spec: 'npm:lodash@^4.17.15',
      }),
      alerts: [
        cve('CVE-2026-0001', {
          vulnerableVersionRange: '< 4.17.21',
          firstPatchedVersionIdentifier: '4.17.21',
        }),
      ],
    })),
    undefined,
    'no fix for an aliased dependency',
  )
  t.equal(
    await fix(graph => ({
      node: place(graph, graph.mainImporter, 'Bad_Name', '1.0.0'),
      alerts: [cve('CVE-2026-0001')],
    })),
    undefined,
    'no command for an invalid package name',
  )

  t.equal(
    await fix(graph => {
      const catalog = { ...specOptions, catalog: { pkg: '^1.0.0' } }
      const node = graph.placePackage(
        graph.mainImporter,
        'prod',
        Spec.parse('pkg', 'catalog:', catalog),
        { name: 'pkg', version: '1.0.0' },
      )!
      return { node, alerts: [cve('CVE-2026-0001')] }
    }),
    undefined,
    'no command that would replace a catalog: spec',
  )
  for (const [spec, declared] of [
    [
      '^1.0.0',
      {
        devDependencies: { pkg: '^1.0.0' },
        peerDependencies: { pkg: '1' },
      },
    ],
    ['npm:pkg@^1.0.0', { dependencies: { pkg: 'npm:pkg@^1.0.0' } }],
  ] as const) {
    t.equal(
      await fix(graph => {
        graph.mainImporter.manifest = {
          ...graph.mainImporter.manifest,
          ...declared,
        }
        return {
          node: place(graph, graph.mainImporter, 'pkg', '1.0.0', {
            spec,
          }),
          alerts: [cve('CVE-2026-0001')],
        }
      }),
      undefined,
      `no command for ${JSON.stringify(declared)}`,
    )
  }

  t.test('the prefix a fix line saves', async t => {
    const withPrefix = async (savePrefix: string) => {
      const graph = newGraph()
      const node = place(graph, graph.mainImporter, 'pkg', '1.0.0', {
        spec: '1.0.0',
      })
      return onlyPackage(
        await audit(
          graph,
          new Map([[node, [cve('CVE-2026-0001')]]]),
          {
            savePrefix,
          },
        ),
      ).remediation
    }
    t.strictSame(await withPrefix('~'), [
      'fix: vlt install pkg@~1.0.1',
    ])
    t.strictSame(
      await withPrefix('>='),
      ['fix: vlt install "pkg@>=1.0.1"'],
      'quoted, or a shell reads a redirection',
    )
    t.strictSame(
      await withPrefix('$(touch x) '),
      ['fix: vlt install pkg@^1.0.1'],
      'only a range operator ends up in a command',
    )
  })

  t.equal(
    await fix(graph => {
      const node = place(graph, graph.mainImporter, 'pkg', '1.0.0')
      for (const edge of node.edgesIn) edge.spec.overridden = true
      return { node, alerts: [cve('CVE-2026-0001')] }
    }),
    undefined,
    'no remediation for a version a graph modifier chooses',
  )
  t.strictSame(
    await fix(graph => {
      graph.mainImporter.manifest = {
        ...graph.mainImporter.manifest,
        dependencies: { pkg: '' },
      }
      return {
        node: place(graph, graph.mainImporter, 'pkg', '1.0.0'),
        alerts: [cve('CVE-2026-0001')],
      }
    }),
    ['fix: vlt install pkg@^1.0.1'],
    'a "" declaration is any version to `vlt update`, not the range saved for it',
  )

  t.test('comma lists in advisory ranges', async t => {
    // every version the comma lists is affected, not only the last
    t.strictSame(
      await direct(
        [
          cve('CVE-2026-0001', {
            vulnerableVersionRange: '= 4.17.21, 4.17.22; < 4.17.21',
            firstPatchedVersionIdentifier: '4.17.21',
          }),
        ],
        '4.17.15',
      ),
      ['fix: vlt install pkg@^4.18.0'],
    )
  })

  t.test('the target is checked', async t => {
    const lodash = [
      cve('CVE-2026-0001', {
        vulnerableVersionRange: '>= 4.0.0 < 4.18.0',
        firstPatchedVersionIdentifier: '4.18.0',
      }),
    ]
    t.strictSame(
      await direct(lodash, '4.17.15', {
        deprecated: ['pkg@4.18.0'],
      }),
      ['fix: vlt install pkg@^4.18.1'],
      'never a deprecated version',
    )
    const asked: string[] = []
    t.strictSame(
      await fix(
        graph => ({
          node: place(graph, graph.mainImporter, 'pkg', '4.17.15', {
            spec: '4.17.15',
          }),
          alerts: lodash,
        }),
        {
          reports: {
            'pkg@4.18.0': [
              cve('CVE-2026-0002', {
                vulnerableVersionRange: '>= 4.17.23 < 4.18.1',
                firstPatchedVersionIdentifier: '4.18.1',
              }),
            ],
          },
        },
      ),
      ['fix: vlt install pkg@^4.18.1'],
      'past a target with vulnerabilities of its own',
    )
    const lookupAsked = async (lookup: LookupScript) => {
      asked.length = 0
      const graph = newGraph()
      const node = place(graph, graph.mainImporter, 'pkg', '4.17.15')
      const result = await audit(graph, new Map([[node, lodash]]), {
        lookup,
      })
      const f = await findFixTargets({
        importers: graph.importers,
        nodes: graph.nodes.values(),
        flagged: new Set([baseDepID(node.id)]),
        archive: {
          has: () => true,
          get: () =>
            ({ alerts: lodash }) as unknown as PackageReportData,
        },
        lookup: scriptedLookup(lookup, asked),
      })
      return { remediation: onlyPackage(result).remediation, f }
    }
    const vulnerable = {
      'pkg@4.18.0': [
        cve('CVE-2026-0002', {
          vulnerableVersionRange: '= 4.18.0',
          firstPatchedVersionIdentifier: '4.18.1',
        }),
      ],
      'pkg@4.18.1': [
        cve('CVE-2026-0002', {
          vulnerableVersionRange: '= 4.18.1',
          firstPatchedVersionIdentifier: '4.18.2',
        }),
      ],
      'pkg@4.18.2': [
        cve('CVE-2026-0002', {
          vulnerableVersionRange: '= 4.18.2',
          firstPatchedVersionIdentifier: '4.18.3',
        }),
      ],
    }
    const { f } = await lookupAsked({
      published: ['4.18.0', '4.18.1', '4.18.2', '4.18.3'],
      reports: vulnerable,
    })
    t.equal(f.size, 0, `gives up after ${maxFixRounds} candidates`)
    t.strictSame(asked, ['pkg@4.18.0', 'pkg@4.18.1', 'pkg@4.18.2'])
    for (const [reason, lookup] of [
      ['malware', { reports: { 'pkg@4.18.0': [alert('malware')] } }],
      [
        'a possible vulnerability',
        { reports: { 'pkg@4.18.0': [alert('gptSecurity')] } },
      ],
      ['no security data', { reports: { 'pkg@4.18.0': undefined } }],
      [
        'a vulnerability without a fix',
        {
          reports: {
            'pkg@4.18.0': [
              cve('CVE-2026-0004', {
                firstPatchedVersionIdentifier: undefined,
              }),
            ],
          },
        },
      ],
      ['a failed version lookup', { fail: 'versions' }],
      ['a failed feed lookup', { fail: 'reports' }],
      ['nothing published above', { published: ['4.17.15'] }],
    ] as [string, LookupScript][]) {
      t.equal(
        (await lookupAsked(lookup)).remediation,
        undefined,
        `no fix when the target has ${reason}`,
      )
    }
  })

  t.test('major versions are marked', async t => {
    t.strictSame(
      await direct(
        [
          cve('CVE-2021-44906', {
            vulnerableVersionRange: '< 0.2.4; >= 1.0.0 < 1.2.6',
            firstPatchedVersionIdentifier: '0.2.4',
          }),
        ],
        '0.0.8',
      ),
      ['fix (semver-major): vlt install pkg@^0.2.4'],
    )
  })

  t.test('workspaces', async t => {
    const withWorkspaces = (
      paths: string[],
      {
        root = false,
        spec = '1.0.0',
      }: { root?: boolean; spec?: string } = {},
    ) =>
      fix(graph => {
        const alerts = [cve('CVE-2026-0001')]
        let node: Node | undefined
        const importers = paths.map(path => {
          const ws = graph.addNode(
            joinDepIDTuple(['workspace', path]),
            { name: path, version: '1.0.0' },
          )
          ws.setImporterLocation(`./${path}`)
          graph.importers.add(ws)
          return ws
        })
        if (root) importers.unshift(graph.mainImporter)
        for (const importer of importers) {
          if (node) {
            graph.addEdge(
              'prod',
              Spec.parse('pkg', spec, specOptions),
              importer,
              node,
            )
          } else {
            node = place(graph, importer, 'pkg', '1.0.0', { spec })
          }
        }
        return { node: node!, alerts }
      })
    t.strictSame(await withWorkspaces(['packages/b']), [
      'fix: vlt install -w packages/b pkg@^1.0.1',
    ])
    t.strictSame(
      await withWorkspaces(['packages/c', 'packages/b']),
      [
        'fix: vlt install -w packages/b pkg@^1.0.1',
        'fix: vlt install -w packages/c pkg@^1.0.1',
      ],
      'one command per workspace',
    )
    t.strictSame(
      await withWorkspaces(['packages/b'], { root: true }),
      [
        'fix: vlt install pkg@^1.0.1',
        'fix: vlt install -w packages/b pkg@^1.0.1',
      ],
      'the project root first',
    )
    t.equal(await withWorkspaces(['packages/b c']), undefined)
    t.strictSame(
      await withWorkspaces(['packages/c', 'packages/b'], {
        root: true,
        spec: '^1.0.0',
      }),
      ['fix: vlt update pkg (installs 1.5.0)'],
      'ranges that allow a checked version need one update',
    )
  })

  t.test('direct, and held by other dependents', async t => {
    const held = (range: string, lookup: LookupScript = {}) =>
      fix(graph => {
        const node = place(
          graph,
          graph.mainImporter,
          'pkg',
          '1.0.0',
          {
            spec: '1.0.0',
          },
        )
        const parent = place(
          graph,
          graph.mainImporter,
          'parent',
          '1.0.0',
        )
        graph.addEdge(
          'prod',
          Spec.parse('pkg', range, specOptions),
          parent,
          node,
        )
        return { node, alerts: [cve('CVE-2026-0001')] }
      }, lookup)
    t.strictSame(await held('1.0.0'), [
      'fix: vlt install pkg@^1.0.1',
      'blocked: 1.0.1 is not allowed by parent (1.0.0)',
    ])
    t.strictSame(await held('^1.0.0'), [
      'fix: vlt install pkg@^1.0.1',
      'reachable: 1.0.1 is allowed by every other dependent, `vlt update pkg` installs 1.5.0',
    ])
    // `^1.0.1` reaches a flagged release: the fix saves the version
    // itself, and what the other dependents get is still checked
    const flagged15 = {
      reports: {
        'pkg@1.5.0': [
          cve('CVE-2026-0009', {
            vulnerableVersionRange: '= 1.5.0',
            firstPatchedVersionIdentifier: '2.0.0',
          }),
        ],
      },
    }
    t.strictSame(await held('~1.0.0', flagged15), [
      'fix: vlt install pkg@1.0.1',
      'reachable: 1.0.1 is allowed by every other dependent, `vlt update pkg` installs 1.0.1 and 1.0.2',
    ])
    t.equal(
      await held('^1.0.0', flagged15),
      undefined,
      'nothing when `vlt update` would install a flagged release',
    )
    t.equal(
      await held('latest'),
      undefined,
      'nothing when a dependent declares no range',
    )
    t.equal(
      await fix(graph => {
        const node = place(graph, graph.mainImporter, 'pkg', '1.0.0')
        const git = placeOther(graph, 'gitdep', { git: true })
        graph.addEdge(
          'prod',
          Spec.parse('pkg', 'github:a/pkg', specOptions),
          git,
          node,
        )
        return { node, alerts: [cve('CVE-2026-0001')] }
      }),
      undefined,
      'no `vlt update` alone past a dependent with no range',
    )
    t.strictSame(
      await held('~1.0.0'),
      [
        'fix: vlt install pkg@^1.0.1',
        'reachable: 1.0.1 is allowed by every other dependent, `vlt update pkg` installs 1.0.2 and 1.5.0',
      ],
      'and the range the fix saves, updated alike',
    )
    const exact = newGraph()
    const node = place(exact, exact.mainImporter, 'pkg', '1.0.0', {
      spec: '1.0.0',
    })
    const parent = place(exact, exact.mainImporter, 'parent', '1.0.0')
    exact.addEdge(
      'prod',
      Spec.parse('pkg', '~1.0.0', specOptions),
      parent,
      node,
    )
    t.strictSame(
      onlyPackage(
        await audit(
          exact,
          new Map([[node, [cve('CVE-2026-0001')]]]),
          {
            savePrefix: '',
          },
        ),
      ).remediation,
      [
        'fix: vlt install pkg@1.0.1',
        'reachable: 1.0.1 is allowed by every other dependent, `vlt update pkg` installs 1.0.1 and 1.0.2',
      ],
      'save-exact',
    )
  })

  t.test('transitive', async t => {
    const transitive = (
      ranges: string[],
      name = 'dep',
      lookup: LookupScript = {},
    ) =>
      fix(graph => {
        let node: Node | undefined
        ranges.forEach((range, i) => {
          const parent = place(
            graph,
            graph.mainImporter,
            `parent${i}`,
            '1.0.0',
          )
          if (node) {
            graph.addEdge(
              'prod',
              Spec.parse(`${name}${i}`, range, specOptions),
              parent,
              node,
            )
          } else {
            node = place(graph, parent, name, '1.0.0', {
              spec: range,
            })
          }
        })
        return { node: node!, alerts: [cve('CVE-2026-0001')] }
      }, lookup)
    t.strictSame(await transitive(['^1.0.0', '1.x']), [
      'reachable: 1.0.1 is allowed by every dependent, `vlt update dep` installs 1.5.0',
    ])
    t.strictSame(await transitive(['^1.0.0'], 'Bad_Name'), [
      'reachable: 1.0.1 is allowed by every dependent',
    ])
    t.strictSame(await transitive(['^1.0.0', '1.0.0', '~1.0.0']), [
      'blocked: 1.0.1 is not allowed by parent1 (1.0.0)',
    ])
    t.strictSame(
      await transitive(['^1.0.0', 'npm:dep@1.0.0']),
      ['blocked: 1.0.1 is not allowed by parent1 (1.0.0)'],
      'an alias declares the range of the spec it stands for',
    )
    t.strictSame(
      await transitive([
        '1.0.0',
        '1.0.0',
        '1.0.0',
        '1.0.0',
        '1.0.0',
        '1.0.0',
        '1.0.0',
      ]),
      [
        'blocked: 1.0.1 is not allowed by parent0 (1.0.0), parent1 (1.0.0), parent2 (1.0.0), parent3 (1.0.0), parent4 (1.0.0), and 2 more',
      ],
    )
    t.equal(
      await transitive(['latest']),
      undefined,
      'no line when no dependent declares a range',
    )
    t.equal(
      await transitive(['^1.0.0', 'npm:dep@latest']),
      undefined,
      'no line when one dependent declares no range',
    )
    t.strictSame(
      await transitive(['^1.0.0', 'npm:dep@latest', '1.0.0']),
      ['blocked: 1.0.1 is not allowed by parent2 (1.0.0)'],
      'a dependent with no range does not hide one that blocks',
    )

    // two dependents of one name, whose ranges print alike once cut
    // to length: the one that blocks still counts
    const prefix = '>=0.0.0 <0.0.1 || '.repeat(4)
    t.strictSame(
      await fix(graph => {
        const one = place(
          graph,
          graph.mainImporter,
          'parent',
          '1.0.0',
        )
        const two = place(
          graph,
          graph.mainImporter,
          'parent',
          '2.0.0',
          {
            as: 'parent-two',
            spec: 'npm:parent@2.0.0',
          },
        )
        const node = place(graph, one, 'dep', '1.0.0', {
          spec: `${prefix}^1.0.0`,
        })
        graph.addEdge(
          'prod',
          Spec.parse('dep', `${prefix}1.0.0`, specOptions),
          two,
          node,
        )
        return { node, alerts: [cve('CVE-2026-0001')] }
      }),
      [
        `blocked: 1.0.1 is not allowed by parent (${prefix.slice(0, 64)}…)`,
      ],
    )

    t.strictSame(
      await fix(graph => {
        const parent = place(
          graph,
          graph.mainImporter,
          'parent',
          '1.0.0',
        )
        const node = place(graph, parent, 'dep', '1.0.0', {
          as: 'old-dep',
          spec: 'npm:dep@^1.0.0',
        })
        return { node, alerts: [cve('CVE-2026-0001')] }
      }),
      ['reachable: 1.0.1 is allowed by every dependent'],
      'no `vlt update dep` for a copy that only an alias leads to',
    )
  })

  t.test('a long name is kept whole', async t => {
    // the longest the npm registry accepts
    const name = `a${'-'.repeat(212)}z`
    const alias = `b${'-'.repeat(212)}z`
    const graph = newGraph()
    const node = place(graph, graph.mainImporter, name, '1.0.0')
    place(graph, graph.mainImporter, name, '1.0.0', {
      as: alias,
      spec: `npm:${name}@^1.0.0`,
    })
    // two more that only differ at their last character, with no
    // security data
    const missing = [`c${'-'.repeat(212)}x`, `c${'-'.repeat(212)}y`]
    for (const other of missing) {
      place(graph, graph.mainImporter, other, '1.0.0')
    }
    const result = await audit(
      graph,
      new Map([[node, [cve('CVE-2026-0001')]]]),
    )
    const pkg = onlyPackage(result)
    t.equal(pkg.name, name)
    t.strictSame(pkg.aliases, [alias])
    t.strictSame(
      result.noData,
      missing.map(other => `${other}@1.0.0`),
    )
  })

  t.test('no dependent at all', async t => {
    const graph = newGraph()
    const orphan = graph.addNode(
      joinDepIDTuple(['registry', '', 'orphan@1.0.0']),
      { name: 'orphan', version: '1.0.0' },
    )
    const result = await audit(
      graph,
      new Map([[orphan, [cve('CVE-2026-0001')]]]),
    )
    t.equal(onlyPackage(result).remediation, undefined)
  })

  t.test('what vlt update installs is checked', async t => {
    const update = (
      lookup: LookupScript,
      ranges = ['^1.0.0'],
      alerts = [cve('CVE-2026-0001')],
    ) =>
      fix(graph => {
        let node: Node | undefined
        ranges.forEach((range, i) => {
          const parent = place(
            graph,
            graph.mainImporter,
            `parent${i}`,
            '1.0.0',
          )
          if (node) {
            graph.addEdge(
              'prod',
              Spec.parse('dep', range, specOptions),
              parent,
              node,
            )
          } else {
            node = place(graph, parent, 'dep', '1.0.0', {
              spec: range,
            })
          }
        })
        return { node: node!, alerts }
      }, lookup)
    t.strictSame(
      await update({}, ['^1.0.0', '~1.0.0']),
      [
        'reachable: 1.0.1 is allowed by every dependent, `vlt update dep` installs 1.0.2 and 1.5.0',
      ],
      'every version it installs',
    )
    for (const [reason, lookup] of [
      [
        'has findings',
        { reports: { 'dep@1.5.0': [alert('malware')] } },
      ],
      [
        'has no security data',
        { reports: { 'dep@1.5.0': undefined } },
      ],
      [
        'is deprecated',
        {
          resolved: { '^1.0.0': '1.2.0' },
          deprecated: ['dep@1.2.0'],
        },
      ],
      ['is older than the fix', { resolved: { '^1.0.0': '1.0.0' } }],
      ['is not published', { resolved: { '^1.0.0': '1.9.9' } }],
      ['is not a version', { resolved: { '^1.0.0': 'nope' } }],
      ['cannot be resolved', { fail: 'resolve' }],
    ] as [string, LookupScript][]) {
      t.equal(
        await update(lookup),
        undefined,
        `no line when what it installs ${reason}`,
      )
    }
    t.equal(
      await update(
        { resolved: { '^1.0.0': '1.0.2' } },
        ['^1.0.0'],
        [
          cve('CVE-2026-0001', {
            vulnerableVersionRange: '< 1.0.1; = 1.0.2',
            firstPatchedVersionIdentifier: '1.0.1',
          }),
        ],
      ),
      undefined,
      'no line when what it installs is in an advisory range',
    )
  })

  t.test('dependents outside the audited subgraph', async t => {
    const graph = newGraph()
    const inside = place(graph, graph.mainImporter, 'inside', '1.0.0')
    const outside = place(
      graph,
      graph.mainImporter,
      'outside',
      '1.0.0',
    )
    const dep = place(graph, inside, 'dep', '1.0.0')
    graph.addEdge(
      'prod',
      Spec.parse('dep', '1.0.0', specOptions),
      outside,
      dep,
    )
    const result = await audit(
      graph,
      new Map([[dep, [cve('CVE-2026-0001')]]]),
      {
        subgraph: {
          within: new Set([graph.mainImporter, inside, dep]),
          importers: new Set([graph.mainImporter]),
        },
      },
    )
    t.strictSame(onlyPackage(result).remediation, [
      'reachable: 1.0.1 is allowed by every dependent in the audited selection',
    ])
    t.equal(onlyPackage(result).path, 'my-project > inside > dep')
  })
})

t.test('auditFails', async t => {
  const graph = newGraph()
  const pkg = place(graph, graph.mainImporter, 'pkg', '1.0.0')
  const at = async (severity: string, auditLevel: AuditLevel) =>
    auditFails(
      await audit(
        graph,
        new Map([
          [pkg, [alert('cve', { severity: severity as 'low' })]],
        ]),
        { auditLevel },
      ),
    )
  t.strictSame(
    await Promise.all(
      ['low', 'medium', 'high', 'critical', 'none'].map(level =>
        at('high', level as AuditLevel),
      ),
    ),
    [true, true, true, false, false],
  )
  t.strictSame(
    await Promise.all(
      ['low', 'medium', 'high', 'critical'].map(level =>
        at('low', level as AuditLevel),
      ),
    ),
    [true, false, false, false],
  )
  t.equal(auditFails(await audit(graph, new Map([[pkg, []]]))), false)
})

t.test('auditJSON', async t => {
  const graph = newGraph()
  const pkg = place(graph, graph.mainImporter, 'pkg', '1.0.0')
  const result = await audit(
    graph,
    new Map([
      [
        pkg,
        [
          cve('CVE-2026-0001'),
          alert('gptSecurity', { severity: 'low' }),
        ],
      ],
    ]),
  )
  result.bundled.push('pkg@1.0.0')
  t.strictSame(onlyPackage(result).remediation, [
    'fix: vlt update pkg (installs 1.5.0)',
  ])
  t.equal(onlyPackage(result).findings[1]?.aiFlagged, true)
  const json = JSON.parse(
    JSON.stringify(auditJSON(result)),
  ) as Record<string, unknown>
  t.strictSame(json, {
    auditLevel: 'low',
    incomplete: false,
    summary: {
      critical: [],
      high: [
        {
          name: 'pkg',
          version: '1.0.0',
          severity: 'high',
          direct: true,
          path: 'my-project > pkg',
          pathCount: 1,
          pathCountTruncated: false,
          findings: [
            {
              kind: 'vulnerability',
              severity: 'high',
              cve: 'CVE-2026-0001',
              affects: '< 1.0.1',
              patched: '1.0.1',
            },
            { kind: 'possible-vulnerability', severity: 'low' },
          ],
        },
      ],
      medium: [],
      low: [],
    },
    total: 1,
    directCount: 1,
    indirectCount: 0,
    scannedCount: 1,
    noData: [],
    notAudited: [],
    bundled: ['pkg@1.0.0'],
  })
  t.equal(
    auditJSON({ ...result, noData: ['x@1.0.0'] }).incomplete,
    true,
  )
  t.equal(
    auditJSON({
      ...result,
      notAudited: ['x@1.0.0'],
      notAuditedRegistry: 'https://mirror.example/',
    }).incomplete,
    true,
    'a mirror that is not audited',
  )
})

t.test('packages from an unaudited default registry', async t => {
  // a mirror set as `registry` when they were installed: bare names
  // resolved through it
  const mirror = (options: Record<string, unknown>) => {
    const opts = { registries: specOptions.registries, ...options }
    const graph = new Graph({
      projectRoot: t.testdirName,
      ...opts,
      mainManifest: { name: 'my-project', version: '1.0.0' },
    })
    const add = (name: string, spec = '^1.0.0', as = name) =>
      graph.placePackage(
        graph.mainImporter,
        'prod',
        Spec.parse(as, spec, opts),
        { name, version: '1.0.0' },
      )!
    return { graph, add }
  }
  const { graph, add } = mirror({
    registry: 'https://user:secret@mirror.example/npm?x=1',
  })
  add('lodash')
  // an alias resolves through registries.npm and is audited
  const aliased = add('string-width', 'npm:string-width@^1.0.0', 'sw')
  placeOther(graph, 'local', { version: '1.0.0' })
  const result = await audit(graph, new Map([[aliased, []]]))
  t.equal(result.scannedCount, 1)
  t.equal(result.notAuditedRegistry, 'https://mirror.example/npm')
  t.equal(
    formatAuditSummary(result),
    [
      'audit incomplete: packages from https://mirror.example/npm are not audited; set `registries.npm` to it and run `vlt install` if it only mirrors the public npm registry, or run `vlt update` to install them again from the registry configured now',
      '1 package audited',
      '2 packages not audited (not from the npm registry or `registries.npm`):',
      '  local@1.0.0',
      '  lodash@1.0.0',
    ].join('\n'),
    'never the clean headline, and no credentials',
  )
  t.equal(auditFails(result), true)
  t.equal(auditFails({ ...result, auditLevel: 'none' }), false)
  const slashed = mirror({ registry: 'https://mirror.example/' })
  slashed.add('lodash')
  t.equal(
    (await audit(slashed.graph, new Map())).notAuditedRegistry,
    'https://mirror.example/',
  )
  t.equal(
    incompleteReason({ ...result, noData: ['x@1.0.0'] }),
    'no security data for 1 package; packages from https://mirror.example/npm are not audited',
  )

  // the default alias pointing at a mirror
  const alias = mirror({
    'default-registry-alias': 'mirror',
    registries: {
      ...specOptions.registries,
      mirror: 'mirror.invalid',
    },
  })
  alias.add('lodash')
  t.equal(
    (await audit(alias.graph, new Map())).notAuditedRegistry,
    'a registry with an invalid URL',
    'a registry url that does not parse is not printed',
  )
  // an alias the options no longer know is named as it is
  const ghost = newGraph()
  const node = ghost.addNode(
    joinDepIDTuple(['registry', 'ghost\u001b[2J', 'x@1.0.0']),
    { name: 'x', version: '1.0.0' },
  )
  ghost.addEdge(
    'prod',
    Spec.parse('x', '^1.0.0', specOptions),
    ghost.mainImporter,
    node,
  )
  t.equal(
    (await audit(ghost, new Map())).notAuditedRegistry,
    'the ghost[2J registry',
  )

  // a registry the dependency names, or its scope's registry, is
  // not where bare names resolve
  const named = mirror({
    registries: {
      ...specOptions.registries,
      mirror: 'https://mirror.example/',
    },
    'scoped-registries': { '@corp': 'https://corp.example/' },
  })
  named.add('a', 'registry:https://mirror.example/#a@^1.0.0')
  named.add('b', 'mirror:b@^1.0.0')
  named.add('@corp/c')
  const intended = await audit(named.graph, new Map())
  t.strictSame(intended.notAudited, [
    '@corp/c@1.0.0',
    'a@1.0.0',
    'b@1.0.0',
  ])
  t.equal(intended.notAuditedRegistry, undefined)
  t.equal(auditFails(intended), false)

  // other origins are listed and do not make the audit incomplete
  const other = newGraph()
  placeOther(other, 'local', { version: '1.0.0' })
  place(other, other.mainImporter, 'corp', '1.0.0', {
    spec: 'custom:corp@^1.0.0',
  })
  const listed = await audit(other, new Map())
  t.strictSame(listed.notAudited, ['corp@1.0.0', 'local@1.0.0'])
  t.equal(listed.notAuditedRegistry, undefined)
  t.equal(auditFails(listed), false)
  t.equal(incompleteReason(listed), undefined)
})

t.test('hostile feed text never reaches the terminal', async t => {
  const rlo = String.fromCodePoint(0x202e)
  const graph = newGraph()
  const pkg = place(graph, graph.mainImporter, 'pkg', '1.0.0')
  const nasty = '\x1b]52;c;ZXZpbA==\x07\x1b[2K\r\n0 packages' + rlo
  const result = await audit(
    graph,
    new Map([
      [
        pkg,
        [
          alert(`malware${nasty}`),
          alert('cve', {
            severity: nasty as 'low',
            props: {
              lastPublish: '',
              cveId: `CVE-2026-0001${nasty}` as `CVE-${string}`,
              ghsaId: nasty,
              url: `https://x.example/${nasty}`,
              title: nasty,
              vulnerableVersionRange: nasty,
              firstPatchedVersionIdentifier: `\n\n1.0.1`,
              cwes: [{ id: `CWE-1${nasty}` as `CWE-${string}` }],
            },
          }),
        ],
      ],
    ]),
  )
  for (const colors of [false, true]) {
    const out = formatAuditSummary(result, { colors })
    const allowed = colors ? [0x1b] : []
    t.strictSame(
      controlBytes(out).filter(c => !allowed.includes(c)),
      [],
    )
    t.notMatch(out, '\x07')
    t.notMatch(out, '\x1b]52')
    t.notMatch(out, rlo)
    t.notMatch(out, /^0 packages/m)
  }
})
