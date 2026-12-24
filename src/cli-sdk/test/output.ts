import type { Test } from 'tap'
import t from 'tap'

t.intercept(process.stdout, 'isTTY', { value: false })
t.intercept(process.stderr, 'isTTY', { value: false })
t.intercept(process, 'env', {
  value: Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !['FORCE_COLOR', 'NO_COLOR', 'CI'].includes(k),
    ),
  ),
})

import type { Jack } from 'jackspeak'
import type { LoadedConfig } from '../src/config/index.ts'
import type { Command } from '../src/index.ts'
import type { ViewFn, ViewOptions } from '../src/view.ts'
import * as view from '../src/view.ts'
import * as printErr from '../src/print-err.ts'
import * as globalState from '../src/global-state.ts'
import { MAX_DOC } from '../src/markdown.ts'
import { checkMarkdown } from './fixtures/markdown-check.ts'

const swept: string[] = []

// make sure these are loaded after the isTTY intercept
const {
  outputCommand,
  flushAndExit,
  flushStream,
  getView,
  stderr,
  stdout,
} = await t.mockImport<typeof import('../src/output.ts')>(
  '../src/output.ts',
  {
    '../src/print-err.ts': t.createMock(printErr, {
      printErr(
        err: unknown,
        _usage: unknown,
        _stderr: unknown,
        opts: unknown,
        context: unknown,
      ) {
        errsPrinted.push(err)
        errOpts.push(opts)
        errContexts.push(context)
      },
    }),
    '../src/view.ts': view,
    '../src/global-state.ts': t.createMock(globalState, {
      sweepPendingRemove: async (root: string) => {
        swept.push(root)
      },
    }),
  },
)

const errsPrinted: unknown[] = []
// the format options and the context of each printErr call
const errOpts: unknown[] = []
const errContexts: unknown[] = []
// errsPrinted.length at each conf.abort()
const aborted: number[] = []
const abort = () => {
  aborted.push(errsPrinted.length)
}

t.test('stdout, stderr', t => {
  const logs = t.capture(console, 'log').args
  const errs = t.capture(console, 'error').args
  stdout('standard', 'out')
  stderr('std', 'err')
  t.strictSame(logs(), [['standard', 'out']])
  t.strictSame(errs(), [['std', 'err']])
  t.end()
})

t.test('flushStream', async t => {
  const written: string[] = []
  const stream = (writableLength: number) => ({
    writableLength,
    write: (chunk: string, cb: () => void) => {
      written.push(chunk)
      cb()
      return true
    },
    end: (cb: () => void) => {
      written.push('end')
      cb()
    },
  })
  await flushStream(stream(0))
  t.strictSame(written, [], 'an empty stream is not written to')
  await flushStream(stream(100))
  t.strictSame(written, [''], 'a queued stream is waited on')
  t.intercept(process, 'versions', {
    value: { ...process.versions, bun: '1.4.2' },
  })
  await flushStream(stream(0))
  t.strictSame(written, ['', 'end'], 'bun: the stream is ended')
})

t.test('flushAndExit', async t => {
  const exits = t.capture(process, 'exit').args
  await flushAndExit(3)
  t.strictSame(exits(), [[3]])
})

t.test('getView', async t => {
  const json = (x: unknown) => x
  const human = (x: unknown) => x
  const x = {}
  const options = {} as ViewOptions
  const confJson = {
    values: { view: 'json' },
  } as LoadedConfig
  const confHuman = {
    values: { view: 'human' },
  } as LoadedConfig
  t.equal(await getView(confJson, { json, human }), json)
  const id = (await getView(confHuman)) as ViewFn
  const xx = id(x, options, confHuman)
  t.equal(xx, x, 'identity function returned')

  const confUnknown = {
    values: { view: 'unknown' as any },
  } as LoadedConfig
  process.env.VLT_VIEW = 'unknown'
  const unknown = await getView(confUnknown, { json, human })
  t.equal(
    unknown,
    json,
    'json view was returned for unknown view name',
  )
  t.equal(process.env.VLT_VIEW, 'json', 'set view config to default')
  const viewFn = (() => {}) as ViewFn<true>
  t.equal(await getView(confHuman, viewFn), viewFn)
  t.equal(
    await getView(
      confHuman,
      view.lazyView(async () => viewFn),
    ),
    viewFn,
  )

  let loaded = false
  const lazyHuman = view.lazyView(async () => {
    loaded = true
    return human
  })
  t.equal(await getView(confHuman, { json, human: lazyHuman }), human)
  t.ok(loaded, 'lazy view loader ran for human view')

  loaded = false
  const confSilent = {
    values: { view: 'silent' },
  } as LoadedConfig
  const silent = await getView(confSilent, {
    json,
    human: lazyHuman,
  })
  t.equal(
    (silent as ViewFn)(undefined, options, confSilent),
    undefined,
  )
  t.notOk(loaded, 'lazy view loader skipped for silent view')
  t.end()
})

t.test('outputCommand', async t => {
  const confJson = {
    explicit: {},
    values: { view: 'json' },
  } as LoadedConfig
  const confHuman = {
    explicit: {},
    values: { view: 'human' },
    abort,
  } as LoadedConfig
  const confInspect = {
    explicit: {},
    values: { view: 'inspect' },
    abort,
  } as LoadedConfig
  const confHelp = {
    explicit: {},
    values: { help: true },
  } as LoadedConfig

  const cliCommand: Command<true> = {
    async command() {
      return true
    },
    usage: () => ({ usage: () => 'usage' }) as Jack,
    views: {
      json: x => x,
      human: x => ({ ohthehumanity: x }),
    },
  }

  t.test('output usage', async t => {
    const logs = t.capture(console, 'log').args
    await outputCommand(cliCommand, confHelp)
    t.strictSame(logs(), [['usage']])
  })

  t.test('success output (json)', async t => {
    const logs = t.capture(console, 'log').args
    await outputCommand(cliCommand, confJson)
    t.strictSame(logs(), [['true']])
  })

  t.test('success output (human)', async t => {
    const logs = t.capture(console, 'log').args
    await outputCommand(cliCommand, confHuman)
    t.strictSame(logs(), [['{ ohthehumanity: true }']])
  })

  t.test('success output (silent)', async t => {
    const logs = t.capture(console, 'log').args
    const confSilent = {
      explicit: {},
      values: { view: 'silent' },
    } as LoadedConfig
    await outputCommand(cliCommand, confSilent)
    t.strictSame(logs(), [], 'no output produced with silent view')
  })

  t.test('undefined output', async t => {
    const logs = t.capture(console, 'log').args
    await outputCommand(
      {
        async command() {
          return undefined
        },
        usage: () => ({ usage: () => 'usage' }) as Jack,
        views: {
          human: x => ({ ohthehumanity: x }),
        },
      },
      confHuman,
    )
    t.strictSame(logs(), [])
  })

  t.test('missing view', async t => {
    const logs = t.capture(console, 'log').args
    await outputCommand(
      {
        async command() {
          return true
        },
        usage: () => ({ usage: () => 'usage' }) as Jack,
        views: {},
      },
      { explicit: {}, values: {} } as LoadedConfig,
    )
    t.strictSame(logs(), [['true']])
  })

  t.test('fail output', async t => {
    errsPrinted.length = 0
    aborted.length = 0
    const { exitCode = 0 } = process
    const exits = t.capture(process, 'exit').args
    t.teardown(() => {
      if (t.passing()) process.exitCode = exitCode
    })
    cliCommand.command = async () => {
      throw new Error('poop')
    }
    await outputCommand(cliCommand, confInspect)
    t.strictSame(exits(), [], 'no forced exit')
    t.strictSame(aborted, [1], 'aborted after printing')
    t.equal(process.exitCode, 1)
    t.strictSame(errsPrinted, [new Error('poop')])
  })

  t.test('fail output passes the view and the command', async t => {
    errContexts.length = 0
    const { exitCode = 0 } = process
    t.teardown(() => {
      if (t.passing()) process.exitCode = exitCode
    })
    cliCommand.command = async () => {
      throw new Error('poop')
    }
    await outputCommand(cliCommand, {
      explicit: {},
      values: { view: 'inspect' },
      command: 'ls',
      abort,
    } as unknown as LoadedConfig)
    t.strictSame(errContexts, [{ view: 'inspect', command: 'ls' }])
  })

  t.test('fail output with error cause code', async t => {
    errsPrinted.length = 0
    aborted.length = 0
    const { exitCode = 0 } = process
    const exits = t.capture(process, 'exit').args
    t.teardown(() => {
      if (t.passing()) process.exitCode = exitCode
    })
    cliCommand.command = async () => {
      throw new Error('boom', { cause: { code: 'ECODE' } })
    }
    await outputCommand(cliCommand, confInspect)
    t.strictSame(exits(), [], 'no forced exit')
    t.strictSame(aborted, [1], 'aborted after printing')
    t.equal(process.exitCode, 1)
    t.strictSame(errsPrinted, [
      new Error('boom', { cause: { code: 'ECODE' } }),
    ])
  })

  t.test('fail output with onError method', async t => {
    errsPrinted.length = 0
    aborted.length = 0
    const { exitCode = 0 } = process
    t.teardown(() => {
      if (t.passing()) process.exitCode = exitCode
    })
    const exits = t.capture(process, 'exit').args
    let sawError: unknown = undefined
    cliCommand.views = class extends view.ViewClass<true> {
      error(err: unknown) {
        sawError = err
      }
    }
    cliCommand.command = async () => {
      throw new Error('asdf')
    }
    await outputCommand(cliCommand, confHuman)
    t.strictSame(exits(), [], 'no forced exit')
    t.strictSame(aborted, [1], 'aborted after printing')
    t.equal(process.exitCode, 1)
    t.match(sawError, new Error('asdf'))
    t.equal(errsPrinted[0], sawError, 'printed the error we saw')
  })

  t.test('needsRegistry', async t => {
    // the built-in aliases, written out so these fail without the
    // built-in `npm` mirror
    const builtins = {
      gh: 'https://npm.pkg.github.com/',
      npm: 'https://registry.vlt.io/upstream/npm/',
    }
    const registryCommand: Command<true> = {
      async command() {
        return true
      },
      usage: () => ({ usage: () => 'usage' }) as Jack,
      views: { json: x => x },
      needsRegistry: 'write',
    }
    const readCommand: Command<true> = {
      ...registryCommand,
      needsRegistry: 'read',
    }

    t.test(
      'write: ECONFIG when only built-in defaults are configured',
      async t => {
        errsPrinted.length = 0
        aborted.length = 0
        const { exitCode = 0 } = process
        const exits = t.capture(process, 'exit').args
        t.teardown(() => {
          if (t.passing()) process.exitCode = exitCode
        })
        // built-in defaults (gh, the read-only npm mirror) left at
        // their default URLs do not count as the user having
        // configured a registry
        await outputCommand(registryCommand, {
          explicit: {},
          values: { view: 'json' },
          get: () => undefined,
          options: {
            'default-registry-alias': 'npm',
            registries: builtins,
          },
          abort,
        } as unknown as LoadedConfig)
        t.strictSame(exits(), [], 'no forced exit')
        t.strictSame(aborted, [1], 'aborted after printing')
        t.equal(process.exitCode, 1)
        t.match(errsPrinted[0], {
          message: /^Missing registry configuration/,
          cause: { code: 'ECONFIG' },
        })
        t.match(String(errsPrinted[0]), /read-only public mirror/)
        t.match(String(errsPrinted[0]), /publishConfig\.registry/)
        t.match(String(errsPrinted[0]), /docs\.vlt\.sh\/cli/)
      },
    )

    t.test('read: runs with only the built-in defaults', async t => {
      const logs = t.capture(console, 'log').args
      await outputCommand(readCommand, {
        explicit: {},
        values: { view: 'json' },
        get: () => undefined,
        options: {
          'default-registry-alias': 'npm',
          registries: builtins,
        },
      } as unknown as LoadedConfig)
      t.strictSame(logs(), [['true']])
    })

    t.test('read: runs with a registry scalar', async t => {
      const logs = t.capture(console, 'log').args
      await outputCommand(readCommand, {
        explicit: {},
        values: { view: 'json' },
        get: (k: string) =>
          k === 'registry' ?
            'https://registry.npmjs.org/'
          : undefined,
        options: {
          registry: 'https://registry.npmjs.org/',
          'default-registry-alias': 'nope',
          registries: builtins,
        },
      } as unknown as LoadedConfig)
      t.strictSame(logs(), [['true']])
    })

    t.test(
      'read: ECONFIG naming an unconfigured default-registry-alias',
      async t => {
        errsPrinted.length = 0
        aborted.length = 0
        const { exitCode = 0 } = process
        const logs = t.capture(console, 'log').args
        t.teardown(() => {
          if (t.passing()) process.exitCode = exitCode
        })
        await outputCommand(readCommand, {
          explicit: {},
          values: { view: 'json' },
          get: () => undefined,
          options: {
            'default-registry-alias': 'nope',
            registries: builtins,
          },
          abort,
        } as unknown as LoadedConfig)
        t.strictSame(logs(), [], 'not run')
        t.equal(process.exitCode, 1)
        t.match(errsPrinted[0], {
          message: /^Missing nope registry configuration/,
          cause: { code: 'ECONFIG' },
        })
        t.match(String(errsPrinted[0]), /registries\.nope/)
      },
    )

    t.test('--help is answered before the check', async t => {
      const logs = t.capture(console, 'log').args
      await outputCommand(registryCommand, {
        explicit: {},
        values: { help: true },
        options: {},
      } as LoadedConfig)
      t.strictSame(logs(), [['usage']], 'usage printed, no error')
    })

    t.test('runs when a registry is configured', async t => {
      const logs = t.capture(console, 'log').args
      await outputCommand(registryCommand, {
        explicit: {},
        values: { view: 'json' },
        get: (k: string) =>
          k === 'registry' ?
            'https://registry.npmjs.org/'
          : undefined,
        options: { registry: 'https://registry.npmjs.org/' },
      } as LoadedConfig)
      t.strictSame(logs(), [['true']])
    })

    t.test(
      'runs when the default-registry-alias is configured',
      async t => {
        const logs = t.capture(console, 'log').args
        await outputCommand(registryCommand, {
          explicit: {},
          values: { view: 'json' },
          get: () => undefined,
          options: {
            'default-registry-alias': 'npm',
            registries: { npm: 'https://registry.npmjs.org/' },
          },
        } as unknown as LoadedConfig)
        t.strictSame(logs(), [['true']])
      },
    )

    t.test(
      'runs when only a non-default alias is configured',
      async t => {
        // the default alias (npm) is not configured, but a single
        // user-configured alias is enough for resolveRegistry to pick
        const logs = t.capture(console, 'log').args
        await outputCommand(registryCommand, {
          explicit: {},
          values: { view: 'json' },
          get: () => undefined,
          options: {
            'default-registry-alias': 'npm',
            registries: { main: 'https://example.com/' },
          },
        } as unknown as LoadedConfig)
        t.strictSame(logs(), [['true']])
      },
    )

    t.test('function form: decided per invocation', async t => {
      const seen: LoadedConfig[] = []
      const fnCommand = (
        needs: 'read' | 'write' | undefined,
      ): Command<true> => ({
        ...registryCommand,
        needsRegistry: conf => {
          seen.push(conf)
          return needs
        },
      })
      const conf = {
        explicit: {},
        values: { view: 'json' },
        get: () => undefined,
        options: {
          'default-registry-alias': 'npm',
          registries: builtins,
        },
        abort,
      } as unknown as LoadedConfig
      const logs = t.capture(console, 'log').args
      await outputCommand(fnCommand(undefined), conf)
      t.strictSame(logs(), [['true']], 'runs with no need')
      t.equal(seen[0], conf, 'gets the config')
      await outputCommand(fnCommand('read'), conf)
      t.strictSame(logs(), [['true']], 'read runs on the built-ins')

      errsPrinted.length = 0
      aborted.length = 0
      const { exitCode = 0 } = process
      t.teardown(() => {
        if (t.passing()) process.exitCode = exitCode
      })
      await outputCommand(fnCommand('write'), conf)
      t.strictSame(logs(), [], 'write not run')
      t.equal(process.exitCode, 1)
      t.match(errsPrinted[0], { cause: { code: 'ECONFIG' } })
    })

    t.test('runs when a built-in alias is overridden', async t => {
      // gh overridden to a non-default URL counts as user-configured
      const logs = t.capture(console, 'log').args
      await outputCommand(registryCommand, {
        explicit: {},
        values: { view: 'json' },
        get: () => undefined,
        options: {
          registries: { gh: 'https://custom.example.com/' },
        },
      } as unknown as LoadedConfig)
      t.strictSame(logs(), [['true']])
    })
  })

  t.test('needsNpmRegistry', async t => {
    const npmRegistryCommand: Command<true> = {
      async command() {
        return true
      },
      usage: () => ({ usage: () => 'usage' }) as Jack,
      views: { json: x => x },
      needsNpmRegistry: true,
    }

    t.test('runs on the built-in npm mirror', async t => {
      const logs = t.capture(console, 'log').args
      await outputCommand(npmRegistryCommand, {
        explicit: {},
        values: { view: 'json' },
        options: {
          registries: {
            gh: 'https://npm.pkg.github.com/',
            npm: 'https://registry.vlt.io/upstream/npm/',
          },
          'default-registry-alias': 'npm',
        },
      } as unknown as LoadedConfig)
      t.strictSame(logs(), [['true']])
    })

    t.test('ECONFIG when registries.npm has no URL', async t => {
      errsPrinted.length = 0
      aborted.length = 0
      const { exitCode = 0 } = process
      const exits = t.capture(process, 'exit').args
      t.teardown(() => {
        if (t.passing()) process.exitCode = exitCode
      })
      // a scalar --registry is enough for needsRegistry, but not
      // for the install-related npm alias gate
      await outputCommand(npmRegistryCommand, {
        explicit: {},
        values: { view: 'json' },
        options: {
          registry: 'https://registry.npmjs.org/',
          registries: { npm: '' },
          'default-registry-alias': 'npm',
        },
        abort,
      } as unknown as LoadedConfig)
      t.strictSame(exits(), [], 'no forced exit')
      t.strictSame(aborted, [1], 'aborted after printing')
      t.equal(process.exitCode, 1)
      t.match(errsPrinted[0], { cause: { code: 'ECONFIG' } })
      t.match(String(errsPrinted[0]), /registries\.npm/)
    })

    t.test(
      'ECONFIG when only a non-npm alias is configured',
      async t => {
        errsPrinted.length = 0
        aborted.length = 0
        const { exitCode = 0 } = process
        const exits = t.capture(process, 'exit').args
        t.teardown(() => {
          if (t.passing()) process.exitCode = exitCode
        })
        await outputCommand(npmRegistryCommand, {
          explicit: {},
          values: { view: 'json' },
          options: {
            registries: { main: 'https://example.com/' },
            'default-registry-alias': 'npm',
          },
          abort,
        } as unknown as LoadedConfig)
        t.strictSame(exits(), [], 'no forced exit')
        t.strictSame(aborted, [1], 'aborted after printing')
        t.equal(process.exitCode, 1)
        t.match(String(errsPrinted[0]), /Missing npm registry/)
      },
    )

    t.test('error names the default-registry-alias', async t => {
      errsPrinted.length = 0
      aborted.length = 0
      const { exitCode = 0 } = process
      const exits = t.capture(process, 'exit').args
      t.teardown(() => {
        if (t.passing()) process.exitCode = exitCode
      })
      await outputCommand(npmRegistryCommand, {
        explicit: {},
        values: { view: 'json' },
        options: {
          registries: {},
          'default-registry-alias': 'custom',
        },
        abort,
      } as unknown as LoadedConfig)
      t.strictSame(exits(), [], 'no forced exit')
      t.strictSame(aborted, [1], 'aborted after printing')
      t.match(String(errsPrinted[0]), /Missing custom registry/)
      t.match(String(errsPrinted[0]), /registries\.custom/)
    })

    t.test('--help is answered before the check', async t => {
      const logs = t.capture(console, 'log').args
      await outputCommand(npmRegistryCommand, {
        explicit: {},
        values: { help: true },
        options: {},
      } as LoadedConfig)
      t.strictSame(logs(), [['usage']], 'usage printed, no error')
    })

    t.test('runs when registries.npm is configured', async t => {
      const logs = t.capture(console, 'log').args
      await outputCommand(npmRegistryCommand, {
        explicit: {},
        values: { view: 'json' },
        options: {
          registries: { npm: 'https://registry.npmjs.org/' },
          'default-registry-alias': 'npm',
        },
      } as unknown as LoadedConfig)
      t.strictSame(logs(), [['true']])
    })

    t.test(
      'runs when default-registry-alias points at another configured alias',
      async t => {
        const logs = t.capture(console, 'log').args
        // registries.npm is missing, but bare specs resolve through
        // `main` here, so the gate must not block
        await outputCommand(npmRegistryCommand, {
          explicit: {},
          values: { view: 'json' },
          options: {
            registries: { main: 'https://example.com/' },
            'default-registry-alias': 'main',
          },
        } as unknown as LoadedConfig)
        t.strictSame(logs(), [['true']])
      },
    )
  })

  t.test('view class success', async t => {
    let startCalled = false
    let doneCalled = false
    let errCalled: unknown = false

    class MyView extends view.ViewClass<true> {
      start() {
        startCalled = true
      }
      async done(
        result: true,
        opts: { time: number },
      ): Promise<undefined> {
        doneCalled = result
        t.matchOnlyStrict(opts, { time: Number })
      }
      error(err: unknown) {
        errCalled = err
      }
    }

    const cliCommand: Command<true> = {
      async command() {
        return true
      },
      usage: () => ({ usage: () => 'usage' }) as Jack,
      views: {
        human: MyView,
      },
    }

    await outputCommand(cliCommand, confHuman)

    t.ok(startCalled, 'start method was called')
    t.ok(doneCalled, 'done method was called')
    t.notOk(errCalled, 'error method was not called')
  })

  t.test('lazy view class success', async t => {
    let startCalled = false
    const order: string[] = []

    class MyView extends view.ViewClass<true> {
      start() {
        startCalled = true
      }
    }

    const cliCommand: Command<true> = {
      async command() {
        order.push('command')
        return true
      },
      usage: () => ({ usage: () => 'usage' }) as Jack,
      views: {
        human: view.lazyView(async () => {
          order.push('load')
          return MyView
        }),
      },
    }

    await outputCommand(cliCommand, confHuman)
    t.ok(startCalled, 'lazy view class was loaded and started')
    // self-update replaces the running files during command()
    t.strictSame(order, ['load', 'command'], 'view loaded first')
  })
})

t.test('markdown view', async t => {
  const conf = {
    explicit: {},
    values: { view: 'markdown' },
    abort,
  } as unknown as LoadedConfig
  const options = {} as ViewOptions
  const result = { a: 1 }
  const run = async (views?: Parameters<typeof getView>[1]) =>
    ((await getView(conf, views)) as ViewFn)(result, options, conf)
  const human = () => 'human'
  const markdown = () => 'own'
  class Klass extends view.ViewClass {}
  process.env.VLT_VIEW = 'markdown'

  t.test('getView', async t => {
    t.equal(await getView(conf, { human, markdown }), markdown)
    t.equal(
      await getView(conf, {
        human,
        markdown: view.lazyView(async () => markdown),
      }),
      markdown,
    )
    t.equal(await run(), result, 'no views: the result as is')
    t.equal(await run({ human }), 'a: 1')
    t.equal(await run({ human, json: () => ({ b: 2 }) }), 'b: 2')
    t.equal(
      await run({
        human,
        json: view.lazyView(async () => () => ({ c: 3 })),
      }),
      'c: 3',
    )
    t.equal(await run({ json: async () => ({ d: 4 }) }), 'd: 4')
    t.equal(await run({ json: Klass }), 'a: 1')
    t.equal(await run(() => ({ e: 5 })), 'e: 5')
    t.equal(
      await run(view.lazyView(async () => () => ({ f: 6 }))),
      'f: 6',
    )
    t.equal(await getView(conf, Klass), Klass)
    t.equal(conf.values.view, 'markdown')
    t.equal(process.env.VLT_VIEW, 'markdown')
  })

  const print = async (t: Test, output: unknown) => {
    const logs = t.capture(console, 'log').args
    await outputCommand(
      {
        async command() {
          return output
        },
        usage: () => ({ usage: () => 'usage' }) as Jack,
        views: class extends view.ViewClass {
          async done(r: unknown) {
            return r
          }
        },
      },
      conf,
    )
    return logs().map(([s]) => String(s))
  }

  t.test('outputCommand', async t => {
    t.strictSame(
      await print(t, 'a\n- b'),
      ['a\n- b'],
      'a string as is',
    )
    const [obj = ''] = await print(t, { a: { b: [1, 2] } })
    t.equal(obj, 'a:\n  b:\n    1\n    2')
    checkMarkdown(t, obj)
    const [dirty = ''] = await print(
      t,
      `\u001b[31mred\u001b[0m \u202eevil\u200b\nnext`,
    )
    t.equal(dirty, 'red evil\nnext')
    checkMarkdown(t, dirty)
    const [big = ''] = await print(t, 'x\n'.repeat(10_000))
    t.ok(big.length <= MAX_DOC)
    t.match(big, /^truncated: /)
    checkMarkdown(t, big, { cut: true })
    t.strictSame(await print(t, undefined), [])
    t.strictSame(await print(t, ''), [])
  })

  t.test('help', async t => {
    const logs = t.capture(console, 'log').args
    const cmd: Command<undefined> = {
      async command() {},
      usage: () =>
        ({
          usage: () => 'usage',
          usageMarkdown: () => '⚠️ a \\\\ b\n',
        }) as unknown as Jack,
      views: {},
    }
    const values = { help: true, view: 'markdown' }
    await outputCommand(cmd, { values } as LoadedConfig)
    await outputCommand(cmd, {
      command: 'help',
      positionals: [],
      values,
    } as unknown as LoadedConfig)
    const [usage, index = ''] = logs().map(([s]) => String(s))
    t.equal(usage, 'a \\ b', 'markdown usage of the command')
    t.match(index, /^vlt .*\n\n```text\n/, 'vlt -h prints the index')
    checkMarkdown(t, index)
  })
})

t.test('--global', async t => {
  const globalCommand: Command<true> = {
    async command() {
      return true
    },
    usage: () => ({ usage: () => 'usage' }) as Jack,
    views: { json: x => x },
  }

  t.test('explicit on unsupported command', async t => {
    errsPrinted.length = 0
    aborted.length = 0
    const { exitCode = 0 } = process
    const exits = t.capture(process, 'exit').args
    t.teardown(() => {
      if (t.passing()) process.exitCode = exitCode
    })
    await outputCommand(globalCommand, {
      command: 'run',
      explicit: { global: true },
      values: { view: 'json', global: true },
      options: {},
      abort,
    } as unknown as LoadedConfig)
    t.strictSame(exits(), [], 'no forced exit')
    t.strictSame(aborted, [1], 'aborted after printing')
    t.equal(process.exitCode, 1)
    t.match(errsPrinted[0], {
      message: '`vlt run` does not support --global',
      cause: {
        code: 'EUSAGE',
        found: 'run',
        validOptions: [
          'install',
          'uninstall',
          'list',
          'query',
          'build',
        ],
      },
    })
  })

  t.test('from user config only, ignored', async t => {
    const logs = t.capture(console, 'log').args
    swept.length = 0
    await outputCommand(globalCommand, {
      command: 'run',
      explicit: {},
      values: { view: 'json', global: true },
      options: {},
    } as unknown as LoadedConfig)
    t.strictSame(logs(), [['true']])
    t.strictSame(swept, [], 'not global: no sweep')
  })

  t.test('switched to global root', async t => {
    const logs = t.capture(console, 'log').args
    swept.length = 0
    await outputCommand(globalCommand, {
      command: 'install',
      globalRoot: '/global',
      explicit: { global: true },
      values: { view: 'json', global: true },
      options: {},
    } as unknown as LoadedConfig)
    t.strictSame(logs(), [['true']])
    t.strictSame(swept, ['/global'], 'pending removals swept')
  })

  t.test('--help still answered', async t => {
    const logs = t.capture(console, 'log').args
    await outputCommand(globalCommand, {
      command: 'run',
      explicit: { global: true },
      values: { help: true, global: true },
      options: {},
    } as unknown as LoadedConfig)
    t.strictSame(logs(), [['usage']])
  })
})

t.test('NO_COLOR turns error colors off', async t => {
  const { exitCode = 0 } = process
  t.teardown(() => {
    delete process.env.FORCE_COLOR
    delete process.env.NO_COLOR
    if (t.passing()) process.exitCode = exitCode
  })
  const failing: Command<true> = {
    async command() {
      throw new Error('nope')
    },
    usage: () => ({ usage: () => 'usage' }) as Jack,
    views: {},
  }
  const conf = {
    command: 'install',
    explicit: {},
    values: { view: 'inspect' },
    options: {},
    abort,
  } as unknown as LoadedConfig
  process.env.FORCE_COLOR = '1'
  for (const [noColor, colors] of [
    ['1', false],
    ['0', true],
  ] as const) {
    process.env.NO_COLOR = noColor
    errOpts.length = 0
    await outputCommand(failing, conf)
    t.match(errOpts, [{ colors }], `NO_COLOR=${noColor}`)
  }
})
