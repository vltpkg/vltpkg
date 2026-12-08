import t from 'tap'
import { Query, walk } from '../src/index.ts'
import {
  getCycleGraph,
  getMultiNameGraph,
  getSimpleGraph,
  getSingleWorkspaceGraph,
} from './fixtures/graph.ts'
import { copyGraphSelectionState } from './fixtures/selector.ts'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import {
  asPackageReportData,
  asSecurityArchiveLike,
} from '@vltpkg/security-archive'
import type {
  LeveledInsights,
  ParsedSelectorToken,
  ParserState,
  QueryResponse,
  QueryResponseNode,
} from '../src/types.ts'
import type { PostcssNode } from '@vltpkg/dss-parser'

type TestCase = [string, string[]]

// Create a mock search options for tests
const mockSearchOptions = {
  signal: { throwIfAborted: () => {} } as AbortSignal,
  scopeIDs: [joinDepIDTuple(['file', '.'])],
}

const testBrokenState = (): ParserState => {
  const graph = getSimpleGraph()
  const initial = {
    nodes: new Set(graph.nodes.values()),
    edges: new Set(graph.edges.values()),
  }
  const state: ParserState = {
    cancellable: async () => {},
    collect: {
      nodes: new Set(),
      edges: new Set(),
    },
    comment: '',
    current: { type: 'bork' } as unknown as PostcssNode,
    initial: copyGraphSelectionState(initial),
    partial: copyGraphSelectionState(initial),
    importers: new Set(graph.importers),
    hostContexts: undefined,
    walk,
    retries: 0,
    scopeIDs: mockSearchOptions.scopeIDs,
    securityArchive: undefined,
    signal: mockSearchOptions.signal,
    specificity: { idCounter: 0, commonCounter: 0 },
  }
  return state
}

t.test('simple graph', async t => {
  const graph = getSimpleGraph()
  const queryToExpected = new Set<TestCase>([
    ['', []], // should match no deps on missing query
    ['*', ['my-project', 'a', 'b', 'c', 'd', 'e', 'f', '@x/y']], // universal
    ['*', ['my-project', 'a', 'b', 'c', 'd', 'e', 'f', '@x/y']], // repeat, cache-hit
    ['* >*', ['a', 'b', 'e', '@x/y', 'c', 'd', 'f']], // dependencies
    [':root', ['my-project']], // select :root
    [':root > *', ['a', 'b', 'e', '@x/y']], // direct deps of :root
    [':root > :root', []], // :root pseudo-selector can't depend on itself
    [':dev', ['b', '@x/y']], // retrieve deps of dev type
    [':root > :dev', ['b', '@x/y']], // mixed with a combinator
    [':root > :dev[name=b]', ['b']], // specific node
    [':root > [name=b]:dev', ['b']], // specific node backwards
    [':root > *[name=b]:dev', ['b']], // specific node backwards with universal
    [':root > :dev[name=b] ~ *', ['a', 'e', '@x/y']], // retrieves its siblings
    [':root > :optional', []], // no direct optional dep
    [':root :optional', ['f']], // optional descendent found
    [':root *', ['a', 'b', 'e', '@x/y', 'c', 'd', 'f']], // all descendents from root
    ['[name=a]', ['a']], // select by name
    [':root :has([name])', ['b', 'd']], // combined has example, filtering any descendent that has direct deps with a name
    [':root > [name=a]', ['a']], // select children by name
    [':root > [name=d] [name=b]', []], // no direct descendent with that name
    [':root > [name=d] [name=e]', []], // descendent found by name
    [':root [name=d] ~ [name=c]', ['c']], // fully qualified
    [':root [name^=@x]', ['@x/y']], // attribute starts with value
    ['/* do something */ :root [name^=@x]', ['@x/y']], // support comments
    [':root > *{&[name=a]}', ['a']], // support nesting
    [':root > * { &[name=a] }', ['a']], // support nesting with spaces
    [':root > * { &[name=a], &[name=b] }', ['a', 'b']], // support multiple nesting selectors
    ['[name=b], [name=c], [name=f]', ['b', 'c', 'f']], // select by name
    ['[name=d], [name=d] > *', ['d', 'e', 'f']], // select a package and its dependencies
    [
      ':root > *, :prod, [name=a], :has(:dev, :optional)',
      ['a', 'b', 'e', '@x/y', 'c', 'd', 'my-project'],
    ],
    ['#a', ['a']], // identifier
    ['#a:v(1)', ['a']], // matches identifier + semver
    ['#a:v(2)', []], // fails to match identifier + semver
    [':path("*")', ['my-project', '@x/y']], // path selector for all path-based nodes
    [':path(".")', ['my-project']], // path selector for root
    [':path("**/a/**")', []], // should not match since 'a' is not workspace or file type
    [':root, #a, :foo', ['my-project', 'a']], // should be loose on multiple selectors
    [':not(:foo), #a', ['a']], // a negated invalid selector also matches nothing
    [':not(:has(:foo)), #a', ['a']], // same when nested in another selector
    [':not(:has(:foo, #b)), #a', ['a']], // even when :has() also lists a valid selector
    [':not(:foo, #b), #a', ['a']], // same next to a valid selector
    ['[name==a], #b', ['b']], // unsupported attribute operator matches nothing
    [':root + *, #b', ['b']], // unsupported combinator matches nothing
    ['#a, ', ['a']], // a blank selector of a list selects nothing
    ['#a,,#b', ['a', 'b']], // as does an empty one
    ['#a, /* c */', ['a']], // or one with only a comment
    [' ', []], // a blank query selects nothing
    [':not( )', []], // the same as `:not()`
  ])

  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  })
  for (const [q, expected] of queryToExpected) {
    t.strictSame(
      (await query.search(q, mockSearchOptions)).nodes.map(
        i => i.name,
      ),
      expected,
      `query > "${q}"`,
    )
  }

  await t.test(
    'invalid :path() pattern on non-path nodes',
    async t => {
      // minimatch rejects patterns longer than 64 KiB; `#b` is a
      // registry node, so no node path is ever matched against it
      const pattern = 'a'.repeat(64 * 1024 + 1)
      t.strictSame(
        (
          await query.search(
            `:not(#b:path("${pattern}")), #a`,
            mockSearchOptions,
          )
        ).nodes.map(i => i.name),
        ['a'],
        'a negated invalid :path() also matches nothing',
      )
    },
  )

  await t.test('comments extraction', async t => {
    const result = await query.search(
      '/* comment one */ :root /* comment two */ > * /* comment three */',
      mockSearchOptions,
    )
    t.strictSame(
      result.comment,
      'comment one',
      'should extract the first comment from query',
    )
  })

  await t.test('comments extraction with no comments', async t => {
    const result = await query.search(':root > *', mockSearchOptions)
    t.strictSame(
      result.comment,
      '',
      'should return empty string for query without comments',
    )
  })

  await t.test('comments cache hit', async t => {
    const q = '/* cached comment */ :root'
    await query.search(q, mockSearchOptions) // First call to populate cache
    const result = await query.search(q, mockSearchOptions) // Second call should hit cache
    t.strictSame(
      result.comment,
      'cached comment',
      'should return comment for cached query results',
    )
  })
})

t.test('workspace', async t => {
  const graph = getSingleWorkspaceGraph()
  const queryToExpected = new Map<string, string[]>([
    ['', []], // should match no deps on missing query
    ['*', ['ws', 'w']], // universal
    [':root', ['ws']], // select :root
    [':root > *', []], // direct deps of :root
    [':root > :root', []], // :root can't depend on itself
    [':project#w', ['w']], // select by project + workspace name
    ['#w:project', ['w']], // should be interchangeable
    ['/* do something */ [name^=w]', ['ws', 'w']], // support comments
  ])
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  })
  for (const [q, expected] of queryToExpected) {
    t.strictSame(
      (await query.search(q, mockSearchOptions)).nodes.map(
        i => i.name,
      ),
      expected,
      `query > "${q}"`,
    )
  }

  await t.test(
    'search leaves the edge set it was given unchanged',
    async t => {
      const fresh = getSingleWorkspaceGraph()
      const before = [...fresh.edges]
      const res = await new Query({
        nodes: new Set(fresh.nodes.values()),
        edges: fresh.edges,
        importers: fresh.importers,
        securityArchive: undefined,
      }).search('*', mockSearchOptions)
      t.ok(
        res.edges.some(
          e => e.from === fresh.mainImporter && e.name === 'w',
        ),
        'search includes the workspace edge',
      )
      t.strictSame([...fresh.edges], before)
    },
  )

  await t.test('comments handling', async t => {
    const result = await query.search(
      '/* workspace comment */ :root',
      mockSearchOptions,
    )
    t.strictSame(
      result.comment,
      'workspace comment',
      'should extract comment from workspace query',
    )
  })
})

t.test('cycle', async t => {
  const graph = getCycleGraph()
  const queryToExpected = new Set<TestCase>([
    ['', []], // should match no deps on missing query
    ['*', ['cycle-project', 'a', 'b']], // universal
    [':root', ['cycle-project']], // select :root
    [':root > *', ['a']], // direct deps of :root
    [':root > :root', []], // :root can depend on itself
    ['/* do something */ [name^=a]', ['a']], // support comments
    [':root > :prod > *', ['b']], // mixed selectors
  ])
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  })
  for (const [q, expected] of queryToExpected) {
    t.strictSame(
      (await query.search(q, mockSearchOptions)).nodes.map(
        i => i.name,
      ),
      expected,
      `query > "${q}"`,
    )
  }
})

t.test('package installed under multiple names', async t => {
  const graph = getMultiNameGraph()
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  })
  const queryToExpected = new Set<TestCase>([
    ['#abbrev', ['abbrev']],
    ['#ab', ['abbrev']],
    [':root > #abbrev', ['abbrev']],
    [':is(#ab)', ['abbrev']],
    [':root:has(#ab)', ['multi-name-project']],
    [':root > *:not(#ab)', ['semver']],
    [':dev', ['abbrev']],
    [':prod', ['abbrev', 'semver']],
    ['#semver', ['semver']],
  ])
  for (const [q, expected] of queryToExpected) {
    t.strictSame(
      (await query.search(q, mockSearchOptions)).nodes
        .map(i => i.name)
        .sort(),
      expected,
      `query > "${q}"`,
    )
  }
  t.strictSame(
    (await query.search('#ab', mockSearchOptions)).edges.map(
      i => i.name,
    ),
    ['ab'],
    'edges for #ab',
  )
})

t.test('insights', async t => {
  const graph = getSimpleGraph()
  const queryToExpected = new Set<TestCase>([
    ['*', ['my-project', 'a', 'b', 'c', 'd', 'e', 'f', '@x/y']], // universal
    ['*:severity(high)', ['e']], // universal with severity filter
    ['*:cve(CVE-2023-1234)', ['e']], // match cve by id
  ])
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: asSecurityArchiveLike(
      new Map([
        [
          joinDepIDTuple(['registry', '', 'e@1.0.0']),
          asPackageReportData({
            id: 'e@1.0.0',
            author: [],
            size: 0,
            type: 'npm',
            name: 'e',
            version: '1.0.0',
            license: 'MIT',
            score: {
              overall: 0.5,
              security: 0.3,
              maintenance: 0.7,
              popularity: 0.6,
            },
            alerts: [
              {
                key: '12314320948130',
                type: 'cve',
                severity: 'high',
                category: 'security',
                props: {
                  cveId: 'CVE-2023-1234',
                  lastPublish: '2023-01-01',
                  cwes: [{ id: 'CWE-1234' }],
                },
              },
            ],
          }),
        ],
      ]),
    ),
  })
  for (const [q, expected] of queryToExpected) {
    const result = await query.search(q, mockSearchOptions)
    t.strictSame(
      result.nodes.map(i => i.name),
      expected,
      `query > "${q}"`,
    )

    // Verify score values for node 'e'
    const nodeE = result.nodes.find(n => n.name === 'e')
    if (nodeE) {
      t.strictSame(
        nodeE.insights.score,
        {
          overall: 0.5,
          security: 0.3,
          maintenance: 0.7,
          popularity: 0.6,
        },
        'node e should have correct score values',
      )
    }
  }
})

t.test('parts', async t => {
  const graph = getSimpleGraph()
  const opts = {
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  }
  const query = new Query({ ...opts, partSelectors: ['skill'] })
  const search = (q: string) => query.search(q, mockSearchOptions)
  const parts = async (q: string) =>
    (await search(q)).parts?.map(({ nodes, ...p }) => ({
      ...p,
      nodes: nodes.map(n => n.name).sort(),
    }))

  t.strictSame(await parts(':root > *, #b:skill(x)'), [
    { nodes: ['@x/y', 'a', 'b', 'e'] },
    { name: 'skill', patterns: ['x'], nodes: ['b'] },
  ])
  const res = await search(':root > *, #b:skill(x)')
  const [plain, b] = res.parts ?? []
  t.notOk(plain && 'name' in plain, 'plain part has no name')
  t.notOk(plain && 'patterns' in plain, 'plain part has no patterns')
  t.equal(
    b?.nodes[0],
    res.nodes.find(n => n.name === 'b'),
    'part nodes are response nodes',
  )
  t.ok(b?.nodes[0]?.insights, 'part nodes are hydrated')
  t.equal(
    await search(':root > *, #b:skill(x)'),
    res,
    'cache hit keeps parts',
  )

  t.strictSame(await parts(':root > *:not(#b), #b:skill(x)'), [
    { nodes: ['@x/y', 'a', 'e'] },
    { name: 'skill', patterns: ['x'], nodes: ['b'] },
  ])
  t.strictSame(await parts('#a, #b:skill(x), #c:skill(y)'), [
    { nodes: ['a'] },
    { name: 'skill', patterns: ['x'], nodes: ['b'] },
    { name: 'skill', patterns: ['y'], nodes: ['c'] },
  ])
  t.strictSame(await parts('#b:skill(x), #a'), [
    { name: 'skill', patterns: ['x'], nodes: ['b'] },
    { nodes: ['a'] },
  ])
  t.strictSame(await parts('#nope:skill(x)'), [
    { name: 'skill', patterns: ['x'], nodes: [] },
  ])
  t.strictSame(await parts('#a, #b:skills(x)'), [
    { nodes: ['a'] },
    { nodes: [] },
  ])
  t.notOk('parts' in (await search('')), 'empty query')

  const plainQuery = new Query(opts)
  t.notOk(
    'parts' in
      (await plainQuery.search(':root > *', mockSearchOptions)),
    'no parts without partSelectors',
  )
})

t.test(':skills', async t => {
  const graph = getSimpleGraph()
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
    hasSkills: async node => node.name === 'c' || node.name === 'e',
  })
  const names = async (q: string) =>
    (await query.search(q, mockSearchOptions)).nodes
      .map(n => n.name)
      .sort()
  t.strictSame(await names(':skills'), ['c', 'e'])
  t.strictSame(await names(':root > :skills'), ['e'])
  t.strictSame(await names(':not(:skills)'), [
    '@x/y',
    'a',
    'b',
    'd',
    'f',
    'my-project',
  ])
  t.strictSame(await names(':is(:skills)'), ['c', 'e'])
  t.strictSame(await names(':has(:skills)'), ['b', 'd', 'my-project'])
})

t.test('insights leveled by alert severity', async t => {
  const graph = getSimpleGraph()
  const score = {
    overall: 0.5,
    security: 0.5,
    maintenance: 0.5,
    popularity: 0.5,
  }
  const report = (name: string, alerts: unknown[]) =>
    asPackageReportData({
      id: `${name}@1.0.0`,
      author: [],
      size: 0,
      type: 'npm',
      name,
      version: '1.0.0',
      license: 'MIT',
      score,
      alerts,
    })
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: asSecurityArchiveLike(
      new Map([
        [
          joinDepIDTuple(['registry', '', 'a@1.0.0']),
          report('a', [
            { key: 'a-low', type: 'cve', severity: 'low' },
          ]),
        ],
        [
          // `middle` is the feed's spelling of `medium`
          joinDepIDTuple(['registry', '', 'b@1.0.0']),
          report('b', [
            {
              key: 'b-middle',
              type: 'mediumCVE',
              severity: 'middle',
            },
          ]),
        ],
        [
          joinDepIDTuple(['registry', '', 'c@1.0.0']),
          report('c', [
            {
              key: 'c-medium',
              type: 'mediumCVE',
              severity: 'medium',
            },
          ]),
        ],
        [
          joinDepIDTuple(['registry', '', 'd@1.0.0']),
          report('d', [
            { key: 'd-high', type: 'highCVE', severity: 'high' },
          ]),
        ],
        [
          joinDepIDTuple(['registry', '', 'e@1.0.0']),
          report('e', [
            {
              key: 'e-critical',
              type: 'criticalCVE',
              severity: 'critical',
            },
          ]),
        ],
        [
          // no severity at all: falls back to the level implied by the
          // alert type, which for `criticalCVE` is critical
          joinDepIDTuple(['registry', '', 'f@1.0.0']),
          report('f', [
            { key: 'f-no-severity', type: 'criticalCVE' },
          ]),
        ],
        [
          // malware with no severity should still land in a bucket
          joinDepIDTuple(['file', 'y']),
          report('@x/y', [{ key: 'y-malware', type: 'malware' }]),
        ],
      ]),
    ),
  })

  const result = await query.search('*', mockSearchOptions)
  const bucket = (
    pick: (node: QueryResponseNode) => LeveledInsights | undefined,
  ) =>
    Object.fromEntries(
      result.nodes.map(n => [String(n.name), pick(n)]),
    )
  const none = {
    low: false,
    medium: false,
    high: false,
    critical: false,
  }

  t.strictSame(
    bucket(n => n.insights.severity),
    {
      'my-project': undefined,
      a: { ...none, low: true },
      b: { ...none, medium: true },
      c: { ...none, medium: true },
      d: { ...none, high: true },
      e: { ...none, critical: true },
      f: { ...none, critical: true },
      '@x/y': none,
    },
    'should bucket cve alerts by their own severity field',
  )

  t.strictSame(
    bucket(n => n.insights.vuln),
    {
      'my-project': undefined,
      a: { ...none, low: true },
      b: { ...none, medium: true },
      c: { ...none, medium: true },
      d: { ...none, high: true },
      e: { ...none, critical: true },
      f: { ...none, critical: true },
      '@x/y': none,
    },
    'should bucket vuln alerts by their own severity field',
  )

  t.strictSame(
    Object.fromEntries(
      result.nodes.map(n => [String(n.name), n.insights.malware]),
    ),
    {
      'my-project': undefined,
      a: false,
      b: false,
      c: false,
      d: false,
      e: false,
      f: false,
      '@x/y': true,
    },
    'malware stays a boolean whatever the alert severity',
  )

  // a selector and the insight it reads from grade alike
  for (const [selector, pick] of [
    [':vuln', (n: QueryResponseNode) => n.insights.vuln],
    [':severity', (n: QueryResponseNode) => n.insights.severity],
  ] as const) {
    for (const level of [
      'critical',
      'high',
      'medium',
      'low',
    ] as const) {
      const { nodes } = await query.search(
        `${selector}(${level})`,
        mockSearchOptions,
      )
      t.strictSame(
        nodes.map(n => String(n.name)).sort(),
        result.nodes
          .filter(n => pick(n)?.[level])
          .map(n => String(n.name))
          .sort(),
        `${selector}(${level}) matches what the insight says`,
      )
    }
  }
})

t.test('bad selector type', async t => {
  await t.rejects(
    walk(testBrokenState()),
    {
      message: 'Missing parser for query node: bork',
      cause: { code: 'EQUERY' },
    },
    'should throw a parser error',
  )
})

t.test('bad selector type [loose mode]', async t => {
  await t.resolves(
    walk({ ...testBrokenState(), loose: true }),
    'should resolve with no error',
  )
})

t.test('trying to use tag selectors', async t => {
  const graph = getSimpleGraph()
  const search = (query: string) =>
    new Query({
      nodes: new Set(graph.nodes.values()),
      edges: graph.edges,
      importers: graph.importers,
      securityArchive: undefined,
    }).search(query, mockSearchOptions)

  await t.rejects(
    search('foo'),
    {
      message: 'Unsupported selector',
      // the parsed node is circular, only its text may be reported
      cause: { code: 'EQUERY', found: 'foo', wanted: '#foo' },
    },
    'should throw an unsupported selector error',
  )

  await t.rejects(
    search('.dev'),
    { cause: { code: 'EQUERY', found: '.dev', wanted: ':dev' } },
    'should suggest the pseudo-class of the same name',
  )

  await t.rejects(
    search('skill'),
    { cause: { code: 'EQUERY', found: 'skill', wanted: '#skill' } },
    'should not suggest a part selector',
  )

  await t.rejects(
    search('.foo'),
    { cause: { code: 'EQUERY', found: '.foo', wanted: '#foo' } },
    'should suggest an id selector when there is no such pseudo-class',
  )

  await t.rejects(
    search('.'),
    { cause: { code: 'EQUERY', found: '.', wanted: undefined } },
    'should not guess when there is no name to guess from',
  )
})

t.test('trying to use string selectors', async t => {
  const graph = getSimpleGraph()
  await t.rejects(
    new Query({
      nodes: new Set(graph.nodes.values()),
      edges: graph.edges,
      importers: graph.importers,
      securityArchive: undefined,
    }).search('"foo"', mockSearchOptions),
    {
      message: 'Unsupported selector',
      cause: { code: 'EQUERY', found: '"foo"' },
    },
    'should throw an unsupported selector error',
  )
})

t.test('malformed query syntax', async t => {
  const graph = getSimpleGraph()
  await t.rejects(
    new Query({
      nodes: new Set(graph.nodes.values()),
      edges: graph.edges,
      importers: graph.importers,
      securityArchive: undefined,
    }).search(':outdated(', mockSearchOptions),
    {
      name: 'SyntaxError',
      message: 'Invalid query syntax: unexpected end of input',
      cause: { code: 'EQUERY', found: ':outdated(' },
    },
    'should throw a query syntax error',
  )
})

t.test('strict search', async t => {
  const graph = getSimpleGraph()
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  })
  const names = async (q: string, strict?: boolean) =>
    (await query.search(q, { ...mockSearchOptions, strict })).nodes
      .map(n => n.name)
      .sort()

  // loose by default: an unknown part matches nothing
  t.strictSame(await names(':is(:nope)'), [])
  t.strictSame(await names('#a, :nope'), ['a'])
  t.strictSame(await names(':is(#a, :nope)'), ['a'])

  // the loose results above are cached, strict still rejects
  for (const q of [
    ':nope',
    ':is(:nope)',
    ':not(:is(#a, :nope))',
    ':has(> :nope)',
    '#a, :nope',
  ]) {
    await t.rejects(
      names(q, true),
      {
        message: 'Unsupported pseudo-class: :nope',
        cause: { code: 'EQUERY', found: ':nope' },
      },
      q,
    )
  }
  await t.rejects(names(':is(:prdo)', true), {
    cause: { code: 'EQUERY', found: ':prdo', wanted: ':prod' },
  })

  for (const q of [
    ':is(:prod, :not(:dev))',
    ':semver(^1.0.0)',
    ':attr(scripts, [test])',
  ]) {
    const strict = await names(q, true)
    t.not(strict.length, 0, `${q} matches`)
    t.strictSame(strict, await names(q), q)
  }
})

t.test('cancellable search', async t => {
  const graph = getSingleWorkspaceGraph()
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  })
  const ac = new AbortController()
  const q = ':root > * > *'
  await t.rejects(
    new Promise((_, reject) => {
      void query
        .search(q, { signal: ac.signal })
        .catch((err: unknown) => {
          reject(err)
        })
      ac.abort(new Error('query aborted'))
      // the set timeout bellow should never be called since
      // the search should throw the abort error before
      setTimeout(() => {
        reject(new Error('ERR'))
      }, 1000)
    }),
    /query aborted/,
    'should reject with abort error',
  )
})

t.test('Query.hasSecuritySelectors', async t => {
  t.ok(
    Query.hasSecuritySelectors(':root > *:unmaintained'),
    'should return true',
  )
  t.ok(
    Query.hasSecuritySelectors(':root > *:has(:unmaintained)'),
    'should return true',
  )
  t.ok(
    Query.hasSecuritySelectors(':unmaintained'),
    'should return true',
  )
  t.ok(
    Query.hasSecuritySelectors(':vuln'),
    'should return true for :vuln',
  )
  t.ok(
    Query.hasSecuritySelectors(':vulnerable'),
    'should return true for :vulnerable',
  )
  t.notOk(Query.hasSecuritySelectors(':foo'), 'should return false')
  t.notOk(Query.hasSecuritySelectors(':has'), 'should return false')
  for (const query of [
    ':is(#a, :malware)',
    ':not(:cve)',
    '#a, :root > :has(:shell)',
    ':severity(high)',
    ':sev(critical)',
  ]) {
    t.ok(Query.hasSecuritySelectors(query), `should detect ${query}`)
  }
  for (const query of [
    '[name=":fs"]',
    '#a /* :malware */',
    ':malware(',
  ]) {
    t.notOk(
      Query.hasSecuritySelectors(query),
      `should not detect ${query}`,
    )
  }
})

t.test('getQueryTokens', t => {
  const normalizeParseOutput = (nodes: ParsedSelectorToken[]) => {
    return nodes.map(node => {
      return {
        type: node.type,
        token: node.token,
      }
    })
  }

  t.test('should getQueryTokens empty query', t => {
    t.strictSame(normalizeParseOutput(Query.getQueryTokens('')), [])
    t.end()
  })

  t.test('should getQueryTokens pseudo selector', t => {
    t.strictSame(
      normalizeParseOutput(Query.getQueryTokens(':root')),
      [
        {
          type: 'pseudo',
          token: ':root',
        },
      ],
    )
    t.end()
  })

  t.test('should getQueryTokens attribute selector', t => {
    t.test('with value', t => {
      t.strictSame(
        normalizeParseOutput(Query.getQueryTokens('[name="react"]')),
        [
          {
            type: 'attribute',
            token: '[name="react"]',
          },
        ],
      )
      t.end()
    })

    t.test('with operator', t => {
      t.strictSame(
        normalizeParseOutput(Query.getQueryTokens('[name^="react"]')),
        [
          {
            type: 'attribute',
            token: '[name^="react"]',
          },
        ],
      )
      t.end()
    })

    t.test('without value', t => {
      t.strictSame(
        normalizeParseOutput(Query.getQueryTokens('[name]')),
        [
          {
            type: 'attribute',
            token: '[name]',
          },
        ],
      )
      t.end()
    })
    t.end()
  })

  t.test('should getQueryTokens class selector', t => {
    t.strictSame(
      normalizeParseOutput(Query.getQueryTokens('.container')),
      [
        {
          type: 'tag',
          token: '.container',
        },
      ],
    )
    t.end()
  })

  t.test('should getQueryTokens id selector', t => {
    t.strictSame(
      normalizeParseOutput(Query.getQueryTokens('#main')),
      [
        {
          type: 'id',
          token: '#main',
        },
      ],
    )

    t.test('should getQueryTokens scoped-name id selector', t => {
      t.strictSame(
        normalizeParseOutput(Query.getQueryTokens('#@scoped/name')),
        [
          {
            type: 'id',
            token: '#@scoped/name',
          },
        ],
      )
      t.end()
    })

    t.test(
      'should getQueryTokens dash-separated-scoped-name id selector',
      t => {
        t.strictSame(
          normalizeParseOutput(
            Query.getQueryTokens('#@scoped-org/name'),
          ),
          [
            {
              type: 'id',
              token: '#@scoped-org/name',
            },
          ],
        )
        t.end()
      },
    )

    t.test(
      'should getQueryTokens dot-separated-scoped-name id selector',
      t => {
        t.strictSame(
          normalizeParseOutput(
            Query.getQueryTokens('#@scoped.org/name'),
          ),
          [
            {
              type: 'id',
              token: '#@scoped.org/name',
            },
          ],
        )
        t.end()
      },
    )
    t.end()
  })

  t.test(
    'should getQueryTokens simple comma separated selector',
    t => {
      t.strictSame(
        normalizeParseOutput(Query.getQueryTokens('#a, #b')),
        [
          {
            type: 'id',
            token: '#a',
          },
          {
            type: 'selector',
            token: ',',
          },
          {
            type: 'id',
            token: ' #b',
          },
        ],
      )
      t.end()
    },
  )

  t.test('should getQueryTokens tags', t => {
    t.strictSame(
      normalizeParseOutput(Query.getQueryTokens('name=test')),
      [
        {
          type: 'tag',
          token: 'name=test',
        },
      ],
    )
    t.end()
  })

  t.test('should getQueryTokens strings', t => {
    t.strictSame(
      normalizeParseOutput(Query.getQueryTokens('name="test"')),
      [
        {
          type: 'tag',
          token: 'name=',
        },
        {
          type: 'string',
          token: '"test"',
        },
      ],
    )
    t.end()
  })

  t.test('should getQueryTokens combinator', t => {
    t.test('non-whitespace', t => {
      t.strictSame(normalizeParseOutput(Query.getQueryTokens('>')), [
        {
          type: 'combinator',
          token: '>',
        },
      ])
      t.end()
    })

    t.test('whitespace', t => {
      t.strictSame(Query.getQueryTokens(' '), [])
      t.end()
    })
    t.end()
  })

  t.test('should getQueryTokens complex selector', t => {
    t.test('with nested selectors', t => {
      t.strictSame(
        normalizeParseOutput(
          Query.getQueryTokens(':root > [name="react"] .container'),
        ),
        [
          {
            type: 'pseudo',
            token: ':root',
          },
          {
            type: 'combinator',
            token: ' > ',
          },
          {
            type: 'attribute',
            token: '[name="react"]',
          },
          {
            type: 'combinator',
            token: ' ',
          },
          {
            type: 'tag',
            token: '.container',
          },
        ],
      )
      t.end()
    })

    t.test('with nested pseudo selectors', t => {
      t.strictSame(
        normalizeParseOutput(Query.getQueryTokens(':not(#react)')),
        [
          {
            type: 'pseudo',
            token: ':not(',
          },
          {
            type: 'id',
            token: '#react',
          },
          {
            type: 'pseudo',
            token: ')',
          },
        ],
      )
      t.test('with nested comma separated selectors', t => {
        t.strictSame(
          normalizeParseOutput(
            Query.getQueryTokens(':not(#a, #b), :is(#c)'),
          ),
          [
            {
              type: 'pseudo',
              token: ':not(',
            },
            {
              type: 'id',
              token: '#a',
            },
            {
              type: 'selector',
              token: ',',
            },
            {
              type: 'id',
              token: ' #b',
            },
            {
              type: 'pseudo',
              token: ')',
            },
            {
              type: 'selector',
              token: ',',
            },
            {
              type: 'pseudo',
              token: ' :is(',
            },
            {
              type: 'id',
              token: '#c',
            },
            {
              type: 'pseudo',
              token: ')',
            },
          ],
        )
        t.end()
      })
      t.end()
    })

    t.test('with malformed queries', t => {
      t.test('should handle unclosed brackets', t => {
        t.strictSame(
          normalizeParseOutput(Query.getQueryTokens('[name="react"')),
          [],
        )
        t.end()
      })

      t.test('should handle unclosed pseudo selectors', t => {
        t.strictSame(
          normalizeParseOutput(Query.getQueryTokens(':not(#react')),
          [
            {
              type: 'pseudo',
              token: ':not',
            },
          ],
        )
        t.end()
      })
      t.end()
    })

    t.test('with multiple attributes', t => {
      t.strictSame(
        normalizeParseOutput(
          Query.getQueryTokens('[name="react"][version="18"]'),
        ),
        [
          {
            type: 'attribute',
            token: '[name="react"]',
          },
          {
            type: 'attribute',
            token: '[version="18"]',
          },
        ],
      )
      t.end()
    })
    t.end()
  })

  t.end()
})

t.test(':scope with custom scopeIDs', async t => {
  const graph = getSimpleGraph()
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  })
  const customScopeID = joinDepIDTuple(['registry', '', 'a@1.0.0'])
  t.strictSame(
    (
      await query.search(':scope', {
        ...mockSearchOptions,
        scopeIDs: [customScopeID],
      })
    ).nodes.map(n => n.name),
    ['a'],
    'should select only the node specified by scopeIDs',
  )
})

t.test('specificity calculation', async t => {
  const graph = getSimpleGraph()
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
  })

  const specificityTestCases = [
    {
      query: ':root',
      idCounter: 0,
      commonCounter: 1,
      description: 'single pseudo-element',
    },
    {
      query: ':root > #b',
      idCounter: 1,
      commonCounter: 1,
      description: 'child combinator with id',
    },
    {
      query: ':root #b',
      idCounter: 1,
      commonCounter: 1,
      description: 'descendant combinator with id',
    },
    {
      query: ':root ~ #b',
      idCounter: 1,
      commonCounter: 1,
      description: 'sibling combinator with id',
    },
    {
      query: ':root > #b > #c',
      idCounter: 2,
      commonCounter: 1,
      description: 'multiple combinators with ids',
    },
    {
      query: ':root > :prod',
      idCounter: 0,
      commonCounter: 2,
      description: 'only pseudo classes',
    },
    {
      query: ':root > :prod:dev',
      idCounter: 0,
      commonCounter: 3,
      description: 'multiple pseudo classes',
    },
    {
      query: ':root > :prod:dev:optional',
      idCounter: 0,
      commonCounter: 4,
      description: 'multiple pseudo classes',
    },
    {
      query: ':root > #missing',
      idCounter: 1,
      commonCounter: 1,
      description: 'missing id still counts',
    },
    {
      query: ':root > [name=b]',
      idCounter: 0,
      commonCounter: 2,
      description: 'attribute selector',
    },
    {
      query: ':root > [name=b][version=2.0.0]',
      idCounter: 0,
      commonCounter: 3,
      description: 'multiple attribute selectors',
    },
    {
      query: ':root > :not(:prod)',
      idCounter: 0,
      commonCounter: 1,
      description: ':not does not affect specificity',
    },
    {
      query: ':root > :is(:prod, :dev)',
      idCounter: 0,
      commonCounter: 1,
      description: ':is does not affect specificity',
    },
    {
      query: ':root > :has(:prod)',
      idCounter: 0,
      commonCounter: 1,
      description: ':has does not affect specificity',
    },
    {
      query: '#b:prod',
      idCounter: 1,
      commonCounter: 1,
      description: 'id with pseudo class',
    },
    {
      query: '#b:prod[name=b]',
      idCounter: 1,
      commonCounter: 2,
      description: 'id with pseudo class and attribute',
    },
  ]

  for (const {
    query: queryStr,
    idCounter,
    commonCounter,
    description,
  } of specificityTestCases) {
    const result = await query.search(queryStr, mockSearchOptions)
    t.strictSame(
      {
        idCounter: result.specificity.idCounter,
        commonCounter: result.specificity.commonCounter,
      },
      { idCounter, commonCounter },
      `specificity for "${queryStr}" - ${description}`,
    )
  }
})

t.test('specificitySort', async t => {
  // Create test QueryResponse objects with different specificity values
  const responses: QueryResponse[] = [
    {
      edges: [],
      nodes: [],
      importers: [],
      comment: 'First response (id:0, common:1)',
      specificity: { idCounter: 0, commonCounter: 1 },
    },
    {
      edges: [],
      nodes: [],
      importers: [],
      comment: 'Second response (id:2, common:0)',
      specificity: { idCounter: 2, commonCounter: 0 },
    },
    {
      edges: [],
      nodes: [],
      importers: [],
      comment: 'Third response (id:1, common:3)',
      specificity: { idCounter: 1, commonCounter: 3 },
    },
    {
      edges: [],
      nodes: [],
      importers: [],
      comment: 'Fourth response (id:1, common:2)',
      specificity: { idCounter: 1, commonCounter: 2 },
    },
    {
      edges: [],
      nodes: [],
      importers: [],
      comment: 'Fifth response (id:0, common:0)',
      specificity: { idCounter: 0, commonCounter: 0 },
    },
  ]

  const sortedResponses = Query.specificitySort(responses)

  // Check that the order is correct based on specificity rules
  t.strictSame(
    sortedResponses.map(r => r.comment),
    [
      'Second response (id:2, common:0)', // Highest idCounter (2)
      'Third response (id:1, common:3)', // Next idCounter (1) with higher commonCounter (3)
      'Fourth response (id:1, common:2)', // Same idCounter (1) with lower commonCounter (2)
      'First response (id:0, common:1)', // Lowest idCounter (0) with higher commonCounter (1)
      'Fifth response (id:0, common:0)', // Lowest idCounter (0) with lowest commonCounter (0)
    ],
    'should sort responses by specificity with higher values first',
  )

  // Test that the original array is not modified
  t.notSame(
    responses.map(r => r.comment),
    sortedResponses.map(r => r.comment),
    'should not modify the original array',
  )

  // Test that the sort is stable (preserves original order for equal specificity)
  const equalSpecificityResponses: QueryResponse[] = [
    {
      edges: [],
      nodes: [],
      importers: [],
      comment: 'First equal response',
      specificity: { idCounter: 1, commonCounter: 1 },
    },
    {
      edges: [],
      nodes: [],
      importers: [],
      comment: 'Second equal response',
      specificity: { idCounter: 1, commonCounter: 1 },
    },
    {
      edges: [],
      nodes: [],
      importers: [],
      comment: 'Third equal response',
      specificity: { idCounter: 1, commonCounter: 1 },
    },
  ]

  const sortedEqualResponses = Query.specificitySort(
    equalSpecificityResponses,
  )

  t.strictSame(
    sortedEqualResponses.map(r => r.comment),
    [
      'First equal response',
      'Second equal response',
      'Third equal response',
    ],
    'should preserve original order for equal specificity values',
  )
})
