import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { asSecurityArchiveLike } from '@vltpkg/security-archive'
import { getSimpleGraph } from '../fixtures/graph.ts'
import type { ParserState } from '../../src/types.ts'
import { parse } from '../../src/parser.ts'
import { abandoned } from '../../src/pseudo/abandoned.ts'
import { debug } from '../../src/pseudo/debug.ts'
import { deprecated } from '../../src/pseudo/deprecated.ts'
import { dynamic } from '../../src/pseudo/dynamic.ts'
import { entropic } from '../../src/pseudo/entropic.ts'
import { env } from '../../src/pseudo/env.ts'
import { evalParser } from '../../src/pseudo/eval.ts'
import { fs } from '../../src/pseudo/fs.ts'
import { minified } from '../../src/pseudo/minified.ts'
import { nativeParser } from '../../src/pseudo/native.ts'
import { network } from '../../src/pseudo/network.ts'
import { obfuscated } from '../../src/pseudo/obfuscated.ts'
import { shell } from '../../src/pseudo/shell.ts'
import { shrinkwrap } from '../../src/pseudo/shrinkwrap.ts'
import { suspicious } from '../../src/pseudo/suspicious.ts'
import { tracker } from '../../src/pseudo/tracker.ts'
import { trivial } from '../../src/pseudo/trivial.ts'
import { undesirable } from '../../src/pseudo/undesirable.ts'
import { unknown } from '../../src/pseudo/unknown.ts'
import { unmaintained } from '../../src/pseudo/unmaintained.ts'
import { unpopular } from '../../src/pseudo/unpopular.ts'
import { unstable } from '../../src/pseudo/unstable.ts'

// selector, the alert type it filters on, and its parser
const selectors: [
  string,
  string,
  (state: ParserState) => Promise<ParserState>,
][] = [
  ['abandoned', 'missingAuthor', abandoned],
  ['debug', 'debugAccess', debug],
  ['deprecated', 'deprecated', deprecated],
  ['dynamic', 'dynamicRequire', dynamic],
  ['entropic', 'highEntropyStrings', entropic],
  ['env', 'envVars', env],
  ['eval', 'usesEval', evalParser],
  ['fs', 'filesystemAccess', fs],
  ['minified', 'minifiedFile', minified],
  ['native', 'hasNativeCode', nativeParser],
  ['network', 'networkAccess', network],
  ['obfuscated', 'obfuscatedFile', obfuscated],
  ['shell', 'shellAccess', shell],
  ['shrinkwrap', 'shrinkwrap', shrinkwrap],
  ['suspicious', 'suspiciousStarActivity', suspicious],
  ['tracker', 'telemetry', tracker],
  ['trivial', 'trivialPackage', trivial],
  ['undesirable', 'troll', undesirable],
  ['unknown', 'newAuthor', unknown],
  ['unmaintained', 'unmaintained', unmaintained],
  ['unpopular', 'unpopularPackage', unpopular],
  ['unstable', 'unstableOwnership', unstable],
]

// e@1.0.0 gets the alert; no alert type means no security archive
const getState = (query: string, alertType?: string) => {
  const graph = getSimpleGraph()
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
    securityArchive:
      alertType ?
        asSecurityArchiveLike(
          new Map([
            [
              joinDepIDTuple(['registry', '', 'e@1.0.0']),
              { alerts: [{ type: alertType }] },
            ],
          ]),
        )
      : undefined,
    importers: new Set(graph.importers),
    retries: 0,
    signal: new AbortController().signal,
    specificity: { idCounter: 0, commonCounter: 0 },
  }
  return state
}

for (const [selector, alertType, parser] of selectors) {
  t.test(`:${selector}`, async t => {
    const res = await parser(getState(`:${selector}`, alertType))
    t.strictSame(
      [...res.partial.nodes].map(n => n.name),
      ['e'],
      `should select only packages with the ${alertType} alert`,
    )
    t.matchSnapshot({
      nodes: [...res.partial.nodes].map(n => n.name),
      edges: [...res.partial.edges].map(e => e.name),
    })
    await t.rejects(
      parser(getState(`:${selector}`)),
      { message: /Missing security archive/ },
      'should throw without a security archive',
    )
  })
}
