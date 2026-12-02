import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { Graph, LockfileData, Node } from '@vltpkg/graph'
import { Query } from '@vltpkg/query'
import type {
  PackageAlert,
  PackageReportData,
} from '@vltpkg/security-archive'
import type { NodeLike } from '@vltpkg/types'
import { XDG } from '@vltpkg/xdg'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import { AUDIT_SELECTOR } from '../../../src/commands/diff/advisories.ts'

const fixtures = resolve(
  import.meta.dirname,
  '../../../../graph/test/fixtures/lockfile-diff',
)
const read = (path: string) =>
  JSON.parse(
    readFileSync(resolve(fixtures, path), 'utf8'),
  ) as LockfileData
const graph = (data: LockfileData) =>
  lockfile.loadStandalone(data, { projectRoot: fixtures })
const side = {
  kind: 'file',
  arg: 'a',
  path: 'a',
  absent: false,
} as const
const sides = (base: string, head: string) => {
  const b = { data: read(base), graph: graph(read(base)) }
  const h = { data: read(head), graph: graph(read(head)) }
  return {
    diff: lockfileDiff(b, h, { base: side, head: side }),
    graphs: { base: b.graph, head: h.graph },
  }
}
const npm = (spec: string, alias = 'npm') =>
  joinDepIDTuple(['registry', alias, spec])
const packages = (g: Graph) =>
  [...g.nodes.values()].filter(n => !n.importer)
const purl = (n: Node) => `pkg:npm/${n.name}@${n.version}`

const mirror = 'https://registry.vlt.io/upstream/npm/'
// the commit the lockfile locks `github:npm/abbrev-js#v4.0.0` to
const abbrev = '1f9876814876b6a2b24d72639bd55a2c9ff2763d'
// whoever runs the command: the built-in registries
const registries = { npm: mirror, gh: 'https://npm.pkg.github.com' }

/** the module, with the archive's database in a test dir */
const load = async (t: Test) => {
  const dir = t.testdir()
  const mod = await t.mockImport<
    typeof import('../../../src/commands/diff/advisories.ts')
  >('../../../src/commands/diff/advisories.ts', {
    '@vltpkg/xdg': {
      XDG: class extends XDG {
        override cache(path = '') {
          return join(dir, path)
        }
      },
    },
  })
  return { ...mod, db: join(dir, 'security-archive.db') }
}

const score = {
  overall: 1,
  license: 1,
  maintenance: 1,
  quality: 1,
  supplyChain: 1,
  vulnerability: 1,
}
const alert = (
  type: string,
  severity: PackageAlert['severity'],
  props?: Record<string, string>,
) => ({
  key: `${type} ${JSON.stringify(props)}`,
  type,
  severity,
  // as the feed files them: `:severity()` grades the vulnerabilities
  category:
    /cve|vulnerability/i.test(type) ? 'vulnerability' : (
      'supplyChainRisk'
    ),
  ...(props && { props }),
})

/**
 * The service: a report for each package asked about, with its
 * `alerts`, but for the `missing` ones. Returns what each request
 * asked about.
 */
const service = (
  t: Test,
  alerts: Record<string, object[]> = {},
  missing: string[] = [],
) => {
  const requests: string[][] = []
  t.intercept(global, 'fetch', {
    value: async (_url: unknown, init?: RequestInit) => {
      const { components } = JSON.parse(init?.body as string) as {
        components: { purl: string }[]
      }
      const purls = components.map(c => c.purl).sort()
      requests.push(purls)
      const lines = purls.flatMap(purl => {
        const spec = purl.slice('pkg:npm/'.length)
        if (missing.includes(spec)) return []
        const at = spec.lastIndexOf('@')
        const name = spec.slice(0, at)
        const slash = name.indexOf('/')
        return [
          JSON.stringify({
            id: spec,
            type: 'npm',
            ...(slash > 0 ?
              {
                namespace: name.slice(0, slash),
                name: name.slice(slash + 1),
              }
            : { name }),
            version: spec.slice(at + 1),
            alerts: alerts[spec] ?? [],
            score,
          }),
        ]
      })
      return new Response(lines.join('\n') + '\n')
    },
  })
  return requests
}

t.test(
  'compares what a diff brings in with what it replaces',
  async t => {
    const { auditLockfileDiff } = await load(t)
    const requests = service(t, {
      'glob@7.2.3': [
        alert('cve', 'high', { cveId: 'CVE-1' }),
        alert('cve', 'high', { ghsaId: 'GHSA-b' }),
        alert('envVars', 'low'),
      ],
      'glob@10.4.5': [
        alert('cve', 'high', { cveId: 'CVE-1' }),
        // two CVEs of one type stay two
        alert('cve', 'high', { cveId: 'CVE-4' }),
        alert('criticalCVE', 'critical', { cveId: 'CVE-2' }),
        alert('potentialVulnerability', 'medium', {
          cveId: '',
          ghsaId: 'GHSA-x',
        }),
        alert('didYouMean', 'critical'),
        alert('deprecated', 'low'),
      ],
      'minimatch@3.1.5': [
        alert('mildCVE', 'low', { cveId: 'CVE-3', lastPublish: '1' }),
      ],
      'minimatch@9.0.9': [
        alert('unmaintained', 'low', { lastPublish: '1' }),
      ],
      // added: nothing it replaces
      '@isaacs/cliui@8.0.2': [
        alert('malware', 'critical'),
        alert('gptMalware', 'high'),
      ],
      'ansi-regex@5.0.1': [
        alert('obfuscatedFile', 'high', { lastPublish: '1' }),
      ],
      'ansi-regex@6.6.0': [alert('obfuscatedFile', 'high')],
    })
    const { diff, graphs } = sides(
      'upgrade-major/before.json',
      'upgrade-major/after.json',
    )

    const res = await auditLockfileDiff(diff, graphs, { registries })

    // every added or replacing version, and the versions they replace
    const asked = [
      ...packages(graphs.head).filter(
        n => n.id !== npm('balanced-match@1.0.2'),
      ),
      ...[
        'brace-expansion@1.1.22',
        'glob@7.2.3',
        'minimatch@3.1.5',
      ].flatMap(s => graphs.base.nodes.get(npm(s)) ?? []),
    ]
    t.equal(asked.length, 37)
    t.strictSame(requests, [asked.map(purl).sort()], 'one request')
    t.strictSame(res, {
      status: 'complete',
      checked: 37,
      unchecked: [],
      introduced: [
        {
          name: '@isaacs/cliui',
          version: '8.0.2',
          type: 'gptMalware',
          severity: 'high',
        },
        {
          name: '@isaacs/cliui',
          version: '8.0.2',
          type: 'malware',
          severity: 'critical',
        },
        {
          name: 'ansi-regex',
          version: '5.0.1',
          type: 'obfuscatedFile',
          severity: 'high',
        },
        {
          name: 'ansi-regex',
          version: '6.6.0',
          type: 'obfuscatedFile',
          severity: 'high',
        },
        {
          name: 'glob',
          version: '10.4.5',
          type: 'didYouMean',
          severity: 'critical',
        },
        {
          name: 'glob',
          version: '10.4.5',
          id: 'CVE-2',
          type: 'criticalCVE',
          severity: 'critical',
        },
        {
          name: 'glob',
          version: '10.4.5',
          id: 'CVE-4',
          type: 'cve',
          severity: 'high',
        },
        {
          name: 'glob',
          version: '10.4.5',
          id: 'GHSA-x',
          type: 'potentialVulnerability',
          severity: 'medium',
        },
      ],
      fixed: [
        {
          name: 'glob',
          version: '7.2.3',
          id: 'GHSA-b',
          type: 'cve',
          severity: 'high',
        },
        {
          name: 'minimatch',
          version: '3.1.5',
          id: 'CVE-3',
          type: 'mildCVE',
          severity: 'low',
        },
      ],
      carried: 1,
    })
    t.strictSame(
      [...graphs.base.nodes.values(), ...graphs.head.nodes.values()]
        .filter(n => 'insights' in n)
        .map(n => n.id),
      [],
      'the search runs on stand-ins',
    )
  },
)

t.test('eligibility', async t => {
  const { lookupAdvisories, db } = await load(t)
  const requests = service(t)
  const lock = (
    nodes: Record<string, [number, string, null, string?]>,
    options: LockfileData['options'] = {},
  ) =>
    packages(
      graph({
        lockfileVersion: 1,
        options,
        nodes: nodes as LockfileData['nodes'],
        edges: {},
      }),
    )
  const head = [
    ...lock({
      [npm('ok@1.0.0')]: [0, 'ok', null],
      // an alias that is a url
      [npm('u@1.0.0', 'https://registry.npmjs.org/')]: [0, 'u', null],
      [npm('@o/g@1.0.0', 'gh')]: [0, '@o/g', null],
      [npm('evil@1.0.0')]: [
        0,
        'evil',
        null,
        'https://evil.example/evil-1.0.0.tgz',
      ],
      [npm('a%b@1.0.0')]: [0, 'a%b', null],
      [npm("a'b@1.0.0")]: [0, "a'b", null],
      [npm('x@latest')]: [0, 'x', null],
      [npm('x@next')]: [0, 'x', null],
      [npm('nover')]: [0, 'nover', null],
      [npm('named@1.0.0')]: [0, 'other', null],
    }),
    // what a lockfile says a registry is does not make it one
    ...lock(
      { [npm('priv@1.0.0', 'custom')]: [0, 'priv', null] },
      { registries: { custom: mirror } },
    ),
    // nor does it take a registry the user has for npm
    ...lock(
      {
        [npm('m@1.0.0', 'mine')]: [
          0,
          'm',
          null,
          `${mirror}m/-/m-1.0.0.tgz`,
        ],
      },
      { registries: { mine: 'https://other.example/' } },
    ),
    // resolved from the public npm registry, not the npm mirror
    ...packages(graph(read('registry-moved/after-relock.json'))),
    ...packages(graph(read('gitdep/gitdep-added.json'))),
    ...packages(graph(read('file-link-remote/remote-added.json'))),
  ]

  const { advisories } = await lookupAdvisories(
    { base: [], head },
    { registries: { ...registries, mine: mirror } },
  )

  t.strictSame(requests, [
    [
      'pkg:npm/ansi-styles@4.3.0',
      'pkg:npm/chalk@4.1.2',
      'pkg:npm/minimist@1.2.8',
      'pkg:npm/ms@2.1.3',
      'pkg:npm/ok@1.0.0',
      'pkg:npm/u@1.0.0',
    ],
  ])
  t.ok(existsSync(db))
  const reason = (r: string) => ({ side: 'head', reason: r })
  t.strictSame(advisories, {
    status: 'complete',
    checked: 6,
    unchecked: [
      { name: 'a%b', version: '1.0.0', ...reason('malformed') },
      { name: "a'b", version: '1.0.0', ...reason('malformed') },
      { name: 'named', version: '1.0.0', ...reason('malformed') },
      { name: 'nover', version: '', ...reason('malformed') },
      { name: 'x', version: 'latest', ...reason('malformed') },
      { name: 'x', version: 'next', ...reason('malformed') },
      {
        kind: 'file',
        name: 'local-a',
        version: '',
        ...reason('not-registry'),
      },
      {
        kind: 'file',
        name: 'local-b',
        version: '',
        ...reason('not-registry'),
      },
      {
        kind: 'git',
        name: 'github:npm/abbrev-js',
        version: abbrev,
        ...reason('not-registry'),
      },
      {
        kind: 'remote',
        name: 'https://registry.npmjs.org/ms/-/ms-2.1.2.tgz',
        version: '',
        ...reason('not-registry'),
      },
      { name: '@o/g', version: '1.0.0', ...reason('registry') },
      { name: 'evil', version: '1.0.0', ...reason('registry') },
      { name: 'm', version: '1.0.0', ...reason('registry') },
      { name: 'priv', version: '1.0.0', ...reason('registry') },
    ],
    introduced: [],
    fixed: [],
    carried: 0,
  })
})

t.test('nothing to ask about', async t => {
  const { auditLockfileDiff, db } = await load(t)
  const requests = service(t)
  const { diff, graphs } = sides(
    'file-link-remote/before.json',
    'gitdep/gitdep-added.json',
  )
  t.strictSame(
    await auditLockfileDiff(diff, graphs, { registries }),
    {
      status: 'complete',
      checked: 0,
      unchecked: [
        {
          kind: 'git',
          name: 'github:npm/abbrev-js',
          version: abbrev,
          side: 'head',
          reason: 'not-registry',
        },
      ],
      introduced: [],
      fixed: [],
      carried: 0,
    },
  )
  t.strictSame(requests, [], 'no request')
  t.notOk(existsSync(db), 'no archive')
})

t.test('status', async t => {
  const added = [
    'ansi-styles@4.3.0',
    'chalk@4.1.2',
    'color-convert@2.0.1',
    'color-name@1.1.4',
    'has-flag@4.0.0',
    'supports-color@7.2.0',
  ]
  const unchecked = (reason: string, specs = added) =>
    specs.map(s => {
      const at = s.lastIndexOf('@')
      return {
        name: s.slice(0, at),
        version: s.slice(at + 1),
        side: 'head',
        reason,
      }
    })
  const empty = { introduced: [], fixed: [], carried: 0 }

  t.test('timeout', async t => {
    const { auditLockfileDiff } = await load(t)
    const warn = t.capture(console, 'warn').args
    // settles only when aborted, and keeps the process alive until
    // then, as a pending socket does
    t.intercept(global, 'fetch', {
      value: async (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          const keep = setInterval(() => {}, 1000)
          init?.signal?.addEventListener('abort', () => {
            clearInterval(keep)
            rej(init.signal?.reason as Error)
          })
        }),
    })
    const { diff, graphs } = sides(
      'add-prod-dep/before.json',
      'add-prod-dep/after.json',
    )
    t.strictSame(
      await auditLockfileDiff(diff, graphs, {
        registries,
        timeout: 50,
      }),
      {
        status: 'timeout',
        checked: 0,
        unchecked: unchecked('timeout'),
        ...empty,
      },
    )
    t.strictSame(warn(), [], 'the caller says it')
  })

  t.test('failed', async t => {
    const { auditLockfileDiff } = await load(t)
    t.intercept(global, 'fetch', {
      value: async () => new Response('Missing API', { status: 404 }),
    })
    const { diff, graphs } = sides(
      'add-prod-dep/before.json',
      'add-prod-dep/after.json',
    )
    t.strictSame(
      await auditLockfileDiff(diff, graphs, { registries }),
      {
        status: 'failed',
        checked: 0,
        unchecked: unchecked('failed'),
        ...empty,
      },
    )
  })

  t.test('partial', async t => {
    const { auditLockfileDiff } = await load(t)
    service(
      t,
      { 'glob@7.2.3': [alert('cve', 'high', { cveId: 'CVE-1' })] },
      ['glob@10.4.5'],
    )
    const { diff, graphs } = sides(
      'upgrade-major/before.json',
      'upgrade-major/after.json',
    )
    // a version with no report is compared with nothing
    t.strictSame(
      await auditLockfileDiff(diff, graphs, { registries }),
      {
        status: 'partial',
        checked: 36,
        unchecked: unchecked('unscanned', ['glob@10.4.5']),
        ...empty,
      },
    )
  })
})

t.test('every package of both sides', async t => {
  const { lookupAdvisories } = await load(t)
  const requests = service(t, {}, ['chalk@4.1.2'])
  const { graphs } = sides(
    'add-prod-dep/before.json',
    'add-prod-dep/after.json',
  )
  const both = {
    base: graphs.base.nodes.values(),
    head: graphs.head.nodes.values(),
  }

  const { archive, advisories } = await lookupAdvisories(both, {
    registries,
  })
  t.equal(requests.length, 1)
  t.equal(requests[0]?.length, 7, 'minimist@1.2.8 once')
  t.equal(archive.get(npm('minimist@1.2.8'))?.name, 'minimist')
  t.strictSame(advisories, {
    status: 'partial',
    checked: 6,
    unchecked: [
      {
        name: 'chalk',
        version: '4.1.2',
        side: 'head',
        reason: 'unscanned',
      },
    ],
    introduced: [],
    fixed: [],
    carried: 0,
  })

  // per side, by version
  const { graphs: major } = sides(
    'upgrade-major/before.json',
    'upgrade-major/after.json',
  )
  const none = await lookupAdvisories(
    {
      base: major.base.nodes.values(),
      head: major.head.nodes.values(),
    },
    { registries: {} },
  )
  t.equal(requests.length, 1, 'no other request')
  t.equal(none.advisories.status, 'complete')
  t.equal(none.advisories.checked, 0)
  t.equal(
    none.advisories.unchecked.length,
    packages(major.base).length + packages(major.head).length,
  )
  t.strictSame(
    none.advisories.unchecked.filter(
      u => u.name === 'ansi-regex' || u.name === 'balanced-match',
    ),
    [
      {
        name: 'balanced-match',
        version: '1.0.2',
        side: 'base',
        reason: 'registry',
      },
      {
        name: 'ansi-regex',
        version: '5.0.1',
        side: 'head',
        reason: 'registry',
      },
      {
        name: 'ansi-regex',
        version: '6.6.0',
        side: 'head',
        reason: 'registry',
      },
      {
        name: 'balanced-match',
        version: '1.0.2',
        side: 'head',
        reason: 'registry',
      },
    ],
  )
})

t.test('one name@version under two registry ids', async t => {
  const { lookupAdvisories } = await load(t)
  const requests = service(t)
  // `npm` on base, the public npm registry's url on head
  const { graphs } = sides(
    'scoped-registry-added/before.json',
    'scoped-registry-added/after-relock.json',
  )
  const { archive, advisories } = await lookupAdvisories(
    {
      base: graphs.base.nodes.values(),
      head: graphs.head.nodes.values(),
    },
    { registries },
  )
  t.strictSame(requests, [['pkg:npm/@types/minimist@1.2.5']])
  t.strictSame(advisories, {
    status: 'complete',
    checked: 1,
    unchecked: [],
    introduced: [],
    fixed: [],
    carried: 0,
  })
  const ids = [graphs.base, graphs.head]
    .flatMap(packages)
    .map(n => n.id)
  t.equal(new Set(ids).size, 2)
  for (const id of ids) {
    t.equal(archive.get(id)?.version, '1.2.5', `answers ${id}`)
  }
})

t.test('one unchecked entry per name@version', async t => {
  const { lookupAdvisories } = await load(t)
  service(t, {}, ['@types/minimist@1.2.5'])
  const { graphs } = sides(
    'scoped-registry-added/before.json',
    'scoped-registry-added/after-relock.json',
  )
  // both of its ids on head, unanswered
  const { advisories } = await lookupAdvisories(
    { base: [], head: [graphs.base, graphs.head].flatMap(packages) },
    { registries },
  )
  t.strictSame(advisories, {
    status: 'partial',
    checked: 0,
    unchecked: [
      {
        name: '@types/minimist',
        version: '1.2.5',
        side: 'head',
        reason: 'unscanned',
      },
    ],
    introduced: [],
    fixed: [],
    carried: 0,
  })
})

t.test('alert types the default selector covers', async t => {
  // every alert type the query language reads
  const types = [
    'ambiguousClassifier',
    'copyleftLicense',
    'criticalCVE',
    'cve',
    'debugAccess',
    'deprecated',
    'didYouMean',
    'dynamicRequire',
    'envVars',
    'explicitlyUnlicensedItem',
    'filesystemAccess',
    'gptAnomaly',
    'gptDidYouMean',
    'gptMalware',
    'gptSecurity',
    'hasNativeCode',
    'highEntropyStrings',
    'installScripts',
    'licenseException',
    'malware',
    'manifestConfusion',
    'mildCVE',
    'minifiedFile',
    'miscLicenseIssues',
    'missingAuthor',
    'networkAccess',
    'newAuthor',
    'noLicenseFound',
    'nonpermissiveLicense',
    'obfuscatedFile',
    'potentialVulnerability',
    'shellAccess',
    'shrinkwrap',
    'suspiciousStarActivity',
    'telemetry',
    'trivialPackage',
    'troll',
    'unidentifiedLicense',
    'unmaintained',
    'unpopularPackage',
    'unstableOwnership',
    'usesEval',
  ]
  const [node] = packages(graph(read('add-prod-dep/before.json')))
  const archive = new Map<DepID, PackageReportData>()
  const byID = new Map<DepID, string>()
  const nodes = new Set<NodeLike>()
  for (const type of types) {
    const id = npm(`${type}@1.0.0`)
    byID.set(id, type)
    archive.set(id, {
      id,
      author: [],
      size: 0,
      type: 'npm',
      name: type,
      version: '1.0.0',
      license: '',
      alerts: [{ key: type, type, severity: 'low', category: '' }],
      score,
    })
    nodes.add(Object.create(node!, { id: { value: id } }) as Node)
  }
  const { nodes: found } = await new Query({
    nodes,
    edges: new Set(),
    importers: new Set(),
    securityArchive: archive,
  }).search(AUDIT_SELECTOR, { signal: new AbortController().signal })
  const covered = found.map(n => byID.get(n.id)).sort()
  t.strictSame(covered, [
    'criticalCVE',
    'cve',
    'didYouMean',
    'gptMalware',
    'malware',
    'mildCVE',
    'obfuscatedFile',
    'potentialVulnerability',
  ])
  t.strictSame(
    types.filter(type => !covered.includes(type)),
    [
      'ambiguousClassifier',
      'copyleftLicense',
      'debugAccess',
      'deprecated',
      'dynamicRequire',
      'envVars',
      'explicitlyUnlicensedItem',
      'filesystemAccess',
      'gptAnomaly',
      'gptDidYouMean',
      'gptSecurity',
      'hasNativeCode',
      'highEntropyStrings',
      'installScripts',
      'licenseException',
      'manifestConfusion',
      'minifiedFile',
      'miscLicenseIssues',
      'missingAuthor',
      'networkAccess',
      'newAuthor',
      'noLicenseFound',
      'nonpermissiveLicense',
      'shellAccess',
      'shrinkwrap',
      'suspiciousStarActivity',
      'telemetry',
      'trivialPackage',
      'troll',
      'unidentifiedLicense',
      'unmaintained',
      'unpopularPackage',
      'unstableOwnership',
      'usesEval',
    ],
  )
})
