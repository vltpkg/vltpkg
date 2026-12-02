import type { DepID } from '@vltpkg/dep-id'
import { resolvedCommit } from '../git-pin.ts'
import {
  LockfileNodeFlagBrotli,
  LockfileNodeFlagDev,
  LockfileNodeFlagOptional,
} from '../lockfile/types.ts'
import type { LockfileNode } from '../lockfile/types.ts'
import type { Node } from '../node.ts'
import { stable } from './complete.ts'
import {
  byCodeUnit,
  identityOf,
  identityOfID,
  refOf,
} from './identity.ts'
import type {
  ContentChange,
  ContentField,
  ContentMember,
  LockfileSide,
  PackageRef,
} from './types.ts'

/** One field of a record that differs, with its two values. */
export type FieldChange = {
  field: ContentField
  from?: unknown
  to?: unknown
  storedOnly?: true
}

export const KNOWN_FLAGS =
  LockfileNodeFlagOptional |
  LockfileNodeFlagDev |
  LockfileNodeFlagBrotli

/** the fields whose values are the cause, held once by their group */
const CAUSES = new Set<ContentField>([
  'origin',
  'format',
  'dev',
  'optional',
  'flags',
])

export const formatOf = (flags: number) =>
  flags & LockfileNodeFlagBrotli ? 'tar.br' : 'tgz'

/**
 * A registry tarball url cut where the package's own part starts
 * (`/<name>/-/`, a scoped name also with `%2f`), else after its last
 * `/`: the origin before the cut, the file after it without its
 * extension, and the format the extension names.
 */
export const tarball = (url: string, name: string) => {
  const ext = /\.(tgz|tar\.gz|tar\.br)$/.exec(url)
  const bare = ext ? url.slice(0, ext.index) : url
  const at =
    [name, name.replace('/', '%2f'), name.replace('/', '%2F')]
      .map(n => bare.lastIndexOf(`/${n}/-/`))
      .find(i => i >= 0) ?? bare.lastIndexOf('/')
  return {
    origin: bare.slice(0, at + 1),
    file: bare.slice(at + 1),
    format:
      !ext ? undefined
      : ext[1] === 'tar.br' ? 'tar.br'
      : 'tgz',
  }
}

/**
 * What differs between the records of one id on two sides. Stored
 * values are compared, except for the url: that is the one each side
 * loads, stored or rebuilt from the id and the side's own options.
 * `storedOnly` marks a field whose two values load to the same thing.
 */
export const compareContent = (
  x: Node,
  xt: LockfileNode,
  y: Node,
  yt: LockfileNode,
): FieldChange[] => {
  const changes: FieldChange[] = []
  const add = (
    field: ContentField,
    from: unknown,
    to: unknown,
    storedOnly = false,
  ) => {
    const a = from ?? undefined
    const b = to ?? undefined
    if (stable(a) === stable(b)) return
    changes.push({
      field,
      ...(a === undefined ? undefined : { from: ordered(a) }),
      ...(b === undefined ? undefined : { to: ordered(b) }),
      ...(storedOnly ? { storedOnly: true } : undefined),
    })
  }

  // dev, optional and Brotli bits; anything else is a `flags` change
  const bits = (flags: unknown) => Number(flags) | 0
  const xf = bits(xt[0])
  const yf = bits(yt[0])
  const dev = LockfileNodeFlagDev
  const optional = LockfileNodeFlagOptional
  add('dev', !!(xf & dev), !!(yf & dev))
  add('optional', !!(xf & optional), !!(yf & optional))
  add('format', formatOf(xf), formatOf(yf))
  if ((xf ^ yf) & ~KNOWN_FLAGS || xt[0] !== xf || yt[0] !== yf) {
    add('flags', xt[0], yt[0])
  }

  add('name', xt[1], yt[1])
  add('integrity', xt[2], yt[2])

  const xu = x.resolved
  const yu = y.resolved
  const { kind, name } = identityOf(x)
  if (xu === yu) {
    add('resolved', xt[3], yt[3], true)
  } else if (kind === 'registry' && xu && yu) {
    const xa = tarball(xu, name)
    const ya = tarball(yu, name)
    add('origin', xa.origin, ya.origin)
    // an extension that follows the format bit is the `format` change
    const follows =
      formatOf(xf) !== formatOf(yf) &&
      xa.file === ya.file &&
      xa.format === formatOf(xf) &&
      ya.format === formatOf(yf)
    if (
      !follows &&
      xu.slice(xa.origin.length) !== yu.slice(ya.origin.length)
    ) {
      add('resolved', xu, yu)
    }
  } else {
    if (kind === 'git') {
      add('commit', resolvedCommit(xu), resolvedCommit(yu))
    }
    add('resolved', xu, yu)
  }

  add('location', xt[4], yt[4])
  add('platform', xt[7], yt[7])
  add(
    'bins',
    xt[8],
    yt[8],
    stable(plainBins(xt[8])) === stable(plainBins(yt[8])),
  )
  add('typeTarget', xt[10], yt[10], x.typeTarget === y.typeTarget)
  return changes
}

/** Two instances of one version under other ids, compared. */
export type ComparedPair = {
  base: Node
  head: Node
  changes: FieldChange[]
}

/**
 * The content changes of the ids on both sides, and of `pairs`,
 * grouped by cause. A record is compared when its tuple differs or it
 * loads another url.
 */
export const diffContent = (
  base: LockfileSide,
  head: LockfileSide,
  pairs: ComparedPair[] = [],
): ContentChange[] => {
  const groups = new Map<
    string,
    { order: string[]; group: ContentChange }
  >()
  const compared = pairs.map(
    ({
      base: x,
      head: y,
      changes,
    }): [ContentMember, FieldChange[]] => [
      { ...refOf(x), base: x.id, head: y.id },
      changes,
    ],
  )
  const headNodes = head.data.nodes as Record<string, LockfileNode>
  for (const [id, xt] of Object.entries(base.data.nodes)) {
    const yt =
      Object.hasOwn(headNodes, id) ? headNodes[id] : undefined
    const x = base.graph.nodes.get(id as DepID)
    const y = head.graph.nodes.get(id as DepID)
    // an importer's record is not read
    if (!yt || !x || !y || x.importer) continue
    if (stable(xt) === stable(yt) && x.resolved === y.resolved) {
      continue
    }
    compared.push([
      { ...memberOf(x, y), id: x.id },
      compareContent(x, xt, y, yt),
    ])
  }
  for (const [member, changes] of compared) {
    for (const c of changes) {
      const { field, storedOnly, ...values } = c
      const change =
        !('from' in values) ? 'added'
        : !('to' in values) ? 'removed'
        : 'changed'
      const shared = CAUSES.has(field)
      const order = [
        field,
        change,
        (shared && stable(values.from)) || '',
        (shared && stable(values.to)) || '',
        storedOnly ? 'storedOnly' : '',
      ]
      const key = JSON.stringify(order)
      let entry = groups.get(key)
      if (!entry) {
        entry = {
          order,
          group: {
            field,
            change,
            ...(shared ? values : undefined),
            ...(storedOnly ? { storedOnly } : undefined),
            members: [],
          },
        }
        groups.set(key, entry)
      }
      entry.group.members.push({
        ...member,
        ...(shared ? undefined : values),
      })
    }
  }
  const at = (m: ContentMember) =>
    'id' in m ? m.id : `${m.base} ${m.head}`
  return [...groups.values()]
    .sort((a, b) =>
      a.order.reduce(
        (r, v, i) => r || byCodeUnit(v, String(b.order[i])),
        0,
      ),
    )
    .map(({ group }) => {
      group.members.sort((a, b) => byCodeUnit(at(a), at(b)))
      return group
    })
}

/** the package of a record; a git pin that moved, by its committish */
const memberOf = (x: Node, y: Node): PackageRef => {
  const ref = refOf(x)
  return ref.version === refOf(y).version ?
      ref
    : { ...ref, version: identityOfID(x.id).version }
}

/** a copy with sorted keys, so the result does not follow the input */
export const ordered = <T>(v: T): T =>
  v && typeof v === 'object' ?
    (JSON.parse(String(stable(v))) as T)
  : v

/** bin paths without a leading `./`, which name the same file */
const plainBins = (bins: unknown) =>
  bins && typeof bins === 'object' ?
    Object.fromEntries(
      Object.entries(bins).map(([k, v]) => [
        k,
        typeof v === 'string' ? v.replace(/^\.\//, '') : v,
      ]),
    )
  : bins
