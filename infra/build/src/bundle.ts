import { mkdirSync, cpSync, existsSync, readdirSync } from 'node:fs'
import {
  join,
  relative,
  dirname,
  sep,
  basename,
  extname,
  resolve,
} from 'node:path'
import { readFile } from 'node:fs/promises'
import * as esbuild from 'esbuild'
import { builtinModules, createRequire } from 'node:module'
import assert from 'node:assert'
import { BINS_DIR, BINS } from './bins.ts'
import type { Bin } from './bins.ts'
import { EOL } from 'node:os'

export const CLI = dirname(
  createRequire(import.meta.url).resolve(
    '@vltpkg/cli-sdk/package.json',
  ),
)

const WORKSPACE_DIR = resolve(CLI, '..')

const filterRegex = (...parts: string[]) =>
  new RegExp(`\\${sep}${parts.join(`\\${sep}`)}$`)

const toPosix = (p: string) => p.replaceAll(sep, '/')

export const basenameWithoutExtension = (p: string) =>
  basename(p, extname(p))

export const withoutExtension = (p: string) =>
  join(dirname(p), basenameWithoutExtension(p))

export const findEntryBins = (dir: string, names?: readonly Bin[]) =>
  BINS.filter(b => (names ? names.includes(b) : true))
    .map(b => join(dir, b))
    .flatMap(b => [b, `${b}.js`, `${b}.ts`])
    .filter(b => existsSync(b))

const nodeImports: esbuild.Plugin = {
  name: 'node-imports',
  setup({ onResolve }) {
    onResolve({ filter: /()/, namespace: 'file' }, args => {
      if (
        builtinModules.includes(args.path) &&
        !args.path.startsWith('node:')
      ) {
        return {
          path: `node:${args.path}`,
          external: true,
        }
      }
    })
  },
}

/**
 * Marks `@resvg/resvg-wasm` as external so esbuild
 * does not try to bundle the `.wasm` binary. The WASM
 * module files are copied to the output directory in
 * the `bundle()` function instead.
 */
const resvgWasmExternal: esbuild.Plugin = {
  name: 'resvg-wasm-external',
  setup({ onResolve }) {
    onResolve({ filter: /^@resvg\/resvg-wasm/ }, args => ({
      path: args.path,
      external: true,
    }))
  },
}

const addBinHashbangs: esbuild.Plugin = {
  name: 'hashbangs',
  setup({ onLoad }) {
    onLoad(
      {
        filter: filterRegex(
          'infra',
          'build',
          'src',
          'bins',
          `(${BINS.join('|')})\\.ts$`,
        ),
        namespace: 'file',
      },
      async args => {
        const contents = await readFile(args.path, 'utf8')
        return {
          contents: [`#!/usr/bin/env node`, contents].join(EOL),
          loader: 'ts' as esbuild.Loader,
        }
      },
    )
  },
}

const codeSplitPlugin = (): {
  paths: () => { source: string; out: string }[]
  plugin: (skipSource?: string) => esbuild.Plugin
} => {
  const codeSplitIdentifier =
    'export const __CODE_SPLIT_SCRIPT_NAME ='
  const found = new Set<{ source: string; out: string }>()

  const fn = async (o: esbuild.OnLoadArgs, skipSource?: string) => {
    if (skipSource && o.path === skipSource) {
      return
    }
    const source = await readFile(o.path, 'utf8')
    if (source.includes(codeSplitIdentifier)) {
      const out = withoutExtension(
        relative(WORKSPACE_DIR, o.path),
      ).replaceAll(sep, '-')
      found.add({ source: o.path, out })
      return {
        // keep this as a single line because it could affect source maps
        contents: [
          'import {resolve} from "node:path"',
          `${codeSplitIdentifier} resolve(import.meta.dirname, "${toPosix(out)}.js")`,
        ]
          .map(l => `${l};`)
          .join(EOL),
        loader: 'ts' as esbuild.Loader,
      }
    }
  }

  const workspaceNames = readdirSync(WORKSPACE_DIR, {
    withFileTypes: true,
  })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name)

  // All files that will be code split into external scripts
  // export __CODE_SPLIT_SCRIPT_NAME which we change to a path
  // to that external script instead. skipSource keeps an entry
  // from stubbing itself when it is the bundle's own entry.
  return {
    paths: () => [...found],
    plugin: (skipSource?: string) => ({
      name: 'code-split-plugin',
      setup({ onLoad }) {
        onLoad(
          {
            filter: filterRegex(
              'src',
              `(${workspaceNames.join('|')})`,
              'src',
              `.*\\.ts$`,
            ),
            namespace: 'file',
          },
          o => fn(o, skipSource),
        )
      },
    }),
  }
}

type CreateBundleOptions = {
  sourcemap: Exclude<esbuild.BuildOptions['sourcemap'], undefined>
  minify: Exclude<esbuild.BuildOptions['minify'], undefined>
  splitting: Exclude<esbuild.BuildOptions['splitting'], undefined>
  outdir: string
  define: Record<string, string>
}

type BundleOptions = {
  entryPoints: Exclude<esbuild.BuildOptions['entryPoints'], undefined>
  plugins: esbuild.Plugin[]
}

const bundleEntryPoints = async (
  o: CreateBundleOptions & BundleOptions,
) => {
  // unique prefix for aliased globals
  const u = (importName: string) => `_vlt_${importName}`
  // import as aliased to prevent conflicts with other libraries potentially importing them.
  const i = (importName: string) =>
    `${importName} as ${u(importName)}`
  const { errors, warnings } = await esbuild.build({
    entryPoints: o.entryPoints,
    plugins: [nodeImports, resvgWasmExternal, ...o.plugins],
    sourcemap: o.sourcemap,
    minify: o.minify,
    outdir: o.outdir,
    splitting: o.splitting,
    format: 'esm',
    bundle: true,
    platform: 'node',
    target: 'es2022',
    banner: {
      // Create globals for 3rd party code
      js: [
        // alias globalThis to global for Deno compat and make Buffer a global
        // https://docs.deno.com/runtime/reference/cli/unstable_flags/#--unstable-node-globals
        'var global = globalThis',
        `import {Buffer} from "node:buffer"`,
        // Explicitly set all global timers to the Node.js timers
        // otherwise Deno might use its web timers which have a different signature.
        // https://docs.deno.com/api/web/~/setTimeout
        // These are aliased to prevent conflicts with other libraries potentially importing them.
        `import {${i('setTimeout')},${i('clearTimeout')},${i('setImmediate')},${i('clearImmediate')},${i('setInterval')},${i('clearInterval')}} from "node:timers"`,
        `globalThis.setTimeout = ${u('setTimeout')}`,
        `globalThis.clearTimeout = ${u('clearTimeout')}`,
        `globalThis.setImmediate = ${u('setImmediate')}`,
        `globalThis.clearImmediate = ${u('clearImmediate')}`,
        `globalThis.setInterval = ${u('setInterval')}`,
        `globalThis.clearInterval = ${u('clearInterval')}`,
        // Create a require function since we are bundling to ESM
        `import {${i('createRequire')}} from "node:module"`,
        `var require = ${u('createRequire')}(import.meta.filename)`,
      ]
        .map(l => `${l};`)
        .join(EOL),
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.TAP': 'false',
      ...o.define,
    },
  })

  assert(
    !errors.length && !warnings.length,
    new Error('esbuild error', { cause: { errors, warnings } }),
  )
}

const createBundler =
  (o: CreateBundleOptions) => (b: BundleOptions) =>
    bundleEntryPoints({ ...o, ...b })

export type Options = {
  outdir: string
  bins?: readonly Bin[]
  minify?: boolean
  splitting?: boolean
  sourcemap?: boolean
  hashbang?: boolean
  internalDefine?: { [key: string]: string }
}

export const bundle = async ({
  outdir,
  bins,
  minify = false,
  splitting = true,
  sourcemap = true,
  hashbang = false,
  internalDefine,
}: Options) => {
  mkdirSync(outdir, { recursive: true })

  const define = {
    CLI_PACKAGE_JSON: 'cli-package.json',
    LIVE_RELOAD: false,
    ...internalDefine,
  }

  const esbuildBundle = createBundler({
    minify,
    sourcemap,
    splitting,
    outdir,
    define: Object.fromEntries(
      Object.entries(define).map(([k, v]) => [
        `process.env.__VLT_INTERNAL_${k}`,
        // wraps strings in double quotes since the values
        // are replaced inline in the built code
        JSON.stringify(v),
      ]),
    ),
  })

  // assume that cliDir is a member of the workspaces src dir
  const codeSplit = codeSplitPlugin()

  const entryBins = findEntryBins(BINS_DIR, bins)
  assert(entryBins.length, 'no bins found')

  await esbuildBundle({
    entryPoints: entryBins.map(file => ({
      in: file,
      out: basenameWithoutExtension(file),
    })),
    plugins: [
      codeSplit.plugin(),
      hashbang ? addBinHashbangs : null,
    ].filter(v => v !== null),
  })

  // bundle manually code split files determined from the
  // transform source plugin. these are scripts that are exec'd
  // at runtime by the CLI. drain as a queue because bundling a
  // code-split entry with the plugin can discover more entries
  // (e.g. revalidate importing unzip).
  const done = new Set<string>()
  for (;;) {
    const pending = codeSplit
      .paths()
      .filter(({ source }) => !done.has(source))
    if (!pending.length) break
    for (const { source, out } of pending) {
      done.add(source)
      await esbuildBundle({
        entryPoints: [{ in: source, out }],
        plugins: [codeSplit.plugin(source)],
      })
    }
  }
  assert(done.size, 'no code split paths found')

  // copy package jsons that get read at runtime
  cpSync(
    join(CLI, 'package.json'),
    join(outdir, define.CLI_PACKAGE_JSON),
  )

  // copy @resvg/resvg-wasm for PNG rendering (marked external)
  // Resolve from cli-sdk context since it's a cli-sdk dependency
  /* c8 ignore start - optional dep copy, not testable in isolation */
  const cliRequire = createRequire(join(CLI, 'package.json'))
  try {
    const resvgSrc = dirname(
      cliRequire.resolve('@resvg/resvg-wasm/package.json'),
    )
    const resvgDest = join(
      outdir,
      'node_modules',
      '@resvg',
      'resvg-wasm',
    )
    mkdirSync(resvgDest, { recursive: true })
    for (const file of [
      'index.mjs',
      'index_bg.wasm',
      'package.json',
    ]) {
      if (existsSync(join(resvgSrc, file))) {
        cpSync(join(resvgSrc, file), join(resvgDest, file))
      }
    }
  } catch {
    // @resvg/resvg-wasm not installed — skip PNG asset copy
  }
  /* c8 ignore stop */

  // Copy the native placement libraries that were built, one
  // directory per platform. `@vltpkg/tar` loads the one for the
  // platform it runs on, and places in JavaScript without it.
  /* c8 ignore start - only there after `vlr build:native` */
  const prebuilds = join(
    dirname(cliRequire.resolve('@vltpkg/tar/package.json')),
    'native',
    'prebuilds',
  )
  if (existsSync(prebuilds)) {
    cpSync(prebuilds, join(outdir, 'native'), { recursive: true })
  }
  /* c8 ignore stop */

  return { outdir }
}
