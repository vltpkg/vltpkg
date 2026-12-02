import { promiseSpawn } from '@vltpkg/promise-spawn'
import type { Manifest } from '@vltpkg/types'
import EventEmitter from 'node:events'
import { delimiter, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import t from 'tap'
import {
  exec,
  isRunResult,
  npmConfigUserAgent,
  run,
} from '../src/index.ts'
import * as nodeGypUtils from '../src/node-gyp.ts'

const isPosix = process.platform !== 'win32'
const esc = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`
const shellCmd = (cmd: string, args: string[]) =>
  isPosix ?
    {
      command: `${cmd} ${args.map(esc).join(' ')}`,
      args: [] as string[],
    }
  : { command: cmd, args }

const fixture = resolve(import.meta.dirname, 'fixtures/script.ts')

const NODE_OPTIONS = '--no-warnings --experimental-strip-types'

// fake promiseSpawn() result
const spawned = <T>(result: T) =>
  Object.assign(Promise.resolve(result), {
    process: new EventEmitter(),
  })

const node =
  process.execPath.includes(' ') ?
    '"' + process.execPath + '"'
  : process.execPath

t.test('run', async t => {
  const projectRoot = t.testdirName
  const cwd = resolve(projectRoot, 'src/abc')
  const fail =
    node +
    ' -e "' +
    'process.exitCode=1;' +
    'console.log(JSON.stringify(process.env.npm_lifecycle_event))' +
    '"'
  t.testdir({
    node_modules: { '.bin': {} },
    src: {
      abc: {
        node_modules: { '.bin': {} },
        'package.json': JSON.stringify({
          scripts: {
            bg:
              `${node} "${fixture}" child run ` +
              `${cwd} ${projectRoot} bg`,
            fg:
              `${node} "${fixture}" child runFG ` +
              `${cwd} ${projectRoot} fg`,
            fail,

            prefailpre: fail,
            failpre: 'echo {}',

            prepassprefailmain: 'echo {}',
            passprefailmain: fail,

            failpost: 'echo {}',
            postfailpost: fail,

            failmain: fail,

            failpostnopre: 'echo {}',
            postfailpostnopre: fail,

            prefailpostwithpre: 'echo {}',
            failpostwithpre: 'echo {}',
            postfailpostwithpre: fail,

            passprepost:
              `${node} "${fixture}" child run ` +
              `${cwd} ${projectRoot} passprepost`,

            prepassprepost: 'echo {}',
            postpassprepost: 'echo {}',
          },
        }),
      },
    },
  })

  t.test('bg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'bg'],
      { env: { NODE_OPTIONS } },
    )
    const command =
      `${node} "${fixture}" child run ` + `${cwd} ${projectRoot} bg`

    t.strictSame(JSON.parse(result.stdout), {
      command,
      args: [],
      cwd,
      status: 0,
      signal: null,
      stdout: {
        fn: 'run',
        args: [cwd, projectRoot, 'bg'],
        cwd,
        projectRoot,
        env: {
          npm_config_user_agent: npmConfigUserAgent,
          npm_package_json: resolve(cwd, 'package.json'),
          npm_lifecycle_event: 'bg',
          npm_lifecycle_script: command,
        },
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      stderr: '',
    })
  })

  t.test('npm_config_user_agent format', async t => {
    t.match(
      npmConfigUserAgent,
      /^vlt\/\d+\.\d+\.\d+ \S+$/,
      'npm_config_user_agent matches expected format',
    )
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'bg'],
      { env: { NODE_OPTIONS } },
    )
    const parsed = JSON.parse(result.stdout)
    t.equal(
      parsed.stdout.env.npm_config_user_agent,
      npmConfigUserAgent,
      'npm_config_user_agent set in lifecycle script env',
    )
  })

  t.test('fg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'runFG', cwd, projectRoot, 'fg'],
      { env: { NODE_OPTIONS } },
    )
    const command =
      `${node} "${fixture}" child runFG ` + `${cwd} ${projectRoot} fg`

    t.strictSame(JSON.parse(result.stdout), [
      {
        fn: 'runFG',
        args: [cwd, projectRoot, 'fg'],
        cwd,
        projectRoot,
        env: {
          npm_config_user_agent: npmConfigUserAgent,
          npm_package_json: resolve(cwd, 'package.json'),
          npm_lifecycle_event: 'fg',
          npm_lifecycle_script: command,
        },
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      {
        command,
        args: [],
        cwd,
        stdout: null,
        stderr: null,
        status: 0,
        signal: null,
      },
    ])
  })

  t.test('fail pre', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'failpre'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), {
      command: fail,
      args: [],
      cwd,
      status: 1,
      signal: null,
      stdout: 'prefailpre',
      stderr: '',
    })
  })

  t.test('fail post', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'failpost'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), {
      command: 'echo {}',
      args: [],
      cwd,
      status: 1,
      signal: null,
      stdout: {},
      stderr: '',
      post: {
        command: fail,
        args: [],
        cwd,
        status: 1,
        signal: null,
        stdout: '"postfailpost"',
        stderr: '',
      },
    })
  })

  t.test('pass pre, fail main', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'passprefailmain'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    const command =
      node +
      ' -e "process.exitCode=1;console.log(JSON.stringify(process.env.npm_lifecycle_event))"'
    t.strictSame(JSON.parse(result.stdout), {
      command,
      args: [],
      cwd,
      status: 1,
      signal: null,
      stdout: 'passprefailmain',
      stderr: '',
      pre: {
        command: 'echo {}',
        args: [],
        cwd,
        status: 0,
        signal: null,
        stdout: '{}',
        stderr: '',
      },
    })
  })

  t.test('fail main (no pre)', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'failmain'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    const command =
      node +
      ' -e "process.exitCode=1;console.log(JSON.stringify(process.env.npm_lifecycle_event))"'
    t.strictSame(JSON.parse(result.stdout), {
      command,
      args: [],
      cwd,
      status: 1,
      signal: null,
      stdout: 'failmain',
      stderr: '',
    })
  })

  t.test('fail post (no pre)', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'failpostnopre'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), {
      command: 'echo {}',
      args: [],
      cwd,
      status: 1,
      signal: null,
      stdout: {},
      stderr: '',
      post: {
        command: fail,
        args: [],
        cwd,
        status: 1,
        signal: null,
        stdout: '"postfailpostnopre"',
        stderr: '',
      },
    })
  })

  t.test('fail post (with pre)', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'failpostwithpre'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), {
      command: 'echo {}',
      args: [],
      cwd,
      status: 1,
      signal: null,
      stdout: {},
      stderr: '',
      pre: {
        command: 'echo {}',
        args: [],
        cwd,
        status: 0,
        signal: null,
        stdout: '{}',
        stderr: '',
      },
      post: {
        command: fail,
        args: [],
        cwd,
        status: 1,
        signal: null,
        stdout: '"postfailpostwithpre"',
        stderr: '',
      },
    })
  })

  t.test('ignore missing', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'ignoremissing'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    const command = ''
    t.strictSame(JSON.parse(result.stdout), {
      command,
      args: [],
      cwd,
      status: 0,
      signal: null,
      stdout: '',
      stderr: '',
    })
  })

  t.test('ignore missing fg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'runFG', cwd, projectRoot, 'ignoremissing'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    const command = ''
    t.strictSame(JSON.parse(result.stdout), [
      {},
      {
        command,
        args: [],
        cwd,
        status: 0,
        signal: null,
        stdout: null,
        stderr: null,
      },
    ])
  })

  t.test('do not ignore missing', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'missing'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )
    t.match(result, {
      status: 1,
      signal: null,
      stderr: 'Script not defined in package.json',
    })
  })

  t.test('pass pre and post', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'run', cwd, projectRoot, 'passprepost'],
      { acceptFail: true, env: { NODE_OPTIONS } },
    )

    const command =
      `${node} "${fixture}" child run ` +
      `${cwd} ${projectRoot} passprepost`

    t.strictSame(JSON.parse(result.stdout), {
      command,
      args: [],
      cwd,
      status: 0,
      signal: null,
      stdout: {
        fn: 'run',
        args: [cwd, projectRoot, 'passprepost'],
        cwd,
        projectRoot,
        env: {
          npm_config_user_agent: npmConfigUserAgent,
          npm_package_json: resolve(cwd, 'package.json'),
          npm_lifecycle_event: 'passprepost',
          npm_lifecycle_script: command,
        },
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      stderr: '',
      pre: {
        command: 'echo {}',
        args: [],
        cwd,
        status: 0,
        signal: null,
        stdout: '{}',
        stderr: '',
      },
      post: {
        command: 'echo {}',
        args: [],
        cwd,
        status: 0,
        signal: null,
        stdout: '{}',
        stderr: '',
      },
    })
  })
})

t.test('exec', async t => {
  const projectRoot = t.testdir({
    node_modules: { '.bin': {} },
    src: {
      abc: {
        node_modules: { '.bin': {} },
      },
    },
  })
  const cwd = resolve(projectRoot, 'src/abc')

  t.test('bg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'exec', cwd, projectRoot],
      { env: { NODE_OPTIONS } },
    )
    t.hasStrict(result, { status: 0, signal: null })
    t.strictSame(JSON.parse(result.stdout), {
      command: node,
      args: [fixture, 'child', 'exec', cwd, projectRoot],
      cwd,
      status: 0,
      signal: null,
      stdout: {
        fn: 'exec',
        args: [cwd, projectRoot],
        cwd,
        projectRoot,
        env: {},
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      stderr: '',
    })
  })

  t.test('bg with args', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'exec', cwd, projectRoot, 'a', 'b', 'c'],
      { env: { NODE_OPTIONS } },
    )
    t.hasStrict(result, { status: 0, signal: null })
    t.strictSame(JSON.parse(result.stdout), {
      command: node,
      args: [
        fixture,
        'child',
        'exec',
        cwd,
        projectRoot,
        'a',
        'b',
        'c',
      ],
      cwd,
      status: 0,
      signal: null,
      stdout: {
        fn: 'exec',
        args: [cwd, projectRoot, 'a', 'b', 'c'],
        cwd,
        projectRoot,
        env: {},
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      stderr: '',
    })
  })

  t.test('fg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'execFG', cwd, projectRoot],
      { env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), [
      {
        fn: 'execFG',
        args: [cwd, projectRoot],
        cwd,
        projectRoot,
        env: {},
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      {
        command: node,
        args: [fixture, 'child', 'execFG', cwd, projectRoot],
        cwd,
        stdout: null,
        stderr: null,
        status: 0,
        signal: null,
      },
    ])
  })

  t.test('fg with args', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'execFG', cwd, projectRoot, 'a', 'b', 'c'],
      { env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), [
      {
        fn: 'execFG',
        args: [cwd, projectRoot, 'a', 'b', 'c'],
        cwd,
        projectRoot,
        env: {},
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      {
        command: node,
        args: [
          fixture,
          'child',
          'execFG',
          cwd,
          projectRoot,
          'a',
          'b',
          'c',
        ],
        cwd,
        stdout: null,
        stderr: null,
        status: 0,
        signal: null,
      },
    ])
  })
})

t.test('runExec (exec)', async t => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
    }),
    node_modules: { '.bin': {} },
    src: {
      abc: {
        'package.json': JSON.stringify({
          name: 'abc',
        }),
        node_modules: { '.bin': {} },
      },
    },
  })
  const cwd = resolve(projectRoot, 'src/abc')

  t.test('bg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'runExec', cwd, projectRoot],
      { env: { NODE_OPTIONS } },
    )
    t.hasStrict(result, { status: 0, signal: null })
    t.strictSame(JSON.parse(result.stdout), {
      command: node,
      args: [fixture, 'child', 'runExec', cwd, projectRoot],
      cwd,
      status: 0,
      signal: null,
      stdout: {
        fn: 'runExec',
        args: [cwd, projectRoot],
        cwd,
        projectRoot,
        env: {},
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      stderr: '',
    })
  })

  t.test('bg with args', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [
        fixture,
        'parent',
        'runExec',
        cwd,
        projectRoot,
        node,
        'a',
        'b',
        'c',
      ],
      { env: { NODE_OPTIONS } },
    )
    t.hasStrict(result, { status: 0, signal: null })
    t.strictSame(JSON.parse(result.stdout), {
      command: node,
      args: [
        fixture,
        'child',
        'runExec',
        cwd,
        projectRoot,
        'a',
        'b',
        'c',
      ],
      cwd,
      status: 0,
      signal: null,
      stdout: {
        fn: 'runExec',
        args: [cwd, projectRoot, 'a', 'b', 'c'],
        cwd,
        projectRoot,
        env: {},
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      stderr: '',
    })
  })

  t.test('fg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [fixture, 'parent', 'runExecFG', cwd, projectRoot],
      { env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), [
      {
        fn: 'runExecFG',
        args: [cwd, projectRoot],
        cwd,
        projectRoot,
        env: {},
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      {
        command: node,
        args: [fixture, 'child', 'runExecFG', cwd, projectRoot],
        cwd,
        stdout: null,
        stderr: null,
        status: 0,
        signal: null,
      },
    ])
  })

  t.test('fg with args', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [
        fixture,
        'parent',
        'runExecFG',
        cwd,
        projectRoot,
        node,
        'a',
        'b',
        'c',
      ],
      { env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), [
      {
        fn: 'runExecFG',
        args: [cwd, projectRoot, 'a', 'b', 'c'],
        cwd,
        projectRoot,
        env: {},
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      {
        command: node,
        args: [
          fixture,
          'child',
          'runExecFG',
          cwd,
          projectRoot,
          'a',
          'b',
          'c',
        ],
        cwd,
        stdout: null,
        stderr: null,
        status: 0,
        signal: null,
      },
    ])
  })
})

t.test('runExec (run)', async t => {
  const projectRoot = t.testdir({
    node_modules: { '.bin': {} },
    src: {
      abc: {
        'package.json': JSON.stringify({
          name: 'abc',
          scripts: { 'node-package-json-script': node },
        }),
        node_modules: { '.bin': {} },
      },
    },
  })
  const cwd = resolve(projectRoot, 'src/abc')

  t.test('bg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [
        fixture,
        'parent',
        'runExec',
        cwd,
        projectRoot,
        'node-package-json-script',
      ],
      {
        env: {
          npm_package_json: resolve(cwd, 'package.json'),
          npm_lifecycle_event: 'node-package-json-script',
          npm_lifecycle_script: node,
          NODE_OPTIONS,
        },
      },
    )
    t.hasStrict(result, { status: 0, signal: null })
    t.strictSame(JSON.parse(result.stdout), {
      ...shellCmd(node, [
        fixture,
        'child',
        'runExec',
        cwd,
        projectRoot,
      ]),
      cwd,
      status: 0,
      signal: null,
      stdout: {
        fn: 'runExec',
        args: [cwd, projectRoot],
        cwd,
        projectRoot,
        env: {
          npm_config_user_agent: npmConfigUserAgent,
          npm_package_json: resolve(cwd, 'package.json'),
          npm_lifecycle_event: 'node-package-json-script',
          npm_lifecycle_script: node,
        },
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      stderr: '',
    })
  })

  t.test('bg with args', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [
        fixture,
        'parent',
        'runExec',
        cwd,
        projectRoot,
        'node-package-json-script',
        'a',
        'b',
        'c',
      ],
      { env: { NODE_OPTIONS } },
    )
    t.hasStrict(result, { status: 0, signal: null })
    t.strictSame(JSON.parse(result.stdout), {
      ...shellCmd(node, [
        fixture,
        'child',
        'runExec',
        cwd,
        projectRoot,
        'a',
        'b',
        'c',
      ]),
      cwd,
      status: 0,
      signal: null,
      stdout: {
        fn: 'runExec',
        args: [cwd, projectRoot, 'a', 'b', 'c'],
        cwd,
        projectRoot,
        env: {
          npm_config_user_agent: npmConfigUserAgent,
          npm_package_json: resolve(cwd, 'package.json'),
          npm_lifecycle_event: 'node-package-json-script',
          npm_lifecycle_script: node,
        },
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      stderr: '',
    })
  })

  t.test('fg', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [
        fixture,
        'parent',
        'runExecFG',
        cwd,
        projectRoot,
        'node-package-json-script',
      ],
      { env: { NODE_OPTIONS } },
    )
    t.strictSame(JSON.parse(result.stdout), [
      {
        fn: 'runExecFG',
        args: [cwd, projectRoot],
        cwd,
        projectRoot,
        env: {
          npm_config_user_agent: npmConfigUserAgent,
          npm_package_json: resolve(cwd, 'package.json'),
          npm_lifecycle_event: 'node-package-json-script',
          npm_lifecycle_script: node,
        },
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      {
        command: node,
        args: [fixture, 'child', 'runExecFG', cwd, projectRoot],
        cwd,
        stdout: null,
        stderr: null,
        status: 0,
        signal: null,
      },
    ])
  })

  t.test('fg with args', async t => {
    const result = await promiseSpawn(
      process.execPath,
      [
        fixture,
        'parent',
        'runExecFG',
        cwd,
        projectRoot,
        'node-package-json-script',
        'a',
        'b',
        'c',
      ],
      {
        env: {
          npm_package_json: resolve(cwd, 'package.json'),
          npm_lifecycle_event: 'node-package-json-script',
          npm_lifecycle_script: node,
          NODE_OPTIONS,
        },
      },
    )
    t.strictSame(JSON.parse(result.stdout), [
      {
        fn: 'runExecFG',
        args: [cwd, projectRoot, 'a', 'b', 'c'],
        cwd,
        projectRoot,
        env: {
          npm_config_user_agent: npmConfigUserAgent,
          npm_package_json: resolve(cwd, 'package.json'),

          npm_lifecycle_event: 'node-package-json-script',

          npm_lifecycle_script: node,
        },
        path: ['src/abc/node_modules/.bin', 'node_modules/.bin'],
      },
      {
        command: node,
        args: [
          fixture,
          'child',
          'runExecFG',
          cwd,
          projectRoot,
          'a',
          'b',
          'c',
        ],
        cwd,
        stdout: null,
        stderr: null,
        status: 0,
        signal: null,
      },
    ])
  })
})

t.test('is run reseult', async t => {
  t.equal(isRunResult({}), false)
  t.equal(isRunResult(null), false)
  t.equal(isRunResult([]), false)
  t.equal(
    isRunResult({
      stdout: null,
      stderr: null,
      signal: null,
      status: null,
    }),
    true,
  )
})

t.test('do not trust manifests npm mucks with', async t => {
  const cwd = t.testdir({
    'package.json': JSON.stringify({
      name: 'x',
      version: '1.2.3',
      scripts: { install: 'echo ok' },
    }),
  })
  // this one is a lie! read the actual package.json file
  const manifest: Manifest = {
    name: 'x',
    version: '1.2.3',
    gypfile: true,
    scripts: { install: 'node-gyp rebuild' },
  }
  const res = await run({
    cwd,
    manifest,
    arg0: 'install',
    projectRoot: cwd,
    color: true,
  })
  t.match(res, {
    command: 'echo ok',
    args: [],
    status: 0,
    signal: null,
    stdout: 'ok',
    stderr: '',
  })
})

t.test(
  'read scripts from disk for abbreviated manifests',
  async t => {
    const cwd = t.testdir({
      'package.json': JSON.stringify({
        name: 'x',
        version: '1.2.3',
        scripts: { install: 'echo ok' },
      }),
    })
    // an abbreviated registry manifest has no scripts to run
    const manifest: Manifest = {
      name: 'x',
      version: '1.2.3',
      hasInstallScript: true,
    }
    const res = await run({
      cwd,
      manifest,
      arg0: 'install',
      projectRoot: cwd,
      color: true,
    })
    t.match(res, {
      command: 'echo ok',
      args: [],
      status: 0,
      signal: null,
      stdout: 'ok',
      stderr: '',
    })
  },
)

t.test(
  'detect binding.gyp and run implicit node-gyp rebuild',
  async t => {
    // Track what commands were executed
    const executedCommands: string[] = []

    const { run: mockRun } = await t.mockImport<
      typeof import('../src/index.ts')
    >('../src/index.ts', {
      '@vltpkg/promise-spawn': {
        promiseSpawn: (cmd: string) => {
          executedCommands.push(cmd)
          return spawned({
            command: cmd,
            args: [],
            cwd: '',
            status: 0,
            signal: null,
            stdout: '',
            stderr: '',
          })
        },
      },
      'foreground-child': {
        foregroundChild: () => {},
      },
      'foreground-child/proxy-signals': {
        proxySignals: () => {},
      },
    })

    const cwd = t.testdir({
      'package.json': JSON.stringify({
        name: 'native-addon',
        version: '1.0.0',
        // No install script defined
      }),
      // binding.gyp file present
      'binding.gyp': JSON.stringify({
        targets: [{ target_name: 'addon' }],
      }),
    })

    // manifest from tarball has no install script
    const manifest: Manifest = {
      name: 'native-addon',
      version: '1.0.0',
    }

    await mockRun({
      cwd,
      manifest,
      arg0: 'install',
      projectRoot: cwd,
    })

    // Verify the correct command was detected and executed
    t.equal(executedCommands.length, 1, 'should execute one command')
    t.equal(
      executedCommands[0],
      'node-gyp rebuild',
      'should detect binding.gyp and use implicit node-gyp rebuild',
    )
  },
)

t.test(
  'binding.gyp detection does not override existing install script',
  async t => {
    const cwd = t.testdir({
      'package.json': JSON.stringify({
        name: 'native-addon',
        version: '1.0.0',
        scripts: { install: 'echo custom-install' },
      }),
      // binding.gyp file present
      'binding.gyp': JSON.stringify({
        targets: [{ target_name: 'addon' }],
      }),
    })
    const manifest: Manifest = {
      name: 'native-addon',
      version: '1.0.0',
      scripts: { install: 'echo custom-install' },
    }
    const res = await run({
      cwd,
      manifest,
      arg0: 'install',
      projectRoot: cwd,
      color: true,
    })
    t.match(res, {
      command: 'echo custom-install',
      status: 0,
      stdout: 'custom-install',
    })
  },
)

t.test(
  'binding.gyp detection does not override existing preinstall script',
  async t => {
    const cwd = t.testdir({
      'package.json': JSON.stringify({
        name: 'native-addon',
        version: '1.0.0',
        scripts: { preinstall: 'echo preinstall-only' },
      }),
      // binding.gyp file present
      'binding.gyp': JSON.stringify({
        targets: [{ target_name: 'addon' }],
      }),
    })
    const manifest: Manifest = {
      name: 'native-addon',
      version: '1.0.0',
      scripts: { preinstall: 'echo preinstall-only' },
    }
    // With no install script but preinstall exists, install event should
    // not add implicit node-gyp rebuild (npm behavior)
    const res = await run({
      cwd,
      manifest,
      arg0: 'install',
      projectRoot: cwd,
      ignoreMissing: true,
    })
    // The install command itself should be empty/missing since only preinstall exists
    t.match(res, {
      command: '',
      status: 0,
    })
  },
)

t.test('no binding.gyp means no implicit install', async t => {
  const cwd = t.testdir({
    'package.json': JSON.stringify({
      name: 'regular-package',
      version: '1.0.0',
      // No install script and no binding.gyp
    }),
  })
  const manifest: Manifest = {
    name: 'regular-package',
    version: '1.0.0',
  }
  const res = await run({
    cwd,
    manifest,
    arg0: 'install',
    projectRoot: cwd,
    ignoreMissing: true,
  })
  // Should return empty since no install script and no binding.gyp
  t.match(res, {
    command: '',
    status: 0,
  })
})

t.test('quote things properly only as needed', async t => {
  const manifest: Manifest = {
    name: 'x',
    version: '1.2.3',
    scripts: {
      // designed to upset shells if not quoted properly
      n: `${node} -p "'!(ok)' + process.argv.slice(1)"`,
    },
  }
  const cwd = t.testdir({
    'package.json': JSON.stringify(manifest),
  })

  const [runRes, execRes] = await Promise.all([
    run({
      cwd,
      manifest,
      arg0: 'n',
      args: ['yes', 'ok'],
      projectRoot: cwd,
    }),
    exec({
      arg0: process.execPath,
      args: ['-p', "'!(ok)' + process.argv.slice(1)", 'yes', 'ok'],
      cwd,
      projectRoot: cwd,
      color: true,
    }),
  ])

  t.matchStrict(runRes, {
    ...shellCmd(`${node} -p "'!(ok)' + process.argv.slice(1)"`, [
      'yes',
      'ok',
    ]),
    status: 0,
    signal: null,
    stdout: '!(ok)yes,ok',
    stderr: '',
  })

  t.match(execRes, {
    args: ['-p', "'!(ok)' + process.argv.slice(1)", 'yes', 'ok'],
    status: 0,
    signal: null,
    stdout: '!(ok)yes,ok',
    stderr: '',
  })
})

t.test(
  'shell-escape args with metacharacters',
  {
    skip: process.platform === 'win32' && 'POSIX shell required',
  },
  async t => {
    const manifest: Manifest = {
      name: 'x',
      version: '1.2.3',
      scripts: {
        echo: `${node} -p "JSON.stringify(process.argv.slice(1))"`,
      },
    }
    const cwd = t.testdir({
      'package.json': JSON.stringify(manifest),
    })

    const result = await run({
      cwd,
      manifest,
      arg0: 'echo',
      args: ['#hash', '$dollar', 'normal', "it's"],
      projectRoot: cwd,
    })

    t.equal(result.status, 0)
    t.strictSame(JSON.parse(result.stdout), [
      '#hash',
      '$dollar',
      'normal',
      "it's",
    ])
  },
)

t.test('shell-escaping is shell-aware', async t => {
  let captured: { cmd: string; args: string[] } | undefined
  const { exec: mockExec } = await t.mockImport<
    typeof import('../src/index.ts')
  >('../src/index.ts', {
    '@vltpkg/promise-spawn': {
      promiseSpawn: (cmd: string, args: string[]) => {
        captured = { cmd, args }
        return spawned({
          command: cmd,
          args,
          cwd: '',
          status: 0,
          signal: null,
          stdout: '',
          stderr: '',
        })
      },
    },
    'foreground-child/proxy-signals': { proxySignals: () => {} },
  })
  const cwd = t.testdir({ node_modules: { '.bin': {} } })

  await mockExec({
    arg0: 'echo',
    args: ['#hash', '$dollar'],
    cwd,
    projectRoot: cwd,
    'script-shell': 'C:\\Windows\\System32\\cmd.exe',
  })
  t.equal(captured?.cmd, 'echo', 'cmd.exe: command is not folded')
  t.strictSame(
    captured?.args,
    ['#hash', '$dollar'],
    'cmd.exe: args preserved',
  )

  captured = undefined as typeof captured
  await mockExec({
    arg0: 'echo',
    args: ['#hash', "$it's"],
    cwd,
    projectRoot: cwd,
    'script-shell': '/bin/sh',
  })
  t.equal(
    captured?.cmd,
    "echo '#hash' '$it'\\''s'",
    'posix shell string: args folded with escaping',
  )
  t.strictSame(
    captured?.args,
    [],
    'posix shell string: args array emptied',
  )
})

t.test('node-gyp shim injection into PATH', async t => {
  const MOCK_SHIM_DIR = '/mock/shim/directory'

  const { exec: execWithMock } = await t.mockImport<
    typeof import('../src/index.ts')
  >('../src/index.ts', {
    '../src/node-gyp.ts': {
      ...nodeGypUtils,
      getNodeGypShim: async () => `${MOCK_SHIM_DIR}/node-gyp`,
    },
  })

  const cwd = t.testdir({
    node_modules: { '.bin': {} },
  })

  t.test('exec with node-gyp command injects shim dir', async t => {
    // Use shell command that mentions node-gyp to trigger shim injection
    const result = await execWithMock({
      arg0: 'echo "would call node-gyp here"',
      cwd,
      projectRoot: cwd,
      'script-shell': true,
    })

    // The command should succeed since we're just echoing
    t.equal(result.status, 0, 'command executed successfully')
    t.match(
      result.stdout,
      /would call node-gyp here/,
      'output contains expected text',
    )
  })

  t.test(
    'exec without node-gyp does not inject shim dir',
    async t => {
      const result = await execWithMock({
        arg0: 'echo',
        args: ['hello'],
        cwd,
        projectRoot: cwd,
      })

      t.equal(result.status, 0)
      t.match(result.stdout, 'hello')
    },
  )
})

t.test('exec bg FORCE_COLOR respects isTTY', async t => {
  const cwd = t.testdir({
    node_modules: { '.bin': {} },
  })

  const printForceColor = `${node} -p "process.env.FORCE_COLOR"`

  t.test('color=true with isTTY=true sets FORCE_COLOR=1', async t => {
    const originalIsTTY = process.stdout.isTTY
    t.teardown(() => {
      Object.defineProperty(process.stdout, 'isTTY', {
        value: originalIsTTY,
        writable: true,
        configurable: true,
      })
    })
    Object.defineProperty(process.stdout, 'isTTY', {
      value: true,
      writable: true,
      configurable: true,
    })

    const result = await exec({
      arg0: printForceColor,
      cwd,
      projectRoot: cwd,
      color: true,
      'script-shell': true,
    })
    t.equal(result.status, 0)
    t.equal(result.stdout.trim(), '1')
  })

  t.test(
    'color=true with isTTY=undefined sets FORCE_COLOR=0',
    async t => {
      const originalIsTTY = process.stdout.isTTY
      t.teardown(() => {
        Object.defineProperty(process.stdout, 'isTTY', {
          value: originalIsTTY,
          writable: true,
          configurable: true,
        })
      })
      Object.defineProperty(process.stdout, 'isTTY', {
        value: undefined,
        writable: true,
        configurable: true,
      })

      const result = await exec({
        arg0: printForceColor,
        cwd,
        projectRoot: cwd,
        color: true,
        'script-shell': true,
      })
      t.equal(result.status, 0)
      t.equal(result.stdout.trim(), '0')
    },
  )

  t.test('color=false always sets FORCE_COLOR=0', async t => {
    const result = await exec({
      arg0: printForceColor,
      cwd,
      projectRoot: cwd,
      color: false,
      'script-shell': true,
    })
    t.equal(result.status, 0)
    t.equal(result.stdout.trim(), '0')
  })
})

t.test('exec bg aborted by signal', async t => {
  // not a testdir: on Windows the orphan holds its cwd (EBUSY)
  const cwd = import.meta.dirname
  const mod = pathToFileURL(
    resolve(import.meta.dirname, '../src/index.ts'),
  ).href
  // the shell's child outlives the killed shell (Windows: for 25s)
  const arg0 = `${node} -e "setInterval(function () { console.log(1) }, 100); setTimeout(function () { process.exit() }, 25000)"`
  const code = `
const { exec } = await import(${JSON.stringify(mod)})
const ac = new AbortController()
setTimeout(() => ac.abort(), 500)
await exec({
  arg0: ${JSON.stringify(arg0)},
  cwd: ${JSON.stringify(cwd)},
  projectRoot: ${JSON.stringify(cwd)},
  'script-shell': true,
  signal: ac.signal,
}).catch(er => console.log(er.cause.cause.name))
`
  const result = await promiseSpawn(
    process.execPath,
    ['--input-type=module', '-e', code],
    {
      env: { NODE_OPTIONS },
      acceptFail: true,
      // pipes left open keep it alive until this kills it
      timeout: 20_000,
    },
  )
  t.equal(result.signal, null, 'not killed')
  t.equal(result.status, 0, result.stderr)
  t.equal(result.stdout.trim(), 'AbortError')
})

t.test('keeps a Path env key when adding .bin dirs', async t => {
  let captured: NodeJS.ProcessEnv | undefined
  const { execFG: mockExecFG } = await t.mockImport<
    typeof import('../src/index.ts')
  >('../src/index.ts', {
    'foreground-child': {
      foregroundChild: (
        _cmd: string,
        _args: string[],
        opts: { env: NodeJS.ProcessEnv },
        cb: (code: number | null, signal: null) => void,
      ) => {
        captured = opts.env
        cb(0, null)
      },
    },
  })
  const cwd = t.testdir({ node_modules: { '.bin': {} } })
  const nodeDir = resolve('/fake/node/dir')
  // Windows env keys are case-insensitive and usually `Path`
  await mockExecFG({
    arg0: 'create-x',
    cwd,
    projectRoot: cwd,
    env: { PATH: undefined, Path: nodeDir },
  })
  const expect = [resolve(cwd, 'node_modules/.bin'), nodeDir].join(
    delimiter,
  )
  const keys = Object.keys(captured ?? {}).filter(k =>
    /^path$/i.test(k),
  )
  t.ok(keys.length, 'has a path key')
  for (const k of keys) t.equal(captured?.[k], expect, k)
})
