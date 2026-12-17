import t from 'tap'
import type { Test } from 'tap'
import assert from 'node:assert'
import { resolve } from 'node:path'
import {
  command,
  publish,
  views,
  usage,
} from '../../src/commands/publish.ts'
import type {
  CommandResultSingle,
  CommandResultSkipped,
} from '../../src/commands/publish.ts'
import { PackageJson } from '@vltpkg/package-json'
import { Monorepo } from '@vltpkg/workspaces'
import {
  RegistryClient,
  assertOk,
  getTokenByURL,
  registryBase,
  requestError,
} from '@vltpkg/registry-client'
import type { LoadedConfig } from '../../src/config/index.ts'

interface MockResponse {
  statusCode?: number
  text?: string
  json?: Record<string, unknown>
  headers?: Record<string, string>
}

interface MockCacheEntry {
  statusCode: number
  text: () => string
  json: () => Record<string, unknown>
  getHeader: (name: string) => Buffer | string | undefined
  getHeaderString: (name: string) => string | undefined
}

interface TestConfig {
  projectRoot?: string
  options: {
    packageJson: PackageJson
    monorepo?:
      | Monorepo
      | {
          name: string
          path?: string
          fullpath: string
        }[]
      | null
    registry?: string
    registries?: Record<string, string>
    tag?: string
    access?: string
  }
  positionals: string[]
  values?: Record<string, unknown>
  get?: (key: string) => unknown
}

const makeTestConfig = (config: TestConfig): LoadedConfig =>
  ({
    ...config,
    // options.registry stands for the user's own `registry`
    get: (key: string) =>
      key === 'registry' ?
        config.options.registry
      : config.values?.[key],
  }) as LoadedConfig

const mockResponses = new Map<string, MockResponse>()
const requests: { url: string; method?: string }[] = []
const originalRequest = RegistryClient.prototype.request

t.beforeEach(() => {
  mockResponses.clear()
  requests.length = 0
  RegistryClient.prototype.request = async function (
    url: URL | string,
    opts?: { method?: string },
  ) {
    const urlStr = url.toString()
    requests.push({ url: urlStr, method: opts?.method })
    const mockResponse = mockResponses.get(urlStr)

    if (mockResponse) {
      return {
        statusCode: mockResponse.statusCode ?? 201,
        text: () => mockResponse.text ?? '',
        json: () => mockResponse.json ?? {},
        getHeader: () => undefined,
        getHeaderString: (name: string) =>
          mockResponse.headers?.[name],
      } as MockCacheEntry
    }

    return {
      statusCode: 201,
      text: () => '{"ok":true}',
      json: () => ({ ok: true }),
      getHeader: () => undefined,
      getHeaderString: () => undefined,
    } as MockCacheEntry
  } as typeof originalRequest
})

t.afterEach(() => {
  RegistryClient.prototype.request = originalRequest
})

const calls = () => requests.map(r => `${r.method ?? 'GET'} ${r.url}`)

const makeMonorepo = (
  t: Test,
  pkgs: Record<string, object>,
  options: Omit<TestConfig['options'], 'packageJson'>,
  values: Record<string, unknown> = { recursive: true },
) => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
    }),
    'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
    packages: Object.fromEntries(
      Object.entries(pkgs).map(([name, manifest]) => [
        name,
        { 'package.json': JSON.stringify(manifest) },
      ]),
    ),
  })
  return makeTestConfig({
    projectRoot: dir,
    options: {
      packageJson: new PackageJson(),
      tag: 'latest',
      monorepo: Object.keys(pkgs).map(name => ({
        name,
        path: `packages/${name}`,
        fullpath: resolve(dir, 'packages', name),
      })),
      ...options,
    },
    positionals: ['publish'],
    values,
  })
}

t.test('usage', async t => {
  t.matchSnapshot(usage().usage())
})

t.test('command', async t => {
  t.test('publishes package successfully', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        tag: 'latest',
      },
      positionals: ['publish'],
    })

    const result = (await command(config)) as CommandResultSingle

    t.equal(result.name, '@test/package')
    t.equal(result.version, '1.2.3')
    t.equal(result.tag, 'latest')
    t.equal(result.registry, 'https://registry.npmjs.org')
    t.ok(result.size > 0, 'should have a size')
    t.ok(result.unpackedSize > 0, 'should have unpacked size')
    t.ok(Array.isArray(result.files), 'should have files array')
    t.ok(result.files.length > 0, 'should have some files')
    t.ok(result.shasum, 'should have computed shasum')
    t.ok(result.integrity, 'should have computed integrity')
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

  t.test(
    'treats 202 Accepted as success and surfaces npm-notice',
    async t => {
      const dir = t.testdir({
        'package.json': JSON.stringify({
          name: '@test/package',
          version: '1.2.3',
          main: 'index.js',
        }),
        'index.js': '// test file',
        'vlt.json': '{}',
      })

      t.chdir(dir)

      const notice =
        'Your package is being processed and may take a few minutes to become available.'
      mockResponses.set(
        'https://registry.npmjs.org/@test%2Fpackage',
        {
          statusCode: 202,
          text: JSON.stringify({ success: true }),
          headers: { 'npm-notice': notice },
        },
      )

      // when running in CI, oidc() logs its token-exchange attempt to
      // stderr, which would pollute the captured output asserted below
      const savedEnv = { ...process.env }
      delete process.env.GITHUB_ACTIONS
      delete process.env.GITLAB_CI
      delete process.env.CIRCLECI
      t.teardown(() => Object.assign(process.env, savedEnv))

      const errs = t.capture(console, 'error').args

      const config = makeTestConfig({
        projectRoot: dir,
        options: {
          packageJson: new PackageJson(),
          registry: 'https://registry.npmjs.org',
          tag: 'latest',
        },
        positionals: ['publish'],
      })

      const result = (await command(config)) as CommandResultSingle

      t.equal(result.name, '@test/package')
      t.equal(result.version, '1.2.3')
      t.strictSame(
        errs(),
        [[`⚠️ ${notice}`]],
        'should print the npm-notice header to stderr',
      )
    },
  )

  t.test('throws error if package has no name', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        version: '1.0.0',
      }),
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(
      command(config),
      /Package must have a name and version/,
    )
  })

  t.test('throws error if package has no version', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'bad-package',
      }),
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(
      command(config),
      /Package must have a name and version/,
    )
  })

  t.test('throws error if package is private', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'private-package',
        version: '1.0.0',
        private: true,
      }),
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(
      command(config),
      /Package has been marked as private/,
    )
  })

  t.test('handles registry errors', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    // Mock a failure response - need to URL encode the scoped package name
    mockResponses.set('https://registry.npmjs.org/@test%2Fpackage', {
      statusCode: 403,
      text: JSON.stringify({ error: 'Publishing is not allowed' }),
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(command(config), {
      message:
        /Failed to publish package: 403 Forbidden — Publishing is not allowed/,
      cause: {
        // an account problem, not a bug to report
        code: 'ENEEDAUTH',
        url: new URL('https://registry.npmjs.org/@test%2Fpackage'),
        method: 'PUT',
      },
    })
    await t.rejects(
      command(config),
      /Run `vlt whoami` to see who you are logged in as/,
      'should say how to check and change accounts',
    )
    await t.rejects(
      command(config),
      /If the account, token or trusted publisher only allows staged publishing, run `vlt stage publish` instead\./,
      'should point at staging',
    )
  })

  t.test('handles 401 unauthorized', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    mockResponses.set('https://registry.npmjs.org/@test%2Fpackage', {
      statusCode: 401,
      text: JSON.stringify({ error: 'unauthorized' }),
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(command(config), {
      message:
        /Not logged in to https:\/\/registry\.npmjs\.org\. Run `vlt login` and try again\./,
      cause: { code: 'ENEEDAUTH' },
    })
  })

  t.test('server errors stay reportable', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        main: 'index.js',
      }),
      'index.js': '// test file',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    mockResponses.set('https://registry.npmjs.org/@test%2Fpackage', {
      statusCode: 500,
      text: 'boom',
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(command(config), {
      message:
        /Failed to publish package: 500 Internal Server Error — boom/,
      cause: { code: 'EREQUEST', method: 'PUT' },
    })
  })

  t.test('handles 404 errors with special message', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    // Mock a 404 response - need to URL encode the scoped package name
    mockResponses.set('https://registry.npmjs.org/@test%2Fpackage', {
      statusCode: 404,
      text: 'Not Found',
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(
      command(config),
      /Make sure you're logged in and have access to publish the package/,
    )
  })

  t.test('handles 409 conflict for existing version', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    mockResponses.set('https://registry.npmjs.org/@test%2Fpackage', {
      statusCode: 409,
      text: 'Conflict',
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(
      command(config),
      /@test\/package@1\.2\.3 already exists in the registry\. Bump the version and try again/,
    )
  })

  t.test('uses custom tag when provided', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        tag: 'beta',
      },
      positionals: ['publish'],
      values: { tag: 'beta' },
    })

    const result = (await command(config)) as CommandResultSingle
    t.equal(result.tag, 'beta')
  })

  t.test('defaults to latest tag when tag is empty', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/empty-tag',
        version: '1.0.0',
      }),
      'index.js': 'console.log("hello");',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        tag: 'latest',
      },
      positionals: ['publish'],
    })

    const result = (await command(config)) as CommandResultSingle
    t.equal(
      result.tag,
      'latest',
      'should default to latest tag when tag is empty',
    )
  })

  t.test('computes shasum and integrity from tarball', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'dist-package',
        version: '1.0.0',
      }),
      'index.js': 'console.log("test");',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    const result = (await command(config)) as CommandResultSingle
    // The shasum and integrity should be computed from the actual tarball
    t.ok(result.shasum, 'should have computed shasum')
    t.ok(result.integrity, 'should have computed integrity')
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

  t.test('handles request errors', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const tempRequest = RegistryClient.prototype.request
    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })
    RegistryClient.prototype.request = async () => {
      throw new Error('Network error')
    }

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    await t.rejects(command(config), /Failed to publish package/)
  })

  t.test('dry-run mode', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'dry-run-package',
        version: '1.0.0',
      }),
      'index.js': 'console.log("dry run test");',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        tag: 'latest',
      },
      positionals: ['publish'],
      values: { 'dry-run': true },
    })

    const result = (await command(config)) as CommandResultSingle

    t.equal(result.name, 'dry-run-package')
    t.equal(result.version, '1.0.0')
    t.equal(result.tag, 'latest')
    t.equal(result.registry, 'https://registry.npmjs.org')
    t.ok(result.size > 0, 'should have computed size')
    t.ok(
      result.unpackedSize > 0,
      'should have computed unpacked size',
    )
    t.ok(result.shasum, 'should have computed shasum')
    t.ok(result.integrity, 'should have computed integrity')
    t.ok(Array.isArray(result.files), 'should have files array')
    t.ok(result.files.length > 0, 'should have some files')
  })

  t.test('uses custom access level', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        access: 'public',
      },
      positionals: ['publish'],
      values: { access: 'public' },
    })

    const result = (await command(config)) as CommandResultSingle
    t.equal(result.access, 'public')
  })

  t.test('uses publishConfig.tag from manifest', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        publishConfig: {
          tag: 'next',
        },
      }),
      'index.js': '// test file',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        tag: 'latest',
      },
      positionals: ['publish'],
    })

    const result = (await command(config)) as CommandResultSingle
    t.equal(result.tag, 'next', 'should use publishConfig.tag')
  })

  t.test('uses publishConfig.access from manifest', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        publishConfig: {
          access: 'public',
        },
      }),
      'index.js': '// test file',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    let publishBody: string | undefined
    const tempRequest = RegistryClient.prototype.request
    RegistryClient.prototype.request = (async (
      _url: URL | string,
      opts?: { body?: string },
    ) => {
      publishBody = opts?.body
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      }
    }) as unknown as typeof tempRequest
    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    const result = (await command(config)) as CommandResultSingle
    t.equal(
      result.access,
      'public',
      'should use publishConfig.access',
    )
    t.ok(publishBody, 'should have sent a request body')
    const metadata = JSON.parse(publishBody!)
    t.equal(
      metadata.access,
      'public',
      'publish metadata should include access from publishConfig',
    )
  })

  t.test('uses publishConfig.registry from manifest', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-package',
        version: '1.0.0',
        publishConfig: {
          registry: 'https://custom.registry.example.com/',
        },
      }),
      'index.js': '// test file',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    const result = (await command(config)) as CommandResultSingle
    t.equal(
      result.registry,
      'https://custom.registry.example.com',
      'should use publishConfig.registry',
    )
  })

  t.test(
    'publishConfig takes precedence over config defaults',
    async t => {
      const dir = t.testdir({
        'package.json': JSON.stringify({
          name: '@test/package',
          version: '1.2.3',
          publishConfig: {
            tag: 'next',
            access: 'restricted',
          },
        }),
        'index.js': '// test file',
        'vlt.json': '{}',
      })

      t.chdir(dir)

      const config = makeTestConfig({
        projectRoot: dir,
        options: {
          packageJson: new PackageJson(),
          registry: 'https://registry.npmjs.org',
          tag: 'latest',
          access: 'public',
        },
        positionals: ['publish'],
      })

      const result = (await command(config)) as CommandResultSingle
      t.equal(
        result.tag,
        'next',
        'publishConfig.tag takes precedence',
      )
      t.equal(
        result.access,
        'restricted',
        'publishConfig.access takes precedence',
      )
    },
  )

  t.test(
    'falls back to config when publishConfig is absent',
    async t => {
      const dir = t.testdir({
        'package.json': JSON.stringify({
          name: '@test/package',
          version: '1.2.3',
        }),
        'index.js': '// test file',
        'vlt.json': '{}',
      })

      t.chdir(dir)

      const config = makeTestConfig({
        projectRoot: dir,
        options: {
          packageJson: new PackageJson(),
          registry: 'https://registry.npmjs.org',
          tag: 'beta',
          access: 'public',
        },
        positionals: ['publish'],
      })

      const result = (await command(config)) as CommandResultSingle
      t.equal(result.tag, 'beta', 'should use config tag')
      t.equal(result.access, 'public', 'should use config access')
    },
  )

  t.test('does not send access when not explicitly set', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/package',
        version: '1.2.3',
        description: 'Test package for publish command',
        main: 'index.js',
      }),
      'index.js': '// test file\nconsole.log("hello");',
      'README.md': '# Test Package',
      'vlt.json': '{}',
    })

    t.chdir(dir)

    let publishBody: string | undefined
    const tempRequest = RegistryClient.prototype.request
    RegistryClient.prototype.request = (async (
      _url: URL | string,
      opts?: { body?: string },
    ) => {
      publishBody = opts?.body
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      }
    }) as unknown as typeof tempRequest
    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
      },
      positionals: ['publish'],
    })

    const result = (await command(config)) as CommandResultSingle
    t.equal(
      result.access,
      undefined,
      'access should not be set in result',
    )
    t.ok(publishBody, 'should have sent a request body')
    const metadata = JSON.parse(publishBody!)
    t.notOk(
      'access' in metadata,
      'publish metadata should not include access field',
    )
  })

  t.test('views format output correctly', async t => {
    const result = {
      id: 'test@1.0.0',
      name: 'test',
      version: '1.0.0',
      tag: 'latest',
      registry: 'https://registry.npmjs.org',
      shasum: 'abc123def456abc123def456abc123def456abc123',
      integrity: 'sha512-xyz789abcdef',
      size: 2048,
      access: 'public',
      unpackedSize: 4096,
      files: ['package.json', 'index.js', 'README.md'],
    } as CommandResultSingle

    t.test('human view', async t => {
      const output = views.human(result)
      t.match(output, /📦 Package: test@1\.0\.0/)
      t.match(output, /🏷️ Tag: latest/)
      t.match(output, /📡 Registry: https:\/\/registry\.npmjs\.org/)
      t.match(output, /📁 3 Files/)
      t.match(output, /package\.json/)
      t.match(output, /index\.js/)
      t.match(output, /README\.md/)
      t.match(output, /📊 Package Size: 2\.05 kB/)
      t.match(output, /📂 Unpacked Size: 4\.1?0? kB/)
      t.match(
        output,
        /🔒 Shasum: abc123def456abc123def456abc123def456abc123/,
      )
      t.match(output, /🔐 Integrity: sha512-xyz789abcdef/)
    })

    t.test('human view without optional fields', async t => {
      const minResult = {
        ...result,
        shasum: undefined,
        integrity: undefined,
      } as CommandResultSingle
      const output = views.human(minResult)
      t.notMatch(output, /🔒 Shasum/)
      t.notMatch(output, /🔐 Integrity/)
    })

    t.test('json view', async t => {
      const output = views.json(result)
      t.same(output, result)
    })
  })
})

t.test('publish command with scope', async t => {
  t.test('publishes packages matching scope query', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: '@test/a',
            version: '1.0.0',
            dependencies: { '@test/b': 'workspace:*' },
          }),
          'index.js': 'console.log("a")',
          'vlt.json': '{}',
        },
        b: {
          'package.json': JSON.stringify({
            name: '@test/b',
            version: '2.0.0',
          }),
          'index.js': 'console.log("b")',
          'vlt.json': '{}',
        },
      },
    })

    // Mock the graph search to return workspace nodes
    const mockNodes = [
      {
        id: 'file:packages/a',
        toJSON: () => ({ location: 'packages/a' }),
      },
      {
        id: 'file:packages/b',
        toJSON: () => ({ location: 'packages/b' }),
      },
    ]

    const mockQuery = {
      search: async () => ({ nodes: mockNodes }),
    }

    const cmd = await t.mockImport<
      typeof import('../../src/commands/publish.ts')
    >('../../src/commands/publish.ts', {
      '@vltpkg/graph': {
        actual: {
          load: () => ({
            nodes: new Map(),
          }),
        },
        install: () => {},
        uninstall: () => {},
        reify: {},
        ideal: {},
        asDependency: () => {},
        createVirtualRoot: () => {},
      },
      '@vltpkg/query': {
        Query: class {
          search = mockQuery.search
        },
      },
      '@vltpkg/registry-client': {
        assertOk,
        requestError,
        RegistryClient: class {
          async request() {
            return {
              statusCode: 201,
              text: () => '{"ok":true}',
              json: () => ({ ok: true }),
              getHeader: () => undefined,
              getHeaderString: () => undefined,
            } as MockCacheEntry
          }
        },
        oidc: async () => undefined,
        registryBase,
      },
      '../../src/query-host-contexts.ts': {
        createHostContextsMap: async () => new Map(),
      },
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: new Monorepo(dir, {
          config: { packages: ['packages/*'] },
          load: {},
        }),
      },
      positionals: ['publish'],
      values: { scope: ':workspace' },
    })
    config.get = ((key: unknown) => {
      if (key === 'scope') return ':workspace'
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    const result = await cmd.command(config)

    t.ok(Array.isArray(result), 'should return array of results')
    const results = result as CommandResultSingle[]
    t.equal(results.length, 2, 'should publish both workspaces')

    // a depends on b, so b goes first
    t.equal(results[0]!.name, '@test/b')
    t.equal(results[0]!.version, '2.0.0')
    t.equal(results[1]!.name, '@test/a')
    t.equal(results[1]!.version, '1.0.0')
  })

  t.test('handles empty scope query results', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      'vlt.json': JSON.stringify({ workspaces: [] }),
    })

    const cmd = await t.mockImport<
      typeof import('../../src/commands/publish.ts')
    >('../../src/commands/publish.ts', {
      '@vltpkg/graph': {
        actual: {
          load: () => ({
            nodes: new Map(),
          }),
        },
        install: () => {},
        uninstall: () => {},
        reify: {},
        ideal: {},
        asDependency: () => {},
        createVirtualRoot: () => {},
      },
      '@vltpkg/query': {
        Query: class {
          search = async () => ({ nodes: [] })
        },
      },
      '@vltpkg/registry-client': {
        assertOk,
        requestError,
        RegistryClient: class {
          async request() {
            return {
              statusCode: 201,
              text: () => '{"ok":true}',
              json: () => ({ ok: true }),
              getHeader: () => undefined,
              getHeaderString: () => undefined,
            } as MockCacheEntry
          }
        },
        oidc: async () => undefined,
        registryBase,
      },
      '../../src/query-host-contexts.ts': {
        createHostContextsMap: async () => new Map(),
      },
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [],
      },
      positionals: ['publish'],
      values: { scope: ':workspace#nonexistent' },
    })
    config.get = ((key: unknown) => {
      if (key === 'scope') return ':workspace#nonexistent'
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    await t.rejects(cmd.command(config), {
      message: 'No workspaces or query results found',
    })
  })
})

t.test('publish command with workspace paths', async t => {
  t.test('publishes specific workspace paths', async t => {
    // Store original request
    const tempRequest = RegistryClient.prototype.request

    // Override registry client request to mock success
    RegistryClient.prototype.request = (async () => {
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      } as MockCacheEntry
    }) as unknown as typeof tempRequest

    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })

    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: '@test/a',
            version: '1.0.0',
          }),
          'index.js': 'console.log("a")',
          'vlt.json': '{}',
        },
        b: {
          'package.json': JSON.stringify({
            name: '@test/b',
            version: '2.0.0',
          }),
          'index.js': 'console.log("b")',
          'vlt.json': '{}',
        },
      },
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [
          {
            name: '@test/a',
            path: 'packages/a',
            fullpath: resolve(dir, 'packages/a'),
          },
        ],
      },
      positionals: ['publish'],
      values: { workspace: ['packages/a'] },
    })
    config.get = ((key: unknown) => {
      if (key === 'workspace') return ['packages/a']
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    const result = await command(config)

    t.ok(Array.isArray(result), 'should return array of results')
    const results = result as CommandResultSingle[]
    t.equal(
      results.length,
      1,
      'should publish only specified workspace',
    )

    t.equal(results[0]!.name, '@test/a')
    t.equal(results[0]!.version, '1.0.0')
  })
})

t.test('publish command workspace filtering modes', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
    }),
    'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: '@test/a',
          version: '1.0.0',
        }),
        'index.js': 'console.log("a")',
        'vlt.json': '{}',
      },
      b: {
        'package.json': JSON.stringify({
          name: '@test/b',
          version: '2.0.0',
        }),
        'index.js': 'console.log("b")',
        'vlt.json': '{}',
      },
    },
  })

  const tempRequest = RegistryClient.prototype.request
  t.beforeEach(() => {
    RegistryClient.prototype.request = (async () => {
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      } as MockCacheEntry
    }) as unknown as typeof tempRequest
  })
  t.teardown(() => {
    RegistryClient.prototype.request = tempRequest
  })

  t.test('filters by workspace name', async t => {
    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [
          {
            name: '@test/a',
            path: 'packages/a',
            fullpath: resolve(dir, 'packages/a'),
          },
          {
            name: '@test/b',
            path: 'packages/b',
            fullpath: resolve(dir, 'packages/b'),
          },
        ],
      },
      positionals: ['publish'],
      values: { workspace: ['@test/a'] },
    })
    config.get = ((key: unknown) => {
      if (key === 'workspace') return ['@test/a']
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    const result = await command(config)
    const results = result as CommandResultSingle[]
    t.equal(results.length, 1)
    t.equal(results[0]!.name, '@test/a')
  })

  t.test('filters by workspace fullpath', async t => {
    const fullpath = resolve(dir, 'packages/a')
    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [
          {
            name: '@test/a',
            path: 'packages/a',
            fullpath,
          },
          {
            name: '@test/b',
            path: 'packages/b',
            fullpath: resolve(dir, 'packages/b'),
          },
        ],
      },
      positionals: ['publish'],
      values: { workspace: [fullpath] },
    })
    config.get = ((key: unknown) => {
      if (key === 'workspace') return [fullpath]
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    const result = await command(config)
    const results = result as CommandResultSingle[]
    t.equal(results.length, 1)
    t.equal(results[0]!.name, '@test/a')
  })

  t.test('filters by resolved relative path', async t => {
    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [
          {
            name: '@test/a',
            path: 'packages/a',
            fullpath: resolve(dir, 'packages/a'),
          },
          {
            name: '@test/b',
            path: 'packages/b',
            fullpath: resolve(dir, 'packages/b'),
          },
        ],
      },
      positionals: ['publish'],
      values: { workspace: ['./packages/a'] },
    })
    config.get = ((key: unknown) => {
      if (key === 'workspace') return ['./packages/a']
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    const result = await command(config)
    const results = result as CommandResultSingle[]
    t.equal(results.length, 1)
    t.equal(results[0]!.name, '@test/a')
  })

  t.test('filters by minimatch glob', async t => {
    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [
          {
            name: '@test/a',
            path: 'packages/a',
            fullpath: resolve(dir, 'packages/a'),
          },
          {
            name: '@test/b',
            path: 'packages/b',
            fullpath: resolve(dir, 'packages/b'),
          },
        ],
      },
      positionals: ['publish'],
      values: { workspace: ['packages/*'] },
    })
    config.get = ((key: unknown) => {
      if (key === 'workspace') return ['packages/*']
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    const result = await command(config)
    const results = result as CommandResultSingle[]
    t.equal(results.length, 2)
  })
})

t.test('publish command with workspace-group', async t => {
  t.test('publishes all workspaces in group', async t => {
    // Store original request
    const tempRequest = RegistryClient.prototype.request

    // Override registry client request to mock success
    RegistryClient.prototype.request = (async () => {
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      } as MockCacheEntry
    }) as unknown as typeof tempRequest

    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })

    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: '@test/a',
            version: '1.0.0',
          }),
          'index.js': 'console.log("a")',
          'vlt.json': '{}',
        },
        b: {
          'package.json': JSON.stringify({
            name: '@test/b',
            version: '2.0.0',
          }),
          'index.js': 'console.log("b")',
          'vlt.json': '{}',
        },
      },
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [
          {
            name: '@test/a',
            path: 'packages/a',
            fullpath: resolve(dir, 'packages/a'),
          },
          {
            name: '@test/b',
            path: 'packages/b',
            fullpath: resolve(dir, 'packages/b'),
          },
        ],
      },
      positionals: ['publish'],
      values: { 'workspace-group': ['packages'] },
    })
    config.get = ((key: unknown) => {
      if (key === 'workspace-group') return ['packages']
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    const result = await command(config)

    t.ok(Array.isArray(result), 'should return array of results')
    const results = result as CommandResultSingle[]
    t.equal(
      results.length,
      2,
      'should publish all workspaces in group',
    )

    t.equal(results[0]!.name, '@test/a')
    t.equal(results[0]!.version, '1.0.0')
    t.equal(results[1]!.name, '@test/b')
    t.equal(results[1]!.version, '2.0.0')
  })
})

t.test('publish command with recursive', async t => {
  t.test('publishes all workspaces recursively', async t => {
    // Store original request
    const tempRequest = RegistryClient.prototype.request

    // Override registry client request to mock success
    RegistryClient.prototype.request = (async () => {
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      } as MockCacheEntry
    }) as unknown as typeof tempRequest

    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })

    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: '@test/a',
            version: '1.0.0',
          }),
          'index.js': 'console.log("a")',
          'vlt.json': '{}',
        },
        b: {
          'package.json': JSON.stringify({
            name: '@test/b',
            version: '2.0.0',
          }),
          'index.js': 'console.log("b")',
          'vlt.json': '{}',
        },
      },
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [
          {
            name: '@test/a',
            path: 'packages/a',
            fullpath: resolve(dir, 'packages/a'),
          },
          {
            name: '@test/b',
            path: 'packages/b',
            fullpath: resolve(dir, 'packages/b'),
          },
        ],
      },
      positionals: ['publish'],
      values: { recursive: true },
    })
    config.get = ((key: unknown) => {
      if (key === 'recursive') return true
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    const result = await command(config)

    t.ok(Array.isArray(result), 'should return array of results')
    const results = result as CommandResultSingle[]
    t.equal(results.length, 2, 'should publish all workspaces')

    t.equal(results[0]!.name, '@test/a')
    t.equal(results[0]!.version, '1.0.0')
    t.equal(results[1]!.name, '@test/b')
    t.equal(results[1]!.version, '2.0.0')
  })

  t.test('handles empty monorepo array', async t => {
    // Store original request
    const tempRequest = RegistryClient.prototype.request

    // Override registry client request to mock success
    RegistryClient.prototype.request = (async () => {
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      } as MockCacheEntry
    }) as unknown as typeof tempRequest

    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })

    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      'vlt.json': JSON.stringify({ workspaces: [] }),
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: [],
      },
      positionals: ['publish'],
      values: { recursive: true },
    })
    config.get = ((key: unknown) => {
      if (key === 'recursive') return true
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    await t.rejects(command(config), {
      message: 'No workspaces or query results found',
    })
  })

  t.test('handles null monorepo', async t => {
    // Store original request
    const tempRequest = RegistryClient.prototype.request

    // Override registry client request to mock success
    RegistryClient.prototype.request = (async () => {
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      } as MockCacheEntry
    }) as unknown as typeof tempRequest

    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })

    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      'vlt.json': JSON.stringify({ workspaces: [] }),
    })

    const config = makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: 'https://registry.npmjs.org',
        monorepo: null,
      },
      positionals: ['publish'],
      values: { recursive: true },
    })
    config.get = ((key: unknown) => {
      if (key === 'recursive') return true
      if (key === 'registry') return config.options.registry
      return undefined
    }) as LoadedConfig['get']

    await t.rejects(command(config), {
      message: 'No workspaces or query results found',
    })
  })
})

t.test('publish command fallback to projectRoot', async t => {
  t.test(
    'uses projectRoot when package.json.find returns null',
    async t => {
      // Store original request
      const tempRequest = RegistryClient.prototype.request

      // Override registry client request to mock success
      RegistryClient.prototype.request = (async () => {
        return {
          statusCode: 201,
          text: () => '{"ok":true}',
          json: () => ({ ok: true }),
          getHeader: () => undefined,
          getHeaderString: () => undefined,
        } as MockCacheEntry
      }) as unknown as typeof tempRequest

      t.teardown(() => {
        RegistryClient.prototype.request = tempRequest
      })

      const dir = t.testdir({
        'package.json': JSON.stringify({
          name: 'root',
          version: '1.0.0',
        }),
        'index.js': 'console.log("root")',
        'vlt.json': '{}',
      })

      // Override process.cwd to return a different path
      const originalCwd = process.cwd
      process.cwd = () => '/fake/path'
      t.teardown(() => {
        process.cwd = originalCwd
      })

      const packageJson = new PackageJson()
      // Override find to return null for process.cwd(), projectRoot for dir
      const originalFind = packageJson.find.bind(packageJson)
      packageJson.find = (cwd?: string) => {
        if (cwd === '/fake/path') return undefined
        if (cwd === dir) return resolve(dir, 'package.json')
        return originalFind(cwd)
      }

      const config = makeTestConfig({
        projectRoot: dir,
        options: {
          packageJson,
          registry: 'https://registry.npmjs.org',
        },
        positionals: ['publish'],
      })

      const result = await command(config)

      t.notOk(Array.isArray(result), 'should return single result')
      const singleResult = result as CommandResultSingle
      t.equal(singleResult.name, 'root')
      t.equal(singleResult.version, '1.0.0')
    },
  )
})

t.test('human view with arrays', async t => {
  t.test('formats multiple results', async t => {
    const results = [
      {
        id: 'test-a@1.0.0',
        name: 'test-a',
        version: '1.0.0',
        tag: 'latest',
        registry: 'https://registry.npmjs.org',
        shasum: 'abc123',
        integrity: 'sha512-xyz',
        size: 1024,
        access: 'public',
        unpackedSize: 2048,
        files: ['package.json', 'index.js'],
      },
      {
        id: 'test-b@2.0.0',
        name: 'test-b',
        version: '2.0.0',
        tag: 'latest',
        registry: 'https://registry.npmjs.org',
        shasum: 'def456',
        integrity: 'sha512-abc',
        size: 2048,
        access: 'public',
        unpackedSize: 4096,
        files: ['package.json', 'index.js'],
      },
    ] as CommandResultSingle[]

    const output = views.human(results)
    t.match(output, /test-a@1\.0\.0/)
    t.match(output, /test-b@2\.0\.0/)
    t.match(output, /🏷️ Tag: latest/)
    t.match(output, /📡 Registry: https:\/\/registry\.npmjs\.org/)
  })
})

t.test('publish metadata', async t => {
  /** Publish `files` from a testdir and hand back the version manifest sent. */
  const publishedManifest = async (
    t: Test,
    files: Record<string, string | Record<string, string>>,
    values?: Record<string, unknown>,
  ) => {
    const dir = t.testdir({ 'vlt.json': '{}', ...files })
    t.chdir(dir)

    let publishBody: string | undefined
    const tempRequest = RegistryClient.prototype.request
    RegistryClient.prototype.request = (async (
      _url: URL | string,
      opts?: { body?: string },
    ) => {
      publishBody = opts?.body
      return {
        statusCode: 201,
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        getHeader: () => undefined,
        getHeaderString: () => undefined,
      }
    }) as unknown as typeof tempRequest
    t.teardown(() => {
      RegistryClient.prototype.request = tempRequest
    })

    await command(
      makeTestConfig({
        projectRoot: dir,
        options: {
          packageJson: new PackageJson(),
          registry: 'https://registry.npmjs.org',
        },
        positionals: ['publish'],
        values,
      }),
    )

    t.ok(publishBody, 'should have sent a request body')
    return JSON.parse(publishBody!).versions['1.0.0']
  }

  t.test('sends the readme alongside the manifest', async t => {
    const manifest = await publishedManifest(t, {
      'package.json': JSON.stringify({
        name: 'my-package',
        version: '1.0.0',
      }),
      'README.md': '# my-package',
    })
    t.equal(manifest.readme, '# my-package')
    t.equal(manifest.readmeFilename, 'README.md')
  })

  t.test('prefers the markdown readme', async t => {
    const manifest = await publishedManifest(t, {
      'package.json': JSON.stringify({
        name: 'my-package',
        version: '1.0.0',
      }),
      README: 'plain',
      'README.markdown': '# markdown',
    })
    t.equal(manifest.readme, '# markdown')
    t.equal(manifest.readmeFilename, 'README.markdown')
  })

  t.test('falls back to a non-markdown readme', async t => {
    const manifest = await publishedManifest(t, {
      'package.json': JSON.stringify({
        name: 'my-package',
        version: '1.0.0',
      }),
      'README.txt': 'plain text',
    })
    t.equal(manifest.readme, 'plain text')
    t.equal(manifest.readmeFilename, 'README.txt')
  })

  t.test('sends no readme fields when there is none', async t => {
    const manifest = await publishedManifest(t, {
      'package.json': JSON.stringify({
        name: 'my-package',
        version: '1.0.0',
      }),
      'index.js': '// test file',
    })
    t.equal(manifest.readme, undefined)
    t.equal(manifest.readmeFilename, undefined)
  })

  t.test('ignores a readme below the package root', async t => {
    const manifest = await publishedManifest(t, {
      'package.json': JSON.stringify({
        name: 'my-package',
        version: '1.0.0',
      }),
      docs: { 'README.md': '# nested' },
    })
    t.equal(manifest.readme, undefined)
    t.equal(manifest.readmeFilename, undefined)
  })

  t.test('reads the readme from the publish directory', async t => {
    const manifest = await publishedManifest(
      t,
      {
        'package.json': JSON.stringify({
          name: 'my-package',
          version: '1.0.0',
        }),
        'README.md': '# source',
        dist: {
          'package.json': JSON.stringify({
            name: 'my-package',
            version: '1.0.0',
          }),
          'README.md': '# published',
        },
      },
      { 'publish-directory': 'dist' },
    )
    t.equal(manifest.readme, '# published')
  })

  t.test('sends the manifest fields as written', async t => {
    const written = {
      name: 'my-package',
      version: '1.0.0',
      keywords: 'one, two',
      bugs: {
        url: 'https://github.com/acme/my-package/issues',
        email: 'bugs@example.com',
      },
      author: { name: 'Jane Doe', twitter: 'janedoe' },
      contributors: [
        'John Roe <john@example.com> (https://john.example.com)',
        { name: 'Ann Poe', github: 'annpoe' },
      ],
      maintainers: [{ name: 'Max Moe', email: 'max@example.com' }],
      funding: 'https://github.com/sponsors/acme',
      bin: './cli.js',
      os: 'linux',
      cpu: 'x64',
    }
    const manifest = await publishedManifest(t, {
      'package.json': JSON.stringify(written),
      'cli.js': '#!/usr/bin/env node\n',
    })
    for (const key of [
      'keywords',
      'bugs',
      'author',
      'contributors',
      'funding',
      'bin',
      'os',
      'cpu',
    ] as const) {
      t.strictSame(manifest[key], written[key], key)
    }
    t.equal(manifest.maintainers, undefined, 'maintainers left out')
  })

  t.test('sends the cleaned version', async t => {
    const manifest = await publishedManifest(t, {
      'package.json': JSON.stringify({
        name: 'my-package',
        version: 'v1.0.0',
      }),
    })
    t.equal(manifest.version, '1.0.0')
  })
})

t.test('publishConfig.registry alone is enough', async t => {
  const monorepoDir = (t: Test, aConfig: object, bConfig: object) =>
    makeMonorepo(
      t,
      {
        a: { name: 'a', version: '1.0.0', ...aConfig },
        b: { name: 'b', version: '1.0.0', ...bConfig },
      },
      { registries: {} },
    )
  const custom = (path: string) => ({
    publishConfig: { registry: `https://custom.example.com/${path}` },
  })

  t.test('no pre-command registry gate', async t => {
    const mod =
      (await import('../../src/commands/publish.ts')) as Record<
        string,
        unknown
      >
    t.notOk(mod.needsRegistry)
  })

  t.test('publishes w/o any configured registry', async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@test/pc',
        version: '1.0.0',
        ...custom('reg'),
      }),
      'vlt.json': '{}',
    })
    t.chdir(dir)
    const result = (await command(
      makeTestConfig({
        projectRoot: dir,
        options: {
          packageJson: new PackageJson(),
          registries: {},
          tag: 'latest',
        },
        positionals: ['publish'],
      }),
    )) as CommandResultSingle
    t.equal(result.registry, 'https://custom.example.com')
    t.strictSame(requests, [
      {
        url: 'https://custom.example.com/reg/@test%2Fpc',
        method: 'PUT',
      },
    ])
  })

  t.test('each workspace uses its own publishConfig', async t => {
    const config = monorepoDir(t, custom('a'), custom('b'))
    await command(config)
    t.strictSame(calls(), [
      'GET https://custom.example.com/a/a',
      'GET https://custom.example.com/b/b',
      'PUT https://custom.example.com/a/a',
      'PUT https://custom.example.com/b/b',
    ])
  })

  t.test('missing registry fails before publishing any', async t => {
    const config = monorepoDir(t, custom('a'), {})
    await t.rejects(command(config), {
      message:
        /Missing registry configuration[\s\S]*publishConfig\.registry/,
      cause: { code: 'ECONFIG' },
    })
    t.strictSame(requests, [])
  })

  t.test('configured registry resolved at most once', async t => {
    let calls = 0
    const cmd = await t.mockImport<
      typeof import('../../src/commands/publish.ts')
    >('../../src/commands/publish.ts', {
      '../../src/require-registry.ts': {
        ...(await import('../../src/require-registry.ts')),
        resolveRegistry: async () => {
          calls++
          return 'https://registry.example.com/'
        },
      },
    })
    for (const [aConfig, bConfig, want] of [
      [{}, {}, 1],
      [custom('a'), custom('b'), 0],
      [{ private: true }, custom('b'), 0],
    ] as const) {
      calls = 0
      const config = monorepoDir(t, aConfig, bConfig)
      config.options['dry-run'] = true
      await cmd.command(config)
      t.equal(calls, want)
    }
  })
})

t.test('VLT_TOKEN_<key> for the publish registry', async t => {
  const reg = 'https://registry.example.com/acme/'
  const env = {
    VLT_TOKEN_https_registry_example_com_acme_main: 'tok',
    VLT_TOKEN_https_registry_example_com_acme_other: 'other',
  }
  Object.assign(process.env, env)
  t.teardown(() => {
    for (const k of Object.keys(env)) delete process.env[k]
  })
  // what request() would send as the authorization header
  const sent: [string, string, string | undefined][] = []
  let client: RegistryClient | undefined
  t.beforeEach(() => {
    sent.length = 0
    const mock = RegistryClient.prototype.request
    RegistryClient.prototype.request = async function (
      this: RegistryClient,
      url,
      opts,
    ) {
      client = this
      sent.push([
        opts?.method ?? 'GET',
        String(url),
        await getTokenByURL(
          String(url),
          this.identity,
          this.registryKeys,
          this.defaultRegistryKey,
        ),
      ])
      return mock.call(this, url, opts)
    }
  })
  const publish = async (
    t: Test,
    options: Omit<TestConfig['options'], 'packageJson'>,
    publishConfig?: object,
  ) => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: '@acme/a',
        version: '1.0.0',
        publishConfig,
      }),
    })
    t.chdir(dir)
    await command(
      makeTestConfig({
        projectRoot: dir,
        options: { packageJson: new PackageJson(), ...options },
        positionals: ['publish'],
      }),
    )
  }
  const put = [['PUT', `${reg}main/@acme%2Fa`, 'Bearer tok']]

  t.test('publishConfig.registry alone', async t => {
    await publish(t, { registries: {} }, { registry: `${reg}main/` })
    t.strictSame(sent, put)
    assert(client)
    t.equal(
      await getTokenByURL(
        'https://registry-example.com/acme/main/@acme%2Fa',
        client.identity,
        client.registryKeys,
        client.defaultRegistryKey,
      ),
      undefined,
      'not sent to a lookalike host',
    )
  })

  t.test('--registry', async t => {
    await publish(t, { registry: `${reg}main/`, registries: {} })
    t.strictSame(sent, put)
  })

  t.test('configured registries', async t => {
    await publish(
      t,
      { registries: { main: `${reg}main/` } },
      { registry: `${reg}main/` },
    )
    t.strictSame(sent, put)
  })

  t.test('workspace pre-flight check', async t => {
    await command(
      makeMonorepo(
        t,
        {
          a: {
            name: 'a',
            version: '1.0.0',
            publishConfig: { registry: `${reg}main/` },
          },
          b: {
            name: 'b',
            version: '1.0.0',
            publishConfig: { registry: `${reg}other/` },
          },
        },
        { registries: {} },
      ),
    )
    t.strictSame(sent, [
      ['GET', `${reg}main/a`, 'Bearer tok'],
      ['GET', `${reg}other/b`, 'Bearer other'],
      ['PUT', `${reg}main/a`, 'Bearer tok'],
      ['PUT', `${reg}other/b`, 'Bearer other'],
    ])
  })
})

t.test('multi-package publish skips', async t => {
  const reg = 'https://registry.npmjs.org'
  const monorepo = (
    t: Test,
    pkgs: Record<string, object>,
    values?: Record<string, unknown>,
  ) => makeMonorepo(t, pkgs, { registry: reg }, values)
  const published = (name: string, version: string) =>
    mockResponses.set(`${reg}/${name}`, {
      statusCode: 200,
      json: { versions: { [version]: {} } },
    })
  t.test('skips private and already-published packages', async t => {
    published('b', '1.0.0')
    published('c', '0.9.0')
    const config = monorepo(t, {
      a: { name: 'a', version: '1.0.0', private: true },
      b: { name: 'b', version: '1.0.0' },
      c: { name: 'c', version: '1.0.0' },
    })
    const [a, b, c] = (await command(config)) as [
      CommandResultSkipped,
      CommandResultSkipped,
      CommandResultSingle,
    ]
    t.strictSame(a, {
      id: 'a@1.0.0',
      name: 'a',
      version: '1.0.0',
      registry: undefined,
      skipped: 'private',
    })
    t.equal(b.skipped, 'already published')
    t.equal(b.registry, reg)
    t.equal(c.id, 'c@1.0.0')
    t.strictSame(calls(), [
      `GET ${reg}/b`,
      `GET ${reg}/c`,
      `PUT ${reg}/c`,
    ])
  })

  t.test('applies to --workspace selections too', async t => {
    published('a', '1.0.0')
    const config = monorepo(
      t,
      { a: { name: 'a', version: '1.0.0' } },
      { workspace: ['a'] },
    )
    const [a] = (await command(config)) as [CommandResultSkipped]
    t.equal(a.skipped, 'already published')
  })

  t.test('other errors still fail the run', async t => {
    mockResponses.set(`${reg}/a`, {
      statusCode: 403,
      text: '{"error":"forbidden"}',
    })
    const config = monorepo(t, {
      a: { name: 'a', version: '1.0.0' },
      b: { name: 'b', version: '1.0.0' },
    })
    await t.rejects(command(config), {
      message: 'Failed to publish package',
    })
    t.strictSame(calls(), [
      `GET ${reg}/a`,
      `GET ${reg}/b`,
      `PUT ${reg}/a`,
    ])
  })

  t.test('a PUT refused as existing is a skip too', async t => {
    for (const [statusCode, error] of [
      [
        403,
        'You cannot publish over the previously published versions: 1.0.0.',
      ],
      [409, 'Conflict'],
    ] as const) {
      mockResponses.set(`${reg}/a`, {
        statusCode,
        text: JSON.stringify({ error }),
      })
      const config = monorepo(t, {
        a: { name: 'a', version: '1.0.0' },
        b: { name: 'b', version: '1.0.0' },
      })
      const [a, b] = (await command(config)) as [
        CommandResultSkipped,
        CommandResultSingle,
      ]
      t.equal(a.skipped, 'already published', String(statusCode))
      t.equal(a.registry, reg)
      t.equal(b.id, 'b@1.0.0')
    }
  })

  t.test('a failed check leaves it to the publish', async t => {
    const mocked = RegistryClient.prototype.request
    RegistryClient.prototype.request = async function (
      this: RegistryClient,
      url: URL | string,
      opts?: { method?: string },
    ) {
      if (!opts?.method) throw new Error('network down')
      return mocked.call(this, url, opts)
    }
    const config = monorepo(t, { a: { name: 'a', version: '1.0.0' } })
    const [a] = (await command(config)) as [CommandResultSingle]
    t.equal(a.id, 'a@1.0.0')
    t.strictSame(calls(), [`PUT ${reg}/a`])
  })

  t.test('dry-run reports what would be skipped', async t => {
    published('b', '1.0.0')
    const config = monorepo(t, {
      a: { name: 'a', version: '1.0.0', private: true },
      b: { name: 'b', version: '1.0.0' },
      c: { name: 'c', version: '1.0.0' },
    })
    config.options['dry-run'] = true
    const results = (await command(config)) as (
      CommandResultSingle | CommandResultSkipped
    )[]
    t.strictSame(
      results.map(r => ('skipped' in r ? r.skipped : 'publish')),
      ['private', 'already published', 'publish'],
    )
    t.strictSame(calls(), [`GET ${reg}/b`, `GET ${reg}/c`])
    const human = views.human(results)
    t.match(human, '⏭️ a@1.0.0 skipped (private)')
    t.match(human, '⏭️ b@1.0.0 skipped (already published)')
    t.match(human, '📦 Package: c@1.0.0')
  })

  t.test('names a skipped package however it can', async t => {
    const config = monorepo(t, {
      a: { name: 'a', private: true },
      b: { private: true },
    })
    const [a, b] = (await command(config)) as CommandResultSkipped[]
    t.strictSame(a, {
      id: 'a',
      name: 'a',
      version: undefined,
      registry: undefined,
      skipped: 'private',
    })
    t.equal(b!.id, resolve(config.projectRoot, 'packages/b'))
  })

  t.test('a publish directory leaves it to the PUT', async t => {
    t.test('publishConfig.directory', async t => {
      published('a', '1.0.0')
      const config = monorepo(t, {
        a: {
          name: 'a',
          version: '1.0.0',
          publishConfig: { directory: '.' },
        },
      })
      await command(config)
      t.strictSame(calls(), [`PUT ${reg}/a`])
    })
    t.test('--publish-directory', async t => {
      published('a', '1.0.0')
      const values: Record<string, unknown> = { recursive: true }
      const config = monorepo(
        t,
        { a: { name: 'a', version: '1.0.0' } },
        values,
      )
      values['publish-directory'] = resolve(
        config.projectRoot,
        'packages/a',
      )
      await command(config)
      t.strictSame(calls(), [`PUT ${reg}/a`])
    })
  })

  t.test('a package that cannot be packed still fails', async t => {
    const config = monorepo(t, { a: { name: 'a' } })
    await t.rejects(command(config), {
      message: 'Package must have a name and version',
    })
  })

  t.test('a single package is not skipped', async t => {
    published('a', '1.0.0')
    const dir = t.testdir({
      'package.json': JSON.stringify({ name: 'a', version: '1.0.0' }),
      'vlt.json': '{}',
    })
    t.chdir(dir)
    await command(
      makeTestConfig({
        projectRoot: dir,
        options: { packageJson: new PackageJson(), registry: reg },
        positionals: ['publish'],
      }),
    )
    t.strictSame(calls(), [`PUT ${reg}/a`], 'no check, just the PUT')
  })
})

t.test('stage publish', async t => {
  const reg = 'https://registry.example.com/acme/main/'
  const stageUrl = `${reg}-/stage/package/a`
  const stageConfig = (
    t: Test,
    manifest: object = { name: 'a', version: '1.0.0' },
    options: Partial<TestConfig['options']> = {},
  ) => {
    const dir = t.testdir({
      'package.json': JSON.stringify(manifest),
      'vlt.json': '{}',
    })
    t.chdir(dir)
    return makeTestConfig({
      projectRoot: dir,
      options: {
        packageJson: new PackageJson(),
        registry: reg,
        tag: 'latest',
        ...options,
      },
      positionals: ['publish'],
    })
  }
  /** what each request sent, in order */
  const sent = () => {
    const opts: {
      headers?: Record<string, string>
      body?: string
    }[] = []
    const mocked = RegistryClient.prototype.request
    RegistryClient.prototype.request = async function (
      this: RegistryClient,
      url: URL | string,
      o?: { headers?: Record<string, string>; body?: string },
    ) {
      opts.push(o ?? {})
      return mocked.call(this, url, o)
    }
    return opts
  }
  const stageId = '3f2a1c9e-8b7d-4e6f-9a0b-1c2d3e4f5a6b'

  t.test(
    'POSTs the publish document to the staging route',
    async t => {
      const opts = sent()
      mockResponses.set(stageUrl, { json: { stageId } })
      const result = (await publish(
        stageConfig(t, undefined, { access: 'public' }),
        { stage: true },
      )) as CommandResultSingle
      t.strictSame(calls(), [`POST ${stageUrl}`])
      t.match(opts[0]?.headers, {
        'content-type': 'application/json',
        'npm-command': 'stage',
      })
      t.match(JSON.parse(opts[0]?.body ?? ''), {
        name: 'a',
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { name: 'a', version: '1.0.0' } },
        access: 'public',
        _attachments: { 'a-1.0.0.tgz': { data: String } },
      })
      t.match(result, {
        id: 'a@1.0.0',
        registry: 'https://registry.example.com',
        staged: true,
        stageId,
      })
    },
  )

  t.test('a scoped name, under publishConfig.registry', async t => {
    await publish(
      stageConfig(t, {
        name: '@acme/w',
        version: '1.0.0',
        publishConfig: { registry: 'https://r.example/acme/main' },
      }),
      { stage: true },
    )
    t.strictSame(calls(), [
      'POST https://r.example/acme/main/-/stage/package/@acme%2Fw',
    ])
  })

  t.test('staged without a stage id in the answer', async t => {
    const config = stageConfig(t)
    for (const json of [{}, { stageId: 42 }]) {
      mockResponses.set(stageUrl, { json })
      const result = (await publish(config, {
        stage: true,
      })) as CommandResultSingle
      t.equal(result.staged, true)
      t.notOk('stageId' in result, JSON.stringify(json))
    }
    const mocked = RegistryClient.prototype.request
    RegistryClient.prototype.request = async function (
      this: RegistryClient,
      url: URL | string,
    ) {
      return Object.assign(await mocked.call(this, url), {
        json: () => {
          throw new SyntaxError('Unexpected token')
        },
      })
    }
    const result = (await publish(config, {
      stage: true,
    })) as CommandResultSingle
    t.equal(result.staged, true)
    t.notOk('stageId' in result, 'not JSON')
  })

  t.test('--dry-run stages nothing', async t => {
    const config = stageConfig(t)
    config.options['dry-run'] = true
    const result = (await publish(config, {
      stage: true,
    })) as CommandResultSingle
    t.equal(result.staged, true)
    t.notOk('stageId' in result)
    t.strictSame(calls(), [])
  })

  t.test('a plain publish is unchanged', async t => {
    const opts = sent()
    const result = (await command(
      stageConfig(t),
    )) as CommandResultSingle
    t.strictSame(calls(), [`PUT ${reg}a`])
    t.equal(opts[0]?.headers?.['npm-command'], 'publish')
    t.notOk('staged' in result)
    t.notOk('stageId' in result)
  })

  t.test('errors name the staging request', async t => {
    const config = stageConfig(t)
    mockResponses.set(stageUrl, {
      statusCode: 409,
      text: JSON.stringify({
        error: 'Version 1.0.0 is staged. Approve or reject it first.',
      }),
    })
    await t.rejects(publish(config, { stage: true }), {
      message:
        /^Failed to stage package: 409 Conflict — Version 1\.0\.0 is staged/,
      cause: {
        code: 'EREQUEST',
        method: 'POST',
        url: new URL(stageUrl),
      },
    })
  })

  t.test('a 403 does not point at staging again', async t => {
    const config = stageConfig(t)
    mockResponses.set(stageUrl, {
      statusCode: 403,
      text: JSON.stringify({ error: 'forbidden' }),
    })
    const err = await publish(config, { stage: true }).then(
      () => undefined,
      (e: unknown) => e,
    )
    t.match(err, {
      message: /^Failed to stage package: 403[\s\S]*Run `vlt whoami`/,
      cause: { code: 'ENEEDAUTH', method: 'POST' },
    })
    t.notMatch(String(err), 'vlt stage publish')
  })

  t.test('a failed request names the staging request', async t => {
    const config = stageConfig(t)
    RegistryClient.prototype.request = async () => {
      throw new Error('Network error')
    }
    await t.rejects(publish(config, { stage: true }), {
      message: /^Failed to stage package: Network error/,
      cause: { method: 'POST', url: new URL(stageUrl) },
    })
  })

  t.test(
    'a recursive run skips a version already staged',
    async t => {
      mockResponses.set(stageUrl, {
        statusCode: 409,
        text: JSON.stringify({
          error:
            'Version 1.0.0 is staged. Approve or reject it first.',
        }),
      })
      const config = makeMonorepo(
        t,
        {
          a: { name: 'a', version: '1.0.0' },
          b: { name: 'b', version: '1.0.0' },
        },
        { registry: reg },
      )
      const [a, b] = (await publish(config, { stage: true })) as [
        CommandResultSkipped,
        CommandResultSingle,
      ]
      t.equal(a.skipped, 'already published')
      t.equal(b.staged, true)
      t.strictSame(calls(), [
        `GET ${reg}a`,
        `GET ${reg}b`,
        `POST ${stageUrl}`,
        `POST ${reg}-/stage/package/b`,
      ])
    },
  )

  t.test('views', async t => {
    const result: CommandResultSingle = {
      id: 'a@1.0.0',
      name: 'a',
      version: '1.0.0',
      tag: 'latest',
      registry: 'https://registry.example.com',
      size: 1,
      unpackedSize: 1,
      files: [],
    }
    const staged = { ...result, staged: true as const, stageId }
    t.match(views.human(staged), /\n🚦 Staged with id 3f2a1c9e-/)
    t.match(views.human({ ...result, staged: true }), /\n🚦 Staged$/)
    t.notMatch(views.human(result), '🚦')
    t.equal(views.json(staged), staged)
  })
})
