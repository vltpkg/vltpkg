import { unload } from '@vltpkg/vlt-json'
import { XDG } from '@vltpkg/xdg'
import type { OptionsResults } from 'jackspeak'
import {
  existsSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import * as OS from 'node:os'
import { resolve } from 'node:path'
import { format } from 'node:util'
import t from 'tap'
import type { Test } from 'tap'
import type { ConfigDefinitions } from '../../src/config/index.ts'

const clearEnv = () => {
  for (const k of Object.keys(process.env)) {
    if (
      k.startsWith('VLT_') ||
      k === '__VLT_INTERNAL_EXPLICIT' ||
      k === 'FORCE_COLOR' ||
      k === 'NO_COLOR'
    ) {
      delete process.env[k]
    }
  }
}

process.env.XDG_CONFIG_HOME = t.testdir()

// modules `config/index.ts` imports: handing the already-loaded copies
// to `t.mockImport` stops tap from reloading (and re-instrumenting)
// their whole import graphs on every call. `definition.ts`,
// `@vltpkg/vlt-json` and `@vltpkg/workspaces` stay out: they hold the
// loaded config values, vlt.json and workspaces, which each test needs
// fresh. Tests that mock `@vltpkg/xdg` or `os` do not use it either.
const shared = {
  '@vltpkg/dep-id': await import('@vltpkg/dep-id'),
  '@vltpkg/error-cause': await import('@vltpkg/error-cause'),
  '@vltpkg/package-info': await import('@vltpkg/package-info'),
  '@vltpkg/package-json': await import('@vltpkg/package-json'),
  '@vltpkg/registry-client/store-root':
    await import('@vltpkg/registry-client/store-root'),
  '@vltpkg/spec': await import('@vltpkg/spec'),
  '@vltpkg/tar/clonefile': await import('@vltpkg/tar/clonefile'),
  '@vltpkg/types': await import('@vltpkg/types'),
  'path-scurry': await import('path-scurry'),
  '../../src/config/merge.ts':
    await import('../../src/config/merge.ts'),
  '../../src/config/merge-layers.ts':
    await import('../../src/config/merge-layers.ts'),
  '../../src/config/spec-aliases.ts':
    await import('../../src/config/spec-aliases.ts'),
  '../../src/global-project.ts':
    await import('../../src/global-project.ts'),
}

t.beforeEach(() => clearEnv())

t.cleanSnapshot = (str: string) => str.replaceAll(/\\+/g, '/')

t.test('read and write a project config', async t => {
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const dir = t.testdir({
    'vlt.json':
      JSON.stringify(
        { config: { registry: 'https://registry.vlt.sh/' } },
        null,
        '\t',
      ) + '\n',
    a: { b: {} },
  })
  t.chdir(dir + '/a/b')

  const conf = await Config.load(dir + '/a/b')

  t.equal(conf, await Config.load(dir + '/a/b'), 'load is memoized')
  t.equal(conf.parse(), conf, 'parsing a second time is no-op')
  t.equal(conf.get('registry'), 'https://registry.vlt.sh/')
  t.equal(conf.projectRoot, dir)
  await conf.addConfigToFile('project', { cache: dir + '/cache' })
  clearEnv()
  const c2 = await Config.load(dir + '/a/b', undefined, true)
  t.equal(c2.get('cache'), dir + '/cache')
  t.match(
    readFileSync(dir + '/vlt.json', 'utf8'),
    /^\{\n\t"/,
    'preserved indentation',
  )
  unlinkSync(dir + '/vlt.json')
  await conf.addConfigToFile('project', { cache: 'hello' })
  t.strictSame(
    JSON.parse(readFileSync(dir + '/vlt.json', 'utf8')),
    {
      config: {
        cache: 'hello',
        registry: 'https://registry.vlt.sh/',
      },
    },
    'wrote without merging if not already data present',
  )

  await t.test(
    'reset options relative to a new project root',
    async t => {
      conf.resetOptions(dir + '/a')
      t.strictSame(conf.projectRoot, dir + '/a')
    },
  )
})

t.test('add to empty config adds a config file', async t => {
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const dir = t.testdir({ '.git': {}, node_modules: {} })
  const conf = await Config.load(dir)
  t.equal(conf.projectRoot, dir)
  await conf.addConfigToFile('project', { cache: 'cache' })
  t.strictSame(JSON.parse(readFileSync(dir + '/vlt.json', 'utf8')), {
    config: { cache: 'cache' },
  })
})

t.test('read and write a user config', async t => {
  const dir = t.testdir({
    xdg: {
      'vlt.json':
        JSON.stringify(
          { config: { registry: 'https://registry.vlt.sh/' } },
          null,
          '\t',
        ) + '\n',
    },
    'vlt.json': JSON.stringify({}),
    '.git': {},
    a: { b: {} },
  })
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', {
    '@vltpkg/xdg': {
      XDG: class XDG {
        config() {
          return dir + '/xdg/vlt.json'
        }
        cache() {
          return dir + '/default/cache'
        }
        data() {
          return dir + '/default/data'
        }
      },
    },
  })
  const conf = await Config.load(dir + '/a/b')
  t.equal(conf.get('registry'), 'https://registry.vlt.sh/')
  t.equal(conf.projectRoot, dir)
  await conf.addConfigToFile('user', { cache: dir + '/cache' })
  clearEnv()
  const c2 = await Config.load(dir + '/a/b', undefined, true)
  t.equal(c2.get('cache'), dir + '/cache')
  t.match(
    readFileSync(dir + '/xdg/vlt.json', 'utf8'),
    /^\{\n\t"/,
    'preserved indentation',
  )
  unlinkSync(dir + '/xdg/vlt.json')
  await conf.addConfigToFile('user', { cache: 'hello' })
  t.strictSame(
    JSON.parse(readFileSync(dir + '/xdg/vlt.json', 'utf8')),
    {
      config: {
        registry: 'https://registry.vlt.sh/',
        cache: 'hello',
      },
    },
    'wrote without merging if not already data present',
  )
})

t.test(
  'load both configs, layers merge with project taking precedence',
  async t => {
    const dir = t.testdir({
      'vlt.json':
        JSON.stringify(
          {
            config: {
              tag: 'beta',
              'node-version': '1.2.3',
              registries: {
                example: 'https://example.com',
                foo: 'https://registry.foo',
              },
            },
          },
          null,
          '\t',
        ) + '\n',
      xdg: {
        'vlt.json':
          JSON.stringify(
            {
              config: {
                registry: 'https://registry.vlt.sh/',
                tag: 'latest',
                registries: {
                  example: 'https://nope.com',
                  bar: 'https://registry.bar',
                },
              },
            },
            null,
            '\t',
          ) + '\n',
      },
      '.git': {},
      a: { b: {} },
    })
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', {
      '@vltpkg/xdg': {
        XDG: class XDG {
          config() {
            return dir + '/xdg/vlt.json'
          }
          cache() {
            return dir + '/default/cache'
          }
          data() {
            return dir + '/default/data'
          }
        },
      },
    })
    const conf = await Config.load(dir + '/a/b')
    t.equal(
      conf.get('registry'),
      undefined,
      'project sets registries, so it owns registry selection and the ' +
        'user-level registry no longer applies',
    )
    t.equal(conf.get('tag'), 'beta')
    t.equal(conf.get('node-version'), '1.2.3')
    const regs = conf.getRecord('registries')
    t.strictSame(
      regs,
      {
        example: 'https://example.com',
        bar: 'https://registry.bar',
        foo: 'https://registry.foo',
      },
      'record fields merge per key, project wins on conflict',
    )
    t.equal(conf.getRecord('registries'), regs, 'memoized')
    t.strictSame(
      conf.getRecord('git-hosts'),
      {},
      'empty object for unset key',
    )
    conf.values['git-hosts'] = ['github=https://github', 'asdfasdfas']
    t.strictSame(
      conf.getRecord('git-hosts'),
      {
        github: 'https://github',
      },
      'invalid kv pair omitted',
    )
    await conf.writeConfigFile('project', {
      'git-hosts': ['asdfasdf', 'github=https://github'],
    })
    t.strictSame(
      JSON.parse(readFileSync(dir + '/vlt.json', 'utf8')),
      {
        config: {
          'git-hosts': { asdfasdf: '', github: 'https://github' },
        },
      },
      'invalid k=v are set to ""',
    )

    conf.values = {
      cache: t.testdirName,
      'git-hosts': [
        'asdfasdf=https://example.com',
        'github=https://github',
      ],
    } as OptionsResults<ConfigDefinitions>

    const opts = conf.options
    const { packageInfo, scurry, packageJson, monorepo, ...o } = opts
    t.matchStrict(o, {
      projectRoot: t.testdirName,
      storeRoot: resolve(t.testdirName, 'store/v1'),
      'git-hosts': {
        asdfasdf: 'https://example.com',
        github: 'https://github',
      },
    })
    t.matchSnapshot(
      format(opts),
      'formatted options uses custom inspect',
    )
    // can't check the type, because it came in via a mockImport,
    // so tap sees a different class.
    t.ok(scurry, 'always includes a scurry')
    t.ok(packageJson, 'always includes a packageJson')
    t.ok(packageInfo, 'always includes a packageInfo')
    t.equal(conf.options, opts, 'memoized')
    t.type(opts.signal, AbortSignal)
    t.notOk(opts.signal.aborted)

    await conf.writeConfigFile('project', {
      'git-hosts': [
        'asdfasdf=https://example.com',
        'github=https://github',
      ],
    })
    t.strictSame(
      JSON.parse(readFileSync(dir + '/vlt.json', 'utf8')),
      {
        config: {
          'git-hosts': {
            asdfasdf: 'https://example.com',
            github: 'https://github',
          },
        },
      },
      'converted to record if all k=v values',
    )
    conf.resetOptions(t.testdirName)
    t.not(conf.options, opts, 'options reset')
    t.equal(
      conf.options.signal,
      opts.signal,
      'same signal after reset',
    )
    conf.abort()
    t.ok(opts.signal.aborted, 'abort() aborts options.signal')
  },
)

t.test('invalid config', async t => {
  t.test('invalid json', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': 'this is not valid json',
      '.git': '',
    })
    await t.rejects(Config.load(dir, undefined, true), {
      cause: {
        path: resolve(dir, 'vlt.json'),
        cause: {
          name: 'JSONParseError',
          code: 'EJSONPARSE',
        },
      },
    })
  })
  t.test('invalid object', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify('this is not valid json'),
      '.git': '',
    })
    // does not throw, just doesn't get any data
    await Config.load(dir, undefined, true)
  })
  t.test('invalid config field', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: 'this is not valid json',
      }),
      '.git': '',
    })
    await t.rejects(Config.load(dir, undefined, true), {
      cause: {
        found: 'this is not valid json',
        wanted: 'ConfigFileData',
      },
    })
  })
  t.test('invalid registries with ~ character', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: {
            'foo~bar': 'https://registry.foo.bar',
          },
        },
      }),
      '.git': '',
    })
    await t.rejects(Config.load(dir, undefined, true), {
      message: 'Reserved character found in registries name',
      cause: {
        found: 'foo~bar',
      },
    })
  })
  t.test('invalid registries with ~ at start', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: {
            '~foo': 'https://registry.foo',
          },
        },
      }),
      '.git': '',
    })
    await t.rejects(Config.load(dir, undefined, true), {
      message: 'Reserved character found in registries name',
      cause: {
        found: '~foo',
      },
    })
  })
  t.test('invalid registries with ~ at end', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: {
            'foo~': 'https://registry.foo',
          },
        },
      }),
      '.git': '',
    })
    await t.rejects(Config.load(dir, undefined, true), {
      message: 'Reserved character found in registries name',
      cause: {
        found: 'foo~',
      },
    })
  })
  t.test('invalid registries with only ~', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: {
            '~': 'https://registry.foo',
          },
        },
      }),
      '.git': '',
    })
    await t.rejects(Config.load(dir, undefined, true), {
      message: 'Reserved character found in registries name',
      cause: {
        found: '~',
      },
    })
  })
  t.test('invalid registries with empty string', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: {
            '': 'https://registry.foo',
          },
        },
      }),
      '.git': '',
    })
    await t.rejects(Config.load(dir, undefined, true), {
      message: 'Reserved character found in registries name',
      cause: {
        found: '',
      },
    })
  })
  t.test('invalid registries in command config', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          command: {
            install: {
              registries: {
                'foo~bar': 'https://registry.foo.bar',
              },
            },
          },
        },
      }),
      '.git': '',
    })
    await t.rejects(Config.load(dir, undefined, true), {
      message: 'Reserved character found in registries name',
      cause: {
        found: 'foo~bar',
      },
    })
  })
  t.test(
    'invalid registries in command config (array format)',
    async t => {
      const { Config } = await t.mockImport<
        typeof import('../../src/config/index.ts')
      >('../../src/config/index.ts', shared)
      const dir = t.testdir({
        'vlt.json': JSON.stringify({
          config: {
            command: {
              install: {
                registries: ['foo~bar=https://registry.foo.bar'],
              },
            },
          },
        }),
        '.git': '',
      })
      await t.rejects(Config.load(dir, undefined, true), {
        message: 'Reserved character found in registries name',
        cause: {
          found: 'foo~bar',
        },
      })
    },
  )
  t.test('valid registries', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: {
            npm: 'https://registry.npmjs.org',
            vlt: 'https://vlt.sh',
            custom: 'https://custom.registry',
            'foo+bar': 'https://foo.bar',
            'foo...bar': 'https://foo.bar',
          },
        },
      }),
      '.git': '',
    })
    const conf = await Config.load(dir, undefined, true)
    t.ok(conf)
  })
})

t.test('command-specific configs', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({
      config: {
        command: {
          install: {
            color: true,
          },
        },
        color: false,
      },
    }),
    '.git': '',
  })
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const c = await Config.load(dir, [], true)
  t.equal(c.command, 'help')
  t.equal(c.get('color'), false)
  clearEnv()
  const p = await Config.load(dir, ['i'], true)
  t.equal(p.command, 'install')
  t.equal(p.get('color'), true)
})

t.test('kv string[] stored as Record<string, string>', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({
      config: {
        registries: {
          npm: 'https://registry.npmjs.org/',
          vlt: 'https://vlt.sh',
        },
      },
    }),
    '.git': '',
  })
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const c = await Config.load(dir, undefined, true)
  t.strictSame(c.get('registries'), [
    'npm=https://registry.npmjs.org/',
    'vlt=https://vlt.sh',
  ])
  t.strictSame(c.getRecord('registries'), {
    npm: 'https://registry.npmjs.org/',
    vlt: 'https://vlt.sh',
  })
  await c.writeConfigFile('project', {
    registries: {
      example: 'https://example.com',
    },
  })
  t.equal(
    readFileSync(dir + '/vlt.json', 'utf8'),
    JSON.stringify(
      {
        config: {
          registries: { example: 'https://example.com' },
        },
      },
      null,
      2,
    ) + '\n',
  )
  await c.writeConfigFile('project', {
    registries: ['example=https://another.example.com'],
  })
  t.equal(
    readFileSync(dir + '/vlt.json', 'utf8'),
    JSON.stringify(
      {
        config: {
          registries: { example: 'https://another.example.com' },
        },
      },
      null,
      2,
    ) + '\n',
  )

  await c.writeConfigFile('project', {
    registries: {
      example: 'https://another.example.com',
      bar: 'https://registry.bar',
    },
    command: {
      install: {
        registries: [
          'example=https://install.example.com',
          'foo=https://registry.foo',
        ],
        'git-hosts': {
          github: 'git+https://github.com/$1/$2',
        },
      },
    },
  })

  t.equal(
    readFileSync(dir + '/vlt.json', 'utf8'),
    JSON.stringify(
      {
        config: {
          registries: {
            example: 'https://another.example.com',
            bar: 'https://registry.bar',
          },
          command: {
            install: {
              registries: {
                example: 'https://install.example.com',
                foo: 'https://registry.foo',
              },
              'git-hosts': {
                github: 'git+https://github.com/$1/$2',
              },
            },
          },
        },
      },
      null,
      2,
    ) + '\n',
  )

  clearEnv()
  const d = await Config.load(dir, ['install'], true)
  t.strictSame(d.getRecord('registries'), {
    example: 'https://install.example.com',
    foo: 'https://registry.foo',
  })
})

t.test('.git is treated as a backstop', async t => {
  const dir = t.testdir({
    '.git': {},
    a: {},
  })
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const c = await Config.load(dir + '/a', undefined, true)
  t.equal(c.projectRoot, resolve(dir, 'a'))
})

t.test('root resolution finds last known good location', async t => {
  const dir = t.testdir({
    '.git': {},
    a: {
      b: {},
      'package.json': {},
    },
  })
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const c = await Config.load(dir + '/a/b', undefined, true)
  t.equal(c.projectRoot, resolve(dir, 'a'))
})

t.test('do not walk to home dir', async t => {
  const dir = t.testdir({
    // take the first likely root, not this one, because it's ~
    node_modules: {},
    a: { b: { node_modules: {} } },
  })
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', {
    os: {
      ...OS,
      homedir: () => dir,
    },
  })
  const c = await Config.load(dir + '/a/b')
  t.equal(c.projectRoot, resolve(dir, 'a/b'))
})

t.test('do not walk past xdg config dir', async t => {
  const dir = t.testdir({
    // take the first likely root, not this one, because it's xdg
    node_modules: {},
    a: { b: { node_modules: {} } },
  })
  const mockXDG = {
    XDG: class XDG {
      config() {
        return resolve(dir, 'vlt.json')
      }
      cache() {
        return resolve(dir, 'default/cache')
      }
      data() {
        return resolve(dir, 'default/data')
      }
    },
  }
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', {
    '@vltpkg/xdg': mockXDG,
  })
  const c = await Config.load(dir + '/a/b')
  t.equal(c.projectRoot, resolve(dir, 'a/b'))
})

t.test('delete config values from file', async t => {
  t.test('empty config file, nothing to do', async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({ 'vlt.json': '{}' })
    const emptyConf = await Config.load(dir, [], true)
    t.equal(
      await emptyConf.deleteConfigKeys('project', ['color']),
      false,
      'nothing to do, no config found',
    )
    clearEnv()
  })

  t.test('delete non-record field', async t => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          cache: './deleteme',
          color: true,
        },
      }),
    })
    const f = resolve(dir, 'vlt.json')
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const conf = await Config.load(dir, [], true)
    await conf.deleteConfigKeys('project', ['cache', 'registry'])
    t.equal(
      readFileSync(f, 'utf8'),
      JSON.stringify(
        {
          config: {
            color: true,
          },
        },
        null,
        2,
      ) + '\n',
    )
    await conf.deleteConfigKeys('project', ['color'])
    t.equal(
      readFileSync(f, 'utf8'),
      JSON.stringify({ config: {} }, null, 2) + '\n',
      'deleted color config',
    )
  })

  t.test('delete record field', async t => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: {
            npm: 'https://registry.npmjs.org/',
            acme: 'https://registry.acme.internal/',
            foo: 'https://example.com',
          },
        },
      }),
    })
    const f = resolve(dir, 'vlt.json')
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const conf = await Config.load(dir, [], true)
    await conf.deleteConfigKeys('project', ['registries.foo'])
    t.strictSame(JSON.parse(readFileSync(f, 'utf8')), {
      config: {
        registries: {
          npm: 'https://registry.npmjs.org/',
          acme: 'https://registry.acme.internal/',
        },
      },
    })
    await conf.deleteConfigKeys('project', [
      'registries.npm',
      'registries.acme',
    ])
    t.equal(
      readFileSync(f, 'utf8'),
      JSON.stringify({ config: {} }, null, 2) + '\n',
      'deleted named registries',
    )
  })

  t.test('delete record field as array', async t => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: [
            'foo=https://example.com',
            'npm=https://registry.npmjs.org/',
            'acme=https://registry.acme.internal/',
          ],
        },
      }),
    })
    const f = resolve(dir, 'vlt.json')
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const conf = await Config.load(dir, [], true)
    await conf.deleteConfigKeys('project', ['registries.foo'])
    t.strictSame(
      JSON.parse(readFileSync(f, 'utf8')),
      {
        config: {
          registries: {
            npm: 'https://registry.npmjs.org/',
            acme: 'https://registry.acme.internal/',
          },
        },
      },
      'converted to Record<string,string> in the file',
    )
  })

  t.test('delete all record field as array', async t => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: [
            'foo=https://example.com',
            'npm=https://registry.npmjs.org/',
            'acme=https://registry.acme.internal/',
          ],
        },
      }),
    })
    const f = resolve(dir, 'vlt.json')
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const conf = await Config.load(dir, [], true)
    await conf.deleteConfigKeys('project', [
      'registries.foo',
      'registries.npm',
      'registries.acme',
    ])
    t.equal(
      readFileSync(f, 'utf8'),
      JSON.stringify({ config: {} }, null, 2) + '\n',
      'deleted all registries',
    )
  })
})

t.test('edit config file', async t => {
  const dir = t.testdir({
    '.git': {},
  })
  const f = resolve(dir, 'vlt.json')
  let editCalled = false

  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)

  t.chdir(dir)
  const conf = await Config.load(dir, [], true)
  await conf.editConfigFile('project', filename => {
    editCalled = true
    t.equal(filename, f)
    t.equal(readFileSync(f, 'utf8'), '{\n  "config": {}\n}\n')
    writeFileSync(
      f,
      JSON.stringify(
        {
          config: {
            registry: 'my happy regas try',
          },
        },
        null,
        2,
      ) + '\n',
    )
  })
  t.equal(editCalled, true)

  editCalled = false
  await t.rejects(
    conf.editConfigFile('project', () => {
      editCalled = true
      t.equal(
        readFileSync(f, 'utf8'),
        JSON.stringify(
          {
            config: {
              registry: 'my happy regas try',
            },
          },
          null,
          2,
        ) + '\n',
      )
      writeFileSync(f, '{"config":{"color":true}}')
      throw new Error()
    }),
  )
  t.equal(editCalled, true)
  t.equal(
    readFileSync(f, 'utf8'),
    JSON.stringify(
      {
        config: {
          registry: 'my happy regas try',
        },
      },
      null,
      2,
    ) + '\n',
    'edit threw, file reverted',
  )

  await t.rejects(
    conf.editConfigFile('project', filename => {
      writeFileSync(filename, '"just a string"')
    }),
    'Invalid configuration, expected object',
  )

  await conf.writeConfigFile('project', { color: true })
  t.strictSame(
    JSON.parse(readFileSync(f, 'utf8')),
    { config: { color: true } },
    'gut check, wrote what we expected',
  )
  await t.rejects(
    conf.editConfigFile('project', filename => {
      writeFileSync(filename, '"just a string"')
    }),
    'Invalid configuration, expected object',
  )
  t.strictSame(
    JSON.parse(readFileSync(f, 'utf8')),
    { config: { color: true } },
    'preserved original config when edit failed',
  )
})

t.test('write invalid config with no backup', async t => {
  const dir = t.testdir({
    '.git': {},
  })
  const f = resolve(dir, 'vlt.json')
  t.chdir(dir)
  let editCalled = false
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const conf = await Config.load(dir, [], true)
  await t.rejects(
    conf.editConfigFile('project', filename => {
      editCalled = true
      t.equal(filename, f)
      writeFileSync(filename, '"just a string"')
    }),
    'Invalid configuration, expected object',
  )
  t.equal(editCalled, true)
  t.throws(() => statSync(f), 'file was removed')
})

t.test(
  'edit user config file when its directory does not exist',
  async t => {
    const dir = t.testdir({
      'vlt.json': '{}',
      '.git': {},
    })
    const f = resolve(dir, 'xdg/vlt/vlt.json')
    t.chdir(dir)
    let editCalled = false
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', {
      '@vltpkg/xdg': {
        XDG: class XDG {
          config() {
            return f
          }
          cache() {
            return dir + '/default/cache'
          }
          data() {
            return dir + '/default/data'
          }
        },
      },
    })
    const conf = await Config.load(dir, [], true)
    await conf.editConfigFile('user', filename => {
      editCalled = true
      t.equal(filename, f)
      t.equal(readFileSync(f, 'utf8'), '{\n  "config": {}\n}\n')
      writeFileSync(filename, '{"config":{"color":true}}')
    })
    t.equal(editCalled, true)
    t.strictSame(JSON.parse(readFileSync(f, 'utf8')), {
      config: { color: true },
    })
  },
)

t.test(
  'deleting fields works if the config file has array records somehow',
  async t => {
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    const dir = t.testdir({
      'vlt.json': JSON.stringify({
        config: {
          registries: [
            'vlt=https://registry.vlt.sh/',
            'npm=https://registry.npmjs.org/',
            'acme=https://registry.acme.local/',
          ],
        },
      }),
    })
    t.chdir(dir)
    const c = await Config.load(dir)
    t.equal(
      await c.deleteConfigKeys('project', ['registries.npm']),
      true,
    )
    t.strictSame(
      JSON.parse(readFileSync(dir + '/vlt.json', 'utf8')),
      {
        config: {
          registries: {
            vlt: 'https://registry.vlt.sh/',
            acme: 'https://registry.acme.local/',
          },
        },
      },
    )
  },
)

t.test('read catalogs from config file', async t => {
  const projectRoot = t.testdir({
    'vlt.json': JSON.stringify({
      catalogs: {
        x: { a: '1.2.3' },
        y: { a: '2.3.4' },
      },
      catalog: { a: '6.7.8' },
    }),
  })
  t.chdir(projectRoot)
  unload()
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const { options } = await Config.load(projectRoot)
  const { catalog, catalogs } = options
  t.strictSame(
    { catalog, catalogs },
    {
      catalogs: {
        x: { a: '1.2.3' },
        y: { a: '2.3.4' },
      },
      catalog: { a: '6.7.8' },
    },
  )
})

t.test('VLT_NO_MODIFY_PATH: any value but 0 is set', async t => {
  const dir = t.testdir({ 'vlt.json': '{}', '.git': {} })
  t.chdir(dir)
  unload()
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  for (const [env, set] of [
    ['1', true],
    ['true', true],
    ['yes', true],
    ['0', false],
    ['', false],
    [undefined, false],
  ] as const) {
    clearEnv()
    if (env !== undefined) process.env.VLT_NO_MODIFY_PATH = env
    const c = await Config.load(dir, ['install'], true)
    t.equal(!!c.get('no-modify-path'), set, String(env))
  }
})

t.test('store-linker and global store root', async t => {
  const dir = t.testdir({ 'vlt.json': '{}', '.git': {} })
  t.chdir(dir)
  unload()
  // clonefile(2) through node:ffi: darwin on a recent node only
  let cloneable = false
  const clonefile = {
    '@vltpkg/tar/clonefile': { cloneAvailable: () => cloneable },
  }
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', { ...shared, ...clonefile })

  // `auto` only stays `auto` on linux, see below
  t.intercept(process, 'platform', { value: 'linux' })
  const def = await Config.load(dir, ['install'], true)
  t.equal(def.get('store-linker'), 'auto', 'on by default')
  t.equal(
    process.env.VLT_STORE_LINKER,
    'auto',
    'exported for the background child',
  )
  t.equal(
    def.options.storeRoot,
    resolve(def.get('cache'), 'store/v1'),
    'under the cache',
  )

  await t.test('auto means unpack off linux', async t => {
    const errs = t.capture(console, 'error').args
    const load = async (
      platform: string,
      argv: string[] = [],
      env?: string,
    ) => {
      clearEnv()
      if (env !== undefined) process.env.VLT_STORE_LINKER = env
      t.intercept(process, 'platform', { value: platform })
      return Config.load(dir, ['install', ...argv], true)
    }

    for (const platform of ['darwin', 'win32', 'sunos']) {
      const c = await load(platform)
      t.equal(c.get('store-linker'), 'unpack', `${platform} default`)
      t.equal(c.options['store-linker'], 'unpack')
      t.equal(
        process.env.VLT_STORE_LINKER,
        'unpack',
        `${platform} child sees unpack`,
      )
    }

    const linux = await load('linux')
    t.equal(linux.get('store-linker'), 'auto', 'linux stays auto')
    t.equal(process.env.VLT_STORE_LINKER, 'auto')

    const cli = await load('darwin', ['--store-linker=auto'])
    t.equal(cli.get('store-linker'), 'unpack', 'explicit cli auto')
    t.equal(process.env.VLT_STORE_LINKER, 'unpack')
    t.equal(cli.explicit['store-linker'], 'unpack', 'cli records it')

    const env = await load('darwin', [], 'auto')
    t.equal(env.get('store-linker'), 'unpack', 'explicit env auto')
    t.equal(process.env.VLT_STORE_LINKER, 'unpack')
    t.equal(env.explicit['store-linker'], 'unpack', 'env records it')

    const hard = await load('darwin', [], 'hardlink')
    t.equal(hard.get('store-linker'), 'hardlink', 'env opt-in kept')
    t.equal(process.env.VLT_STORE_LINKER, 'hardlink')

    const copy = await load('darwin', ['--store-linker=copy'])
    t.equal(copy.get('store-linker'), 'copy', 'cli opt-in kept')
    t.equal(process.env.VLT_STORE_LINKER, 'copy')

    // one fixture: a second t.testdir() removes the first while the
    // process is still inside it, which is EBUSY on windows
    const fixtures = t.testdir({
      file: {
        'vlt.json': JSON.stringify({
          config: { 'store-linker': 'auto' },
        }),
        '.git': {},
      },
      cmd: {
        'vlt.json': JSON.stringify({
          config: {
            command: { install: { 'store-linker': 'auto' } },
          },
        }),
        '.git': {},
      },
    })
    const d = resolve(fixtures, 'file')
    t.chdir(d)
    unload()
    const { Config: C } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', { ...shared, ...clonefile })
    clearEnv()
    t.intercept(process, 'platform', { value: 'darwin' })
    const file = await C.load(d, ['install'], true)
    t.equal(file.get('store-linker'), 'unpack', 'config file auto')
    t.equal(process.env.VLT_STORE_LINKER, 'unpack')

    const cd = resolve(fixtures, 'cmd')
    t.chdir(cd)
    unload()
    const { Config: CC } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', { ...shared, ...clonefile })
    clearEnv()
    t.intercept(process, 'platform', { value: 'darwin' })
    const cmd = await CC.load(cd, ['install'], true)
    t.equal(cmd.get('store-linker'), 'unpack', 'command block auto')
    t.equal(process.env.VLT_STORE_LINKER, 'unpack')

    t.strictSame(errs(), [], 'never warns')
  })

  await t.test(
    'auto means clone on darwin with node:ffi',
    async t => {
      cloneable = true
      t.teardown(() => {
        cloneable = false
      })
      // a fresh module: loadEnvDefaults() leaves the env of earlier
      // loads in the shared jack instance
      t.chdir(dir)
      unload()
      const { Config } = await t.mockImport<
        typeof import('../../src/config/index.ts')
      >('../../src/config/index.ts', { ...shared, ...clonefile })
      const load = async (
        platform: string,
        argv: string[] = [],
        env?: string,
      ) => {
        clearEnv()
        if (env !== undefined) process.env.VLT_STORE_LINKER = env
        t.intercept(process, 'platform', { value: platform })
        return Config.load(dir, ['install', ...argv], true)
      }

      const c = await load('darwin')
      t.equal(c.get('store-linker'), 'clone', 'darwin default')
      t.equal(c.options['store-linker'], 'clone')
      t.equal(
        process.env.VLT_STORE_LINKER,
        'clone',
        'darwin child sees clone',
      )

      const linux = await load('linux')
      t.equal(linux.get('store-linker'), 'auto', 'linux stays auto')

      const cli = await load('darwin', ['--store-linker=auto'])
      t.equal(cli.explicit['store-linker'], 'clone', 'cli records it')

      const env = await load('darwin', [], 'auto')
      t.equal(env.explicit['store-linker'], 'clone', 'env records it')

      const hard = await load('darwin', [], 'hardlink')
      t.equal(hard.get('store-linker'), 'hardlink', 'env opt-in kept')

      const opted = await load('linux', ['--store-linker=clone'])
      t.equal(opted.get('store-linker'), 'clone', 'cli opt-in kept')
      t.equal(process.env.VLT_STORE_LINKER, 'clone')
    },
  )

  clearEnv()
  process.env.VLT_STORE_LINKER = 'hardlink'
  const env = await Config.load(dir, ['install', '--cache=c'], true)
  t.equal(env.get('store-linker'), 'hardlink', 'env overrides')
  t.equal(env.options['store-linker'], 'hardlink')
  t.equal(env.options.storeRoot, resolve('c/store/v1'))

  clearEnv()
  process.env.VLT_STORE_LINKER = 'unpack'
  const off = await Config.load(dir, ['install'], true)
  t.equal(off.get('store-linker'), 'unpack', 'env kill switch')

  clearEnv()
  process.env.VLT_STORE_LINKER = 'hardlink'
  const cli = await Config.load(
    dir,
    ['install', '--store-linker=copy'],
    true,
  )
  t.equal(cli.get('store-linker'), 'copy', 'cli wins')
  t.equal(process.env.VLT_STORE_LINKER, 'copy')

  t.test('invalid env warns, falls back to unpack', async t => {
    const errs = t.capture(console, 'error').args
    const load = async (argv: string[]) => {
      clearEnv()
      process.env.VLT_STORE_LINKER = 'bogus'
      return Config.load(dir, argv, true)
    }
    const conf = await load(['install', '--view=json'])
    t.equal(conf.get('store-linker'), 'unpack')
    t.equal(
      process.env.VLT_STORE_LINKER,
      'unpack',
      'child sees unpack',
    )
    t.strictSame(errs(), [
      ['Warning: invalid VLT_STORE_LINKER "bogus", using unpack'],
    ])
    await Config.load(dir, ['install'], true)
    t.strictSame(errs(), [], 'warns once')

    await load(['install', '--store-linker=copy'])
    t.strictSame(errs(), [
      ['Warning: invalid VLT_STORE_LINKER "bogus", using copy'],
    ])

    for (const loglevel of ['silent', 'error']) {
      const c = await load(['install', `--loglevel=${loglevel}`])
      t.equal(c.get('store-linker'), 'unpack')
      t.strictSame(errs(), [], `quiet at ${loglevel}`)
    }
  })

  t.test('invalid cli or config value is an error', async t => {
    clearEnv()
    await t.rejects(
      Config.load(dir, ['install', '--store-linker=bogus'], true),
      { cause: { name: 'store-linker', found: 'bogus' } },
    )
    const d = t.testdir({
      'vlt.json': JSON.stringify({
        config: { 'store-linker': 'bogus' },
      }),
      '.git': {},
    })
    const { Config: C } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    await t.rejects(C.load(d, ['install'], true), {
      cause: { name: 'store-linker', found: 'bogus' },
    })
  })
})

t.test('--verbose is shorthand for --loglevel=verbose', async t => {
  const dir = t.testdir({ 'vlt.json': '{}', '.git': {} })
  t.chdir(dir)

  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)

  clearEnv()
  const def = await Config.load(dir, ['install'], true)
  t.equal(def.get('loglevel'), 'info', 'defaults to info')
  t.equal(def.get('verbose'), undefined, 'verbose unset by default')

  clearEnv()
  const verbose = await Config.load(
    dir,
    ['install', '--verbose'],
    true,
  )
  t.equal(verbose.get('verbose'), true)
  t.equal(
    verbose.get('loglevel'),
    'verbose',
    '--verbose bumps loglevel to verbose',
  )

  clearEnv()
  const explicit = await Config.load(
    dir,
    ['install', '--verbose', '--loglevel', 'debug'],
    true,
  )
  t.equal(
    explicit.get('loglevel'),
    'debug',
    'explicit --loglevel wins over --verbose',
  )
})

t.test('reloadFromDisk method', async t => {
  const projectDir = t.testdir({
    'vlt.json': JSON.stringify({
      config: { cache: './initial-cache' },
    }),
    '.git': {},
  })

  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)

  t.chdir(projectDir)
  const conf = await Config.load(projectDir, ['test'], true)

  // Verify the method exists and can be called without error
  // This is primarily to ensure the uncovered lines get executed
  t.type(
    conf.reloadFromDisk,
    'function',
    'reloadFromDisk method exists',
  )

  // Call the method to cover the uncovered lines
  await t.resolves(
    conf.reloadFromDisk(),
    'reloadFromDisk completes without error',
  )

  // Verify config is still functional after reload
  t.ok(conf.projectRoot, 'projectRoot still available after reload')
  t.type(conf.get, 'function', 'get method still works after reload')

  // Test a second reload to ensure it can be called multiple times
  await t.resolves(
    conf.reloadFromDisk(),
    'second reloadFromDisk call completes',
  )
})

t.test('config layers', async t => {
  // Loading a Config mutates the module-level jack definition, so each case
  // gets its own import of the module, and a cleared env, since parse()
  // writes the values it resolved back out as VLT_* vars.
  const layered = async (
    t: Test,
    user: Record<string, unknown>,
    project: Record<string, unknown>,
    argv: string[] = ['whoami'],
  ) => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ config: project }),
      xdg: { 'vlt.json': JSON.stringify({ config: user }) },
      '.git': {},
    })
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', {
      '@vltpkg/xdg': {
        XDG: class XDG {
          config() {
            return dir + '/xdg/vlt.json'
          }
          cache() {
            return dir + '/default/cache'
          }
          data() {
            return dir + '/default/data'
          }
        },
      },
    })
    clearEnv()
    const conf = await Config.load(dir, argv, true)
    return { conf, dir }
  }

  await t.test(
    'no registry config: the built-in npm mirror',
    async t => {
      const { conf } = await layered(t, {}, {})
      t.equal(
        conf.options.registry,
        'https://registry.vlt.io/upstream/npm/',
        'registry defaults to the npm alias',
      )
      t.equal(conf.options.registryIsDefault, true, 'and says so')
      t.equal(conf.get('registry'), undefined, 'but is not set')
      t.equal(
        conf.options.registries.npm,
        'https://registry.vlt.io/upstream/npm/',
      )
      t.strictSame(conf.getRecord('registries'), {}, 'nothing set')
      const {
        hasConfiguredRegistry,
        hasNpmRegistry,
        hasReadableRegistry,
        resolveRegistry,
      } = await t.mockImport<
        typeof import('../../src/require-registry.ts')
      >('../../src/require-registry.ts', shared)
      t.equal(hasNpmRegistry(conf), true, 'installs work')
      t.equal(hasReadableRegistry(conf), true, 'reads work')
      t.equal(
        hasConfiguredRegistry(conf),
        false,
        'write/auth commands still need a registry',
      )
      await t.rejects(
        resolveRegistry(conf, { interactive: false }),
        { cause: { code: 'ECONFIG' } },
        'publish does not target the mirror',
      )
    },
  )

  await t.test(
    'a project registries alias beats a user registry',
    async t => {
      const { conf } = await layered(
        t,
        { registry: 'https://user/' },
        { registries: { npm: 'https://project/' } },
      )
      t.equal(conf.get('registry'), undefined)
      t.equal(
        conf.options.registry,
        'https://project/',
        'registry follows registries.npm',
      )
      const { requireRegistry } = await t.mockImport<
        typeof import('../../src/require-registry.ts')
      >('../../src/require-registry.ts', shared)
      t.equal(requireRegistry(conf), 'https://project/')
    },
  )

  await t.test(
    'a user default-registry-alias does not leak',
    async t => {
      const { conf } = await layered(
        t,
        {
          'default-registry-alias': 'main',
          registries: { main: 'https://user-main/' },
        },
        { registries: { npm: 'https://project/' } },
      )
      t.equal(conf.options['default-registry-alias'], 'npm')
      t.equal(conf.options.registry, 'https://project/')
      const { hasNpmRegistry } = await t.mockImport<
        typeof import('../../src/require-registry.ts')
      >('../../src/require-registry.ts', shared)
      t.equal(
        hasNpmRegistry(conf),
        true,
        'install commands are configured',
      )
      t.equal(
        conf.options.registries.main,
        'https://user-main/',
        'the user alias is still addressable by name',
      )
    },
  )

  await t.test('registry follows default-registry-alias', async t => {
    const { conf } = await layered(
      t,
      {},
      {
        'default-registry-alias': 'main',
        registries: { main: 'https://main/' },
      },
    )
    t.equal(conf.options.registry, 'https://main/')
    t.equal(conf.get('registry'), undefined)
  })

  await t.test(
    'a project alias adds to the user aliases',
    async t => {
      const { conf } = await layered(
        t,
        {
          registries: {
            npm: 'https://user-npm/',
            main: 'https://user-main/',
          },
        },
        { registries: { internal: 'https://internal/' } },
      )
      t.strictSame(conf.options.registries, {
        gh: 'https://npm.pkg.github.com/',
        npm: 'https://user-npm/',
        main: 'https://user-main/',
        internal: 'https://internal/',
      })
    },
  )

  await t.test('null removes a field', async t => {
    const { conf } = await layered(
      t,
      { registry: 'https://user/', tag: 'beta' },
      { registry: null },
    )
    t.equal(conf.get('registry'), undefined)
    t.equal(conf.get('tag'), 'beta', 'unrelated fields are untouched')
  })

  await t.test('null removes a single record key', async t => {
    const { conf } = await layered(
      t,
      {
        registries: {
          npm: 'https://user-npm/',
          main: 'https://user-main/',
        },
      },
      { registries: { npm: null } },
    )
    // the removed user `npm` alias falls back to the built-in mirror
    t.strictSame(conf.options.registries, {
      gh: 'https://npm.pkg.github.com/',
      npm: 'https://registry.vlt.io/upstream/npm/',
      main: 'https://user-main/',
    })
  })

  await t.test('command blocks are layered too', async t => {
    const { conf } = await layered(
      t,
      { command: { publish: { registry: 'https://user/' } } },
      {
        command: {
          publish: { registries: { npm: 'https://project/' } },
        },
      },
      ['publish'],
    )
    t.equal(
      conf.get('registry'),
      undefined,
      'the project command block owns registry selection',
    )
    t.strictSame(conf.getRecord('registries'), {
      npm: 'https://project/',
    })
  })

  await t.test('re-reading a config file is idempotent', async t => {
    const { conf } = await layered(
      t,
      { registry: 'https://user/' },
      { registries: { npm: 'https://project/' } },
    )
    // both of these re-run the user config validator
    await conf.addConfigToFile('user', { tag: 'beta' })
    await conf.deleteConfigKeys('user', ['tag'])
    t.equal(
      conf.get('registry'),
      undefined,
      'the user layer did not get stacked back on top',
    )
    t.strictSame(
      conf.options.registries,
      { gh: 'https://npm.pkg.github.com/', npm: 'https://project/' },
      'and neither did its registries',
    )
  })

  await t.test('layers are exposed, and track writes', async t => {
    const { conf } = await layered(
      t,
      { registries: { npm: 'https://user/', main: 'https://main/' } },
      { tag: 'beta' },
    )
    t.strictSame(conf.layers.project, { tag: 'beta' })
    t.strictSame(conf.layers.user?.registries, {
      npm: 'https://user/',
      main: 'https://main/',
    })
    await conf.deleteConfigKeys('user', ['registries.npm'])
    t.strictSame(
      conf.layers.user?.registries,
      { main: 'https://main/' },
      'a write to a file updates its layer',
    )
  })

  await t.test('a vanished layer is dropped', async t => {
    const { conf, dir } = await layered(
      t,
      { registry: 'https://user/' },
      { registry: 'https://project/' },
    )
    t.equal(conf.options.registry, 'https://project/')
    t.equal(
      conf.options.registryIsDefault,
      undefined,
      'a configured registry is not a default',
    )
    t.chdir(dir)
    writeFileSync(dir + '/vlt.json', JSON.stringify({}))
    // parse() round-trips the resolved values through VLT_* env vars, and
    // env beats both config files.
    clearEnv()
    await conf.reloadFromDisk()
    t.equal(conf.layers.project, undefined)
    t.equal(
      conf.options.registry,
      'https://user/',
      'falls back to the user config',
    )
  })

  await t.test('a spec alias colliding across files', async t => {
    await t.rejects(
      layered(
        t,
        { registries: { acme: 'https://user/' } },
        { 'jsr-registries': { acme: 'https://project/' } },
        ['install'],
      ),
      { cause: { code: 'ECONFIG', name: 'jsr-registries.acme' } },
    )
  })

  await t.test(
    'an invalid value is blamed on its own file',
    async t => {
      const dir = t.testdir({
        'vlt.json': JSON.stringify({ config: { tag: 'beta' } }),
        xdg: {
          'vlt.json': JSON.stringify({
            config: { 'fetch-retries': 'not a number' },
          }),
        },
        '.git': {},
      })
      const { Config } = await t.mockImport<
        typeof import('../../src/config/index.ts')
      >('../../src/config/index.ts', {
        '@vltpkg/xdg': {
          XDG: class XDG {
            config() {
              return dir + '/xdg/vlt.json'
            }
            cache() {
              return dir + '/default/cache'
            }
            data() {
              return dir + '/default/data'
            }
          },
        },
      })
      clearEnv()
      await t.rejects(Config.load(dir, ['vlt'], true), {
        cause: { path: dir + '/xdg/vlt.json', name: 'fetch-retries' },
      })
    },
  )
})

t.test('configWriteTarget', async t => {
  const { configWriteTarget } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const conf = (config: string) =>
    ({ get: () => config }) as unknown as Parameters<
      typeof configWriteTarget
    >[0]
  t.equal(configWriteTarget(conf('user'), 'project'), 'user')
  t.equal(configWriteTarget(conf('project'), 'user'), 'project')
  t.equal(configWriteTarget(conf('all'), 'user'), 'user')
})

t.test('pairsToRecords/recordsToPairs round-trip', async t => {
  const { pairsToRecords, recordsToPairs } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  const records = {
    tag: 'beta',
    registries: { npm: 'https://npm/' },
    command: {
      publish: { registries: { npm: 'https://publish/' } },
    },
  }
  const pairs = recordsToPairs({
    ...records,
    projectRoot: '/p',
    storeRoot: '/s',
    // internal, not a config value
    registryIsDefault: true,
  })
  t.strictSame(pairs, {
    tag: 'beta',
    registries: ['npm=https://npm/'],
    command: { publish: { registries: ['npm=https://publish/'] } },
  })
  t.strictSame(
    pairsToRecords(pairs as Parameters<typeof pairsToRecords>[0]),
    records,
  )
})

t.test('record fields merge file -> env -> cli', async t => {
  const load = async (
    t: Test,
    argv: string[],
    config: Record<string, unknown> = {
      registries: { npm: 'https://npm/', loc: 'https://file-loc/' },
      'git-hosts': { gh2: 'git+ssh://file/$1' },
      workspace: ['a'],
    },
  ) => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ config }),
      '.git': {},
    })
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    return Config.load(dir, argv, true)
  }

  t.test('cli merges over file', async t => {
    const c = await load(t, [
      'install',
      '--registries',
      'x=https://cli-x/',
      '--git-hosts',
      'gh3=git+ssh://cli/$1',
      '--workspace',
      'b',
    ])
    t.strictSame(c.getRecord('registries'), {
      npm: 'https://npm/',
      loc: 'https://file-loc/',
      x: 'https://cli-x/',
    })
    t.strictSame(c.getRecord('git-hosts'), {
      gh2: 'git+ssh://file/$1',
      gh3: 'git+ssh://cli/$1',
    })
    t.strictSame(c.get('workspace'), ['b'], 'plain lists replace')
    t.strictSame(c.explicit, {
      registries: ['x=https://cli-x/'],
      'git-hosts': ['gh3=git+ssh://cli/$1'],
      workspace: ['b'],
    })
  })

  t.test('cli wins over env wins over file, per key', async t => {
    process.env.VLT_REGISTRIES =
      'loc=https://env-loc/\ne=https://env-e/\nx=https://env-x/'
    process.env.VLT_REGISTRY = 'https://env-reg/'
    const c = await load(t, [
      'install',
      '--registries',
      'x=https://cli-x/',
    ])
    t.strictSame(c.getRecord('registries'), {
      npm: 'https://npm/',
      loc: 'https://env-loc/',
      e: 'https://env-e/',
      x: 'https://cli-x/',
    })
    t.strictSame(c.explicit, {
      registry: 'https://env-reg/',
      registries: [
        'loc=https://env-loc/',
        'e=https://env-e/',
        'x=https://cli-x/',
      ],
    })
  })

  t.test(
    'env scalar under a command block is not explicit',
    async t => {
      process.env.VLT_REGISTRY = 'https://env/'
      const c = await load(t, ['install'], {
        command: { install: { registry: 'https://blk/' } },
      })
      t.equal(c.get('registry'), 'https://blk/')
      t.strictSame(c.explicit, {})
    },
  )

  t.test('pair with no value is kept', async t => {
    const c = await load(t, ['install', '--registries', 'bare'])
    t.match(c.get('registries'), [
      'npm=https://npm/',
      'loc=https://file-loc/',
      'bare',
    ])
  })

  t.test('file and cli pairs deduped by key', async t => {
    const c = await load(t, [
      'install',
      '--registries',
      'loc=https://x/',
    ])
    t.strictSame(c.get('registries'), [
      'npm=https://npm/',
      'loc=https://x/',
    ])
  })

  t.test('plain argv has nothing explicit', async t => {
    const c = await load(t, ['install'])
    t.strictSame(c.explicit, {})
    t.strictSame(c.getRecord('registries'), {
      npm: 'https://npm/',
      loc: 'https://file-loc/',
    })
  })

  t.test('cli record with no file value', async t => {
    const c = await load(
      t,
      ['install', '--scoped-registries', '@a=https://a/'],
      {},
    )
    t.strictSame(c.getRecord('scoped-registries'), {
      '@a': 'https://a/',
    })
  })

  t.test('command block replaces top level, cli merges', async t => {
    const c = await load(
      t,
      ['install', '--registries', 'x=https://cli-x/'],
      {
        registries: { npm: 'https://npm/' },
        command: {
          install: { registries: { blk: 'https://blk/' } },
        },
      },
    )
    t.strictSame(c.getRecord('registries'), {
      blk: 'https://blk/',
      x: 'https://cli-x/',
    })
  })

  t.test('nested vlt: inherited env is not explicit', async t => {
    await load(t, ['install', '--registries', 'x=https://cli-x/'])
    t.equal(
      process.env.VLT_REGISTRIES,
      'npm=https://npm/\nloc=https://file-loc/\nx=https://cli-x/',
    )
    const c = await load(t, ['install'], {})
    t.strictSame(c.explicit, { registries: ['x=https://cli-x/'] })
    t.strictSame(
      c.getRecord('registries'),
      {
        npm: 'https://npm/',
        loc: 'https://file-loc/',
        x: 'https://cli-x/',
      },
      'inherited env still applies',
    )
  })

  t.test(
    'nested vlt: env changed for the child is explicit',
    async t => {
      await load(t, ['install'])
      process.env.VLT_REGISTRIES = `${process.env.VLT_REGISTRIES}\ny=https://y/`
      process.env.VLT_REGISTRY = 'https://child/'
      const c = await load(t, ['install'], {})
      t.strictSame(c.explicit, {
        registry: 'https://child/',
        registries: ['y=https://y/'],
      })
    },
  )

  t.test('bad parent env is ignored', async t => {
    for (const bad of [
      '{',
      '{}',
      '[]',
      '1',
      '{"explicit":{},"env":{"VLT_REGISTRY":1}}',
      '{"explicit":{"registry":{}},"env":{"VLT_REGISTRY":"https://env/"}}',
    ]) {
      clearEnv()
      process.env.__VLT_INTERNAL_EXPLICIT = bad
      process.env.VLT_REGISTRY = 'https://env/'
      const c = await load(t, ['install'])
      t.strictSame(c.explicit, { registry: 'https://env/' }, bad)
    }
    for (const bad of ['{"a":"b"}', '"loc=http://x/"', '[1]']) {
      clearEnv()
      process.env.VLT_REGISTRIES = 'loc=http://x/'
      process.env.__VLT_INTERNAL_EXPLICIT = `{"explicit":{"registries":${bad}},"env":{"VLT_REGISTRIES":"loc=http://x/"}}`
      const c = await load(t, ['install'])
      t.strictSame(c.explicit, { registries: ['loc=http://x/'] }, bad)
    }
  })

  t.end()
})

t.test('colliding spec prefix aliases', async t => {
  const gh = { registries: { github: 'https://x/' } }
  const load = async (
    t: Test,
    argv: string[],
    config: Record<string, unknown> = {},
  ) => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ config }),
      '.git': {},
    })
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    return Config.load(dir, argv, true)
  }
  const rejected = {
    cause: { code: 'ECONFIG', name: 'registries.github' },
  }

  await t.test('cli', t =>
    t.rejects(
      load(t, ['install', '--registries', 'github=https://x/']),
      rejected,
    ),
  )
  await t.test('vlt.json', t =>
    t.rejects(load(t, ['install'], gh), rejected),
  )
  await t.test('env', async t => {
    process.env.VLT_REGISTRIES = 'github=https://x/'
    t.teardown(clearEnv)
    await t.rejects(load(t, ['install']), rejected)
  })
  await t.test('command block', t =>
    t.rejects(
      load(t, ['install'], { command: { install: gh } }),
      rejected,
    ),
  )
  await t.test('other command block', async t => {
    const c = await load(t, ['ls'], { command: { install: gh } })
    t.equal(c.getRecord('registries').github, undefined)
  })
  await t.test('vlt config is exempt', async t => {
    const c = await load(t, ['config', 'list'], gh)
    t.equal(c.getRecord('registries').github, 'https://x/')
  })
})

t.test('--global', async t => {
  const setup = async (t: Test, userConfig?: unknown) => {
    const dir = t.testdir({
      xdg: {
        config: {
          vlt:
            userConfig ?
              { 'vlt.json': JSON.stringify({ config: userConfig }) }
            : {},
        },
      },
      cwd: {
        '.git': {},
        'package.json': JSON.stringify({ name: 'cwd' }),
        'vlt.json': JSON.stringify({
          config: { registry: 'https://cwd.example/' },
          workspaces: 'nope/*',
        }),
      },
      g: {
        packages: {
          'x-ws': {
            'package.json': JSON.stringify({ name: 'x-ws' }),
          },
        },
      },
    })
    const xdg = resolve(dir, 'xdg')
    const home = resolve(dir, 'home')
    t.chdir(resolve(dir, 'cwd'))
    unload()
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', {
      'node:os': t.createMock(OS, { homedir: () => home }),
      '@vltpkg/xdg': {
        XDG: class extends XDG {
          base = {
            config: resolve(xdg, 'config'),
            cache: resolve(xdg, 'cache'),
            data: resolve(xdg, 'data'),
            state: resolve(xdg, 'state'),
            runtime: resolve(xdg, 'runtime'),
          }
        },
      },
    })
    return {
      Config,
      cwd: resolve(dir, 'cwd'),
      g: resolve(dir, 'g'),
      home,
      dflt: resolve(xdg, 'data/vlt/global'),
    }
  }

  t.test('switch to the global project', async t => {
    const { Config, cwd, g } = await setup(t)
    const conf = await Config.load(
      cwd,
      ['install', '-g', `--global-dir=${g}`],
      true,
    )
    t.equal(conf.projectRoot, g)
    t.equal(conf.globalRoot, g)
    t.equal(conf.get('global'), true)
    t.equal(conf.explicit.global, true)
    t.equal(conf.get('registry'), undefined, 'cwd config not read')
    t.strictSame(
      JSON.parse(readFileSync(resolve(g, 'vlt.json'), 'utf8')),
      { workspaces: 'packages/*' },
    )
    t.ok(existsSync(resolve(g, 'package.json')))
    t.ok(conf.options.monorepo?.get('x-ws'), 'global monorepo')
    t.equal(process.env.VLT_GLOBAL, undefined, 'not passed on')
    t.equal(process.env.VLT_GLOBAL_DIR, g)
  })

  t.test('from env', async t => {
    const { Config, cwd, g } = await setup(t)
    process.env.VLT_GLOBAL = '1'
    process.env.VLT_GLOBAL_DIR = '../g'
    const conf = await Config.load(cwd, ['i'], true)
    t.equal(conf.globalRoot, g, 'relative to cwd')
    t.equal(process.env.VLT_GLOBAL_DIR, g, 'absolute for nested vlt')
  })

  t.test('~ is home', async t => {
    const { Config, cwd, home } = await setup(t)
    for (const [dir, want] of [
      ['~', home],
      ['~/g', resolve(home, 'g')],
      ['~x', resolve(cwd, '~x')],
    ] as const) {
      const conf = await Config.load(
        cwd,
        ['install', '-g', `--global-dir=${dir}`],
        true,
      )
      t.equal(conf.globalRoot, want, dir)
      clearEnv()
    }
  })

  t.test('global project cannot be created', async t => {
    const { Config, cwd } = await setup(t)
    const g = resolve(cwd, 'package.json', 'g')
    await t.rejects(
      Config.load(cwd, ['install', '-g', `--global-dir=${g}`], true),
      {
        message: 'Could not create the global project',
        cause: { code: 'ECONFIG', found: g, cause: Error },
      },
    )
  })

  t.test('disabled in env', async t => {
    const { Config, cwd, g } = await setup(t)
    process.env.VLT_GLOBAL = '0'
    const conf = await Config.load(
      cwd,
      ['install', `--global-dir=${g}`],
      true,
    )
    t.equal(conf.globalRoot, undefined)
    t.equal(conf.projectRoot, cwd)
    t.notOk(existsSync(resolve(g, 'package.json')))
  })

  t.test('from user config', async t => {
    const { Config, cwd, home } = await setup(t, {
      global: true,
      'global-dir': '~/g',
    })
    const conf = await Config.load(cwd, ['install'], true)
    t.equal(conf.globalRoot, resolve(home, 'g'))
    t.equal(conf.explicit.global, undefined)
  })

  t.test('relative global-dir in user config', async t => {
    const { Config, cwd } = await setup(t, { 'global-dir': '../g' })
    await t.rejects(Config.load(cwd, ['install', '-g'], true), {
      message: 'global-dir in the user config must be absolute',
      cause: { code: 'ECONFIG', found: '../g' },
    })
  })

  t.test('no switch', async t => {
    const { Config, cwd, g } = await setup(t)
    for (const argv of [
      ['run', 'x', '-g'],
      ['-g'],
      ['install', '-g', '--help'],
      ['install'],
    ]) {
      const conf = await Config.load(
        cwd,
        [...argv, `--global-dir=${g}`],
        true,
      )
      t.equal(conf.globalRoot, undefined, argv.join(' '))
      t.equal(conf.projectRoot, cwd)
      t.equal(conf.get('registry'), 'https://cwd.example/')
      clearEnv()
    }
    const conf = await Config.load(
      cwd,
      ['install', '-g', `--global-dir=${g}`],
      true,
      false,
    )
    t.equal(conf.globalRoot, undefined, 'not allowed')
    t.notOk(existsSync(resolve(g, 'package.json')), 'no skeleton')
  })

  t.test('default and empty global-dir', async t => {
    const { Config, cwd, dflt } = await setup(t)
    const def = await Config.load(cwd, ['install', '-g'], true)
    t.equal(def.globalRoot, dflt)
    clearEnv()
    const empty = await Config.load(
      cwd,
      ['install', '-g', '--global-dir='],
      true,
    )
    t.equal(empty.globalRoot, dflt, 'empty cli value')
    clearEnv()
    process.env.VLT_GLOBAL_DIR = ''
    const emptyEnv = await Config.load(cwd, ['install', '-g'], true)
    t.equal(emptyEnv.globalRoot, dflt, 'empty env value')
  })

  t.test('empty global-dir in user config', async t => {
    const { Config, cwd, dflt } = await setup(t, { 'global-dir': '' })
    const conf = await Config.load(cwd, ['install', '-g'], true)
    t.equal(conf.globalRoot, dflt)
  })

  t.test('setup --path', async t => {
    const { Config, cwd, g } = await setup(t)
    const conf = await Config.load(
      cwd,
      ['setup', '--path', `--global-dir=${g}`],
      true,
    )
    t.equal(conf.globalRoot, g)
    t.equal(conf.projectRoot, g)
    t.ok(existsSync(resolve(g, 'package.json')), 'skeleton')
    t.equal(conf.get('registry'), undefined, 'cwd config not read')
    t.equal(conf.get('path'), true)
    t.notOk('path' in conf.options, 'not a request option')
    clearEnv()
    process.env.VLT_GLOBAL_DIR = g
    const env = await Config.load(cwd, ['setup', '--path'], true)
    t.equal(env.globalRoot, g, 'global-dir from env')
    clearEnv()
    const bin = await Config.load(
      cwd,
      ['setup', '--path', `--global-dir=${g}`, '--global-bin-dir=/b'],
      true,
    )
    t.equal(bin.globalBinDir, resolve('/b'))
    for (const argv of [
      ['setup'],
      ['install', '--path'],
      ['setup', '--path', '--help'],
    ]) {
      clearEnv()
      const c = await Config.load(
        cwd,
        [...argv, `--global-dir=${g}`],
        true,
      )
      t.equal(c.globalRoot, undefined, argv.join(' '))
    }
    clearEnv()
    process.env.VLT_PATH = '1'
    const vltPath = await Config.load(
      cwd,
      ['setup', `--global-dir=${g}`],
      true,
    )
    t.equal(vltPath.globalRoot, undefined, 'VLT_PATH ignored')
  })

  t.test('setup with path in user config', async t => {
    const { Config, cwd, g } = await setup(t, { path: true })
    const conf = await Config.load(
      cwd,
      ['setup', `--global-dir=${g}`],
      true,
    )
    t.equal(conf.globalRoot, undefined)
  })

  t.test('globalProject', async t => {
    t.test('setup: not switched to', async t => {
      const { Config, cwd, g, dflt } = await setup(t)
      const conf = await Config.load(
        cwd,
        ['setup', `--global-dir=${g}`],
        true,
      )
      t.equal(conf.globalRoot, undefined)
      t.strictSame(conf.globalProject(), {
        root: g,
        binDir: undefined,
      })
      t.notOk(existsSync(resolve(g, 'package.json')), 'no skeleton')
      t.equal(
        conf.get('registry'),
        'https://cwd.example/',
        'cwd config',
      )
      clearEnv()
      const def = await Config.load(cwd, ['setup'], true)
      t.strictSame(def.globalProject(), {
        root: dflt,
        binDir: undefined,
      })
      clearEnv()
      process.env.VLT_GLOBAL_DIR = g
      const env = await Config.load(cwd, ['setup', 'acme'], true)
      t.strictSame(env.globalProject(), {
        root: g,
        binDir: undefined,
      })
    })

    t.test('setup: user config', async t => {
      const { Config, cwd, home } = await setup(t, {
        'global-dir': '~/g',
        'global-bin-dir': '~/b',
      })
      const conf = await Config.load(cwd, ['setup'], true)
      t.strictSame(conf.globalProject(), {
        root: resolve(home, 'g'),
        binDir: resolve(home, 'b'),
      })
    })

    t.test('setup: never from the project vlt.json', async t => {
      const { Config, cwd, dflt } = await setup(t)
      writeFileSync(
        resolve(cwd, 'vlt.json'),
        JSON.stringify({
          config: {
            'global-dir': '/nope',
            'global-bin-dir': '/nope',
          },
        }),
      )
      const conf = await Config.load(cwd, ['setup'], true)
      t.strictSame(conf.globalProject(), {
        root: dflt,
        binDir: undefined,
      })
    })

    t.test('switched: the global project', async t => {
      const { Config, cwd, g } = await setup(t)
      for (const argv of [
        ['setup', '--path'],
        ['install', '-g'],
      ]) {
        const conf = await Config.load(
          cwd,
          [...argv, `--global-dir=${g}`, '--global-bin-dir=/b'],
          true,
        )
        t.strictSame(
          conf.globalProject(),
          { root: g, binDir: resolve('/b') },
          argv.join(' '),
        )
        t.equal(conf.globalRoot, g)
        clearEnv()
      }
    })

    t.test('none', async t => {
      const { Config, cwd, g } = await setup(t)
      for (const argv of [['install'], ['setup', '--help'], []]) {
        const conf = await Config.load(
          cwd,
          [...argv, `--global-dir=${g}`],
          true,
        )
        t.equal(conf.globalProject(), undefined, argv.join(' '))
        clearEnv()
      }
    })

    t.test('setup: relative global-dir in user config', async t => {
      const { Config, cwd } = await setup(t, { 'global-dir': '../g' })
      await t.rejects(Config.load(cwd, ['setup'], true), {
        message: 'global-dir in the user config must be absolute',
        cause: { code: 'ECONFIG', found: '../g' },
      })
    })

    t.test(
      'setup: relative global-bin-dir in user config',
      async t => {
        const { Config, cwd } = await setup(t, {
          'global-bin-dir': 'b',
        })
        await t.rejects(Config.load(cwd, ['setup'], true), {
          message:
            'global-bin-dir in the user config must be absolute',
          cause: { code: 'ECONFIG', found: 'b' },
        })
      },
    )
  })

  t.test('global-bin-dir', async t => {
    const gArgs = (g: string, ...a: string[]) => [
      'install',
      '-g',
      `--global-dir=${g}`,
      ...a,
    ]

    t.test('cli', async t => {
      const { Config, cwd, g, home } = await setup(t)
      for (const [dir, want] of [
        ['~/b', resolve(home, 'b')],
        ['b', resolve(cwd, 'b')],
      ] as const) {
        const conf = await Config.load(
          cwd,
          gArgs(g, `--global-bin-dir=${dir}`),
          true,
        )
        t.equal(conf.globalBinDir, want, dir)
        t.equal(
          process.env.VLT_GLOBAL_BIN_DIR,
          want,
          'for nested vlt',
        )
        clearEnv()
      }
    })

    t.test('env', async t => {
      const { Config, cwd, g } = await setup(t)
      process.env.VLT_GLOBAL_BIN_DIR = '../b'
      const conf = await Config.load(cwd, gArgs(g), true)
      t.equal(conf.globalBinDir, resolve(cwd, '../b'))
    })

    t.test('user config', async t => {
      const { Config, cwd, g, home } = await setup(t, {
        'global-bin-dir': '~/b',
      })
      const want = resolve(home, 'b')
      const conf = await Config.load(cwd, gArgs(g), true)
      t.equal(conf.globalBinDir, want)
      clearEnv()
      const empty = await Config.load(
        cwd,
        gArgs(g, '--global-bin-dir='),
        true,
      )
      t.equal(empty.globalBinDir, want, 'empty cli value')
      clearEnv()
      process.env.VLT_GLOBAL_BIN_DIR = ''
      const emptyEnv = await Config.load(cwd, gArgs(g), true)
      t.equal(emptyEnv.globalBinDir, want, 'empty env value')
    })

    t.test('relative in user config', async t => {
      const { Config, cwd, g } = await setup(t, {
        'global-bin-dir': 'b',
      })
      await t.rejects(Config.load(cwd, gArgs(g), true), {
        message: 'global-bin-dir in the user config must be absolute',
        cause: { code: 'ECONFIG', found: 'b' },
      })
      clearEnv()
      const conf = await Config.load(cwd, ['install'], true)
      t.equal(conf.globalBinDir, undefined, 'not read without -g')
    })

    t.test('never from the global project vlt.json', async t => {
      const { Config, cwd, g } = await setup(t)
      writeFileSync(
        resolve(g, 'vlt.json'),
        JSON.stringify({
          workspaces: 'packages/*',
          config: { 'global-bin-dir': '/x' },
        }),
      )
      const conf = await Config.load(cwd, gArgs(g), true)
      t.equal(conf.globalBinDir, undefined)
      t.equal(process.env.VLT_GLOBAL_BIN_DIR, undefined)
    })

    t.test('project vlt.json value not passed on', async t => {
      const { Config, cwd } = await setup(t)
      writeFileSync(
        resolve(cwd, 'vlt.json'),
        JSON.stringify({ config: { 'global-bin-dir': '/x' } }),
      )
      const conf = await Config.load(cwd, ['install'], true)
      t.equal(conf.globalBinDir, undefined)
      t.equal(process.env.VLT_GLOBAL_BIN_DIR, undefined)
      clearEnv()
      process.env.VLT_GLOBAL_BIN_DIR = '/y'
      await Config.load(cwd, ['install'], true)
      t.equal(process.env.VLT_GLOBAL_BIN_DIR, '/y', 'env kept')
      clearEnv()
      await Config.load(cwd, ['install', '--global-bin-dir=/z'], true)
      t.equal(process.env.VLT_GLOBAL_BIN_DIR, '/z', 'cli passed on')
    })
  })
})

t.test('the agent view is the markdown view', async t => {
  const fixtures = t.testdir({
    none: { 'vlt.json': '{}', '.git': {} },
    file: {
      'vlt.json': JSON.stringify({ config: { view: 'agent' } }),
      '.git': {},
    },
    cmd: {
      'vlt.json': JSON.stringify({
        config: { command: { ls: { view: 'agent' } } },
      }),
      '.git': {},
    },
  })
  const load = async (
    fixture: string,
    argv: string[],
    env?: string,
  ) => {
    clearEnv()
    if (env !== undefined) process.env.VLT_VIEW = env
    const dir = resolve(fixtures, fixture)
    t.chdir(dir)
    unload()
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    return Config.load(dir, ['ls', ...argv], true)
  }

  for (const [name, fixture, argv, env, explicit] of [
    ['cli', 'none', ['--view=agent'], undefined, 'markdown'],
    ['env', 'none', [], 'agent', 'markdown'],
    ['vlt.json', 'file', [], undefined, undefined],
    ['command block', 'cmd', [], undefined, undefined],
    ['markdown', 'none', ['--view=markdown'], undefined, 'markdown'],
  ] as const) {
    const conf = await load(fixture, [...argv], env)
    t.equal(conf.get('view'), 'markdown', name)
    t.equal(conf.values.view, 'markdown', `${name}: values`)
    t.equal(conf.explicit.view, explicit, `${name}: explicit`)
    t.equal(process.env.VLT_VIEW, 'markdown', `${name}: children`)
  }
})
