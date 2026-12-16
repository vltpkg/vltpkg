import type { DepID, DepIDTuple } from '@vltpkg/dep-id'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { PackageInfoClient } from '@vltpkg/package-info'
import type { SpecOptions } from '@vltpkg/spec'
import { unload } from '@vltpkg/vlt-json'
import {
  defaultGitHostArchives,
  defaultGitHosts,
  getOptions,
  Spec,
} from '@vltpkg/spec'
import { PackageJson } from '@vltpkg/package-json'
import { PathScurry } from 'path-scurry'
import t from 'tap'
import type { LockfileNode } from '../../src/index.ts'
import { asDependency } from '../../src/dependencies.ts'
import { Graph } from '../../src/graph.ts'
import { appendNodes } from '../../src/ideal/append-nodes.ts'
import { save } from '../../src/lockfile/save.ts'
import {
  diffLockfileOptions,
  diffStoredOptions,
  load,
  loadData,
  loadHidden,
  loadObject,
} from '../../src/lockfile/load.ts'
import { loadEdges } from '../../src/lockfile/load-edges.ts'
import { lockfileRegistryAliases } from '../../src/lockfile/types.ts'
import type {
  LockfileData,
  LockfileEdgeKey,
  LockfileEdges,
  LockfileEdgeValue,
} from '../../src/lockfile/types.ts'
import { objectLikeOutput } from '../../src/visualization/object-like-output.ts'

t.cleanSnapshot = s =>
  s.replace(
    /^(\s+)"projectRoot": ".*"/gm,
    '$1"projectRoot": "{ROOT}"',
  )

const configData = {
  registry: 'https://registry.npmjs.org/',
  registries: {
    npm: 'https://registry.npmjs.org/',
    custom: 'http://example.com',
  },
} satisfies SpecOptions

const mainManifest = {
  name: 'my-project',
  version: '1.0.0',
}

const edgeKey = (from: DepIDTuple, to: string): LockfileEdgeKey =>
  `${joinDepIDTuple(from)} ${to}`

t.test('load', async t => {
  // split these out to verify TS will complain about them.
  // otherwise it stops at the first '': '' type error in the object.
  //@ts-expect-error
  const spaceKey: LockfileEdgeKey = ' '
  //@ts-expect-error
  const spaceVal: LockfileEdgeValue = ' '
  const edges: LockfileEdges = {
    [edgeKey(['file', '.'], 'linked')]:
      'prod file:./linked ' + joinDepIDTuple(['file', 'linked']),
    // a spec with spaces, verify it doesn't get confused
    [edgeKey(['file', '.'], 'foo')]:
      'prod ^1.0.0 || 1.2.3 ||  2.3.4 ' +
      joinDepIDTuple(['registry', '', 'foo@1.0.0']),
    [edgeKey(['file', '.'], 'bar')]:
      'prod ^1.0.0 ' + joinDepIDTuple(['registry', '', 'bar@1.0.0']),
    [edgeKey(['file', '.'], 'missing')]: 'prod ^1.0.0 MISSING',
    [edgeKey(['registry', '', 'bar@1.0.0'], 'baz')]:
      'prod ^1.0.0 ' + joinDepIDTuple(['registry', '', 'baz@1.0.0']),
    //@ts-expect-error
    '': '',
    [spaceKey]: spaceVal,
  }
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {
      registries: {
        custom: 'https://registry.example.com',
      },
    },
    nodes: {
      [joinDepIDTuple(['file', '.'])]: [0, 'my-project'],
      [joinDepIDTuple(['file', 'linked'])]: [0, 'linked'],
      [joinDepIDTuple(['registry', '', 'foo@1.0.0'])]: [
        0,
        'foo',
        'sha512-6/mh1E2u2YgEsCHdY0Yx5oW+61gZU+1vXaoiHHrpKeuRNNgFvS+/jrwHiQhB5apAf5oB7UB7E19ol2R2LKH8hQ==',
      ],
      [joinDepIDTuple(['registry', '', 'bar@1.0.0'])]: [
        0,
        'bar',
        'sha512-6/deadbeef==',
        'https://registry.example.com/bar/-/bar-1.0.0.tgz',
      ],
      [joinDepIDTuple(['registry', '', 'baz@1.0.0'])]: [
        0,
        'baz',
        null,
        null,
        './node_modules/.pnpm/baz@1.0.0/node_modules/baz',
      ],
    } as Record<DepID, LockfileNode>,
    edges,
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': '{}',
  })
  t.chdir(projectRoot)
  unload('project')

  const graph = load({
    ...configData,
    projectRoot,
    mainManifest,
  })
  t.equal(
    graph.nodes.get(joinDepIDTuple(['registry', '', 'bar@1.0.0']))
      ?.resolvedFromLockfile,
    true,
    'integrity+resolved from lockfile',
  )
  t.equal(
    graph.nodes.get(joinDepIDTuple(['registry', '', 'foo@1.0.0']))
      ?.resolvedFromLockfile,
    false,
    'integrity without resolved is not lockfile-verified',
  )
  t.matchSnapshot(objectLikeOutput(graph))
})

t.test('local tarballs load into the store', async t => {
  const dir = joinDepIDTuple(['file', 'linked'])
  const tgz = joinDepIDTuple(['file', 'tp-1.0.0.tgz'])
  const gone = joinDepIDTuple(['file', 'gone'])
  const goneTgz = joinDepIDTuple(['file', 'gone-1.0.0.tgz'])
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {},
    nodes: {
      [joinDepIDTuple(['file', '.'])]: [0, 'my-project'],
      [dir]: [0, 'linked'],
      [tgz]: [0, 'tp'],
      [gone]: [0, 'gone'],
      [goneTgz]: [0, 'gone-tp'],
    } as Record<DepID, LockfileNode>,
    edges: {
      [edgeKey(['file', '.'], 'linked')]: 'prod file:./linked ' + dir,
      [edgeKey(['file', '.'], 'tp')]:
        'prod file:./tp-1.0.0.tgz ' + tgz,
      [edgeKey(['file', '.'], 'gone')]: 'prod file:./gone ' + gone,
      [edgeKey(['file', '.'], 'gone-tp')]:
        'prod file:./gone-1.0.0.tgz ' + goneTgz,
    } as LockfileEdges,
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': '{}',
    linked: {
      'package.json': JSON.stringify({
        name: 'linked',
        version: '1.0.0',
      }),
    },
    'tp-1.0.0.tgz': 'tarball',
  })
  t.chdir(projectRoot)
  unload('project')

  const graph = load({
    ...configData,
    projectRoot,
    mainManifest,
  })
  t.equal(
    graph.nodes.get(dir)?.location,
    'linked',
    'a directory is linked in place',
  )
  t.equal(
    graph.nodes.get(tgz)?.location,
    `./node_modules/.vlt/${tgz}/node_modules/tp`,
    'a tarball is extracted into the store',
  )
  t.equal(graph.nodes.get(tgz)?.inVltStore(), true)
  t.equal(
    graph.nodes.get(gone)?.location,
    'gone',
    'a missing directory is linked in place',
  )
  t.equal(
    graph.nodes.get(goneTgz)?.location,
    `./node_modules/.vlt/${goneTgz}/node_modules/gone-tp`,
    'a missing tarball goes to the store, by its extension',
  )
})

t.test('loadHidden', async t => {
  // split these out to verify TS will complain about them.
  // otherwise it stops at the first '': '' type error in the object.
  //@ts-expect-error
  const spaceKey: LockfileEdgeKey = ' '
  //@ts-expect-error
  const spaceVal: LockfileEdgeValue = ' '
  const edges: LockfileEdges = {
    [edgeKey(['file', '.'], 'linked')]:
      'prod file:./linked ' + joinDepIDTuple(['file', 'linked']),
    // a spec with spaces, verify it doesn't get confused
    [edgeKey(['file', '.'], 'foo')]:
      'prod ^1.0.0 || 1.2.3 ||  2.3.4 ' +
      joinDepIDTuple(['registry', '', 'foo@1.0.0']),
    [edgeKey(['file', '.'], 'bar')]:
      'prod ^1.0.0 ' + joinDepIDTuple(['registry', '', 'bar@1.0.0']),
    [edgeKey(['file', '.'], 'missing')]: 'prod ^1.0.0 MISSING',
    [edgeKey(['registry', '', 'bar@1.0.0'], 'baz')]:
      'prod ^1.0.0 ' + joinDepIDTuple(['registry', '', 'baz@1.0.0']),
    //@ts-expect-error
    '': '',
    [spaceKey]: spaceVal,
  }
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {
      registries: {
        custom: 'https://registry.example.com',
      },
    },
    nodes: {
      [joinDepIDTuple(['file', '.'])]: [
        0,
        'my-project',
        // integrity
        null,
        // resolved
        null,
        // location
        null,
        // manifest
        {
          name: 'my-project',
          version: '1.0.0',
          // placeholder: add additional fields as needed for test
        },
      ],
      [joinDepIDTuple(['file', 'linked'])]: [
        0,
        'linked',
        null,
        null,
        null,
        {
          name: 'linked',
          version: '1.0.0',
        },
      ],
      [joinDepIDTuple(['registry', '', 'foo@1.0.0'])]: [
        0,
        'foo',
        'sha512-6/mh1E2u2YgEsCHdY0Yx5oW+61gZU+1vXaoiHHrpKeuRNNgFvS+/jrwHiQhB5apAf5oB7UB7E19ol2R2LKH8hQ==',
        null,
        null,
        {
          name: 'foo',
          version: '1.0.0',
        },
      ],
      [joinDepIDTuple(['registry', '', 'bar@1.0.0'])]: [
        0,
        'bar',
        'sha512-6/deadbeef==',
        'https://registry.example.com/bar/-/bar-1.0.0.tgz',
        null,
        {
          name: 'bar',
          version: '1.0.0',
        },
      ],
      [joinDepIDTuple(['registry', '', 'baz@1.0.0'])]: [
        0,
        'baz',
        null,
        null,
        './node_modules/.pnpm/baz@1.0.0/node_modules/baz',
        {
          name: 'baz',
          version: '1.0.0',
        },
      ],
    } as Record<DepID, LockfileNode>,
    edges,
  }
  const projectRoot = t.testdir({
    'vlt.json': '{}',
    node_modules: {
      '.vlt-lock.json': JSON.stringify(lockfileData),
    },
  })
  t.chdir(projectRoot)
  unload('project')

  const graph = loadHidden({
    ...configData,
    projectRoot,
    mainManifest,
  })
  t.equal(
    graph.nodes.get(joinDepIDTuple(['registry', '', 'bar@1.0.0']))
      ?.resolvedFromLockfile,
    true,
    'integrity+resolved from hidden lockfile',
  )
  t.equal(
    graph.nodes.get(joinDepIDTuple(['registry', '', 'foo@1.0.0']))
      ?.resolvedFromLockfile,
    false,
    'integrity without resolved is not lockfile-verified',
  )
  t.matchSnapshot(objectLikeOutput(graph))
})

t.test('workspaces', async t => {
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {
      registries: {
        custom: 'http://example.com',
      },
    },
    nodes: {
      [joinDepIDTuple(['file', '.'])]: [0, 'my-project'],
      [joinDepIDTuple(['registry', '', 'c@1.0.0'])]: [
        0,
        'c',
        'sha512-6/mh1E2u2YgEsCHdY0Yx5oW+61gZU+1vXaoiHHrpKeuRNNgFvS+/jrwHiQhB5apAf5oB7UB7E19ol2R2LKH8hQ==',
      ],
      [joinDepIDTuple(['workspace', 'packages/a'])]: [0, 'a'],
      [joinDepIDTuple(['workspace', 'packages/b'])]: [0, 'b'],
    } as Record<DepID, LockfileNode>,
    edges: {
      [edgeKey(['workspace', 'packages/b'], 'c')]:
        'prod ^1.0.0 ' + joinDepIDTuple(['registry', '', 'c@1.0.0']),
    } as LockfileEdges,
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': JSON.stringify({
      workspaces: {
        packages: ['./packages/*'],
      },
    }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.0.0',
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          version: '1.0.0',
          dependencies: {
            c: '^1.0.0',
          },
        }),
      },
    },
  })
  t.chdir(projectRoot)
  unload('project')

  const graph = load({
    ...configData,
    projectRoot,
    mainManifest,
  })
  t.matchSnapshot(objectLikeOutput(graph))
})

t.test('unknown dep type', async t => {
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {},
    nodes: {
      [joinDepIDTuple(['file', '.'])]: [0, 'my-project'],
      [joinDepIDTuple(['registry', '', 'foo@1.0.0'])]: [
        0,
        'foo',
        'sha512-6/mh1E2u2YgEsCHdY0Yx5oW+61gZU+1vXaoiHHrpKeuRNNgFvS+/jrwHiQhB5apAf5oB7UB7E19ol2R2LKH8hQ==',
      ],
    } as Record<DepID, LockfileNode>,
    edges: {
      [edgeKey(['file', '.'], 'foo')]:
        'unknown 1.0.0 ' +
        joinDepIDTuple(['registry', '', 'foo@1.0.0']),
    } as LockfileEdges,
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': '{}',
  })
  t.chdir(projectRoot)
  unload('project')

  t.throws(
    () =>
      load({
        ...configData,
        projectRoot,
        mainManifest,
      }),
    /Found unsupported dependency type in lockfile/,
    'should throw a dependency type not found',
  )
})

t.test('invalid dep id in edge', async t => {
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {},
    nodes: {
      [joinDepIDTuple(['file', '.'])]: [0, 'my-project'],
      [joinDepIDTuple(['registry', '', 'foo@1.0.0'])]: [
        0,
        'foo',
        'sha512-6/mh1E2u2YgEsCHdY0Yx5oW+61gZU+1vXaoiHHrpKeuRNNgFvS+/jrwHiQhB5apAf5oB7UB7E19ol2R2LKH8hQ==',
      ],
    } as Record<DepID, LockfileNode>,
    edges: {
      //@ts-expect-error
      'null foo':
        'prod ^1.0.0 ' +
        joinDepIDTuple(['registry', '', 'foo@1.0.0']),
    },
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': '{}',
  })
  t.chdir(projectRoot)
  unload('project')

  t.throws(
    () =>
      load({
        ...configData,
        projectRoot,
        mainManifest,
      }),
    /Expected dep id/,
    'should throw a missing from edge property',
  )
})

t.test('missing edge `from`', async t => {
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {},
    nodes: {
      [joinDepIDTuple(['file', '.'])]: [0, 'my-project'],
      [joinDepIDTuple(['registry', '', 'foo@1.0.0'])]: [
        0,
        'foo',
        'sha512-6/mh1E2u2YgEsCHdY0Yx5oW+61gZU+1vXaoiHHrpKeuRNNgFvS+/jrwHiQhB5apAf5oB7UB7E19ol2R2LKH8hQ==',
      ],
    } as Record<DepID, LockfileNode>,
    edges: {
      [edgeKey(['registry', '', 'bar@1.2.3'], 'foo')]:
        'prod ^1.0.0 ' +
        joinDepIDTuple(['registry', '', 'foo@1.0.0']),
    } as LockfileEdges,
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': '{}',
  })
  t.chdir(projectRoot)
  unload('project')

  t.throws(
    () =>
      load({
        ...configData,
        projectRoot,
        mainManifest,
      }),
    /Edge info missing its `from` node/,
    'should throw a missing from edge property',
  )
})

t.test('load with custom git hosts', async t => {
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {
      'git-hosts': {
        example: 'git+ssh://example.com/$1/$2.git',
      },
      'git-host-archives': {
        example: 'git+ssh://example.com/$1/$2/archive/$3.tar.gz',
      },
    },
    nodes: {
      [joinDepIDTuple(['git', 'example:foo/bar', ''])]: [0, 'foo'],
    } as Record<DepID, LockfileNode>,
    edges: {
      [edgeKey(['file', '.'], 'foo')]:
        'prod example:foo/bar ' +
        joinDepIDTuple(['git', 'example:foo/bar', '']),
    } as LockfileEdges,
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': '{}',
  })
  t.chdir(projectRoot)
  unload('project')

  const graph = load({
    ...configData,
    projectRoot,
    mainManifest,
  })
  t.matchSnapshot(
    objectLikeOutput(graph),
    'should load custom git hosts graph',
  )
  const [edge] = graph.edges
  t.matchSnapshot(
    edge?.spec,
    'should build specs with custom git hosts',
  )
})

t.test('load with custom scope registry', async t => {
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: {
      'scoped-registries': {
        '@myscope': 'http://example.com',
      },
    },
    nodes: {
      [joinDepIDTuple(['registry', '', '@myscope/foo@1.0.0'])]: [
        0,
        '@myscope/foo',
      ],
    } as Record<DepID, LockfileNode>,
    edges: {
      [edgeKey(['file', '.'], '@myscope/foo')]:
        'prod ^1.0.0 ' +
        joinDepIDTuple(['registry', '', '@myscope/foo@1.0.0']),
    } as LockfileEdges,
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': '{}',
  })
  t.chdir(projectRoot)
  unload('project')

  const graph = load({
    ...configData,
    projectRoot,
    mainManifest,
  })
  t.matchSnapshot(
    objectLikeOutput(graph),
    'should load custom scope registry graph',
  )
  const [edge] = graph.edges
  t.matchSnapshot(
    edge?.spec,
    'should build specs with custom scope registry',
  )
})

t.test(
  'option-defined values should overwrite lockfile values',
  async t => {
    const projectRoot = t.testdir({ 'vlt.json': '{}' })
    t.chdir(projectRoot)
    unload('project')
    const mainManifest = { name: 'my-project', version: '1.0.0' }
    const loadOptions = {
      registries: {
        example: 'http://foo',
      },
      mainManifest,
      projectRoot,
    }
    const lockfileData: LockfileData = {
      lockfileVersion: 1,
      options: {
        registry: 'http://example.com',
        registries: {
          example: 'http://bar',
          lorem: 'http://lorem',
        },
      },
      // nodes that use the aliases, so they are saved back
      nodes: {
        [joinDepIDTuple(['registry', 'example', 'foo@1.0.0'])]: [
          0,
          'foo',
        ] satisfies LockfileNode,
        [joinDepIDTuple(['registry', 'lorem', 'bar@1.0.0'])]: [
          0,
          'bar',
        ] satisfies LockfileNode,
      },
      edges: {},
    }
    t.matchSnapshot(
      JSON.stringify(loadObject(loadOptions, lockfileData), null, 2),
      'should overwrite lockfile values with option-defined values',
    )
  },
)

t.test('missing options object', async t => {
  const projectRoot = t.testdir({ 'vlt.json': '{}' })
  t.chdir(projectRoot)
  unload('project')
  const mainManifest = { name: 'my-project', version: '1.0.0' }
  const loadOptions = {
    registries: {
      example: 'http://foo',
    },
    mainManifest,
    projectRoot,
  }
  const lockfileData = {
    lockfileVersion: 1,
    options: {},
    // a node that uses the alias, so it is saved back
    nodes: {
      [joinDepIDTuple(['registry', 'example', 'baz@1.0.0'])]: [
        0,
        'baz',
      ],
    },
    edges: {},
  } as LockfileData
  t.matchSnapshot(
    JSON.stringify(loadObject(loadOptions, lockfileData), null, 2),
    'should be able to parse lockfile without options object',
  )
})

t.test('load with optimization path for large graphs', async t => {
  const nodes: LockfileData['nodes'] = {}
  const edges: LockfileData['edges'] = {}

  // Add root
  const mainDepId = joinDepIDTuple(['file', '.'])
  nodes[mainDepId] = [
    0,
    'my-project',
    null,
    null,
    null,
    {
      name: 'my-project',
      version: '1.0.0',
      dependencies: {},
    },
  ]

  // Add many nodes and edges to trigger optimization code paths (>50)
  for (let i = 0; i < 60; i++) {
    const packageName = `opt-pkg-${i}`
    const depId = joinDepIDTuple([
      'registry',
      '',
      `${packageName}@1.0.${i}`,
    ])

    nodes[depId] = [
      0,
      packageName,
      null,
      null,
      null,
      {
        name: packageName,
        version: `1.0.${i}`,
        dependencies: {},
      },
    ]

    edges[`${mainDepId} ${packageName}`] = `prod ^1.0.${i} ${depId}`
  }

  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: { registry: 'https://registry.npmjs.org/' },
    nodes,
    edges,
  }

  const graph = loadObject(
    {
      projectRoot: t.testdirName,
      mainManifest: {
        name: 'my-project',
        version: '1.0.0',
      },
      packageJson: new PackageJson(),
    },
    lockfileData,
  )

  t.equal(
    graph.nodes.size,
    61,
    'should load all nodes using optimization path',
  )
  t.equal(
    graph.edges.size,
    60,
    'should load all edges using optimization path',
  )

  // Verify optimization was used by checking some nodes exist
  t.ok(graph.nodes.has(mainDepId), 'root node exists')
  t.ok(
    graph.nodes.has(
      joinDepIDTuple(['registry', '', 'opt-pkg-0@1.0.0']),
    ),
    'first optimized node exists',
  )
})

t.test(
  'loadEdges with optimization path for large graphs',
  async t => {
    const edges: LockfileData['edges'] = {}

    // Create a graph with pre-existing nodes
    const graph = new Graph({
      mainManifest: {
        name: 'my-project',
        version: '1.0.0',
      },
      projectRoot: t.testdirName,
    })

    const mainDepId = joinDepIDTuple(['file', '.'])

    // Add many edges to trigger optimization code paths (>50)
    for (let i = 0; i < 60; i++) {
      const packageName = `edge-pkg-${i}`
      const depId = joinDepIDTuple([
        'registry',
        '',
        `${packageName}@1.0.${i}`,
      ])

      // Add nodes to graph first
      graph.addNode(depId, {
        name: packageName,
        version: `1.0.${i}`,
        dependencies: {},
      })

      edges[`${mainDepId} ${packageName}`] = `prod ^1.0.${i} ${depId}`
    }

    // Test direct loadEdges call
    loadEdges(graph, edges, {
      registry: 'https://registry.npmjs.org/',
    })

    t.equal(
      graph.edges.size,
      60,
      'should load all edges using optimization path',
    )

    // Verify some edges exist
    const firstEdge = [...graph.edges][0]
    t.ok(firstEdge, 'first edge exists')
    if (firstEdge) {
      t.equal(
        firstEdge.spec.name,
        'edge-pkg-0',
        'edge has correct spec name',
      )
    }
  },
)

t.test('load platform data for optional dependencies', async t => {
  const projectRoot = t.testdir()
  const packageJson = new PackageJson()

  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: configData,
    nodes: {
      [joinDepIDTuple(['registry', '', 'foo@1.0.0'])]: [
        0,
        'foo',
        null,
        null,
        null,
        null,
        null,
      ] as LockfileNode,
      [joinDepIDTuple(['registry', '', 'bar@1.0.0'])]: [
        1, // optional flag
        'bar',
        null,
        null,
        null,
        null,
        null,
        {
          engines: { node: '>=16' },
          os: 'linux',
          cpu: ['x64'],
        },
      ] as LockfileNode,
      [joinDepIDTuple(['registry', '', 'baz@1.0.0'])]: [
        1, // optional flag
        'baz',
        null,
        null,
        null,
        null,
        null,
        {
          engines: { node: '>=14' },
          os: ['linux', 'darwin'],
          cpu: ['x64', 'arm64'],
        },
      ] as LockfileNode,
    },
    edges: {
      [`${joinDepIDTuple(['file', '.'])} foo`]:
        `prod ^1.0.0 ${joinDepIDTuple(['registry', '', 'foo@1.0.0'])}` as LockfileEdgeValue,
      [`${joinDepIDTuple(['file', '.'])} bar`]:
        `optional ^1.0.0 ${joinDepIDTuple(['registry', '', 'bar@1.0.0'])}` as LockfileEdgeValue,
      [`${joinDepIDTuple(['file', '.'])} baz`]:
        `optional ^1.0.0 ${joinDepIDTuple(['registry', '', 'baz@1.0.0'])}` as LockfileEdgeValue,
    },
  }

  const graph = loadObject(
    {
      ...configData,
      mainManifest,
      projectRoot,
      packageJson,
    },
    lockfileData,
  )

  // Verify nodes are loaded correctly
  const foo = graph.nodes.get(
    joinDepIDTuple(['registry', '', 'foo@1.0.0']),
  )
  t.ok(foo, 'foo node exists')
  t.notOk(foo?.platform, 'foo does not have platform data')
  t.equal(foo?.optional, false, 'foo is not optional')

  const bar = graph.nodes.get(
    joinDepIDTuple(['registry', '', 'bar@1.0.0']),
  )
  t.ok(bar, 'bar node exists')
  t.ok(bar?.platform, 'bar has platform data')
  t.same(
    bar?.platform,
    {
      engines: { node: '>=16' },
      os: 'linux',
      cpu: ['x64'],
    },
    'bar platform data is loaded correctly',
  )
  t.equal(bar?.optional, true, 'bar is optional')

  const baz = graph.nodes.get(
    joinDepIDTuple(['registry', '', 'baz@1.0.0']),
  )
  t.ok(baz, 'baz node exists')
  t.ok(baz?.platform, 'baz has platform data')
  t.same(
    baz?.platform,
    {
      engines: { node: '>=14' },
      os: ['linux', 'darwin'],
      cpu: ['x64', 'arm64'],
    },
    'baz platform data is loaded correctly',
  )
  t.equal(baz?.optional, true, 'baz is optional')
})

t.test('load with peerSetHash in extra parameter', async t => {
  const projectRoot = t.testdir()
  const packageJson = new PackageJson()

  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: configData,
    nodes: {
      // Node with modifier only
      [joinDepIDTuple([
        'registry',
        '',
        'with-modifier@1.0.0',
        ':root > #with-modifier',
      ])]: [
        0,
        'with-modifier',
        null,
        null,
        null,
        { name: 'with-modifier', version: '1.0.0' },
      ] as LockfileNode,
      // Node with peerSetHash only
      [joinDepIDTuple([
        'registry',
        '',
        'with-peer@1.0.0',
        'peer.hash123',
      ])]: [
        0,
        'with-peer',
        null,
        null,
        null,
        { name: 'with-peer', version: '1.0.0' },
      ] as LockfileNode,
      // Node with both modifier and peerSetHash
      [joinDepIDTuple([
        'registry',
        '',
        'with-both@1.0.0',
        ':root > #with-bothpeer.hash456',
      ])]: [
        0,
        'with-both',
        null,
        null,
        null,
        { name: 'with-both', version: '1.0.0' },
      ] as LockfileNode,
      // Node with neither
      [joinDepIDTuple(['registry', '', 'regular@1.0.0'])]: [
        0,
        'regular',
        null,
        null,
        null,
        { name: 'regular', version: '1.0.0' },
      ] as LockfileNode,
    },
    edges: {
      [`${joinDepIDTuple(['file', '.'])} with-modifier`]:
        `prod ^1.0.0 ${joinDepIDTuple(['registry', '', 'with-modifier@1.0.0', ':root > #with-modifier'])}` as LockfileEdgeValue,
      [`${joinDepIDTuple(['file', '.'])} with-peer`]:
        `prod ^1.0.0 ${joinDepIDTuple(['registry', '', 'with-peer@1.0.0', 'peer.hash123'])}` as LockfileEdgeValue,
      [`${joinDepIDTuple(['file', '.'])} with-both`]:
        `prod ^1.0.0 ${joinDepIDTuple(['registry', '', 'with-both@1.0.0', ':root > #with-bothpeer.hash456'])}` as LockfileEdgeValue,
      [`${joinDepIDTuple(['file', '.'])} regular`]:
        `prod ^1.0.0 ${joinDepIDTuple(['registry', '', 'regular@1.0.0'])}` as LockfileEdgeValue,
    },
  }

  const graph = loadObject(
    {
      ...configData,
      mainManifest,
      projectRoot,
      packageJson,
    },
    lockfileData,
  )

  // Verify modifier-only node
  const withModifier = graph.nodes.get(
    joinDepIDTuple([
      'registry',
      '',
      'with-modifier@1.0.0',
      ':root > #with-modifier',
    ]),
  )
  t.ok(withModifier, 'with-modifier node exists')
  t.equal(
    withModifier?.modifier,
    ':root > #with-modifier',
    'has modifier',
  )
  t.notOk(withModifier?.peerSetHash, 'no peerSetHash')

  // Verify peerSetHash-only node
  const withPeer = graph.nodes.get(
    joinDepIDTuple([
      'registry',
      '',
      'with-peer@1.0.0',
      'peer.hash123',
    ]),
  )
  t.ok(withPeer, 'with-peer node exists')
  t.notOk(withPeer?.modifier, 'no modifier')
  t.equal(withPeer?.peerSetHash, 'peer.hash123', 'has peerSetHash')

  // Verify node with both
  const withBoth = graph.nodes.get(
    joinDepIDTuple([
      'registry',
      '',
      'with-both@1.0.0',
      ':root > #with-bothpeer.hash456',
    ]),
  )
  t.ok(withBoth, 'with-both node exists')
  t.equal(withBoth?.modifier, ':root > #with-both', 'has modifier')
  t.equal(withBoth?.peerSetHash, 'peer.hash456', 'has peerSetHash')

  // Verify regular node
  const regular = graph.nodes.get(
    joinDepIDTuple(['registry', '', 'regular@1.0.0']),
  )
  t.ok(regular, 'regular node exists')
  t.notOk(regular?.modifier, 'no modifier')
  t.notOk(regular?.peerSetHash, 'no peerSetHash')
})

t.test('lockfile version validation', async t => {
  const projectRoot = t.testdir()
  const packageJson = new PackageJson()
  const { LOCKFILE_VERSION } = await t.mockImport<
    typeof import('../../src/lockfile/types.ts')
  >('../../src/lockfile/types.ts')

  t.test('load with matching version succeeds', async t => {
    const lockfileData: LockfileData = {
      lockfileVersion: LOCKFILE_VERSION,
      options: {},
      nodes: {},
      edges: {},
    }
    const graph = loadObject(
      {
        ...configData,
        mainManifest,
        projectRoot,
        packageJson,
      },
      lockfileData,
    )
    t.ok(graph, 'graph loaded successfully')
  })

  t.test('load with missing version throws error', async t => {
    const lockfileData: Omit<LockfileData, 'lockfileVersion'> & {
      lockfileVersion?: number
    } = {
      options: {},
      nodes: {},
      edges: {},
    }
    t.throws(
      () =>
        loadObject(
          {
            ...configData,
            mainManifest,
            projectRoot,
            packageJson,
          },
          lockfileData,
        ),
      {
        message: 'Missing lockfile version',
        cause: {
          code: 'ELOCKFILEVERSION',
          found: undefined,
          wanted: LOCKFILE_VERSION,
        },
      },
      'throws with missing version',
    )
  })

  t.test(
    'load with older version throws ELOCKFILEVERSION',
    async t => {
      const lockfileData: LockfileData = {
        lockfileVersion: LOCKFILE_VERSION - 1,
        options: {},
        nodes: {},
        edges: {},
      }
      t.throws(
        () =>
          loadObject(
            {
              ...configData,
              mainManifest,
              projectRoot,
              packageJson,
            },
            lockfileData,
          ),
        {
          message: 'Unsupported lockfile version',
          cause: {
            code: 'ELOCKFILEVERSION',
            found: LOCKFILE_VERSION - 1,
            wanted: LOCKFILE_VERSION,
          },
        },
        'throws with older version',
      )
    },
  )

  t.test(
    'load with newer version throws ELOCKFILEVERSION',
    async t => {
      const lockfileData: LockfileData = {
        lockfileVersion: LOCKFILE_VERSION + 1,
        options: {},
        nodes: {},
        edges: {},
      }
      t.throws(
        () =>
          loadObject(
            {
              ...configData,
              mainManifest,
              projectRoot,
              packageJson,
            },
            lockfileData,
          ),
        {
          message: 'Unsupported lockfile version',
          cause: {
            code: 'ELOCKFILEVERSION',
            found: LOCKFILE_VERSION + 1,
            wanted: LOCKFILE_VERSION,
          },
        },
        'throws with newer version',
      )
    },
  )

  t.test(
    'load gracefully skips edges from missing workspace nodes',
    async t => {
      const abbrevId = joinDepIDTuple([
        'registry',
        '',
        'abbrev@3.0.1',
      ])
      const lockfileData = {
        lockfileVersion: LOCKFILE_VERSION,
        options: {},
        nodes: {
          [abbrevId]: [0, 'abbrev'],
        },
        edges: {
          [edgeKey(['file', '.'], 'abbrev')]:
            `prod ^3.0.0 ${abbrevId}`,
          // edge from a workspace that no longer exists
          [edgeKey(['workspace', 'packages/removed-ws'], 'abbrev')]:
            `prod ^3.0.0 ${abbrevId}`,
        },
      } as unknown as LockfileData
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          packageJson,
        },
        lockfileData,
      )
      // root should still have its edge
      t.ok(
        graph.mainImporter.edgesOut.has('abbrev'),
        'root edge to abbrev should be loaded',
      )
      // the workspace edge should have been skipped without throwing
      t.equal(
        graph.edges.size,
        1,
        'only the root edge should exist (workspace edge skipped)',
      )
    },
  )
})

t.test('optionsChanged detection', async t => {
  const abbrevId = joinDepIDTuple(['registry', '', 'abbrev@2.0.0'])
  const baseLockfileData = {
    lockfileVersion: 1,
    options: {},
    nodes: {
      [abbrevId]: [0, 'abbrev', 'sha512-abc=='],
    },
    edges: {
      [edgeKey(['file', '.'], 'abbrev')]: `prod ^2.0.0 ${abbrevId}`,
    },
  } as unknown as LockfileData

  t.test(
    'optionsChanged is false when lockfile and current options match',
    async t => {
      const matchingLockfile: LockfileData = {
        ...baseLockfileData,
        options: {
          // the configured registry scalar is always recorded, and so is
          // an `npm` alias other than the built-in public mirror
          registry: 'https://registry.npmjs.org/',
          registries: {
            npm: 'https://registry.npmjs.org/',
            custom: 'http://example.com',
          },
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(matchingLockfile),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
        },
        matchingLockfile,
      )
      t.equal(graph.optionsChanged, false, 'options have not changed')
    },
  )

  t.test(
    'optionsChanged is true when modifiers are added',
    async t => {
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(baseLockfileData),
        'vlt.json': JSON.stringify({
          modifiers: { '#abbrev': '^3.0.0' },
        }),
      })
      t.chdir(projectRoot)
      unload('project')

      const { GraphModifier } = await import('../../src/modifiers.ts')
      const modifiers = new GraphModifier(configData)
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          modifiers,
        },
        baseLockfileData,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to new modifiers',
      )
    },
  )

  t.test(
    'optionsChanged is true when modifiers are changed',
    async t => {
      const lockfileWithModifiers: LockfileData = {
        ...baseLockfileData,
        options: {
          modifiers: { '#abbrev': '^2.0.0' },
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileWithModifiers),
        'vlt.json': JSON.stringify({
          modifiers: { '#abbrev': '^3.0.0' },
        }),
      })
      t.chdir(projectRoot)
      unload('project')

      const { GraphModifier } = await import('../../src/modifiers.ts')
      const modifiers = new GraphModifier(configData)
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          modifiers,
        },
        lockfileWithModifiers,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to modified modifiers',
      )
    },
  )

  t.test(
    'default-registry-alias round-trips without drift',
    async t => {
      const lockfileWithAlias: LockfileData = {
        ...baseLockfileData,
        // key order must mirror buildCurrentOptions / save.ts
        // (default-registry-alias before registries) since the drift
        // check is a JSON string comparison
        options: {
          'default-registry-alias': 'internal',
          registries: {
            npm: 'https://registry.npmjs.org/',
            internal: 'https://internal.example.com/',
          },
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileWithAlias),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          registry: undefined,
          registries: {
            npm: 'https://registry.npmjs.org/',
            internal: 'https://internal.example.com/',
          },
          'default-registry-alias': 'internal',
          mainManifest,
          projectRoot,
        },
        lockfileWithAlias,
      )
      t.equal(
        graph.optionsChanged,
        false,
        'matching non-default alias does not trip drift',
      )
    },
  )

  t.test(
    'optionsChanged is true when default-registry-alias is changed',
    async t => {
      const lockfileWithAlias: LockfileData = {
        ...baseLockfileData,
        options: {
          registries: {
            npm: 'https://registry.npmjs.org/',
            internal: 'https://internal.example.com/',
          },
          'default-registry-alias': 'internal',
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileWithAlias),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          registry: undefined,
          registries: {
            npm: 'https://registry.npmjs.org/',
            internal: 'https://internal.example.com/',
          },
          mainManifest,
          projectRoot,
        },
        lockfileWithAlias,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to default-registry-alias change',
      )
    },
  )

  t.test(
    'optionsChanged is true when registry is changed',
    async t => {
      const lockfileWithRegistry: LockfileData = {
        ...baseLockfileData,
        options: {
          registry: 'https://old-registry.example.com/',
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileWithRegistry),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
        },
        lockfileWithRegistry,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to registry change',
      )
    },
  )

  t.test(
    'optionsChanged is true when catalog is changed',
    async t => {
      const lockfileWithCatalog: LockfileData = {
        ...baseLockfileData,
        options: {
          catalog: { abbrev: '^1.0.0' },
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileWithCatalog),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          catalog: { abbrev: '^2.0.0' },
        },
        lockfileWithCatalog,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to catalog change',
      )
    },
  )

  t.test(
    'optionsChanged is true when modifiers are removed',
    async t => {
      const lockfileWithModifiers: LockfileData = {
        ...baseLockfileData,
        options: {
          modifiers: { '#abbrev': '^2.0.0' },
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileWithModifiers),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
        },
        lockfileWithModifiers,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to removed modifiers',
      )
    },
  )

  t.test(
    'optionsChanged detects scoped-registries change',
    async t => {
      const lockfileWithScoped: LockfileData = {
        ...baseLockfileData,
        options: {
          'scoped-registries': {
            '@myorg': 'https://old.example.com/',
          },
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileWithScoped),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          'scoped-registries': {
            '@myorg': 'https://new.example.com/',
          },
        },
        lockfileWithScoped,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to scoped-registries change',
      )
    },
  )

  t.test('optionsChanged detects jsr-registries change', async t => {
    const lockfileWithJsr: LockfileData = {
      ...baseLockfileData,
      options: {
        'jsr-registries': {
          jsr: 'https://old-jsr.example.com/',
        },
      },
    }
    const projectRoot = t.testdir({
      'vlt-lock.json': JSON.stringify(lockfileWithJsr),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')
    const graph = loadObject(
      {
        ...configData,
        mainManifest,
        projectRoot,
        'jsr-registries': {
          jsr: 'https://new-jsr.example.com/',
        },
      },
      lockfileWithJsr,
    )
    t.equal(
      graph.optionsChanged,
      true,
      'options changed due to jsr-registries change',
    )
  })

  t.test('optionsChanged detects git-hosts change', async t => {
    const lockfileWithGitHosts: LockfileData = {
      ...baseLockfileData,
      options: {
        'git-hosts': {
          myhost: 'https://old-git.example.com/',
        },
      },
    }
    const projectRoot = t.testdir({
      'vlt-lock.json': JSON.stringify(lockfileWithGitHosts),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')
    const graph = loadObject(
      {
        ...configData,
        mainManifest,
        projectRoot,
        'git-hosts': {
          myhost: 'https://new-git.example.com/',
        },
      },
      lockfileWithGitHosts,
    )
    t.equal(
      graph.optionsChanged,
      true,
      'options changed due to git-hosts change',
    )
  })

  t.test(
    'optionsChanged detects git-host-archives change',
    async t => {
      const lockfileWithGHA: LockfileData = {
        ...baseLockfileData,
        options: {
          'git-host-archives': {
            myhost: 'https://old-archive.example.com/',
          },
        },
      }
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileWithGHA),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          'git-host-archives': {
            myhost: 'https://new-archive.example.com/',
          },
        },
        lockfileWithGHA,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to git-host-archives change',
      )
    },
  )

  t.test('optionsChanged detects catalogs change', async t => {
    const lockfileWithCatalogs: LockfileData = {
      ...baseLockfileData,
      options: {
        catalogs: {
          testing: { vitest: '^1.0.0' },
        },
      },
    }
    const projectRoot = t.testdir({
      'vlt-lock.json': JSON.stringify(lockfileWithCatalogs),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')
    const graph = loadObject(
      {
        ...configData,
        mainManifest,
        projectRoot,
        catalogs: {
          testing: { vitest: '^2.0.0' },
        },
      },
      lockfileWithCatalogs,
    )
    t.equal(
      graph.optionsChanged,
      true,
      'options changed due to catalogs change',
    )
  })

  t.test(
    'optionsChanged detects non-default registry in current config',
    async t => {
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(baseLockfileData),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          registry: 'https://custom-registry.example.com/',
        },
        baseLockfileData,
      )
      t.equal(
        graph.optionsChanged,
        true,
        'options changed due to non-default registry',
      )
    },
  )

  t.test('optionsChanged detects registries change', async t => {
    const lockfileWithRegistries: LockfileData = {
      ...baseLockfileData,
      options: {
        registries: {
          custom: 'https://old-custom.example.com/',
        },
      },
    }
    const projectRoot = t.testdir({
      'vlt-lock.json': JSON.stringify(lockfileWithRegistries),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')
    const graph = loadObject(
      {
        ...configData,
        mainManifest,
        projectRoot,
        registries: {
          ...configData.registries,
          custom: 'https://new-custom.example.com/',
        },
      },
      lockfileWithRegistries,
    )
    t.equal(
      graph.optionsChanged,
      true,
      'options changed due to registries change',
    )
  })
})

t.test('specCache interns specs across loads', async t => {
  const specCache = new Map()
  const fooId = joinDepIDTuple(['registry', '', 'foo@1.0.0'])
  const lockfileData: LockfileData = {
    lockfileVersion: 1,
    options: configData,
    nodes: {
      [joinDepIDTuple(['file', '.'])]: [0, 'my-project'],
      [fooId]: [0, 'foo'],
    } as Record<DepID, LockfileNode>,
    edges: {
      [edgeKey(['file', '.'], 'foo')]: `prod ^1.0.0 ${fooId}`,
    } as LockfileEdges,
  }
  const projectRoot = t.testdir({
    'vlt-lock.json': JSON.stringify(lockfileData),
    'vlt.json': '{}',
  })
  t.chdir(projectRoot)
  unload('project')

  const opts = { ...configData, projectRoot, mainManifest, specCache }
  const a = loadObject(opts, lockfileData)
  const b = loadObject(opts, lockfileData)
  const specA = [...a.edges][0]?.spec
  const specB = [...b.edges][0]?.spec
  t.equal(specA, specB, 'shared cache reuses Spec instances')
  t.equal(specCache.size, 1)

  const otherData: LockfileData = {
    ...lockfileData,
    options: { registry: 'https://other.example.com/' },
  }
  const c = loadObject(opts, otherData)
  t.not([...c.edges][0]?.spec, specA, 'different options prefix')
  t.equal(specCache.size, 2)

  const { GraphModifier } = await import('../../src/modifiers.ts')
  const modifiers = new GraphModifier(configData)
  const skipped = new Map()
  const d = loadObject(
    {
      ...configData,
      projectRoot,
      mainManifest,
      specCache: skipped,
      modifiers,
    },
    lockfileData,
  )
  const e = loadObject(
    {
      ...configData,
      projectRoot,
      mainManifest,
      specCache: skipped,
      modifiers,
    },
    lockfileData,
  )
  t.not([...d.edges][0]?.spec, [...e.edges][0]?.spec)
  t.equal(skipped.size, 0, 'modifiers disable interning')

  const parsed = loadData(projectRoot)
  t.equal(parsed.lockfileVersion, 1)
  const fromData = load({
    ...configData,
    projectRoot,
    mainManifest,
    lockfileData: parsed,
  })
  t.equal(fromData.edges.size, a.edges.size)
})

t.test('specCache skips (unknown) names', async t => {
  const specCache = new Map()
  const projectRoot = t.testdir()
  const graph = new Graph({
    mainManifest,
    projectRoot,
  })
  const fromId = joinDepIDTuple(['file', '.'])
  const toId = joinDepIDTuple(['file', 'x'])
  graph.addNode(toId, { name: 'x', version: '1.0.0' })
  loadEdges(
    graph,
    {
      [`${fromId} (unknown)`]: `prod file:./x ${toId}`,
    } as LockfileEdges,
    configData,
    { specCache, prefix: 'p' },
  )
  t.equal(specCache.size, 0)
})

t.test('catalog specs resolve against current config', async t => {
  const onceId = joinDepIDTuple(['registry', '', 'once@1.3.3'])
  const abbrevId = joinDepIDTuple(['registry', '', 'abbrev@1.1.1'])
  const lockfileData = {
    lockfileVersion: 1,
    options: {
      catalog: { abbrev: '^1.0.0' },
      catalogs: { legacy: { once: '1.3.3' } },
    },
    nodes: {
      [onceId]: [0, 'once', 'sha512-abc=='],
      [abbrevId]: [0, 'abbrev', 'sha512-abc=='],
    },
    edges: {
      [edgeKey(['file', '.'], 'once')]:
        `prod catalog:legacy ${onceId}`,
      [edgeKey(['file', '.'], 'abbrev')]: `prod catalog: ${abbrevId}`,
    },
  } as unknown as LockfileData

  const findEdge = (graph: Graph, name: string) =>
    [...graph.edges].find(e => e.name === name)

  t.test('current catalog/catalogs win when defined', async t => {
    const projectRoot = t.testdir({
      'vlt-lock.json': JSON.stringify(lockfileData),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')
    const graph = loadObject(
      {
        ...configData,
        mainManifest,
        projectRoot,
        catalog: { abbrev: '^2.0.0' },
        catalogs: { legacy: { once: '^1.3.0' } },
      },
      lockfileData,
    )
    t.equal(
      findEdge(graph, 'once')?.spec.final.bareSpec,
      '^1.3.0',
      'named catalog entry from current config',
    )
    t.equal(
      findEdge(graph, 'abbrev')?.spec.final.bareSpec,
      '^2.0.0',
      'default catalog entry from current config',
    )
    t.equal(graph.optionsChanged, true, 'flags options change')
  })

  t.test(
    'falls back to lockfile catalogs when config has none',
    async t => {
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileData),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const graph = loadObject(
        { ...configData, mainManifest, projectRoot },
        lockfileData,
      )
      t.equal(
        findEdge(graph, 'once')?.spec.final.bareSpec,
        '1.3.3',
        'named catalog entry from lockfile snapshot',
      )
      t.equal(
        findEdge(graph, 'abbrev')?.spec.final.bareSpec,
        '^1.0.0',
        'default catalog entry from lockfile snapshot',
      )
    },
  )

  t.test(
    'specCache does not leak across catalog configs',
    async t => {
      const projectRoot = t.testdir({
        'vlt-lock.json': JSON.stringify(lockfileData),
        'vlt.json': '{}',
      })
      t.chdir(projectRoot)
      unload('project')
      const specCache = new Map()
      const first = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          specCache,
          catalogs: { legacy: { once: '^1.3.0' } },
        },
        lockfileData,
      )
      t.equal(findEdge(first, 'once')?.spec.final.bareSpec, '^1.3.0')
      const second = loadObject(
        {
          ...configData,
          mainManifest,
          projectRoot,
          specCache,
          catalogs: { legacy: { once: '~1.3.1' } },
        },
        lockfileData,
      )
      t.equal(
        findEdge(second, 'once')?.spec.final.bareSpec,
        '~1.3.1',
        'second load parses with its own catalog values',
      )
    },
  )

  t.test('missing catalog points at the declaring edge', async t => {
    const projectRoot = t.testdir({
      'vlt-lock.json': JSON.stringify(lockfileData),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')
    t.throws(
      () =>
        loadObject(
          {
            ...configData,
            mainManifest,
            projectRoot,
            catalogs: { other: { x: '1.0.0' } },
          },
          lockfileData,
        ),
      {
        message: 'Catalog "legacy" not found for once@catalog:legacy',
        cause: {
          code: 'ECONFIG',
          from: 'vlt-lock.json (./package.json dependencies)',
        },
      },
    )
  })
})

t.test('diffLockfileOptions', async t => {
  const abbrevId = joinDepIDTuple(['registry', '', 'abbrev@2.0.0'])
  const baseLockfileData = {
    lockfileVersion: 1,
    options: {},
    nodes: { [abbrevId]: [0, 'abbrev', 'sha512-abc=='] },
    edges: {
      [edgeKey(['file', '.'], 'abbrev')]: `prod ^2.0.0 ${abbrevId}`,
    },
  } as unknown as LockfileData
  // what buildCurrentOptions() makes of configData
  const baseOptions = {
    registry: 'https://registry.npmjs.org/',
    registries: {
      npm: 'https://registry.npmjs.org/',
      custom: 'http://example.com',
    },
  }
  const diff = (
    current: SpecOptions,
    stored: LockfileData['options'] = {},
  ) =>
    diffLockfileOptions(
      {
        ...configData,
        ...current,
        mainManifest,
        projectRoot: t.testdirName,
      },
      { ...baseOptions, ...stored },
    )

  t.strictSame(diff({}), [], 'identical options')

  t.strictSame(
    diff({
      registries: {
        custom: 'http://example.com',
        npm: 'https://registry.npmjs.org/',
      },
    }),
    [],
    'reordered keys are not a change',
  )

  t.strictSame(
    diff(
      { catalog: { abbrev: '^2.0.0' } },
      { catalog: { abbrev: '^1.0.0' } },
    ),
    [
      {
        section: 'catalog',
        key: 'abbrev',
        from: '^1.0.0',
        to: '^2.0.0',
      },
    ],
    'a changed value',
  )

  t.strictSame(
    diff({ catalog: { abbrev: '^2.0.0' } }),
    [
      {
        section: 'catalog',
        key: 'abbrev',
        from: undefined,
        to: '^2.0.0',
      },
    ],
    'an added key',
  )

  t.strictSame(
    diff({}, { catalog: { abbrev: '^1.0.0' } }),
    [
      {
        section: 'catalog',
        key: 'abbrev',
        from: '^1.0.0',
        to: undefined,
      },
    ],
    'a removed key',
  )

  t.strictSame(
    diff(
      { catalogs: { node24: { '@types/node': '^25' } } },
      { catalogs: { node24: { '@types/node': '^24' } } },
    ),
    [
      {
        section: 'catalogs',
        key: 'node24 @types/node',
        from: '^24',
        to: '^25',
      },
    ],
    'a nested catalogs entry',
  )

  t.strictSame(
    diff({
      registries: { ...baseOptions.registries, gh: 'http://gh/' },
    }),
    [
      {
        section: 'registries',
        key: 'gh',
        from: undefined,
        to: 'http://gh/',
      },
    ],
    'a registries entry',
  )

  t.strictSame(
    diff({ registry: 'http://other/' }),
    [
      {
        section: 'registry',
        from: 'https://registry.npmjs.org/',
        to: 'http://other/',
      },
    ],
    'a scalar section has no key',
  )

  t.strictSame(
    diff({ 'git-hosts': defaultGitHosts }),
    [],
    'default entries are not reported',
  )

  t.strictSame(
    diff(
      {
        'git-host-archives': {
          gitlab: defaultGitHostArchives.gitlab,
        },
      },
      {
        'git-host-archives': {
          gitlab: defaultGitHostArchives.gitlab,
        },
      },
    ),
    [],
    'a stored entry that is now the default is not reported',
  )

  t.strictSame(
    diff(
      {},
      {
        'git-host-archives': {
          gitlab: defaultGitHostArchives.gitlab,
        },
        'git-hosts': { github: defaultGitHosts.github },
      },
    ),
    [],
    'a stored default entry w/o config is not reported',
  )

  const jsr = { jsr: 'https://jsr.example.com/' }
  const jsrProxy = getOptions({
    ...baseOptions,
    'jsr-registries': jsr,
  })
  t.strictSame(
    diff(jsrProxy, { 'jsr-registries': jsr }),
    [],
    'the @jsr scope that follows a JSR proxy is no entry',
  )
  t.strictSame(
    diff(jsrProxy, {
      'jsr-registries': jsr,
      'scoped-registries': { '@jsr': jsr.jsr },
    }),
    [],
    'nor is it once stored',
  )
  t.strictSame(
    diff(
      getOptions({
        ...jsrProxy,
        'scoped-registries': { '@jsr': 'https://other.example.com/' },
      }),
      { 'jsr-registries': jsr },
    ),
    [
      {
        section: 'scoped-registries',
        key: '@jsr',
        from: undefined,
        to: 'https://other.example.com/',
      },
    ],
    'a @jsr entry of the user is',
  )

  t.test('modifiers and the optionsChanged parity', async t => {
    const projectRoot = t.testdir({
      'vlt-lock.json': JSON.stringify(baseLockfileData),
      'vlt.json': JSON.stringify({
        modifiers: { '#abbrev': '^3.0.0' },
      }),
    })
    t.chdir(projectRoot)
    unload('project')
    const { GraphModifier } = await import('../../src/modifiers.ts')
    const modifiers = new GraphModifier(configData)

    for (const [options, stored] of [
      [{ ...configData, modifiers }, {}],
      [configData, { modifiers: { '#abbrev': '^2.0.0' } }],
      [configData, {}],
    ] as [SpecOptions, LockfileData['options']][]) {
      const loadOptions = { ...options, mainManifest, projectRoot }
      const lockfileData = { ...baseLockfileData, options: stored }
      const graph = loadObject(loadOptions, lockfileData)
      const changes = diffLockfileOptions(
        loadOptions,
        stored,
        lockfileRegistryAliases(
          Object.keys(lockfileData.nodes),
          [...graph.edges].map(edge => edge.spec),
        ),
      )
      t.strictSame(graph.optionsChanges, changes, 'same list')
      t.equal(
        graph.optionsChanged,
        changes.length > 0,
        'the boolean follows the list',
      )
    }

    t.strictSame(
      diffLockfileOptions(
        { ...configData, modifiers, mainManifest, projectRoot },
        { ...baseOptions, modifiers: { '#abbrev': '^2.0.0' } },
      ),
      [
        {
          section: 'modifiers',
          key: '#abbrev',
          from: '^2.0.0',
          to: '^3.0.0',
        },
      ],
      'a changed modifier',
    )
  })
})

t.test('diffStoredOptions', async t => {
  const github = defaultGitHosts.github
  const block = {
    'git-hosts': { github },
    registries: { corp: 'https://corp.example/old/' },
  }
  t.strictSame(diffStoredOptions(block, block), [], 'same block')
  t.strictSame(
    diffStoredOptions(block, {
      registries: block.registries,
      'git-hosts': block['git-hosts'],
    }),
    [],
    'reordered keys are not a change',
  )
  t.strictSame(
    diffStoredOptions(block, {
      registries: {
        npm: 'https://acct.example/npm/',
        corp: 'https://corp.example/new/',
      },
    }),
    [
      {
        section: 'git-hosts',
        key: 'github',
        from: github,
        to: undefined,
      },
      {
        section: 'registries',
        key: 'corp',
        from: 'https://corp.example/old/',
        to: 'https://corp.example/new/',
      },
      {
        section: 'registries',
        key: 'npm',
        from: undefined,
        to: 'https://acct.example/npm/',
      },
    ],
    'without rules, every stored entry is compared as written',
  )
})

t.test('the built-in npm mirror and registries.npm', async t => {
  const mirror = 'https://registry.vlt.io/upstream/npm/'
  const npmjs = 'https://registry.npmjs.org/'
  const acct = 'https://registry.vlt.io/acme/npm/'
  // written out, not from getOptions(), so these fail without the
  // built-in `npm` mirror
  const builtins = { gh: 'https://npm.pkg.github.com/', npm: mirror }
  const projectRoot = t.testdir({ 'vlt.json': '{}' })
  t.chdir(projectRoot)
  unload('project')
  const npmId = joinDepIDTuple(['registry', 'npm', 'abbrev@2.0.0'])
  const lockfileData = (options: LockfileData['options']) =>
    ({
      lockfileVersion: 1,
      options,
      nodes: { [npmId]: [0, 'abbrev', 'sha512-abc=='] },
      edges: {
        [edgeKey(['file', '.'], 'abbrev')]: `prod ^2.0.0 ${npmId}`,
      },
    }) as unknown as LockfileData
  const current = (registries: Record<string, string>) => ({
    registries,
    mainManifest,
    projectRoot,
  })

  t.strictSame(
    diffLockfileOptions(current(builtins), {}),
    [],
    'made on the default, loaded on the default',
  )
  const onAccount = current({ ...builtins, npm: acct })
  t.strictSame(
    diffLockfileOptions(onAccount, {}),
    [],
    'made on the default, loaded with an account registries.npm',
  )
  t.equal(
    loadObject(onAccount, lockfileData({})).optionsChanged,
    false,
    'so the frozen check passes',
  )
  t.equal(
    loadObject(onAccount, lockfileData({})).unpinnedNpmRegistry,
    acct,
    'the account registries.npm is left unpinned',
  )
  t.equal(
    loadObject(
      onAccount,
      lockfileData({ registries: { npm: mirror } }),
    ).unpinnedNpmRegistry,
    acct,
    'so is one stored at the built-in mirror',
  )
  t.equal(
    loadObject(current(builtins), lockfileData({}))
      .unpinnedNpmRegistry,
    undefined,
    'nothing to leave unpinned on the default',
  )
  t.equal(
    loadObject(
      onAccount,
      lockfileData({ registries: { npm: npmjs } }),
    ).unpinnedNpmRegistry,
    undefined,
    'a pinned registries.npm is not unpinned',
  )
  t.strictSame(
    diffLockfileOptions(
      current({ ...builtins, npm: acct, custom: 'http://c/' }),
      { registries: { custom: 'http://c/' } },
    ),
    [],
    'other stored registries do not pin npm',
  )

  const pinned = { registries: { npm: npmjs } }
  t.strictSame(
    diffLockfileOptions(onAccount, pinned),
    [{ section: 'registries', key: 'npm', from: npmjs, to: acct }],
    'a pinned registries.npm still changes',
  )
  t.strictSame(
    diffLockfileOptions(current(builtins), pinned),
    [
      {
        section: 'registries',
        key: 'npm',
        from: npmjs,
        to: undefined,
      },
    ],
    'a pinned registries.npm vs the built-in is a change',
  )
  t.strictSame(
    diffLockfileOptions(current(builtins), {
      registries: { npm: acct },
    }),
    [
      {
        section: 'registries',
        key: 'npm',
        from: acct,
        to: undefined,
      },
    ],
    'an account registries.npm vs the built-in is a change',
  )
  t.strictSame(
    diffLockfileOptions(
      current({ ...builtins, gh: 'https://ghe.example.com/' }),
      {},
    ),
    [
      {
        section: 'registries',
        key: 'gh',
        from: undefined,
        to: 'https://ghe.example.com/',
      },
    ],
    'only npm is left unpinned',
  )

  const loaded = loadObject(current(builtins), lockfileData(pinned))
  t.equal(
    loaded.mainImporter.options.registries?.npm,
    npmjs,
    'a lockfile saved with registries.npm keeps that URL',
  )
  t.equal(
    loaded.nodes.get(npmId)?.options.registries?.npm,
    npmjs,
    'its nodes too',
  )

  // the CLI defaults `registry` to the npm alias URL, and says so
  const cli = (registries: Record<string, string>) => ({
    ...current(registries),
    registry: registries.npm,
    registryIsDefault: true,
  })
  t.strictSame(
    diffLockfileOptions(cli({ ...builtins, npm: npmjs }), pinned),
    [],
    'a defaulted registry is not a change',
  )
  t.strictSame(
    diffLockfileOptions(
      {
        ...cli({ ...builtins, npm: npmjs }),
        registryIsDefault: false,
      },
      pinned,
    ),
    [{ section: 'registry', from: undefined, to: npmjs }],
    'the same URL set by the user is one',
  )
  const fromCli = loadObject(cli(builtins), lockfileData(pinned))
  t.equal(
    [...fromCli.edges][0]?.spec.final.registry,
    npmjs,
    'a defaulted registry does not outrank the stored registries.npm',
  )
  const stored = loadObject(
    cli(builtins),
    lockfileData({ ...pinned, registry: npmjs }),
  )
  t.equal(
    stored.toJSON().options.registry,
    npmjs,
    'a stored registry is kept on the loaded graph',
  )
})

t.test('registries the lockfile does not use', async t => {
  const npmjs = 'https://registry.npmjs.org/'
  const acme = 'https://acme.example.com/'
  // a user config alias the project never uses, vltpkg/vltpkg#2208
  const main = 'https://registry.vlt.io/vltpkg/main/'
  const projectRoot = t.testdir({ 'vlt.json': '{}' })
  t.chdir(projectRoot)
  unload('project')
  const acmeId = joinDepIDTuple(['registry', 'acme', 'foo@1.0.0'])
  const lockfileData = (options: LockfileData['options']) =>
    ({
      lockfileVersion: 1,
      options,
      nodes: { [acmeId]: [0, 'foo', 'sha512-abc=='] },
      edges: {
        [edgeKey(['file', '.'], 'foo')]:
          `prod acme:foo@^1.0.0 ${acmeId}`,
      },
    }) as unknown as LockfileData
  const current = (registries: Record<string, string>) => ({
    registries,
    mainManifest,
    projectRoot,
  })
  const stored = { registries: { npm: npmjs, acme } }

  t.equal(
    loadObject(
      current({ npm: npmjs, acme, main }),
      lockfileData(stored),
    ).optionsChanged,
    false,
    'an unused alias only the current config has is not a change',
  )
  t.equal(
    loadObject(
      current({ npm: npmjs, acme }),
      lockfileData({ registries: { npm: npmjs, acme, main } }),
    ).optionsChanged,
    false,
    'nor is one that an older lockfile stored, so a frozen install passes',
  )
  t.strictSame(
    loadObject(current({ npm: npmjs }), lockfileData(stored))
      .optionsChanges,
    [
      {
        section: 'registries',
        key: 'acme',
        from: acme,
        to: undefined,
      },
    ],
    'a used alias that is gone is a change',
  )
  t.strictSame(
    loadObject(
      current({ npm: npmjs, acme: 'https://other.example.com/' }),
      lockfileData(stored),
    ).optionsChanges,
    [
      {
        section: 'registries',
        key: 'acme',
        from: acme,
        to: 'https://other.example.com/',
      },
    ],
    'as is a used alias with a new URL',
  )
  t.strictSame(
    diffLockfileOptions(
      {
        ...current({ npm: npmjs, main }),
        'default-registry-alias': 'main',
      },
      { 'default-registry-alias': 'main' },
      new Set(),
    ),
    [
      {
        section: 'registries',
        key: 'main',
        from: undefined,
        to: main,
      },
    ],
    'the default-registry-alias entry is compared while nothing uses it',
  )
  t.strictSame(
    diffLockfileOptions(current({ npm: npmjs, acme, main }), stored),
    [
      {
        section: 'registries',
        key: 'main',
        from: undefined,
        to: main,
      },
    ],
    'without the lockfile aliases, every entry is compared',
  )

  // an optional catalog: dep that failed to install stores no alias in
  // its edge, only the catalog entry names it
  const catalog = { bar: 'acme:bar@^1.0.0' }
  const catalogLockfile = (options: LockfileData['options']) =>
    ({
      lockfileVersion: 1,
      options,
      nodes: {},
      edges: {
        [edgeKey(['file', '.'], 'bar')]: 'optional catalog: MISSING',
      },
    }) as unknown as LockfileData
  t.strictSame(
    loadObject(
      { ...current({ npm: npmjs }), catalog },
      catalogLockfile({ catalog, registries: { npm: npmjs, acme } }),
    ).optionsChanges,
    [
      {
        section: 'registries',
        key: 'acme',
        from: acme,
        to: undefined,
      },
    ],
    'the alias of a catalog: edge is used, so its removal is a change',
  )
  t.equal(
    loadObject(
      { ...current({ npm: npmjs, acme }), catalog },
      catalogLockfile({ registries: { npm: npmjs, acme } }),
    ).optionsChanges.find(c => c.section === 'registries'),
    undefined,
    'it is also used through the current catalog',
  )
})

t.test('loadEdges skips malformed edge records', async t => {
  const graph = new Graph({
    mainManifest: { name: 'my-project', version: '1.0.0' },
    projectRoot: t.testdirName,
  })
  const mainDepId = joinDepIDTuple(['file', '.'])
  const fooId = joinDepIDTuple(['registry', '', 'foo@1.0.0'])
  graph.addNode(fooId, { name: 'foo', version: '1.0.0' })
  const edges = {
    [mainDepId]: `prod ^1.0.0 ${fooId}`,
    [`${mainDepId} bar`]: 'prod',
    [`${mainDepId} foo`]: `prod ^1.0.0 ${fooId}`,
  } as LockfileEdges
  loadEdges(graph, edges, { registry: 'https://registry.npmjs.org/' })
  t.equal(graph.edges.size, 1, 'only the valid edge is loaded')
})

t.test(
  'a lockfile load agrees with the build on an aliased parent child',
  async t => {
    const registries = {
      npm: 'https://registry.npmjs.org/',
      a: 'https://a.example.com/',
    }
    const mainManifest = {
      name: 'my-project',
      version: '1.0.0',
      dependencies: { bar: 'a:bar@1.x' },
    }
    const projectRoot = t.testdir({ 'vlt.json': '{}' })
    t.chdir(projectRoot)
    unload('project')
    // x is on both registries
    const packageInfo = {
      async manifest(spec: Spec) {
        const { name, registry } = spec.final
        return name === 'bar' ?
            { name, version: '1.2.3', dependencies: { x: '1.x' } }
          : {
              name,
              version: registry === registries.a ? '1.9.9' : '1.0.0',
            }
      },
    } as unknown as PackageInfoClient
    const built = new Graph({ projectRoot, mainManifest, registries })
    await appendNodes(
      packageInfo,
      built,
      built.mainImporter,
      [
        asDependency({
          type: 'prod',
          spec: Spec.parse('bar', 'a:bar@1.x', { registries }),
        }),
      ],
      new PathScurry(projectRoot),
      { registries },
      new Set<DepID>(),
    )
    save({ registries, graph: built })
    const loaded = load({ registries, projectRoot, mainManifest })

    const xEdge = (graph: Graph) => {
      const [bar] = graph.nodesByName.get('bar') ?? []
      const edge = bar?.edgesOut.get('x')
      return [edge?.spec.final.registry, edge?.to?.id]
    }
    const expected = [
      registries.npm,
      joinDepIDTuple(['registry', 'npm', 'x@1.0.0']),
    ]
    t.strictSame(xEdge(built), expected, 'built')
    t.strictSame(xEdge(loaded), expected, 'loaded')
  },
)
