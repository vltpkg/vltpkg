import t from 'tap'
import { setupEnv } from '../fixtures/util.ts'
const {
  commands,
  definition,
  getCommand,
  getSortedKeys,
  isRecordField,
  recordFields,
} = await t.mockImport<
  typeof import('../../src/config/definition.ts')
>('../../src/config/definition.ts')

t.matchSnapshot(commands, 'commands')
const defObj = definition.toJSON()
// strip out all the defaults, because that's platform-specific
t.matchSnapshot(
  Object.fromEntries(
    Object.entries(defObj).map(([k, v]) => {
      const { default: _def, ...def } = v
      return [k, def]
    }),
  ),
  'definition',
)

for (const r of recordFields) t.equal(isRecordField(r), true)
t.equal(isRecordField('editor'), false)

t.test(
  'continue parsing options after positional command name',
  t => {
    // vlt options can appear anywhere on the command line — both
    // before and after positionals like the run/exec command name.
    // To forward flag-like args through to a script unchanged, the
    // user must place them after `--`.
    const { values, positionals } = definition.parse([
      '-c',
      'run',
      '-C',
      'xyz',
      '-c',
    ])
    t.hasStrict(values, { color: true })
    t.strictSame(positionals, ['run', 'xyz'])
    t.end()
  },
)

t.test('-- terminates option parsing for run/exec scripts', t => {
  const { values, positionals } = definition.parse([
    'run',
    'my-script',
    '--color',
    '--',
    '--no-color',
    '--bail',
  ])
  t.hasStrict(values, { color: true })
  t.strictSame(positionals, [
    'run',
    'my-script',
    '--no-color',
    '--bail',
  ])
  t.end()
})

t.test('identity can only be lowercase alphanum', async t => {
  t.throws(() => {
    definition.parse(['-i', 'AS.R#I@HAWXv'])
  })
  const { values } = definition.parse(['-i', 'asdf123'])
  t.equal(values.identity, 'asdf123')
})

t.test('expect-results validation', async t => {
  t.throws(() => {
    definition.parse(['--expect-results', 'foobar'])
  })
  const { values } = definition.parse(['--expect-results', '>=5000'])
  t.equal(values['expect-results'], '>=5000')
})

t.test('audit-level validation', async t => {
  t.equal(definition.parse([]).values['audit-level'], 'low')
  // npm's levels, plus vlt's spelling of moderate
  for (const level of [
    'info',
    'low',
    'moderate',
    'medium',
    'high',
    'critical',
    'none',
  ]) {
    const { values } = definition.parse(['--audit-level', level])
    t.equal(values['audit-level'], level)
  }
  t.throws(() => definition.parse(['--audit-level', 'foobar']))
  t.throws(() => definition.parse(['--audit-level', 'CRITICAL']))
})

t.test('default view depends on stdout TTY status', t => {
  t.test('tty true', async t => {
    delete process.env.VLT_VIEW
    t.intercept(process.stdout, 'isTTY', { value: true })
    t.equal(process.stdout.isTTY, true)
    const { definition } = await t.mockImport<
      typeof import('../../src/config/definition.ts')
    >('../../src/config/definition.ts')
    const { values } = definition.parse([])
    t.equal(values.view, 'human')
    t.end()
  })
  t.test('tty false', async t => {
    delete process.env.VLT_VIEW
    t.intercept(process.stdout, 'isTTY', { value: false })
    t.intercept(process, 'env', {
      value: { ...process.env, CI: false },
    })
    t.equal(process.stdout.isTTY, false)
    const { definition } = await t.mockImport<
      typeof import('../../src/config/definition.ts')
    >('../../src/config/definition.ts')
    const { values } = definition.parse([])
    t.equal(values.view, 'json')
    t.end()
  })
  t.test('ci true', async t => {
    delete process.env.VLT_VIEW
    t.intercept(process, 'env', {
      value: { ...process.env, CI: true },
    })
    const { definition } = await t.mockImport<
      typeof import('../../src/config/definition.ts')
    >('../../src/config/definition.ts')
    const { values } = definition.parse([])
    t.equal(values.view, 'human')
    t.end()
  })
  t.end()
})

t.test('infer editor from env/platform', async t => {
  const cases: [
    { platform: NodeJS.Platform; EDITOR?: string; VISUAL?: string },
    RegExp | string,
  ][] = [
    [
      { platform: 'win32', EDITOR: undefined, VISUAL: undefined },
      /notepad\.exe$/,
    ],
    [
      { platform: 'linux', EDITOR: undefined, VISUAL: undefined },
      'vi',
    ],
    [
      { platform: 'linux', EDITOR: 'EDITOR', VISUAL: undefined },
      'EDITOR',
    ],
    [
      { platform: 'linux', EDITOR: undefined, VISUAL: 'VISUAL' },
      'VISUAL',
    ],
    [
      { platform: 'linux', EDITOR: 'EDITOR', VISUAL: 'VISUAL' },
      'EDITOR',
    ],
  ]
  t.plan(cases.length)
  const cleanEnv = setupEnv(t)
  for (const [{ platform, EDITOR, VISUAL }, expect] of cases) {
    t.test(`${platform} ${EDITOR} ${VISUAL}`, async t => {
      t.intercept(process, 'env', {
        value: { ...cleanEnv, EDITOR, VISUAL },
      })
      t.intercept(process, 'platform', { value: platform })
      const { definition, defaultEditor } = await t.mockImport<
        typeof import('../../src/config/definition.ts')
      >('../../src/config/definition.ts')
      t.match(definition.parse().values.editor, expect)
      t.match(defaultEditor(), expect)
    })
  }
})

t.test('getCommand', async t => {
  t.equal(getCommand('__wut__'), undefined)
  t.equal(getCommand(), undefined)
  t.equal(getCommand('?'), 'help')
})

t.test('getSortedKeys', async t => {
  t.matchSnapshot(getSortedKeys(), 'sorted keys')
})

t.test('silent view option is valid', async t => {
  const { values } = definition.parse(['--view', 'silent'])
  t.equal(values.view, 'silent')
})

t.test('update notifier options', async t => {
  t.match(definition.parse([]).values, {
    'update-notifier': true,
    'update-check-interval': 86_400,
  })
  t.match(
    definition.parse([
      '--no-update-notifier',
      '--update-check-interval=3600',
    ]).values,
    {
      'update-notifier': false,
      'update-check-interval': 3600,
    },
  )
  for (const value of ['0', '-1', 'Infinity']) {
    t.throws(() =>
      definition.parse([`--update-check-interval=${value}`]),
    )
  }
  t.intercept(process, 'env', {
    value: {
      ...process.env,
      VLT_UPDATE_NOTIFIER: 'false',
      VLT_UPDATE_CHECK_INTERVAL: '60',
    },
  })
  const { definition: environmentDefinition } = await t.mockImport<
    typeof import('../../src/config/definition.ts')
  >('../../src/config/definition.ts')
  t.match(environmentDefinition.parse([]).values, {
    'update-notifier': false,
    'update-check-interval': 60,
  })
})
