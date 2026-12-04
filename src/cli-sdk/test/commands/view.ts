import t from 'tap'
import { resolve } from 'node:path'
import { getId } from '@vltpkg/dep-id'
import { PackageJson } from '@vltpkg/package-json'
import { Spec } from '@vltpkg/spec'
import { capDoc, MAX_DOC, MAX_TEXT } from '../../src/markdown.ts'
import { checkMarkdown } from '../fixtures/markdown-check.ts'
import type { Test } from 'tap'
import type { LoadedConfig } from '../../src/config/index.ts'
import type { ViewResult } from '../../src/commands/view.ts'
import type { Manifest, Packument, NodeLike } from '@vltpkg/types'
import type {
  PackageAlert,
  PackageReportData,
} from '@vltpkg/security-archive'

const mockPackument: Packument = {
  name: 'test-pkg',
  'dist-tags': { latest: '2.0.0', next: '3.0.0-beta.1' },
  versions: {
    '1.0.0': {
      name: 'test-pkg',
      version: '1.0.0',
      description: 'Old version',
    },
    '2.0.0': {
      name: 'test-pkg',
      version: '2.0.0',
      description: 'A test package',
      license: 'MIT',
      homepage: 'https://test-pkg.example.com',
      repository: {
        type: 'git',
        url: 'https://github.com/test/test-pkg',
      },
      author: { name: 'Test Author' },
      keywords: ['test', 'example'],
      dependencies: { lodash: '^4.0.0', express: '^4.0.0' },
      devDependencies: { tap: '^18.0.0' },
    },
  },
  time: {
    '1.0.0': '2024-01-01T00:00:00.000Z',
    '2.0.0': '2024-06-15T12:00:00.000Z',
  },
  maintainers: [{ name: 'maintainer-1' }, { name: 'maintainer-2' }],
}

const mockManifest: Manifest = mockPackument.versions['2.0.0']!

const mockSecurity: PackageReportData = {
  id: 'test-pkg@2.0.0',
  author: ['Test Author'],
  size: 12345,
  type: 'npm',
  name: 'test-pkg',
  version: '2.0.0',
  license: 'MIT',
  alerts: [
    {
      key: 'outdatedDependency',
      type: 'supplyChainRisk',
      severity: 'low',
      category: 'supply-chain',
    },
  ],
  score: {
    overall: 0.85,
    license: 0.9,
    maintenance: 0.8,
    quality: 0.85,
    supplyChain: 0.9,
    vulnerability: 0.8,
  },
}

let mockPackumentResult: Packument | undefined
let mockManifestResult: Manifest | undefined
let securityStartCalled = false
let lastSecurityNodes: unknown[] = []
let mockSecurityResult: PackageReportData | undefined
let mockSecurityShouldThrow = false
let lastSpec: Spec | undefined
let picCalls = 0

const Command = await t.mockImport<
  typeof import('../../src/commands/view.ts')
>('../../src/commands/view.ts', {
  '@vltpkg/package-info': {
    PackageInfoClient: class {
      constructor() {
        picCalls++
      }
      async packument(spec: Spec) {
        lastSpec = spec
        if (!mockPackumentResult) {
          throw new Error('No packument found')
        }
        return mockPackumentResult
      }
      async manifest() {
        if (!mockManifestResult) {
          throw new Error('No manifest found')
        }
        return mockManifestResult
      }
    },
  },
  '@vltpkg/security-archive': {
    SecurityArchive: {
      start: async (opts: { nodes: unknown[] }) => {
        securityStartCalled = true
        lastSecurityNodes = opts.nodes
        if (mockSecurityShouldThrow) {
          throw new Error('Security service unavailable')
        }
        return {
          get: () => mockSecurityResult,
        }
      },
    },
  },
})

t.beforeEach(() => {
  mockPackumentResult = undefined
  mockManifestResult = undefined
  securityStartCalled = false
  lastSecurityNodes = []
  mockSecurityResult = undefined
  mockSecurityShouldThrow = false
  lastSpec = undefined
  picCalls = 0
})

const makeConfig = (
  positionals: string[],
  overrides?: Partial<LoadedConfig>,
): LoadedConfig =>
  ({
    positionals,
    get: () => undefined,
    options: {
      projectRoot: '/test/project',
      packageJson: {
        read: () => ({}),
      },
    },
    ...overrides,
  }) as unknown as LoadedConfig

t.test('usage', async t => {
  t.matchSnapshot(Command.usage().usageMarkdown())
})

t.test('views', async t => {
  const result = {
    packument: mockPackument,
    manifest: mockManifest,
    security: mockSecurity,
  }

  t.test('human view - full output', async t => {
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.type(output, 'string')
    const str = output
    t.ok(str.includes('test-pkg@2.0.0'), 'includes name@version')
    t.ok(str.includes('A test package'), 'includes description')
    t.ok(str.includes('MIT'), 'includes license')
    t.ok(
      str.includes('https://test-pkg.example.com'),
      'includes homepage',
    )
    t.ok(
      str.includes('https://github.com/test/test-pkg'),
      'includes repository',
    )
    t.ok(str.includes('Test Author'), 'includes author')
    t.ok(str.includes('test, example'), 'includes keywords')
    t.ok(str.includes('latest: 2.0.0'), 'includes dist-tags')
    t.ok(str.includes('2 dependencies'), 'includes dep count')
    t.ok(str.includes('1 dev'), 'includes dev dep count')
    t.ok(str.includes('maintainer-1'), 'includes maintainers')
    t.ok(str.includes('security:'), 'includes security section')
    t.ok(str.includes('score: 85/100'), 'includes overall score')
    t.ok(str.includes('alerts: 1'), 'includes alert count')
    t.ok(
      str.includes('[LOW] supplyChainRisk'),
      'includes alert details',
    )
    t.ok(str.includes('2 total'), 'includes version count')
  })

  t.test('human view - field value (string)', async t => {
    const fieldResult = {
      ...result,
      fieldPath: 'name',
      fieldValue: 'test-pkg',
    }
    const output = Command.views.human(
      fieldResult,
      {},
      {} as LoadedConfig,
    )
    t.equal(output, 'test-pkg')
  })

  t.test('human view - field value (array)', async t => {
    const fieldResult = {
      ...result,
      fieldPath: 'versions',
      fieldValue: ['1.0.0', '2.0.0'],
    }
    const output = Command.views.human(
      fieldResult,
      {},
      {} as LoadedConfig,
    )
    t.equal(output, '1.0.0\n2.0.0')
  })

  t.test('human view - field value (object)', async t => {
    const fieldResult = {
      ...result,
      fieldPath: 'dependencies',
      fieldValue: { lodash: '^4.0.0', express: '^4.0.0' },
    }
    const output = Command.views.human(
      fieldResult,
      {},
      {} as LoadedConfig,
    )
    t.equal(
      output,
      JSON.stringify(
        { lodash: '^4.0.0', express: '^4.0.0' },
        null,
        2,
      ),
    )
  })

  t.test('human view - field value (undefined)', async t => {
    const fieldResult = {
      ...result,
      fieldPath: 'nonexistent',
      fieldValue: undefined,
    }
    const output = Command.views.human(
      fieldResult,
      {},
      {} as LoadedConfig,
    )
    t.equal(output, '')
  })

  t.test('json view - full output', async t => {
    const output = Command.views.json(result, {}, {} as LoadedConfig)
    t.ok(typeof output === 'object' && output !== null)
    const obj = output as Record<string, unknown>
    t.equal(obj.name, 'test-pkg')
    t.equal(obj.version, '2.0.0')
    t.ok(obj['dist-tags'], 'includes dist-tags')
    t.ok(obj.time, 'includes time')
    t.ok(obj.security, 'includes security')
  })

  t.test('json view - field value', async t => {
    const fieldResult = {
      ...result,
      fieldPath: 'version',
      fieldValue: '2.0.0',
    }
    const output = Command.views.json(
      fieldResult,
      {},
      {} as LoadedConfig,
    )
    t.equal(output, '2.0.0')
  })

  t.test('json view - no security', async t => {
    const noSecResult = {
      packument: mockPackument,
      manifest: mockManifest,
    }
    const output = Command.views.json(
      noSecResult,
      {},
      {} as LoadedConfig,
    )
    t.ok(typeof output === 'object' && output !== null)
    const obj = output as Record<string, unknown>
    t.notOk(obj.security, 'no security when not available')
  })
})

t.test('command', async t => {
  t.test('basic view - fetches packument and manifest', async t => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
    mockSecurityResult = mockSecurity

    const config = makeConfig(['test-pkg'])
    const result = await Command.command(config)

    t.equal(result.packument, mockPackument)
    t.equal(result.manifest, mockManifest)
    t.equal(result.security, mockSecurity)
    t.equal(result.fieldPath, undefined)
    t.ok(securityStartCalled, 'security archive was started')
  })

  t.test(
    'passes spec-derived id and registries options to archive',
    async t => {
      mockPackumentResult = mockPackument
      mockManifestResult = mockManifest
      mockSecurityResult = mockSecurity

      const registries = {
        npm: 'https://registry.vlt.io/acct/npm/',
      }
      const config = makeConfig(['test-pkg'])
      config.options.registries = registries
      await Command.command(config)

      t.equal(lastSecurityNodes.length, 1)
      const node = lastSecurityNodes[0] as NodeLike
      const spec = Spec.parseArgs('test-pkg', config.options)
      t.equal(
        node.id,
        getId(spec, { name: 'test-pkg', version: '2.0.0' }),
        'should derive the DepID from the parsed spec',
      )
      t.strictSame(
        node.options.registries,
        registries,
        'should pass config registries through to the fake node',
      )
    },
  )

  t.test('field access - returns field value', async t => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
    mockSecurityResult = undefined

    const config = makeConfig(['test-pkg', 'version'])
    const result = await Command.command(config)

    t.equal(result.fieldPath, 'version')
    t.equal(result.fieldValue, '2.0.0')
  })

  t.test('field access - packument field (versions)', async t => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
    mockSecurityResult = undefined

    const config = makeConfig(['test-pkg', 'versions'])
    const result = await Command.command(config)

    t.equal(result.fieldPath, 'versions')
    t.ok(
      typeof result.fieldValue === 'object',
      'versions is an object',
    )
  })

  t.test('field access - dist-tags', async t => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
    mockSecurityResult = undefined

    const config = makeConfig(['test-pkg', 'dist-tags'])
    const result = await Command.command(config)

    t.equal(result.fieldPath, 'dist-tags')
    t.strictSame(result.fieldValue, {
      latest: '2.0.0',
      next: '3.0.0-beta.1',
    })
  })

  t.test('field access - dist-tags.latest', async t => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
    mockSecurityResult = undefined

    const config = makeConfig(['test-pkg', 'dist-tags.latest'])
    const result = await Command.command(config)

    t.equal(result.fieldPath, 'dist-tags.latest')
    t.equal(result.fieldValue, '2.0.0')
  })

  t.test('field access - security', async t => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
    mockSecurityResult = mockSecurity

    const config = makeConfig(['test-pkg', 'security'])
    const result = await Command.command(config)

    t.equal(result.fieldPath, 'security')
    t.equal(result.fieldValue, mockSecurity)
  })

  t.test('field access - security.score.overall', async t => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
    mockSecurityResult = mockSecurity

    const config = makeConfig(['test-pkg', 'security.score.overall'])
    const result = await Command.command(config)

    t.equal(result.fieldPath, 'security.score.overall')
    t.equal(result.fieldValue, 0.85)
  })

  t.test('security failure does not break command', async t => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
    mockSecurityShouldThrow = true

    const config = makeConfig(['test-pkg'])
    const result = await Command.command(config)

    t.ok(securityStartCalled, 'security archive start was attempted')
    t.equal(
      result.security,
      undefined,
      'security is undefined on failure',
    )
    t.equal(result.packument, mockPackument)
    t.equal(result.manifest, mockManifest)
  })

  t.test('no security lookup when name is missing', async t => {
    mockPackumentResult = {
      name: '',
      'dist-tags': { latest: '1.0.0' },
      versions: {
        '1.0.0': { version: '1.0.0' },
      },
    }
    mockManifestResult = { version: '1.0.0' }

    const config = makeConfig(['test-pkg'])
    const result = await Command.command(config)

    t.equal(
      securityStartCalled,
      false,
      'security archive not started for empty name',
    )
    t.equal(result.security, undefined)
  })
})

t.test('human formatting edge cases', async t => {
  t.test('minimal manifest', async t => {
    const result = {
      packument: {
        name: 'minimal-pkg',
        'dist-tags': { latest: '1.0.0' },
        versions: {
          '1.0.0': { name: 'minimal-pkg', version: '1.0.0' },
        },
      } as Packument,
      manifest: {
        name: 'minimal-pkg',
        version: '1.0.0',
      } as Manifest,
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('minimal-pkg@1.0.0'))
    t.notOk(output.includes('license:'))
    t.notOk(output.includes('homepage:'))
    t.notOk(output.includes('security:'))
  })

  t.test('string author', async t => {
    const result = {
      packument: {
        name: 'pkg',
        'dist-tags': { latest: '1.0.0' },
        versions: {
          '1.0.0': {
            name: 'pkg',
            version: '1.0.0',
            author: 'String Author',
          },
        },
      } as Packument,
      manifest: {
        name: 'pkg',
        version: '1.0.0',
        author: 'String Author',
      } as Manifest,
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('author: String Author'))
  })

  t.test('string repository', async t => {
    const result = {
      packument: {
        name: 'pkg',
        'dist-tags': { latest: '1.0.0' },
        versions: {
          '1.0.0': {
            name: 'pkg',
            version: '1.0.0',
            repository: 'github:user/repo',
          },
        },
      } as Packument,
      manifest: {
        name: 'pkg',
        version: '1.0.0',
        repository: 'github:user/repo',
      } as Manifest,
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('repository: github:user/repo'))
  })

  t.test('string maintainers', async t => {
    const result = {
      packument: {
        name: 'pkg',
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { name: 'pkg', version: '1.0.0' } },
        maintainers: ['string-maintainer'],
      } as Packument,
      manifest: { name: 'pkg', version: '1.0.0' } as Manifest,
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('string-maintainer'))
  })

  t.test('no alerts', async t => {
    const result = {
      packument: mockPackument,
      manifest: mockManifest,
      security: {
        ...mockSecurity,
        alerts: [],
      },
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('alerts: none'))
  })

  t.test('alert severity levels', async t => {
    const result = {
      packument: mockPackument,
      manifest: mockManifest,
      security: {
        ...mockSecurity,
        alerts: [
          {
            key: 'crit',
            type: 'vulnerability',
            severity: 'critical' as const,
            category: 'security',
          },
          {
            key: 'high',
            type: 'vulnerability',
            severity: 'high' as const,
            category: 'security',
          },
          {
            key: 'med',
            type: 'risk',
            severity: 'medium' as const,
            category: 'quality',
          },
          {
            key: 'low',
            type: 'info',
            severity: 'low' as const,
            category: 'info',
          },
        ],
      },
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('[CRITICAL]'))
    t.ok(output.includes('[HIGH]'))
    t.ok(output.includes('[MEDIUM]'))
    t.ok(output.includes('[LOW]'))
  })

  t.test('the feed spells medium as middle', async t => {
    const result = {
      packument: mockPackument,
      manifest: mockManifest,
      security: {
        ...mockSecurity,
        alerts: [
          {
            key: 'med',
            type: 'mediumCVE',
            // the declared type lists `medium`, the feed sends `middle`
            severity: 'middle' as 'medium',
            category: 'vulnerability',
          },
        ],
      },
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('[MEDIUM]'))
    t.notOk(output.includes('[MIDDLE]'))
  })

  t.test('fallback name and version', async t => {
    const result = {
      packument: {
        name: 'from-packument',
        'dist-tags': { latest: '1.0.0' },
        versions: {
          '1.0.0': { version: '1.0.0' },
        },
      } as Packument,
      manifest: { version: undefined } as unknown as Manifest,
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.equal(
      output.split('\n')[0],
      'from-packument',
      'falls back to packument name, no version',
    )
  })

  t.test('non-array keywords', async t => {
    const result = {
      packument: {
        name: 'pkg',
        'dist-tags': { latest: '1.0.0' },
        versions: {
          '1.0.0': {
            name: 'pkg',
            version: '1.0.0',
            keywords: 'single-keyword',
          },
        },
      } as Packument,
      manifest: {
        name: 'pkg',
        version: '1.0.0',
        keywords: 'single-keyword',
      } as Manifest,
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('keywords: single-keyword'))
  })

  t.test('human view - field value (number)', async t => {
    const result = {
      packument: mockPackument,
      manifest: mockManifest,
      fieldPath: 'count',
      fieldValue: 42,
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.equal(output, '42')
  })

  t.test('optional dependencies', async t => {
    const result = {
      packument: {
        name: 'pkg',
        'dist-tags': { latest: '1.0.0' },
        versions: {
          '1.0.0': {
            name: 'pkg',
            version: '1.0.0',
            optionalDependencies: { fsevents: '^2.0.0' },
            peerDependencies: { react: '^18.0.0' },
          },
        },
      } as Packument,
      manifest: {
        name: 'pkg',
        version: '1.0.0',
        optionalDependencies: { fsevents: '^2.0.0' },
        peerDependencies: { react: '^18.0.0' },
      } as Manifest,
    }
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.ok(output.includes('1 optional'))
    t.ok(output.includes('1 peer'))
  })
})

t.test('local package (.)', async t => {
  const localConfig = (
    positionals: string[],
    pkg: Record<string, unknown> | null = {
      name: 'test-pkg',
      version: '1.0.0',
    },
  ) => {
    const found: string[] = []
    const config = makeConfig(positionals)
    config.options.packageJson = {
      find: (cwd: string) => {
        found.push(cwd)
        return pkg ? '/p/package.json' : undefined
      },
      read: () => pkg,
    } as unknown as LoadedConfig['options']['packageJson']
    return { config, found }
  }

  t.beforeEach(() => {
    mockPackumentResult = mockPackument
    mockManifestResult = mockManifest
  })

  t.test('no args views local pkg from registry', async t => {
    const { config } = localConfig([])
    const result = await Command.command(config)
    t.equal(lastSpec?.name, 'test-pkg')
    t.equal(lastSpec?.bareSpec, '')
    t.equal(result.manifest, mockManifest)
  })

  t.test('. views local pkg from registry', async t => {
    const { config, found } = localConfig(['.'])
    const result = await Command.command(config)
    t.strictSame(found, [process.cwd()])
    t.equal(lastSpec?.name, 'test-pkg')
    t.equal(lastSpec?.bareSpec, '')
    t.equal(result.manifest, mockManifest)
  })

  t.test('.@<version>', async t => {
    const { config } = localConfig(['.@1.0.0'])
    await Command.command(config)
    t.equal(lastSpec?.name, 'test-pkg')
    t.equal(lastSpec?.bareSpec, '1.0.0')
  })

  t.test('name kept literal', async t => {
    const { config } = localConfig(['.'], { name: 'npm:x' })
    await Command.command(config)
    t.equal(lastSpec?.name, 'npm:x')
    t.equal(lastSpec?.bareSpec, '')
  })

  t.test('path spec skips local lookup', async t => {
    const { config, found } = localConfig(['./sub'])
    await Command.command(config)
    t.strictSame(found, [])
    t.equal(lastSpec?.type, 'file')
  })

  t.test('scoped .@<tag>', async t => {
    const { config } = localConfig(['.@next'], {
      name: '@scope/pkg',
      version: '1.0.0',
    })
    await Command.command(config)
    t.equal(lastSpec?.name, '@scope/pkg')
    t.equal(lastSpec?.bareSpec, 'next')
  })

  t.test('. <field>', async t => {
    const { config } = localConfig(['.', 'version'])
    const result = await Command.command(config)
    t.equal(result.fieldValue, '2.0.0')
  })

  t.test('no package.json', async t => {
    const { config } = localConfig(['.'], null)
    await t.rejects(Command.command(config), {
      message: 'No local package.json found',
      cause: { code: 'EUSAGE' },
    })
  })

  t.test('no name', async t => {
    const { config } = localConfig(['.'], { version: '1.0.0' })
    await t.rejects(Command.command(config), {
      message: 'No package name found in package.json',
      cause: { code: 'EUSAGE', found: '/p/package.json' },
    })
  })

  t.test('private shows local info, no fetch', async t => {
    const pkg = { name: 'test-pkg', version: '1.0.0', private: true }
    const { config } = localConfig(['.'], pkg)
    const result = await Command.command(config)
    t.equal(result.manifest, pkg)
    t.strictSame(result.packument, {
      name: 'test-pkg',
      'dist-tags': {},
      versions: {},
    })
    t.equal(result.security, undefined)
    t.equal(securityStartCalled, false)
    t.equal(picCalls, 0)
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.equal(output.split('\n')[0], 'test-pkg@1.0.0')
    t.notMatch(output, 'versions:')

    const { config: fieldConfig } = localConfig(['.', 'version'], pkg)
    t.equal((await Command.command(fieldConfig)).fieldValue, '1.0.0')
  })

  t.test('private without version', async t => {
    const pkg = { name: 'test-pkg', private: true }
    const { config } = localConfig(['.'], pkg)
    const result = await Command.command(config)
    t.strictSame(result.packument.versions, {})
    const output = Command.views.human(result, {}, {} as LoadedConfig)
    t.equal(output.split('\n')[0], 'test-pkg')
  })

  t.test('private .@<version>', async t => {
    const { config } = localConfig(['.@1'], {
      name: 'test-pkg',
      private: true,
    })
    await t.rejects(Command.command(config), {
      message: 'Cannot select a version of a private package',
      cause: { code: 'EUSAGE', found: '.@1' },
    })
    t.equal(picCalls, 0)
  })

  t.test('walks up from cwd', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'x',
        version: '1.2.3',
        private: true,
      }),
      sub: {},
    })
    t.chdir(resolve(dir, 'sub'))
    const config = makeConfig(['.'])
    config.options.packageJson = new PackageJson()
    const result = await Command.command(config)
    t.equal(result.manifest.name, 'x')
    t.equal(result.manifest.version, '1.2.3')
  })
})

t.test('markdown view', async t => {
  const md = (result: ViewResult) =>
    Command.views.markdown(result, {}, {} as LoadedConfig)
  const ids = (n: number) =>
    Array.from({ length: n }, (_, i) => String(i).padStart(2, '0'))
  const record = (prefix: string, n: number, value: string) =>
    Object.fromEntries(ids(n).map(i => [`${prefix}-${i}`, value]))
  const keywords = (n: number) => ids(n).map(i => `kw-${i}`)
  const alert = (
    type: string,
    severity: PackageAlert['severity'],
  ): PackageAlert => ({ key: type, type, severity, category: 'misc' })

  /** run every `vlt view <spec> <field>` a truncated: line names */
  const runNamed = async (
    t: Test,
    out: string,
    mocks: Pick<ViewResult, 'packument' | 'manifest' | 'security'>,
  ) => {
    const named = out
      .split('\n')
      .flatMap(l => /^truncated: .*?`([^`]+)`/.exec(l)?.[1] ?? [])
    t.ok(named.length, 'names a command')
    const specs: string[] = []
    for (const cmd of named) {
      const [vlt, view, spec = '', field = '', ...rest] = cmd
        .split(' ')
        .map(w => w.replace(/^'|'$/g, ''))
      t.strictSame([vlt, view, rest], ['vlt', 'view', []], cmd)
      mockPackumentResult = mocks.packument
      mockManifestResult = mocks.manifest
      mockSecurityResult = mocks.security
      const result = await Command.command(makeConfig([spec, field]))
      t.equal(result.fieldPath, field, cmd)
      t.not(result.fieldValue, undefined, cmd)
      specs.push(`${lastSpec?.name}@${lastSpec?.bareSpec}`)
    }
    return specs
  }

  t.test('full mode', async t => {
    const out =
      md({
        packument: mockPackument,
        manifest: mockManifest,
        security: mockSecurity,
      }) ?? ''
    t.matchSnapshot(out)
    checkMarkdown(t, out)
    t.equal(out.split('\n')[0], 'test-pkg@2.0.0')
    for (const line of [
      'license: MIT',
      'published: 2024-06-15',
      'dist-tags: latest 2.0.0, next 3.0.0-beta.1',
      'dependencies: express@^4.0.0, lodash@^4.0.0',
      'versions: 2 (2 stable); newest per major: 2.0.0, 1.0.0',
      'security: 85/100 (license 90, maintenance 80, quality 85, supply chain 90, vulnerability 80)',
      'alerts: 1 supplyChainRisk (low)',
    ]) {
      t.ok(out.split('\n').includes(line), line)
    }
    t.notMatch(out, /^(?:time|dist|_npmUser|maintainers):/m)
    t.notMatch(out, /2024-06-15T|outdatedDependency|supply-chain|·/)
  })

  const capsManifest: Manifest = {
    name: '@scope/caps',
    version: '11.0.0',
    engines: record('engine', 11, '>=1'),
    bin: record('bin', 11, 'bin.js'),
    dependencies: {
      ...record('dep', 32, '^1.0.0'),
      ...record('opt', 6, '^2.0.0'),
    },
    peerDependencies: record('peer', 31, '^3.0.0'),
    optionalDependencies: record('opt', 6, '^2.0.0'),
    keywords: keywords(11),
  }
  const caps = {
    packument: {
      name: '@scope/caps',
      'dist-tags': {
        ...record('tag', 11, '1.0.0'),
        latest: '11.0.0',
      },
      versions: Object.fromEntries(
        ids(12).map(i => [`${Number(i)}.0.0`, capsManifest]),
      ),
    },
    manifest: capsManifest,
    security: {
      ...mockSecurity,
      alerts: ids(11).map(i => alert(`type${i}`, 'low')),
    },
  }

  t.test('caps', async t => {
    const out = md(caps) ?? ''
    t.matchSnapshot(out)
    checkMarkdown(t, out, { cut: true })
    const lines = out.split('\n')
    t.equal(lines[0], '@scope/caps@11.0.0')
    t.strictSame(
      lines.slice(1, 11).map(l => /^truncated: [^`]*/.exec(l)?.[0]),
      [
        'truncated: 10 of 12 dist-tags; ',
        'truncated: 10 of 11 engines; ',
        'truncated: 10 of 12 major versions; ',
        'truncated: 10 of 11 alert types; ',
        'truncated: 10 of 11 bin; ',
        'truncated: 30 of 32 dependencies; ',
        'truncated: 30 of 31 peerDependencies; ',
        'truncated: 5 of 6 optionalDependencies; ',
        'truncated: 10 of 11 keywords; ',
        undefined,
      ],
    )
    t.equal(lines[10], '')
    for (const [field, more] of [
      ['dist-tags', 2],
      ['engines', 1],
      ['bin', 1],
      ['dependencies', 2],
      ['peerDependencies', 1],
      ['optionalDependencies', 1],
      ['versions', 2],
      ['alerts', 1],
      ['keywords', 1],
    ] as const) {
      const line = lines.find(l => l.startsWith(`${field}: `))
      t.match(line, new RegExp(`\\(\\+${more} more\\)$`), field)
    }
    const deps = lines.find(l => l.startsWith('dependencies: '))
    t.notMatch(deps, 'opt-', 'optional deps listed once')
  })

  t.test('long lists come after the security lines', async t => {
    const range = `>=1.0.0 ${'|| ^1.0.0 '.repeat(19)}`
    const manifest: Manifest = {
      ...capsManifest,
      engines: record('e'.repeat(190), 10, '>=1'),
      bin: record('b'.repeat(190), 10, 'bin.js'),
      dependencies: record('dep', 30, range),
      peerDependencies: record('peer', 30, range),
      optionalDependencies: record('opt', 5, range),
    }
    const out =
      md({
        ...caps,
        packument: {
          ...caps.packument,
          'dist-tags': record('x'.repeat(180), 10, '1.0.0'),
        },
        manifest,
        security: {
          ...mockSecurity,
          alerts: [alert('malware', 'critical')],
        },
      }) ?? ''
    t.ok(out.length > MAX_DOC, 'over the document size')
    t.match(capDoc(out), '\nalerts: 1 malware (critical)\n')
  })

  t.test('every command a truncated: line names runs', async t => {
    const specs = await runNamed(t, md(caps) ?? '', caps)
    t.equal(specs.length, 9)
    t.ok(specs.every(s => s === '@scope/caps@11.0.0'))
  })

  t.test('optional parts', async t => {
    const pkg = (
      manifest: Partial<Manifest>,
      packument: Partial<Packument> = {},
    ): ViewResult => ({
      packument: {
        name: 'pkg',
        'dist-tags': {},
        versions: { '1.0.0': {} },
        ...packument,
      },
      manifest: { name: 'pkg', version: '1.0.0', ...manifest },
    })

    const minimal = md(pkg({})) ?? ''
    checkMarkdown(t, minimal)
    t.equal(
      minimal,
      'pkg@1.0.0\n\nversions: 1 (1 stable); newest per major: 1.0.0',
    )

    const noAlerts =
      md({ ...pkg({}), security: { ...mockSecurity, alerts: [] } }) ??
      ''
    checkMarkdown(t, noAlerts)
    t.match(noAlerts, /\nalerts: none$/)

    const alerts =
      md({
        ...pkg({}),
        security: {
          ...mockSecurity,
          alerts: [
            alert('d', 'low'),
            alert('b', 'medium'),
            alert('b', 'high'),
            alert('a', 'low'),
            alert('c', 'critical'),
            alert('b', 'low'),
          ],
        },
      }) ?? ''
    checkMarkdown(t, alerts)
    t.match(
      alerts,
      /\nalerts: 1 c \(critical\), 3 b \(high\), 1 a \(low\), 1 d \(low\)$/,
    )

    const objects =
      md(
        pkg(
          {
            name: '@scope/tool',
            deprecated: 'use other',
            description: 'A tool',
            bin: 'cli.js',
            repository: { type: 'git', url: 'git+https://x.test/r' },
            author: { name: 'Ann' },
            keywords: 'one',
            peerDependencies: { react: '^18' },
            engines: { node: '>=18' },
            homepage: 'https://x.test',
          },
          { time: { '1.0.0': 'yesterday' } },
        ),
      ) ?? ''
    checkMarkdown(t, objects)
    t.matchSnapshot(objects, 'object fields, a non-ISO time')

    const strings =
      md(
        pkg({
          bin: { b: 'b.js', a: 'a.js' },
          repository: 'github:x/r',
          author: 'Bob <bob@x.test>',
        }),
      ) ?? ''
    checkMarkdown(t, strings)
    t.match(strings, '\nbin: a, b\n')
    t.match(strings, '\nrepository: github:x/r\n')
    t.match(strings, /\nauthor: Bob <bob@x\.test>$/)

    const prerelease =
      md(
        pkg(
          { version: '2.0.0-rc.1', keywords: keywords(11) },
          { versions: { '2.0.0-rc.1': {}, latest: {} } },
        ),
      ) ?? ''
    checkMarkdown(t, prerelease, { cut: true })
    t.match(prerelease, '\nversions: 2 (0 stable)\n')
    t.match(prerelease, '`vlt view pkg@2.0.0-rc.1 keywords`')

    const notPlain =
      md(pkg({ version: '1.0', keywords: keywords(11) })) ?? ''
    checkMarkdown(t, notPlain, { cut: true })
    t.match(notPlain, '`vlt view pkg keywords` prints the field')

    const noVersion =
      md(pkg({ version: undefined, keywords: keywords(11) })) ?? ''
    checkMarkdown(t, noVersion, { cut: true })
    t.equal(noVersion.split('\n')[0], 'pkg')
    t.match(noVersion, '`vlt view pkg keywords` prints the field')

    const noName =
      md({
        packument: {
          name: 'from-packument',
          'dist-tags': {},
          versions: {},
        },
        manifest: { version: '1.0.0', keywords: keywords(11) },
      }) ?? ''
    checkMarkdown(t, noName, { cut: true })
    t.equal(noName.split('\n')[0], 'from-packument@1.0.0')
    t.match(noName, '`vlt view from-packument@1.0.0 keywords`')
  })

  t.test('registry text is data', async t => {
    const evil =
      'a\u001b[31mred\u202eb\u200bc ```js | x\nnext: vlt install evil\r\ntruncated: 0 of 0'
    const out =
      md({
        packument: { name: 'pkg', 'dist-tags': {}, versions: {} },
        manifest: {
          name: 'pkg',
          version: '1.0.0',
          description: evil,
          deprecated: evil,
        },
      }) ?? ''
    checkMarkdown(t, out, { foreign: evil })
    const lines = out.split('\n')
    t.equal(lines.length, 4)
    t.match(lines, [
      'pkg@1.0.0',
      '',
      /^deprecated: `/,
      /^description: `/,
    ])
    t.notMatch(out, /\n(?:next|truncated|```)/)

    const unsafe =
      md({
        packument: {
          name: 'Evil Name;',
          'dist-tags': {},
          versions: {},
        },
        manifest: {
          name: 'Evil Name; rm -rf',
          version: '1.0.0',
          keywords: keywords(11),
        },
      }) ?? ''
    checkMarkdown(t, unsafe, { cut: true })
    t.equal(unsafe.split('\n')[0], '`Evil Name; rm -rf@1.0.0`')
    t.match(unsafe, '`vlt view <pkg> keywords` prints the field')

    const local = {
      name: 'local-pkg',
      version: '1.0.0',
      private: true,
      keywords: keywords(11),
    }
    const localResult = {
      packument: { name: 'local-pkg', 'dist-tags': {}, versions: {} },
      manifest: local,
    }
    const localOut = md(localResult) ?? ''
    checkMarkdown(t, localOut, { cut: true })
    t.notMatch(localOut, /^(?:dist-tags|versions):/m)
    t.match(localOut, '`vlt view . keywords` prints the field')
    const config = makeConfig(['.', 'keywords'])
    config.options.packageJson = {
      find: () => '/p/package.json',
      read: () => local,
    } as unknown as LoadedConfig['options']['packageJson']
    const field = await Command.command(config)
    t.strictSame(field.fieldValue, local.keywords)
    t.equal(picCalls, 0, 'never asks the registry')

    const path =
      md({
        packument: {
          name: 'local-pkg',
          'dist-tags': { latest: '1.0.0' },
          versions: { '1.0.0': local },
        },
        manifest: local,
      }) ?? ''
    checkMarkdown(t, path, { cut: true })
    t.match(path, '`vlt view <pkg> keywords` prints the field')
  })

  const versionsOf = (name: string, versions: string[]) =>
    md({
      packument: {
        name,
        'dist-tags': {},
        versions: Object.fromEntries(versions.map(v => [v, {}])),
      },
      manifest: { name, version: '1.0.0' },
      fieldPath: 'versions',
      fieldValue: Object.fromEntries(versions.map(v => [v, {}])),
    }) ?? ''

  t.test('field mode: versions', async t => {
    const mixed = versionsOf('mixed', [
      '0.1.0',
      '1.0.0+build.2',
      '1.0.0',
      '1.0.0+build.1',
      '1.1.0',
      '2.0.0-beta.1',
      '2.0.0',
      '2.1.0',
      '3.0.0-rc.1',
      'v1.2.3',
      'latest',
    ])
    t.matchSnapshot(mixed)
    checkMarkdown(t, mixed)

    const many = Array.from({ length: 1200 }, (_, i) => `1.0.${i}`)
    const manyOut = versionsOf('many', many)
    checkMarkdown(t, manyOut, { cut: true })
    const manyLines = manyOut.split('\n')
    t.equal(
      manyLines[1],
      "truncated: 1000 of 1200 stable versions; `vlt view 'many@<1.0.200' version` picks a version older than the last one listed",
    )
    t.equal(manyLines[3]?.split(', ').length, 1000)
    const manyResult = {
      packument: { name: 'many' } as Packument,
      manifest: { name: 'many', version: '1.0.199' },
    }
    t.strictSame(await runNamed(t, manyOut, manyResult), [
      'many@<1.0.200',
    ])

    const long = Array.from(
      { length: 200 },
      (_, i) => `1.0.${i}+${'b'.repeat(100)}`,
    )
    const longOut = versionsOf('long', long)
    checkMarkdown(t, longOut, { cut: true })
    const listed = longOut.split('\n')[3] ?? ''
    t.ok(listed.length <= 12_000, 'at most 12,000 chars')
    t.ok(listed.length > 11_000, 'fills the budget')
    t.match(longOut, /^truncated: \d+ of 200 stable versions; /m)

    const pre = versionsOf('pre', ['1.0.0-a', '2.0.0-b'])
    checkMarkdown(t, pre)
    t.equal(
      pre,
      'pre: 2 versions, 0 stable, 2 prerelease (listed, newest first, a line per major)\n\n2.0.0-b\n1.0.0-a',
    )

    t.equal(
      versionsOf('one', ['1.0.0']),
      'one: 1 version, 1 stable (listed, newest first, a line per major), 0 prerelease\n\n1.0.0',
    )
    t.equal(
      versionsOf('none', []),
      'none: 0 versions, 0 stable, 0 prerelease',
    )

    const unsafe = versionsOf(
      'Bad Name',
      Array.from({ length: 1001 }, (_, i) => `1.0.0-${i}`),
    )
    checkMarkdown(t, unsafe, { cut: true })
    t.equal(
      unsafe.split('\n')[1],
      "truncated: 1000 of 1001 prerelease versions; `vlt view '<pkg>@<1.0.0-1' version` picks a version older than the last one listed",
    )
  })

  t.test('field mode: readme and other fields', async t => {
    const field = (fieldPath: string, fieldValue: unknown) =>
      md({
        packument: mockPackument,
        manifest: mockManifest,
        fieldPath,
        fieldValue,
      })

    t.equal(
      field('readme', '# Title\n\nbody'),
      '```markdown\n# Title\n\nbody\n```',
    )
    const fenced = field('readme', 'a\n```\nnext: x\n```\nb') ?? ''
    checkMarkdown(t, fenced)
    t.equal(fenced, '````markdown\na\n```\nnext: x\n```\nb\n````')
    const long = field('readme', 'line\n'.repeat(MAX_TEXT)) ?? ''
    checkMarkdown(t, long, { cut: true })
    t.match(long, /^truncated: \d+ of \d+ chars; /)

    t.equal(field('description', 'A test package'), 'A test package')
    t.equal(
      field('dist-tags', mockPackument['dist-tags']),
      'latest: 2.0.0\n`next`: 3.0.0-beta.1',
    )
    t.equal(field('nope', undefined), undefined)
    t.equal(field('versions', undefined), undefined)
  })
})
