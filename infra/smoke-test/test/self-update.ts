import t from 'tap'
import { Artifacts, runMultiple, Variants } from './fixtures/run.ts'
import type { MultipleCommandOptions } from './fixtures/run.ts'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

type TestArgs = Parameters<
  NonNullable<MultipleCommandOptions['test']>
>[0]

const node = String(Variants.Bundle.args('vlt')[0])

// a vlt tarball of the bundle, as published
const vltTgz = async (
  { t, run }: Pick<TestArgs, 't' | 'run'>,
  dir: string,
  version: string,
) => {
  cpSync(Artifacts.Bundle.dir, dir, { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'vlt',
      version,
      type: 'module',
      bin: { vlt: './vlt.js' },
    }),
  )
  const res = await run(['pack'], { cwd: dir })
  t.equal(res.status, 0, `packed ${version}`)
  return join(dir, `vlt-${version}.tgz`)
}

const readJSON = (f: string) =>
  JSON.parse(readFileSync(f, 'utf-8')) as Record<string, unknown>

t.test(
  'self-update a global-project copy',
  {
    skip:
      process.platform === 'win32' || process.getuid?.() === 0 ?
        'needs a read-only dir'
      : false,
  },
  async t => {
    const { status } = await runMultiple(t, ['--version'], {
      variants: ['Bundle'],
      match: ['status'],
      root: { selfbin: {}, a: {}, b: {} },
      test: async ({ t, dirs, run }) => {
        const selfbin = join(dirs.root, 'selfbin')
        const vlt = Artifacts.Bundle.bin('vlt')
        chmodSync(vlt, 0o755)
        symlinkSync(vlt, join(selfbin, 'vlt'))
        const tgzA = await vltTgz(
          { t, run },
          join(dirs.root, 'a'),
          '99.0.0',
        )
        const tgzB = await vltTgz(
          { t, run },
          join(dirs.root, 'b'),
          '99.0.1',
        )
        const g = join(dirs.data, 'vlt', 'global')
        const gbin = join(g, 'bin')
        const state = () =>
          readJSON(join(g, 'global-state.json')) as {
            pendingRemove?: string[]
          }

        // read-only self dir: installs itself as a global package
        chmodSync(selfbin, 0o555)
        t.teardown(() => chmodSync(selfbin, 0o755))
        const boot = await run(['i', '-g', tgzA, '--view=json'], {
          env: { PATH: selfbin },
        })
        t.equal(boot.status, 0)
        t.match(JSON.parse(boot.raw.stdout), {
          self: {
            case: 'bootstrap',
            status: 'updated',
            to: '99.0.0',
            notWritable: realpathSync.native(selfbin),
          },
        })
        t.ok(existsSync(join(gbin, 'vlt')), 'vlt linked')

        // that copy updates itself
        const up = await run(['i', '-g', tgzB, '--view=json'], {
          command: [node, join(gbin, 'vlt')],
          env: { PATH: gbin },
        })
        t.equal(up.status, 0)
        t.match(JSON.parse(up.raw.stdout), {
          self: {
            case: 'global-project',
            status: 'updated',
            from: '99.0.0',
            to: '99.0.1',
          },
        })
        const pending = state().pendingRemove ?? []
        t.equal(pending.length, 1, 'running version left in place')
        const old = String(pending[0])
        t.ok(existsSync(old))
        t.notOk(
          realpathSync(join(gbin, 'vlt')).startsWith(old + sep),
          'link moved to the new version',
        )

        // the next -g command removes it
        const ls = await run(['ls', '-g', '--view=json'], {
          env: { PATH: '' },
        })
        t.equal(ls.status, 0)
        t.notOk(existsSync(old), 'old version removed')
        t.strictSame(state().pendingRemove, [])
        t.match(ls.stdout, '99.0.1')
        t.notMatch(ls.stdout, '99.0.0')
      },
    })
    t.equal(status, 0)
  },
)

const win32 = process.platform === 'win32'
// node's own npm
const npmCli =
  win32 ?
    join(dirname(node), 'node_modules/npm/bin/npm-cli.js')
  : join(
      dirname(dirname(node)),
      'lib/node_modules/npm/bin/npm-cli.js',
    )

t.test(
  'self-update an npm-installed vlt',
  { skip: !existsSync(npmCli) && 'no npm next to node' },
  async t => {
    const { status } = await runMultiple(t, ['--version'], {
      variants: ['Bundle'],
      match: ['status'],
      root: { prefix: {}, a: {}, b: {} },
      test: async ({ t, dirs, run }) => {
        const P = join(dirs.root, 'prefix')
        const extras = {
          APPDATA: join(dirs.root, 'appdata'),
          LOCALAPPDATA: join(dirs.root, 'localappdata'),
          npm_config_cache: join(dirs.root, 'npm-cache'),
          npm_config_update_notifier: 'false',
          npm_config_audit: 'false',
          npm_config_fund: 'false',
          ...(win32 ? { SystemRoot: process.env.SystemRoot } : {}),
        }
        const tgzA = await vltTgz(
          { t, run },
          join(dirs.root, 'a'),
          '99.0.0',
        )
        const tgzB = await vltTgz(
          { t, run },
          join(dirs.root, 'b'),
          '99.0.1',
        )
        const npm = spawnSync(
          node,
          [npmCli, 'install', '--global', '--prefix', P, tgzA],
          {
            env: {
              ...process.env,
              HOME: dirs.root,
              USERPROFILE: dirs.root,
              ...extras,
            },
            encoding: 'utf8',
          },
        )
        t.equal(npm.status, 0, 'installed with npm', {
          stderr: npm.stderr,
        })
        const pkg = join(
          P,
          win32 ? '' : 'lib',
          'node_modules/vlt/package.json',
        )
        t.equal(readJSON(pkg).version, '99.0.0')

        const command = [
          node,
          win32 ?
            join(P, 'node_modules/vlt/vlt.js')
          : join(P, 'bin/vlt'),
        ]
        const binDir = win32 ? P : join(P, 'bin')
        const bins = readdirSync(binDir).sort()

        // a registry with vlt@99.0.1 that npm can't reach
        const server = createServer((req, res) => {
          const { port } = server.address() as AddressInfo
          if (req.url === '/vlt') {
            res.setHeader('content-type', 'application/json')
            return res.end(
              JSON.stringify({
                name: 'vlt',
                'dist-tags': { latest: '99.0.1' },
                versions: {
                  '99.0.1': {
                    name: 'vlt',
                    version: '99.0.1',
                    bin: { vlt: './vlt.js' },
                    dist: {
                      tarball: `http://127.0.0.1:${port}/vlt-99.0.1.tgz`,
                      integrity: `sha512-${createHash('sha512')
                        .update(readFileSync(tgzB))
                        .digest('base64')}`,
                    },
                  },
                },
              }),
            )
          }
          if (req.url === '/vlt-99.0.1.tgz') {
            return res.end(readFileSync(tgzB))
          }
          res.statusCode = 404
          res.end()
        })
        await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
        t.teardown(() => {
          server.closeAllConnections()
          server.close()
        })
        const { port } = server.address() as AddressInfo
        const reg = `http://127.0.0.1:${port}/`
        const swap = await run(
          ['i', '-g', 'vlt@99.0.1', '--view=human'],
          {
            command,
            env: {
              PATH: binDir,
              ...extras,
              VLT_REGISTRY: reg,
              VLT_REGISTRIES: `npm=${reg}`,
              npm_config_offline: 'true',
            },
          },
        )
        t.equal(swap.status, 0, 'swapped in place', {
          output: swap.output,
        })
        t.match(swap.stdout, 'Updated vlt 99.0.0 → 99.0.1')
        t.equal(readJSON(pkg).version, '99.0.1')
        t.strictSame(
          readdirSync(dirname(dirname(pkg))).filter(f =>
            f.startsWith('.vlt-'),
          ),
          [],
          'nothing left',
        )
        t.strictSame(
          readdirSync(binDir).sort(),
          bins,
          "npm's links kept",
        )
        if (!win32) {
          t.equal(
            statSync(join(P, 'bin/vlt')).mode & 0o111,
            0o111,
            'bin executable',
          )
        }

        // a tarball: npm installs it
        // win32 `D:\x` paths don't parse as specs
        const specA = pathToFileURL(tgzA).href
        const res = await run(['i', '-g', specA, '--view=json'], {
          command,
          env: { PATH: binDir, ...extras },
        })
        t.equal(res.status, 0, 'updated through npm', {
          stderr: res.stderr,
        })
        t.match(JSON.parse(res.raw.stdout), {
          self: { case: 'npm', status: 'updated', to: '99.0.0' },
        })
        t.notMatch(
          res.stderr,
          /\d+ packages? in /,
          "npm's output held back",
        )
        t.equal(readJSON(pkg).version, '99.0.0')
      },
    })
    t.equal(status, 0)
  },
)
