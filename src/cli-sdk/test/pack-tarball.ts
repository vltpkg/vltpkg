import t from 'tap'
import type { Test } from 'tap'
import * as fs from 'node:fs'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { listSync as tarListSync } from 'tar'
import { packTarball } from '../src/pack-tarball.ts'
import { PackageJson } from '@vltpkg/package-json'
import { PathScurry } from 'path-scurry'
import type { LoadedConfig } from '../src/config/index.ts'

// Helper to create a mock LoadedConfig for tests
const createMockConfig = (
  testdir: string,
  overrides?: Record<string, unknown>,
): LoadedConfig => {
  const packageJson = new PackageJson()
  const scurry = new PathScurry(testdir)

  return {
    options: {
      monorepo: undefined,
      catalog: {},
      catalogs: {},
      packageJson,
      scurry,
      projectRoot: testdir,
      packageInfo: {},
      ...overrides,
    },
    get: (key: string) => overrides?.[key],
    getRecord: () => ({}),
    jack: {},
    values: {},
    positionals: [],
    command: {},
    commandValues: {},
  } as unknown as LoadedConfig
}

/** The content of one file in a tarball */
const tarFile = (data: Buffer, path: string) => {
  let text = ''
  tarListSync({
    input: data,
    filter: p => p === path,
    onEntry: e => {
      text = e.text()
    },
  })
  return text
}

t.test('packTarball', async t => {
  const testDir = t.testdir({
    'test-package': {
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for pack functionality',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'test.js': '// test file',
      '.gitignore': 'node_modules',
      node_modules: {
        'some-dep': {
          'index.js': '// should be excluded',
        },
      },
    },
  })

  const packagePath = resolve(testDir, 'test-package')
  const manifestContent = await readFile(
    resolve(packagePath, 'package.json'),
    'utf8',
  )
  const manifest = JSON.parse(manifestContent)
  const config = createMockConfig(testDir)

  t.test('creates tarball with correct filename', async t => {
    const result = await packTarball(manifest, packagePath, config)

    t.equal(result.name, '@test/package')
    t.equal(result.version, '1.2.3')
    t.equal(result.filename, 'test-package-1.2.3.tgz')
    t.ok(result.tarballData, 'should have tarball data')
    t.ok(result.tarballData.length > 0, 'tarball should not be empty')
    t.ok(result.unpackedSize >= 0, 'should have unpacked size')
    t.ok(Array.isArray(result.files), 'should have files array')
    t.ok(result.files.length >= 0, 'should have files array')
    t.ok(result.integrity, 'should have integrity hash')
    t.ok(result.shasum, 'should have shasum')
    t.match(
      result.shasum,
      /^[a-f0-9]{40}$/,
      'shasum should be valid SHA1',
    )
    t.match(
      result.integrity,
      /^sha512-/,
      'integrity should be sha512',
    )
  })

  t.test('throws error if manifest missing name', async t => {
    const badManifest = { version: '1.0.0' }
    await t.rejects(
      packTarball(badManifest, packagePath, config),
      /Package must have a name and version/,
    )
  })

  t.test('throws error if manifest missing version', async t => {
    const badManifest = { name: 'bad-package' }
    await t.rejects(
      packTarball(badManifest, packagePath, config),
      /Package must have a name and version/,
    )
  })

  t.test('handles scoped package names correctly', async t => {
    const scopedDir = t.testdir({
      'scoped-package': {
        'package.json': JSON.stringify({
          name: '@myorg/my-package',
          version: '2.0.0',
        }),
        'index.js': 'console.log("scoped");',
      },
    })

    const scopedPath = resolve(scopedDir, 'scoped-package')
    const scopedManifestContent = await readFile(
      resolve(scopedPath, 'package.json'),
      'utf8',
    )
    const scopedManifest = JSON.parse(scopedManifestContent)
    const scopedConfig = createMockConfig(scopedDir)

    const result = await packTarball(
      scopedManifest,
      scopedPath,
      scopedConfig,
    )
    t.equal(result.filename, 'myorg-my-package-2.0.0.tgz')
  })

  t.test('creates tarball with minimal files', async t => {
    // Create a minimal directory with just package.json
    const minimalDir = t.testdir({
      minimal: {
        'package.json': JSON.stringify({
          name: 'minimal-package',
          version: '1.0.0',
        }),
      },
    })

    const minimalPath = resolve(minimalDir, 'minimal')
    const minimalManifestContent = await readFile(
      resolve(minimalPath, 'package.json'),
      'utf8',
    )
    const minimalManifest = JSON.parse(minimalManifestContent)
    const minimalConfig = createMockConfig(minimalDir)

    const result = await packTarball(
      minimalManifest,
      minimalPath,
      minimalConfig,
    )
    t.ok(result.tarballData, 'should create tarball')
    t.ok(result.tarballData.length > 0, 'tarball should not be empty')
    t.ok(
      result.files.includes('package.json'),
      'should include package.json',
    )
  })

  t.test('filter excludes all patterns correctly', async t => {
    const excludeDir = t.testdir({
      'exclude-test': {
        'package.json': JSON.stringify({
          name: 'exclude-test',
          version: '1.0.0',
        }),
        '.git': {
          config: 'git config',
        },
        node_modules: {
          dep: {
            'index.js': 'module',
          },
        },
        '.nyc_output': {
          'data.json': '{}',
        },
        coverage: {
          'lcov.info': 'coverage data',
        },
        '.vscode': {
          'settings.json': '{}',
        },
        '.idea': {
          'workspace.xml': '<xml/>',
        },
        '.DS_Store': 'mac file',
        '.gitignore': 'node_modules',
        '.npmignore': 'test',
        '.editorconfig': 'config',
        'vlt.json': JSON.stringify({
          registry: 'https://registry.npmjs.org',
        }),
        'backup~': 'backup',
        'file.swp': 'swap',
        'index.js': 'console.log("included")',
      },
    })

    const excludePath = resolve(excludeDir, 'exclude-test')
    const excludeManifestContent = await readFile(
      resolve(excludePath, 'package.json'),
      'utf8',
    )
    const excludeManifest = JSON.parse(excludeManifestContent)
    const excludeConfig = createMockConfig(excludeDir)

    const result = await packTarball(
      excludeManifest,
      excludePath,
      excludeConfig,
    )
    t.ok(result.tarballData, 'should create tarball')

    const filesInTarball = result.files

    t.ok(
      filesInTarball.includes('package.json'),
      'package.json included',
    )
    t.ok(filesInTarball.includes('index.js'), 'index.js included')

    // Always-excluded patterns
    t.notOk(
      filesInTarball.some(f => f.startsWith('.git/')),
      '.git excluded',
    )
    t.notOk(
      filesInTarball.some(f => f.startsWith('node_modules/')),
      'node_modules excluded',
    )
    t.notOk(
      filesInTarball.some(f => f.startsWith('.nyc_output/')),
      '.nyc_output excluded',
    )
    t.notOk(
      filesInTarball.some(f => f.startsWith('coverage/')),
      'coverage excluded',
    )
    t.notOk(
      filesInTarball.some(f => f.startsWith('.vscode/')),
      '.vscode excluded',
    )
    t.notOk(
      filesInTarball.some(f => f.startsWith('.idea/')),
      '.idea excluded',
    )
    t.notOk(
      filesInTarball.includes('.DS_Store'),
      '.DS_Store excluded',
    )
    t.notOk(
      filesInTarball.includes('.gitignore'),
      '.gitignore excluded',
    )
    t.notOk(
      filesInTarball.includes('.npmignore'),
      '.npmignore excluded',
    )
    t.notOk(
      filesInTarball.includes('.editorconfig'),
      '.editorconfig excluded',
    )
    t.notOk(filesInTarball.includes('vlt.json'), 'vlt.json excluded')
    t.notOk(filesInTarball.includes('backup~'), 'backup~ excluded')
    t.notOk(filesInTarball.includes('file.swp'), 'file.swp excluded')
  })

  t.test('respects files field in package.json', async t => {
    // Create directory with files field
    const filesDir = t.testdir({
      'files-test': {
        'package.json': JSON.stringify({
          name: 'files-test',
          version: '1.0.0',
          files: ['lib/', 'bin/'],
        }),
        lib: {
          'index.js': 'console.log("lib");',
          'helper.js': 'console.log("helper");',
        },
        bin: {
          'cli.js': '#!/usr/bin/env node',
        },
        src: {
          'dev.js': 'console.log("dev");',
        },
        test: {
          'test.js': 'console.log("test");',
        },
      },
    })

    const filesPath = resolve(filesDir, 'files-test')
    const filesManifestContent = await readFile(
      resolve(filesPath, 'package.json'),
      'utf8',
    )
    const filesManifest = JSON.parse(filesManifestContent)
    const filesConfig = createMockConfig(filesDir)

    const result = await packTarball(
      filesManifest,
      filesPath,
      filesConfig,
    )
    t.ok(result.tarballData, 'should create tarball')

    const filesInTarball = result.files

    // Should include files from specified directories
    t.ok(
      filesInTarball.includes('package.json'),
      'package.json included',
    )
    t.ok(
      filesInTarball.some(f => f.startsWith('lib/')),
      'lib/ files included',
    )
    t.ok(
      filesInTarball.some(f => f.startsWith('bin/')),
      'bin/ files included',
    )

    // Should exclude files not in files field
    t.notOk(
      filesInTarball.some(f => f.startsWith('src/')),
      'src/ files excluded',
    )
    t.notOk(
      filesInTarball.some(f => f.startsWith('test/')),
      'test/ files excluded',
    )
  })

  t.test('handles empty files field', async t => {
    // Create directory with empty files field
    const emptyDir = t.testdir({
      'empty-files': {
        'package.json': JSON.stringify({
          name: 'empty-files',
          version: '1.0.0',
          files: [],
        }),
        'index.js': 'console.log("should be excluded");',
        'README.md': '# Should be included',
      },
    })

    const emptyPath = resolve(emptyDir, 'empty-files')
    const emptyManifestContent = await readFile(
      resolve(emptyPath, 'package.json'),
      'utf8',
    )
    const emptyManifest = JSON.parse(emptyManifestContent)
    const emptyConfig = createMockConfig(emptyDir)

    const result = await packTarball(
      emptyManifest,
      emptyPath,
      emptyConfig,
    )
    t.ok(result.tarballData, 'should create tarball')

    const filesInTarball = result.files

    // Should only include package.json and always included files
    t.ok(
      filesInTarball.includes('package.json'),
      'package.json included',
    )
    t.ok(
      filesInTarball.includes('README.md'),
      'README.md always included',
    )
    t.notOk(
      filesInTarball.includes('index.js'),
      'index.js excluded by empty files field',
    )
  })

  t.test(
    'files field with directory name (no trailing slash)',
    async t => {
      const dirDir = t.testdir({
        'dir-test': {
          'package.json': JSON.stringify({
            name: 'dir-test',
            version: '1.0.0',
            files: ['dist'],
          }),
          dist: {
            'index.js': 'console.log("dist");',
            'index.d.ts': 'export declare const x: number;',
            nested: {
              'helper.js': 'console.log("nested");',
              'helper.d.ts': 'export declare function h(): void;',
            },
          },
          src: {
            'index.ts': 'export const x = 1;',
          },
          'README.md': '# Dir Test',
        },
      })

      const dirPath = resolve(dirDir, 'dir-test')
      const dirManifestContent = await readFile(
        resolve(dirPath, 'package.json'),
        'utf8',
      )
      const dirManifest = JSON.parse(dirManifestContent)
      const dirConfig = createMockConfig(dirDir)

      const result = await packTarball(
        dirManifest,
        dirPath,
        dirConfig,
      )
      t.ok(result.tarballData, 'should create tarball')

      const filesInTarball = result.files

      t.ok(
        filesInTarball.includes('package.json'),
        'package.json included',
      )
      t.ok(
        filesInTarball.includes('README.md'),
        'README.md always included',
      )
      t.ok(
        filesInTarball.includes('dist/index.js'),
        'dist/index.js included',
      )
      t.ok(
        filesInTarball.includes('dist/index.d.ts'),
        'dist/index.d.ts included',
      )
      t.ok(
        filesInTarball.includes('dist/nested/helper.js'),
        'dist/nested/helper.js included',
      )
      t.ok(
        filesInTarball.includes('dist/nested/helper.d.ts'),
        'dist/nested/helper.d.ts included',
      )

      t.notOk(
        filesInTarball.some(f => f.startsWith('src/')),
        'src/ files excluded',
      )
    },
  )

  t.test('handles files field with directory patterns', async t => {
    // Create directory with directory patterns in files field
    const dirDir = t.testdir({
      'dir-pattern': {
        'package.json': JSON.stringify({
          name: 'dir-pattern',
          version: '1.0.0',
          files: ['dist/**'],
        }),
        dist: {
          'index.js': 'console.log("dist");',
          nested: {
            'file.js': 'console.log("nested");',
          },
        },
        src: {
          'index.js': 'console.log("src");',
        },
      },
    })

    const dirPath = resolve(dirDir, 'dir-pattern')
    const dirManifestContent = await readFile(
      resolve(dirPath, 'package.json'),
      'utf8',
    )
    const dirManifest = JSON.parse(dirManifestContent)
    const dirConfig = createMockConfig(dirDir)

    const result = await packTarball(dirManifest, dirPath, dirConfig)
    t.ok(result.tarballData, 'should create tarball')

    const filesInTarball = result.files

    // Should include files from dist directory
    t.ok(
      filesInTarball.includes('package.json'),
      'package.json included',
    )
    t.ok(
      filesInTarball.some(f => f.startsWith('dist/')),
      'dist/ files included',
    )
    t.ok(
      filesInTarball.some(f => f.startsWith('dist/nested/')),
      'nested dist/ files included',
    )

    // Should exclude files not in files field
    t.notOk(
      filesInTarball.some(f => f.startsWith('src/')),
      'src/ files excluded',
    )
  })

  // TODO: why is this flaky in CI?
  t.todo('generates consistent hashes', async t => {
    // Create identical directories
    const hashDir1 = t.testdir({
      'hash-test': {
        'package.json': JSON.stringify({
          name: 'hash-test',
          version: '1.0.0',
        }),
        'index.js': 'console.log("consistent");',
      },
    })

    const hashDir2 = t.testdir({
      'hash-test': {
        'package.json': JSON.stringify({
          name: 'hash-test',
          version: '1.0.0',
        }),
        'index.js': 'console.log("consistent");',
      },
    })

    const hashPath1 = resolve(hashDir1, 'hash-test')
    const hashPath2 = resolve(hashDir2, 'hash-test')

    const manifestContent1 = await readFile(
      resolve(hashPath1, 'package.json'),
      'utf8',
    )
    const manifestContent2 = await readFile(
      resolve(hashPath2, 'package.json'),
      'utf8',
    )

    const manifest1 = JSON.parse(manifestContent1)
    const manifest2 = JSON.parse(manifestContent2)
    const config1 = createMockConfig(hashDir1)
    const config2 = createMockConfig(hashDir2)

    const result1 = await packTarball(manifest1, hashPath1, config1)
    const result2 = await packTarball(manifest2, hashPath2, config2)

    t.equal(
      result1.shasum,
      result2.shasum,
      'shasums should be identical',
    )
    t.equal(
      result1.integrity,
      result2.integrity,
      'integrity hashes should be identical',
    )
  })

  t.test('handles README variations', async t => {
    // Create directory with different README variations
    const readmeDir = t.testdir({
      'readme-test': {
        'package.json': JSON.stringify({
          name: 'readme-test',
          version: '1.0.0',
          files: [],
        }),
        'README.md': '# Main README',
        'readme.txt': '# Alternative README',
        'ReadMe.rst': '# RST README',
      },
    })

    const readmePath = resolve(readmeDir, 'readme-test')
    const readmeManifestContent = await readFile(
      resolve(readmePath, 'package.json'),
      'utf8',
    )
    const readmeManifest = JSON.parse(readmeManifestContent)
    const readmeConfig = createMockConfig(readmeDir)

    const result = await packTarball(
      readmeManifest,
      readmePath,
      readmeConfig,
    )
    t.ok(result.tarballData, 'should create tarball')

    const filesInTarball = result.files

    // Should include all README variations
    t.ok(filesInTarball.includes('README.md'), 'README.md included')
    t.ok(filesInTarball.includes('readme.txt'), 'readme.txt included')
    t.ok(filesInTarball.includes('ReadMe.rst'), 'ReadMe.rst included')
  })

  t.test('catalog spec replacement coverage', async t => {
    const catalogDir = t.testdir({
      'main-package': {
        'package.json': JSON.stringify({
          name: 'main-package',
          version: '1.0.0',
          dependencies: {
            react: 'catalog:',
            lodash: 'catalog:',
          },
          devDependencies: {
            typescript: 'catalog:dev',
          },
          optionalDependencies: {
            vue: 'catalog:dev',
          },
          peerDependencies: {
            jest: 'catalog:test',
          },
        }),
        'index.js': 'console.log("main");',
      },
    })

    const mainPath = resolve(catalogDir, 'main-package')
    const mainManifestContent = await readFile(
      resolve(mainPath, 'package.json'),
      'utf8',
    )
    const mainManifest = JSON.parse(mainManifestContent)

    const catalogConfig = createMockConfig(catalogDir, {
      catalog: {
        react: '^18.0.0',
        lodash: '^4.17.21',
      },
      catalogs: {
        dev: {
          typescript: '^5.0.0',
          vue: '^3.0.0',
        },
        test: {
          jest: '^29.0.0',
        },
      },
    })

    const result = await packTarball(
      mainManifest,
      mainPath,
      catalogConfig,
    )

    t.ok(
      result.tarballData,
      'should create tarball with catalog specs',
    )
    t.equal(result.name, 'main-package')
    t.equal(result.version, '1.0.0')

    // resolvedManifest should have catalog specs replaced
    const rm = result.resolvedManifest as Record<string, unknown>
    const deps = rm.dependencies as Record<string, string>
    const devDeps = rm.devDependencies as Record<string, string>
    const optDeps = rm.optionalDependencies as Record<string, string>
    const peerDeps = rm.peerDependencies as Record<string, string>
    t.equal(
      deps.react,
      '^18.0.0',
      'catalog: replaced in dependencies',
    )
    t.equal(
      deps.lodash,
      '^4.17.21',
      'catalog: replaced in dependencies',
    )
    t.equal(
      devDeps.typescript,
      '^5.0.0',
      'catalog:dev replaced in devDependencies',
    )
    t.equal(
      optDeps.vue,
      '^3.0.0',
      'catalog:dev replaced in optionalDependencies',
    )
    t.equal(
      peerDeps.jest,
      '^29.0.0',
      'catalog:test replaced in peerDependencies',
    )
  })

  t.test('workspace spec error cases', async t => {
    const errorDir = t.testdir({
      'main-package': {
        'package.json': JSON.stringify({
          name: 'main-package',
          version: '1.0.0',
          dependencies: {
            'missing-workspace': 'workspace:^2.0.0',
          },
        }),
        'index.js': 'console.log("main");',
      },
    })

    const mainPath = resolve(errorDir, 'main-package')
    const mainManifestContent = await readFile(
      resolve(mainPath, 'package.json'),
      'utf8',
    )
    const mainManifest = JSON.parse(mainManifestContent)

    const noMonorepoConfig = createMockConfig(errorDir)
    await t.rejects(
      packTarball(mainManifest, mainPath, noMonorepoConfig),
      'should error when no monorepo configured',
    )
  })

  t.test('workspace spec replacement', async t => {
    const workspaceDir = t.testdir({
      'main-package': {
        'package.json': JSON.stringify({
          name: 'main-package',
          version: '1.0.0',
          dependencies: {
            'workspace-dep': 'workspace:*',
            'workspace-dep-2': 'workspace:^2.0.0',
          },
          devDependencies: {
            'workspace-dev': 'workspace:~1.5.0',
          },
          optionalDependencies: {
            'workspace-optional': 'workspace:*',
          },
          peerDependencies: {
            'workspace-peer': 'workspace:^3.0.0',
          },
        }),
        'index.js': 'console.log("main");',
      },
    })

    const mainPath = resolve(workspaceDir, 'main-package')
    const mainManifestContent = await readFile(
      resolve(mainPath, 'package.json'),
      'utf8',
    )
    const mainManifest = JSON.parse(mainManifestContent)

    // Create mock workspace objects with manifests
    const workspaceDepManifest = {
      name: 'workspace-dep',
      version: '1.2.3',
    }
    const workspaceDep2Manifest = {
      name: 'workspace-dep-2',
      version: '2.1.0',
    }
    const workspaceDevManifest = {
      name: 'workspace-dev',
      version: '1.5.2',
    }
    const workspaceOptionalManifest = {
      name: 'workspace-optional',
      version: '0.9.0',
    }
    const workspacePeerManifest = {
      name: 'workspace-peer',
      version: '3.1.0',
    }

    // Create mock Workspace objects
    const workspaceDepWS = {
      manifest: workspaceDepManifest,
      path: 'packages/workspace-dep',
      fullpath: resolve(workspaceDir, 'packages/workspace-dep'),
      name: 'workspace-dep',
    }

    const workspaceDep2WS = {
      manifest: workspaceDep2Manifest,
      path: 'packages/workspace-dep-2',
      fullpath: resolve(workspaceDir, 'packages/workspace-dep-2'),
      name: 'workspace-dep-2',
    }

    const workspaceDevWS = {
      manifest: workspaceDevManifest,
      path: 'packages/workspace-dev',
      fullpath: resolve(workspaceDir, 'packages/workspace-dev'),
      name: 'workspace-dev',
    }

    const workspaceOptionalWS = {
      manifest: workspaceOptionalManifest,
      path: 'packages/workspace-optional',
      fullpath: resolve(workspaceDir, 'packages/workspace-optional'),
      name: 'workspace-optional',
    }

    const workspacePeerWS = {
      manifest: workspacePeerManifest,
      path: 'packages/workspace-peer',
      fullpath: resolve(workspaceDir, 'packages/workspace-peer'),
      name: 'workspace-peer',
    }

    // Create mock monorepo Map
    const mockMonorepo = new Map([
      ['workspace-dep', workspaceDepWS],
      ['workspace-dep-2', workspaceDep2WS],
      ['workspace-dev', workspaceDevWS],
      ['workspace-optional', workspaceOptionalWS],
      ['workspace-peer', workspacePeerWS],
    ])

    const workspaceConfig = createMockConfig(workspaceDir, {
      monorepo: mockMonorepo,
    })

    const result = await packTarball(
      mainManifest,
      mainPath,
      workspaceConfig,
    )

    t.ok(
      result.tarballData,
      'should create tarball with workspace specs',
    )
    t.equal(result.name, 'main-package')
    t.equal(result.version, '1.0.0')

    t.ok(result.integrity, 'should have integrity hash')
    t.ok(result.shasum, 'should have shasum')
    t.ok(
      result.files.includes('package.json'),
      'should include package.json',
    )
    t.ok(result.files.includes('index.js'), 'should include index.js')

    // resolvedManifest should have workspace specs replaced with actual versions
    const rm = result.resolvedManifest as Record<string, unknown>
    const deps = rm.dependencies as Record<string, string>
    const devDeps = rm.devDependencies as Record<string, string>
    const optDeps = rm.optionalDependencies as Record<string, string>
    const peerDeps = rm.peerDependencies as Record<string, string>
    t.equal(
      deps['workspace-dep'],
      '1.2.3',
      'workspace:* replaced in dependencies',
    )
    t.equal(
      deps['workspace-dep-2'],
      '2.1.0',
      'workspace:^2.0.0 replaced in dependencies',
    )
    t.equal(
      devDeps['workspace-dev'],
      '1.5.2',
      'workspace:~1.5.0 replaced in devDependencies',
    )
    t.equal(
      optDeps['workspace-optional'],
      '0.9.0',
      'workspace:* replaced in optionalDependencies',
    )
    t.equal(
      peerDeps['workspace-peer'],
      '3.1.0',
      'workspace:^3.0.0 replaced in peerDependencies',
    )
  })

  t.test(
    'workspace spec replacement - missing workspace name',
    async t => {
      const errorDir = t.testdir({
        'main-package': {
          'package.json': JSON.stringify({
            name: 'main-package',
            version: '1.0.0',
            dependencies: {
              'some-dep': 'workspace:',
            },
          }),
          'index.js': 'console.log("main");',
        },
      })

      const mainPath = resolve(errorDir, 'main-package')
      const mainManifestContent = await readFile(
        resolve(mainPath, 'package.json'),
        'utf8',
      )
      const mainManifest = JSON.parse(mainManifestContent)

      const mockMonorepo = new Map()
      const workspaceConfig = createMockConfig(errorDir, {
        monorepo: mockMonorepo,
      })

      await t.rejects(
        packTarball(mainManifest, mainPath, workspaceConfig),
        /Workspace 'some-dep' not found/,
        'should error when workspace spec defaults to package name and workspace not found',
      )
    },
  )

  t.test(
    'workspace spec replacement - workspace not found',
    async t => {
      const errorDir = t.testdir({
        'main-package': {
          'package.json': JSON.stringify({
            name: 'main-package',
            version: '1.0.0',
            dependencies: {
              'missing-workspace': 'workspace:*',
            },
          }),
          'index.js': 'console.log("main");',
        },
      })

      const mainPath = resolve(errorDir, 'main-package')
      const mainManifestContent = await readFile(
        resolve(mainPath, 'package.json'),
        'utf8',
      )
      const mainManifest = JSON.parse(mainManifestContent)

      const mockMonorepo = new Map()
      const workspaceConfig = createMockConfig(errorDir, {
        monorepo: mockMonorepo,
      })

      await t.rejects(
        packTarball(mainManifest, mainPath, workspaceConfig),
        /Workspace 'missing-workspace' not found/,
        'should error when workspace is not found in monorepo',
      )
    },
  )

  t.test(
    'workspace spec replacement - workspace without version',
    async t => {
      const errorDir = t.testdir({
        'main-package': {
          'package.json': JSON.stringify({
            name: 'main-package',
            version: '1.0.0',
            dependencies: {
              'no-version-workspace': 'workspace:*',
            },
          }),
          'index.js': 'console.log("main");',
        },
      })

      const mainPath = resolve(errorDir, 'main-package')
      const mainManifestContent = await readFile(
        resolve(mainPath, 'package.json'),
        'utf8',
      )
      const mainManifest = JSON.parse(mainManifestContent)

      // Create workspace without version
      const workspaceWithoutVersion = {
        manifest: { name: 'no-version-workspace' }, // no version field
        path: 'packages/no-version-workspace',
        fullpath: resolve(errorDir, 'packages/no-version-workspace'),
        name: 'no-version-workspace',
      }

      const mockMonorepo = new Map([
        ['no-version-workspace', workspaceWithoutVersion],
      ])

      const workspaceConfig = createMockConfig(errorDir, {
        monorepo: mockMonorepo,
      })

      await t.rejects(
        packTarball(mainManifest, mainPath, workspaceConfig),
        /No version found for workspace 'no-version-workspace'/,
        'should error when workspace has no version',
      )
    },
  )

  t.test('catalog spec error cases', async t => {
    const errorDir = t.testdir({
      'main-package': {
        'package.json': JSON.stringify({
          name: 'main-package',
          version: '1.0.0',
          dependencies: {
            'missing-package': 'catalog:',
          },
        }),
        'index.js': 'console.log("main");',
      },
    })

    const mainPath = resolve(errorDir, 'main-package')
    const mainManifestContent = await readFile(
      resolve(mainPath, 'package.json'),
      'utf8',
    )
    const mainManifest = JSON.parse(mainManifestContent)

    const missingCatalogConfig = createMockConfig(errorDir, {
      catalog: {
        react: '^18.0.0',
      },
    })

    await t.rejects(
      packTarball(mainManifest, mainPath, missingCatalogConfig),
      {
        message:
          'Package "missing-package" not found in default catalog',
        cause: { code: 'ECONFIG' },
      },
      'should error when package not found in catalog',
    )
  })

  t.test('missing or invalid dependency sections', async t => {
    const missingDepsDir = t.testdir({
      'main-package': {
        'package.json': JSON.stringify({
          name: 'main-package',
          version: '1.0.0',
        }),
        'index.js': 'console.log("main");',
      },
    })

    const mainPath = resolve(missingDepsDir, 'main-package')
    const mainManifestContent = await readFile(
      resolve(mainPath, 'package.json'),
      'utf8',
    )
    const mainManifest = JSON.parse(mainManifestContent)

    const missingDepsConfig = createMockConfig(missingDepsDir)

    const result = await packTarball(
      mainManifest,
      mainPath,
      missingDepsConfig,
    )

    t.ok(
      result.tarballData,
      'should create tarball with no dependencies',
    )
    t.equal(result.name, 'main-package')
    t.equal(result.version, '1.0.0')
  })
})

t.test('publish-directory option', async t => {
  await t.test('uses publish directory when specified', async t => {
    const testdir = t.testdir({
      'publish-here': {
        lib: {
          'index.js': 'module.exports = {}',
        },
      },
      'original-dir': {
        'package.json': JSON.stringify({
          name: 'test-pkg',
          version: '1.0.0',
          files: ['lib'],
        }),
        lib: {
          'index.js': 'module.exports = {}',
        },
      },
    })

    const publishDir = resolve(testdir, 'publish-here')
    const originalDir = resolve(testdir, 'original-dir')

    const config = createMockConfig(testdir, {
      'publish-directory': publishDir,
    })

    const manifest = {
      name: 'test-pkg',
      version: '1.0.0',
      files: ['lib'],
    }

    const result = await packTarball(manifest, originalDir, config)

    t.equal(result.name, 'test-pkg')
    t.equal(result.version, '1.0.0')
    t.equal(result.filename, 'test-pkg-1.0.0.tgz')
    t.ok(result.tarballData)

    // The tarball should contain files from the publish directory
    // Just check that we have a package.json at minimum
    t.ok(result.files.includes('package.json'))

    // Verify basic functionality - the key thing is that it uses the publish directory
    t.ok(
      result.files.length >= 1,
      'Should have at least package.json',
    )
    t.notOk(
      fs.existsSync(resolve(publishDir, 'package.json')),
      'nothing written to the publish directory',
    )
    t.equal(
      tarFile(result.tarballData, 'package/package.json'),
      fs.readFileSync(resolve(originalDir, 'package.json'), 'utf8'),
      'packs the package.json as written',
    )
  })

  await t.test(
    'throws error when publish directory does not exist',
    async t => {
      const testdir = t.testdir({
        'package.json': JSON.stringify({
          name: 'test-pkg',
          version: '1.0.0',
        }),
      })

      const config = createMockConfig(testdir, {
        'publish-directory': '/nonexistent/directory',
      })

      const manifest = {
        name: 'test-pkg',
        version: '1.0.0',
      }

      await t.rejects(packTarball(manifest, testdir, config), {
        message:
          'Publish directory does not exist: /nonexistent/directory',
        cause: {
          found: '/nonexistent/directory',
        },
      })
    },
  )

  await t.test(
    'throws error when publish directory is not a directory',
    async t => {
      const testdir = t.testdir({
        'package.json': JSON.stringify({
          name: 'test-pkg',
          version: '1.0.0',
        }),
        'not-a-dir': 'this is a file',
      })

      const notADir = resolve(testdir, 'not-a-dir')
      const config = createMockConfig(testdir, {
        'publish-directory': notADir,
      })

      const manifest = {
        name: 'test-pkg',
        version: '1.0.0',
      }

      await t.rejects(packTarball(manifest, testdir, config), {
        message: `Publish directory is not a directory: ${notADir}`,
        cause: {
          found: notADir,
          wanted: 'directory',
        },
      })
    },
  )

  await t.test(
    'uses package.json from publish directory when available',
    async t => {
      const testdir = t.testdir({
        'original-dir': {
          'package.json': JSON.stringify({
            name: 'original-pkg',
            version: '1.0.0',
            description: 'Original package',
          }),
          'index.js': 'module.exports = {}',
        },
        'publish-here': {
          'package.json': JSON.stringify({
            name: 'publish-pkg',
            version: '2.0.0',
            description: 'Publish package',
          }),
          'index.js': 'module.exports = {}',
        },
      })

      const publishDir = resolve(testdir, 'publish-here')
      const originalDir = resolve(testdir, 'original-dir')

      const config = createMockConfig(testdir, {
        'publish-directory': publishDir,
      })

      // Pass the original manifest, but expect the publish directory's manifest to be used
      const originalManifest = {
        name: 'original-pkg',
        version: '1.0.0',
        description: 'Original package',
      }

      const result = await packTarball(
        originalManifest,
        originalDir,
        config,
      )

      // The result should use the manifest from the publish directory
      t.equal(
        result.name,
        'publish-pkg',
        'Should use name from publish directory manifest',
      )
      t.equal(
        result.version,
        '2.0.0',
        'Should use version from publish directory manifest',
      )
      t.equal(
        result.filename,
        'publish-pkg-2.0.0.tgz',
        'Should use filename based on publish directory manifest',
      )
      t.ok(result.tarballData)
      t.equal(
        result.files.filter(f => f === 'package.json').length,
        1,
        'one package.json in the tarball',
      )
      t.equal(
        tarFile(result.tarballData, 'package/package.json'),
        fs.readFileSync(resolve(publishDir, 'package.json'), 'utf8'),
        'packs the publish directory package.json',
      )
      t.equal(result.resolvedManifest.description, 'Publish package')
      t.ok(result.files.includes('index.js'))
    },
  )
})

t.test('publishConfig.directory from package.json', async t => {
  await t.test(
    'uses publishConfig.directory when no CLI flag is set',
    async t => {
      const testdir = t.testdir({
        'original-dir': {
          'package.json': JSON.stringify({
            name: 'original-pkg',
            version: '1.0.0',
            publishConfig: {
              directory: './.build-publish',
            },
          }),
          '.build-publish': {
            'package.json': JSON.stringify({
              name: 'built-pkg',
              version: '1.0.0',
              bin: { vlt: './vlt.js' },
            }),
            'vlt.js': '#!/usr/bin/env node\nconsole.log("vlt")',
          },
        },
      })

      const originalDir = resolve(testdir, 'original-dir')

      // No publish-directory CLI flag
      const config = createMockConfig(testdir)

      const manifest = {
        name: 'original-pkg',
        version: '1.0.0',
        publishConfig: {
          directory: './.build-publish',
        },
      }

      const result = await packTarball(manifest, originalDir, config)

      // Should use the manifest from .build-publish/
      t.equal(
        result.name,
        'built-pkg',
        'Should use name from publishConfig.directory manifest',
      )
      t.equal(result.version, '1.0.0')
      t.ok(result.files.includes('vlt.js'))
    },
  )

  await t.test(
    'CLI flag overrides publishConfig.directory',
    async t => {
      const testdir = t.testdir({
        'original-dir': {
          'package.json': JSON.stringify({
            name: 'original-pkg',
            version: '1.0.0',
            publishConfig: {
              directory: './.build-publish',
            },
          }),
          '.build-publish': {
            'package.json': JSON.stringify({
              name: 'build-pkg',
              version: '1.0.0',
            }),
            'build.js': 'console.log("build")',
          },
        },
        'cli-dir': {
          'package.json': JSON.stringify({
            name: 'cli-pkg',
            version: '2.0.0',
          }),
          'cli.js': 'console.log("cli")',
        },
      })

      const originalDir = resolve(testdir, 'original-dir')
      const cliDir = resolve(testdir, 'cli-dir')

      const config = createMockConfig(testdir, {
        'publish-directory': cliDir,
      })

      const manifest = {
        name: 'original-pkg',
        version: '1.0.0',
        publishConfig: {
          directory: './.build-publish',
        },
      }

      const result = await packTarball(manifest, originalDir, config)

      // CLI flag should take precedence
      t.equal(result.name, 'cli-pkg')
      t.equal(result.version, '2.0.0')
      t.ok(result.files.includes('cli.js'))
    },
  )

  await t.test(
    'throws when publishConfig.directory does not exist',
    async t => {
      const testdir = t.testdir({
        'original-dir': {
          'package.json': JSON.stringify({
            name: 'test-pkg',
            version: '1.0.0',
            publishConfig: {
              directory: './nonexistent',
            },
          }),
        },
      })

      const originalDir = resolve(testdir, 'original-dir')
      const config = createMockConfig(testdir)

      const manifest = {
        name: 'test-pkg',
        version: '1.0.0',
        publishConfig: {
          directory: './nonexistent',
        },
      }

      await t.rejects(
        packTarball(manifest, originalDir, config),
        /Publish directory does not exist/,
      )
    },
  )
})

t.test('ignore file support', async t => {
  t.test('.npmignore is read and respected', async t => {
    const dir = t.testdir({
      pkg: {
        'package.json': JSON.stringify({
          name: 'npmignore-test',
          version: '1.0.0',
        }),
        '.npmignore': 'src\n*.log\n',
        'index.js': 'module.exports = {}',
        'debug.log': 'some log output',
        src: {
          'app.ts': 'export const x = 1',
        },
        lib: {
          'app.js': 'const x = 1',
        },
      },
    })

    const pkgPath = resolve(dir, 'pkg')
    const manifestContent = await readFile(
      resolve(pkgPath, 'package.json'),
      'utf8',
    )
    const manifest = JSON.parse(manifestContent)
    const config = createMockConfig(dir)

    const result = await packTarball(manifest, pkgPath, config)
    const filesInTarball = result.files

    t.ok(filesInTarball.includes('index.js'), 'index.js included')
    t.ok(filesInTarball.includes('lib/app.js'), 'lib/app.js included')
    t.notOk(
      filesInTarball.some(f => f.startsWith('src/')),
      'src/ excluded by .npmignore',
    )
    t.notOk(
      filesInTarball.includes('debug.log'),
      '*.log excluded by .npmignore',
    )
    t.notOk(
      filesInTarball.includes('.npmignore'),
      '.npmignore itself excluded',
    )
  })

  t.test(
    '.gitignore is used as fallback when no .npmignore',
    async t => {
      const dir = t.testdir({
        pkg: {
          'package.json': JSON.stringify({
            name: 'gitignore-test',
            version: '1.0.0',
          }),
          '.gitignore': 'dist\n*.tmp\n',
          'index.js': 'module.exports = {}',
          'scratch.tmp': 'temp data',
          dist: {
            'bundle.js': 'bundled code',
          },
          src: {
            'app.ts': 'export const x = 1',
          },
        },
      })

      const pkgPath = resolve(dir, 'pkg')
      const manifestContent = await readFile(
        resolve(pkgPath, 'package.json'),
        'utf8',
      )
      const manifest = JSON.parse(manifestContent)
      const config = createMockConfig(dir)

      const result = await packTarball(manifest, pkgPath, config)
      const filesInTarball = result.files

      t.ok(filesInTarball.includes('index.js'), 'index.js included')
      t.ok(
        filesInTarball.some(f => f.startsWith('src/')),
        'src/ included (not in .gitignore)',
      )
      t.notOk(
        filesInTarball.some(f => f.startsWith('dist/')),
        'dist/ excluded by .gitignore',
      )
      t.notOk(
        filesInTarball.includes('scratch.tmp'),
        '*.tmp excluded by .gitignore',
      )
    },
  )

  t.test('.npmignore takes precedence over .gitignore', async t => {
    const dir = t.testdir({
      pkg: {
        'package.json': JSON.stringify({
          name: 'precedence-test',
          version: '1.0.0',
        }),
        '.npmignore': 'test\n',
        '.gitignore': 'dist\ntest\n',
        'index.js': 'module.exports = {}',
        test: {
          'test.js': 'test code',
        },
        dist: {
          'bundle.js': 'bundled code',
        },
      },
    })

    const pkgPath = resolve(dir, 'pkg')
    const manifestContent = await readFile(
      resolve(pkgPath, 'package.json'),
      'utf8',
    )
    const manifest = JSON.parse(manifestContent)
    const config = createMockConfig(dir)

    const result = await packTarball(manifest, pkgPath, config)
    const filesInTarball = result.files

    t.notOk(
      filesInTarball.some(f => f.startsWith('test/')),
      'test/ excluded by .npmignore',
    )
    // dist/ is in .gitignore but NOT in .npmignore — .npmignore takes precedence
    t.ok(
      filesInTarball.some(f => f.startsWith('dist/')),
      'dist/ included (.gitignore ignored when .npmignore exists)',
    )
  })

  t.test(
    'files field takes precedence over ignore files',
    async t => {
      const dir = t.testdir({
        pkg: {
          'package.json': JSON.stringify({
            name: 'files-precedence-test',
            version: '1.0.0',
            files: ['lib/'],
          }),
          '.npmignore': 'lib\n',
          'index.js': 'module.exports = {}',
          lib: {
            'app.js': 'const x = 1',
          },
          src: {
            'app.ts': 'export const x = 1',
          },
        },
      })

      const pkgPath = resolve(dir, 'pkg')
      const manifestContent = await readFile(
        resolve(pkgPath, 'package.json'),
        'utf8',
      )
      const manifest = JSON.parse(manifestContent)
      const config = createMockConfig(dir)

      const result = await packTarball(manifest, pkgPath, config)
      const filesInTarball = result.files

      // files field wins: lib/ is included even though .npmignore says to exclude it
      t.ok(
        filesInTarball.some(f => f.startsWith('lib/')),
        'lib/ included (files field overrides .npmignore)',
      )
      t.notOk(
        filesInTarball.some(f => f.startsWith('src/')),
        'src/ excluded (not in files field)',
      )
      t.notOk(
        filesInTarball.includes('index.js'),
        'index.js excluded (not in files field)',
      )
    },
  )

  t.test(
    'no ignore files: all non-excluded files included',
    async t => {
      const dir = t.testdir({
        pkg: {
          'package.json': JSON.stringify({
            name: 'no-ignore-test',
            version: '1.0.0',
          }),
          'index.js': 'module.exports = {}',
          '.editorconfig': 'root = true',
          'config.yml': 'key: value',
          src: {
            'app.ts': 'export const x = 1',
          },
        },
      })

      const pkgPath = resolve(dir, 'pkg')
      const manifestContent = await readFile(
        resolve(pkgPath, 'package.json'),
        'utf8',
      )
      const manifest = JSON.parse(manifestContent)
      const config = createMockConfig(dir)

      const result = await packTarball(manifest, pkgPath, config)
      const filesInTarball = result.files

      t.ok(filesInTarball.includes('index.js'), 'index.js included')
      t.ok(
        filesInTarball.includes('config.yml'),
        'config.yml included (no ignore file to exclude it)',
      )
      t.notOk(
        filesInTarball.includes('.editorconfig'),
        '.editorconfig always excluded',
      )
      t.ok(
        filesInTarball.some(f => f.startsWith('src/')),
        'src/ included',
      )
    },
  )
})

const tarEntries = (data: Buffer): string[] => {
  const entries: string[] = []
  tarListSync({ input: data, onEntry: e => entries.push(e.path) })
  return entries
}

t.test('files globs include nested matches', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'glob-pkg',
      version: '1.0.0',
    }),
    'README.md': '# readme',
    dist: {
      'top.js': 'x',
      nested: { 'index.js': 'x', 'a.txt': 'x' },
      assets: { 'a.css': 'x' },
    },
    src: { 'index.js': 'x', deep: { 'x.ts': 'x' } },
    lib: {
      'top.js': 'x',
      a: { 'x.js': 'x' },
      b: { c: { 'x.js': 'x' } },
    },
    a: { 'one.txt': 'x' },
    b: { two: { 'z.txt': 'x' } },
    '.hidden': { 'h.js': 'x' },
    docs: { 'guide.md': 'x' },
    node_modules: { dep: { 'index.js': 'x' } },
    '.git': { 'hook.js': 'x' },
  })
  const distFiles = [
    'dist/assets/a.css',
    'dist/nested/a.txt',
    'dist/nested/index.js',
    'dist/top.js',
  ]
  // files entries, expected files, dir entries that must not be packed
  const cases: [string[], string[], string[]][] = [
    [
      ['dist/**/*.js'],
      ['dist/nested/index.js', 'dist/top.js'],
      ['package/src/', 'package/lib/', 'package/docs/'],
    ],
    [
      ['**/*.js'],
      [
        '.hidden/h.js',
        'dist/nested/index.js',
        'dist/top.js',
        'lib/a/x.js',
        'lib/b/c/x.js',
        'lib/top.js',
        'src/index.js',
      ],
      ['package/node_modules/', 'package/.git/'],
    ],
    [
      ['lib/*/x.js'],
      ['lib/a/x.js'],
      ['package/lib/b/c/', 'package/dist/'],
    ],
    [['src/deep/x.ts'], ['src/deep/x.ts'], ['package/lib/']],
    [
      ['lib/*/'],
      ['lib/a/x.js', 'lib/b/c/x.js', 'lib/top.js'],
      ['package/dist/'],
    ],
    [
      ['dist/nested/'],
      ['dist/nested/a.txt', 'dist/nested/index.js'],
      ['package/dist/assets/'],
    ],
    [['{a,b}/**'], ['a/one.txt', 'b/two/z.txt'], ['package/dist/']],
    // leading `./` or `/` and trailing slashes are dropped, like npm does
    [['./dist/**/*.js'], ['dist/nested/index.js', 'dist/top.js'], []],
    [['/dist'], distFiles, []],
    [['./dist/'], distFiles, []],
    [['./'], [], ['package/dist/']],
    [['//dist'], [], ['package/dist/']],
    // `!` entries exclude what earlier entries matched, the last match
    // wins, like npm does
    [
      ['dist', '!dist/nested'],
      ['dist/assets/a.css', 'dist/top.js'],
      ['package/dist/nested/'],
    ],
    [
      ['**/*.js', '!src'],
      [
        '.hidden/h.js',
        'dist/nested/index.js',
        'dist/top.js',
        'lib/a/x.js',
        'lib/b/c/x.js',
        'lib/top.js',
      ],
      ['package/src/'],
    ],
    [['!dist/nested', 'dist'], distFiles, []],
    [
      ['dist', '!dist/nested', 'dist/nested/index.js'],
      ['dist/assets/a.css', 'dist/nested/index.js', 'dist/top.js'],
      [],
    ],
    [
      ['dist', '!**/*.css'],
      ['dist/nested/a.txt', 'dist/nested/index.js', 'dist/top.js'],
      [],
    ],
    [
      ['./dist/', '!./dist/nested/'],
      ['dist/assets/a.css', 'dist/top.js'],
      [],
    ],
    [['!dist'], [], ['package/dist/']],
  ]
  for (const [files, expected, absentDirs] of cases) {
    const manifest = { name: 'glob-pkg', version: '1.0.0', files }
    const result = await packTarball(
      manifest,
      dir,
      createMockConfig(dir),
    )
    t.strictSame(
      result.files.sort(),
      ['README.md', 'package.json', ...expected].sort(),
      files.join(),
    )
    const entries = tarEntries(result.tarballData)
    for (const absent of absentDirs) {
      t.notOk(
        entries.includes(absent),
        `${files.join()}: no ${absent} entry`,
      )
    }
  }
})

t.test('unreadable dir partially matching a files glob', async t => {
  const { packTarball } = await t.mockImport<
    typeof import('../src/pack-tarball.ts')
  >('../src/pack-tarball.ts', {
    'node:fs': {
      ...fs,
      readdirSync: (path: string) => {
        if (path.endsWith('nested')) {
          throw Object.assign(new Error('nope'), { code: 'EACCES' })
        }
        return fs.readdirSync(path)
      },
    },
  })
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'glob-pkg',
      version: '1.0.0',
    }),
    dist: { 'top.js': 'x', nested: { 'index.js': 'x' } },
  })
  const manifest = {
    name: 'glob-pkg',
    version: '1.0.0',
    files: ['dist/**/*.js'],
  }
  const result = await packTarball(
    manifest,
    dir,
    createMockConfig(dir),
  )
  t.strictSame(
    result.files.sort(),
    ['dist/top.js', 'package.json'],
    'unreadable dir is skipped, like npm does',
  )
  t.notOk(
    tarEntries(result.tarballData).includes('package/dist/nested/'),
    'no entry for the unreadable dir',
  )
})

t.test('default excludes apply at any depth, like npm', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'defaults-pkg',
      version: '1.0.0',
    }),
    'npm-shrinkwrap.json': '{}',
    '.npm-extension.mjs': 'x',
    dist: {
      'index.js': 'x',
      '.npmrc': 'x',
      '.gitignore': 'x',
      '.npmignore': 'x',
      '.DS_Store': 'x',
      '.git': { config: 'x' },
      '.svn': { x: 'x' },
      '.hg': { x: 'x' },
      CVS: { x: 'x' },
      '._index.js': 'x',
      'npm-debug.log': 'x',
      'index.js.orig': 'x',
      '.lock-wscript': 'x',
      '.wafpickle-1': 'x',
      build: { 'config.gypi': 'x', 'other.gypi': 'x' },
      'archived-packages': { 'a.txt': 'x' },
      // own dir, so no name clash on file systems that ignore case
      upper: { '.NPMRC': 'x', 'NPM-DEBUG.LOG': 'x', '.X.SWP': 'x' },
      a: {
        b: { '.npmrc': 'x', '.DS_Store': { x: 'x' }, 'c.js': 'x' },
      },
      // root-only excludes are packed when nested
      node_modules: { dep: { 'index.js': 'x' } },
      'package-lock.json': '{}',
      coverage: { 'x.txt': 'x' },
    },
  })
  const manifest = {
    name: 'defaults-pkg',
    version: '1.0.0',
    files: ['dist', 'npm-shrinkwrap.json', '.npm-extension.mjs'],
  }
  const result = await packTarball(
    manifest,
    dir,
    createMockConfig(dir),
  )
  t.strictSame(result.files.sort(), [
    'dist/a/b/c.js',
    'dist/build/other.gypi',
    'dist/coverage/x.txt',
    'dist/index.js',
    'dist/node_modules/dep/index.js',
    'dist/package-lock.json',
    'package.json',
  ])
})

t.test('leaves package.json alone', async t => {
  const past = new Date('2020-01-01T00:00:00Z')
  /** Pack `dir` the way the commands do, from the manifest they read. */
  const pack = async (t: Test, dir: string, config: LoadedConfig) => {
    const file = resolve(dir, 'package.json')
    const text = fs.readFileSync(file, 'utf8')
    fs.utimesSync(file, past, past)
    const result = await packTarball(
      config.options.packageJson.read(dir),
      dir,
      config,
    )
    t.equal(fs.readFileSync(file, 'utf8'), text, 'file unchanged')
    t.equal(
      fs.statSync(file).mtimeMs,
      past.getTime(),
      'file not written',
    )
    return result
  }

  t.test('packs the file as written', async t => {
    const text = `{
  "name": "@acme/manifest-roundtrip",
  "version": "1.0.0",
  "keywords": "one, two",
  "bugs": {
    "url": "https://github.com/acme/manifest-roundtrip/issues",
    "email": "bugs@example.com"
  },
  "author": {
    "name": "Jane Doe",
    "email": "jane@example.com",
    "twitter": "janedoe"
  },
  "contributors": [
    "John Roe <john@example.com> (https://john.example.com)",
    { "name": "Ann Poe", "github": "annpoe" }
  ],
  "maintainers": [{ "name": "Max Moe", "email": "max@example.com" }],
  "funding": "https://github.com/sponsors/acme",
  "bin": "./cli.js",
  "os": "linux",
  "cpu": "x64",
  "files": ["cli.js"],
  "dependencies": { "zz": "^1.0.0", "abbrev": "^1.0.0" }
}
`
    const dir = t.testdir({
      'package.json': text,
      'cli.js': '#!/usr/bin/env node\n',
    })
    const result = await pack(t, dir, createMockConfig(dir))
    t.equal(tarFile(result.tarballData, 'package/package.json'), text)
    t.strictSame(
      JSON.parse(JSON.stringify(result.resolvedManifest)),
      JSON.parse(text),
    )
  })

  t.test('replaces workspace: specs in the tarball only', async t => {
    const manifest = {
      name: 'a',
      version: '1.0.0',
      bugs: { url: 'https://example.com/a/issues' },
      dependencies: { zz: '^1.0.0', b: 'workspace:*' },
    }
    const dir = t.testdir({
      'package.json': JSON.stringify(manifest, null, 2) + '\n',
    })
    const config = createMockConfig(dir, {
      monorepo: new Map([
        ['b', { manifest: { name: 'b', version: '2.3.4' } }],
      ]),
    })
    const result = await pack(t, dir, config)
    t.equal(
      tarFile(result.tarballData, 'package/package.json'),
      JSON.stringify(
        {
          ...manifest,
          dependencies: { zz: '^1.0.0', b: '2.3.4' },
        },
        null,
        2,
      ) + '\n',
    )
  })
})
