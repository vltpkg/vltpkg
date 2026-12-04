import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { asPostcssNodeWithChildren, parse } from '@vltpkg/dss-parser'
import { asSecurityArchiveLike } from '@vltpkg/security-archive'
import { getSimpleGraph } from '../fixtures/graph.ts'
import {
  severity,
  isSeverityKind,
  asSeverityKind,
  parseInternals,
} from '../../src/pseudo/severity.ts'
import type { ParserState } from '../../src/types.ts'

t.test('selects packages with a specific severity kind', async t => {
  const getState = (query: string, graph = getSimpleGraph()) => {
    const ast = parse(query)
    const current = ast.first.first
    const state: ParserState = {
      comment: '',
      current,
      initial: {
        edges: new Set(graph.edges.values()),
        nodes: new Set(graph.nodes.values()),
      },
      partial: {
        edges: new Set(graph.edges.values()),
        nodes: new Set(graph.nodes.values()),
      },
      collect: {
        edges: new Set(),
        nodes: new Set(),
      },
      cancellable: async () => {},
      walk: async i => i,
      securityArchive: asSecurityArchiveLike(
        new Map([
          [
            joinDepIDTuple(['registry', '', 'e@1.0.0']),
            {
              id: joinDepIDTuple(['registry', '', 'e@1.0.0']),
              alerts: [{ type: 'criticalCVE' }],
            },
          ],
          [
            joinDepIDTuple(['registry', '', 'f@1.0.0']),
            {
              id: joinDepIDTuple(['registry', '', 'f@1.0.0']),
              alerts: [{ type: 'cve' }],
            },
          ],
          [
            joinDepIDTuple(['registry', '', 'a@1.0.0']),
            {
              id: joinDepIDTuple(['registry', '', 'a@1.0.0']),
              alerts: [{ type: 'potentialVulnerability' }],
            },
          ],
          [
            joinDepIDTuple(['registry', '', 'b@1.0.0']),
            {
              id: joinDepIDTuple(['registry', '', 'b@1.0.0']),
              alerts: [{ type: 'mildCVE' }],
            },
          ],
        ]),
      ),
      importers: new Set(graph.importers),
      retries: 0,
      signal: new AbortController().signal,
      specificity: { idCounter: 0, commonCounter: 0 },
    }
    return state
  }

  await t.test(
    'filter out any node that does not have the severity alert',
    async t => {
      const res = await severity(getState(':severity("critical")'))
      t.strictSame(
        [...res.partial.nodes].map(n => n.name),
        ['e'],
        'should select only packages with the specified severity alert',
      )
      t.matchSnapshot({
        nodes: [...res.partial.nodes].map(n => n.name),
        edges: [...res.partial.edges].map(e => e.name),
      })
    },
  )

  await t.test('filter using numbered param', async t => {
    const res = await severity(getState(':severity(0)'))
    t.strictSame(
      [...res.partial.nodes].map(n => n.name),
      ['e'],
      'should select only packages with the specified severity alert',
    )
    t.matchSnapshot({
      nodes: [...res.partial.nodes].map(n => n.name),
      edges: [...res.partial.edges].map(e => e.name),
    })
  })

  await t.test('filter out using unquoted param', async t => {
    const res = await severity(getState(':severity(high)'))
    t.strictSame(
      [...res.partial.nodes].map(n => n.name),
      ['f'],
      'should select only packages with the specified severity alert',
    )
    t.matchSnapshot({
      nodes: [...res.partial.nodes].map(n => n.name),
      edges: [...res.partial.edges].map(e => e.name),
    })
  })

  await t.test(
    'greater than comparator with number (unquoted)',
    async t => {
      const res = await severity(getState(':severity(>1)'))
      t.strictSame(
        [...res.partial.nodes].map(n => n.name).sort(),
        ['a', 'b'],
        'should select packages with severity greater than high/1',
      )
      t.matchSnapshot({
        nodes: [...res.partial.nodes].map(n => n.name).sort(),
        edges: [...res.partial.edges].map(e => e.name).sort(),
      })
    },
  )

  await t.test(
    'less than comparator with number (quoted)',
    async t => {
      const res = await severity(getState(':severity("<2")'))
      t.strictSame(
        [...res.partial.nodes].map(n => n.name).sort(),
        ['e', 'f'],
        'should select packages with severity less than medium/2',
      )
      t.matchSnapshot({
        nodes: [...res.partial.nodes].map(n => n.name).sort(),
        edges: [...res.partial.edges].map(e => e.name).sort(),
      })
    },
  )

  await t.test(
    'greater than or equal to comparator with number (quoted)',
    async t => {
      const res = await severity(getState(':severity(">=2")'))
      t.strictSame(
        [...res.partial.nodes].map(n => n.name).sort(),
        ['a', 'b'],
        'should select packages with severity greater than or equal to medium/2',
      )
      t.matchSnapshot({
        nodes: [...res.partial.nodes].map(n => n.name).sort(),
        edges: [...res.partial.edges].map(e => e.name).sort(),
      })
    },
  )

  await t.test(
    'less than or equal to comparator with number (unquoted)',
    async t => {
      const res = await severity(getState(':severity(<=1)'))
      t.strictSame(
        [...res.partial.nodes].map(n => n.name).sort(),
        ['e', 'f'],
        'should select packages with severity less than or equal to high/1',
      )
      t.matchSnapshot({
        nodes: [...res.partial.nodes].map(n => n.name).sort(),
        edges: [...res.partial.edges].map(e => e.name).sort(),
      })
    },
  )

  await t.test(
    'less than or equal to comparator with critical kind (level 0)',
    async t => {
      const res = await severity(getState(':severity(<=critical)'))
      t.strictSame(
        [...res.partial.nodes].map(n => n.name).sort(),
        ['e'],
        'should select only packages with critical severity',
      )
      t.matchSnapshot({
        nodes: [...res.partial.nodes].map(n => n.name).sort(),
        edges: [...res.partial.edges].map(e => e.name).sort(),
      })
    },
  )

  await t.test(
    'greater than comparator with 0 (critical level)',
    async t => {
      const res = await severity(getState(':severity(>0)'))
      t.strictSame(
        [...res.partial.nodes].map(n => n.name).sort(),
        ['a', 'b', 'f'],
        'should select packages with severity less severe than critical',
      )
      t.matchSnapshot({
        nodes: [...res.partial.nodes].map(n => n.name).sort(),
        edges: [...res.partial.edges].map(e => e.name).sort(),
      })
    },
  )

  await t.test('wrong parameter', async t => {
    await t.rejects(
      severity(getState(':severity')),
      { message: /Failed to parse :severity selector/ },
      'should throw an error',
    )
  })
})

t.test('missing security archive', async t => {
  const getState = (query: string) => {
    const ast = parse(query)
    const current = ast.first.first
    const state: ParserState = {
      comment: '',
      current,
      initial: {
        edges: new Set(),
        nodes: new Set(),
      },
      partial: {
        edges: new Set(),
        nodes: new Set(),
      },
      collect: {
        edges: new Set(),
        nodes: new Set(),
      },
      cancellable: async () => {},
      walk: async i => i,
      securityArchive: undefined,
      importers: new Set(),
      retries: 0,
      signal: new AbortController().signal,
      specificity: { idCounter: 0, commonCounter: 0 },
    }
    return state
  }

  await t.rejects(
    severity(getState(':severity(critical)')),
    { message: /Missing security archive/ },
    'should throw an error',
  )
})

t.test('isSeverityKind', async t => {
  t.ok(
    isSeverityKind('critical'),
    'should return true for valid severity kinds',
  )
  t.notOk(
    isSeverityKind('invalid'),
    'should return false for invalid severity kinds',
  )
})

t.test('asSeverityKind', async t => {
  t.equal(
    asSeverityKind('critical'),
    'critical',
    'should return the severity kind',
  )
  t.throws(
    () => asSeverityKind('invalid'),
    { message: /Expected a valid severity kind/ },
    'should throw an error for invalid severity kinds',
  )
})

t.test('parseInternals', async t => {
  const testParseInternals = (query: string) => {
    const ast = parse(query)
    return parseInternals(
      asPostcssNodeWithChildren(ast.first.first).nodes,
    )
  }

  t.strictSame(
    testParseInternals(':severity(critical)'),
    { kind: 'critical', comparator: undefined },
    'should parse exact severity kind',
  )

  t.strictSame(
    testParseInternals(':severity(>medium)'),
    { kind: 'medium', comparator: '>' },
    'should parse severity kind with > comparator',
  )

  t.strictSame(
    testParseInternals(':severity(<high)'),
    { kind: 'high', comparator: '<' },
    'should parse severity kind with < comparator',
  )

  t.strictSame(
    testParseInternals(':severity(>=2)'),
    { kind: '2', comparator: '>=' },
    'should parse severity kind with >= comparator',
  )

  t.strictSame(
    testParseInternals(':severity(<=low)'),
    { kind: 'low', comparator: '<=' },
    'should parse severity kind with <= comparator',
  )

  t.throws(
    () => testParseInternals(':severity'),
    { message: /Missing severity kind parameter/ },
    'should throw for missing parameter',
  )

  t.throws(
    () => testParseInternals(':severity(>invalid)'),
    {
      message: /Expected a valid severity kind or number between 0-3/,
    },
    'should throw for invalid kind with comparator',
  )

  t.throws(
    () => testParseInternals(':severity(>4)'),
    {
      message: /Expected a valid severity kind or number between 0-3/,
    },
    'should throw for out of range number with comparator',
  )
})

t.test('grades from the alert severity field', async t => {
  // The fixtures above carry a type and no `severity`, so they exercise
  // the type-name fallback. These carry a `severity`, which is the axis
  // the feed actually grades on: it sends `mediumCVE` and `highCVE`,
  // which no type-name mapping covers, so matching on type alone made
  // those findings unselectable.
  const getState = (
    query: string,
    alerts: Record<string, unknown[]>,
    graph = getSimpleGraph(),
  ) => {
    const ast = parse(query)
    const current = ast.first.first
    const state: ParserState = {
      comment: '',
      current,
      initial: {
        edges: new Set(graph.edges.values()),
        nodes: new Set(graph.nodes.values()),
      },
      partial: {
        edges: new Set(graph.edges.values()),
        nodes: new Set(graph.nodes.values()),
      },
      collect: { edges: new Set(), nodes: new Set() },
      cancellable: async () => {},
      walk: async i => i,
      importers: new Set(),
      retries: 0,
      signal: new AbortController().signal,
      specificity: { idCounter: 0, commonCounter: 0 },
      securityArchive: asSecurityArchiveLike(
        new Map(
          Object.entries(alerts).map(([name, list]) => {
            const id = joinDepIDTuple(['registry', '', name])
            return [id, { id, alerts: list }]
          }),
        ),
      ),
    }
    return state
  }

  const names = (res: ParserState) =>
    [...res.partial.nodes].map(n => n.name).sort()

  await t.test('matches mediumCVE via its severity', async t => {
    const res = await severity(
      getState(':severity(medium)', {
        'e@1.0.0': [
          {
            type: 'mediumCVE',
            severity: 'middle',
            category: 'vulnerability',
          },
        ],
      }),
    )
    t.strictSame(
      names(res),
      ['e'],
      'middle is the wire spelling of medium',
    )
  })

  await t.test('matches highCVE via its severity', async t => {
    const res = await severity(
      getState(':severity(high)', {
        'f@1.0.0': [
          {
            type: 'highCVE',
            severity: 'high',
            category: 'vulnerability',
          },
        ],
      }),
    )
    t.strictSame(names(res), ['f'])
  })

  await t.test(
    'mediumCVE is reachable by comparator, as audit queries it',
    async t => {
      const res = await severity(
        getState(':severity(<=medium)', {
          'e@1.0.0': [
            {
              type: 'mediumCVE',
              severity: 'middle',
              category: 'vulnerability',
            },
          ],
        }),
      )
      t.strictSame(
        names(res),
        ['e'],
        'previously unselectable, so audit never discovered it',
      )
    },
  )

  await t.test(
    'the severity field wins over the type name',
    async t => {
      const res = await severity(
        getState(':severity(low)', {
          // type says critical, the feed graded it low
          'e@1.0.0': [
            {
              type: 'criticalCVE',
              severity: 'low',
              category: 'vulnerability',
            },
          ],
        }),
      )
      t.strictSame(names(res), ['e'])
    },
  )

  await t.test(
    'does not select non-vulnerability alerts',
    async t => {
      const res = await severity(
        getState(':severity(high)', {
          'e@1.0.0': [
            {
              type: 'networkAccess',
              severity: 'high',
              category: 'supplyChainRisk',
            },
          ],
        }),
      )
      t.strictSame(
        names(res),
        [],
        'a capability alert is not a severity finding',
      )
    },
  )

  await t.test('an empty level selects nothing', async t => {
    const alerts = {
      'e@1.0.0': [
        { type: 'networkAccess', category: 'supplyChainRisk' },
      ],
      'f@1.0.0': [{ type: 'criticalCVE', severity: 'critical' }],
    }
    for (const query of [':severity("")', ':severity(">")']) {
      t.strictSame(
        names(await severity(getState(query, alerts))),
        [],
        query,
      )
    }
  })
})
