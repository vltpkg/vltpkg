/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/print-err.ts > TAP > snapshots > ECONFIG > code > markdown 1`] = `
Config Error: Invalid config keys
  Found: [ 'garbage' ]
  Wanted: string[]
  Valid Options: [ 'wanted' ]
`

exports[`test/print-err.ts > TAP > snapshots > ECONFIG > code > output 1`] = `
Config Error: Invalid config keys
  Found: [ 'garbage' ]
  Wanted: string[]
  Valid Options: [ 'wanted' ]
`

exports[`test/print-err.ts > TAP > snapshots > ECONFIG > from > markdown 1`] = `
Config Error: Default catalog not found for a@catalog:
  From: ./packages/a/package.json (dependencies)
  Wanted: [ 'catalog:dev' ]
  Valid Options: [ 'catalog:dev', 'catalog:tools' ]
`

exports[`test/print-err.ts > TAP > snapshots > ECONFIG > from > output 1`] = `
Config Error: Default catalog not found for a@catalog:
  From: ./packages/a/package.json (dependencies)
  Wanted: [ 'catalog:dev' ]
  Valid Options: [ 'catalog:dev', 'catalog:tools' ]
`

exports[`test/print-err.ts > TAP > snapshots > ECONFIG > no code > markdown 1`] = `
Config Error: Invalid config keys
`

exports[`test/print-err.ts > TAP > snapshots > ECONFIG > no code > output 1`] = `
Config Error: Invalid config keys
`

exports[`test/print-err.ts > TAP > snapshots > EDIFF > bare > markdown 1`] = `
Diff Error: There is no file at ./old.json
`

exports[`test/print-err.ts > TAP > snapshots > EDIFF > bare > output 1`] = `
Diff Error: There is no file at ./old.json
`

exports[`test/print-err.ts > TAP > snapshots > EDIFF > found > markdown 1`] = `
Diff Error: Could not read the lockfile of ./old.json
  Found: EACCES
`

exports[`test/print-err.ts > TAP > snapshots > EDIFF > found > output 1`] = `
Diff Error: Could not read the lockfile of ./old.json
  Found: EACCES
`

exports[`test/print-err.ts > TAP > snapshots > ENEEDAUTH > bare > markdown 1`] = `
Authentication Error: Not logged in
`

exports[`test/print-err.ts > TAP > snapshots > ENEEDAUTH > bare > output 1`] = `
Authentication Error: Not logged in
`

exports[`test/print-err.ts > TAP > snapshots > ENEEDAUTH > with status > markdown 1`] = `
Authentication Error: Failed to look up the current user: 401 Unauthorized — unauthorized
  URL: https://registry.npmjs.org/-/whoami
  Method: GET
  Status: 401
`

exports[`test/print-err.ts > TAP > snapshots > ENEEDAUTH > with status > output 1`] = `
Authentication Error: Failed to look up the current user: 401 Unauthorized — unauthorized
  URL: https://registry.npmjs.org/-/whoami
  Method: GET
  Status: 401
`

exports[`test/print-err.ts > TAP > snapshots > ENEEDAUTH > with url > markdown 1`] = `
Authentication Error: Failed to publish package: 403 Forbidden — You do not have permission to publish "findmy"
  URL: https://registry.npmjs.org/findmy
  Method: PUT
`

exports[`test/print-err.ts > TAP > snapshots > ENEEDAUTH > with url > output 1`] = `
Authentication Error: Failed to publish package: 403 Forbidden — You do not have permission to publish "findmy"
  URL: https://registry.npmjs.org/findmy
  Method: PUT
`

exports[`test/print-err.ts > TAP > snapshots > EQUERY > bare > markdown 1`] = `
Query Error: Unsupported selector
Run \`vlt help query\` for the query syntax
`

exports[`test/print-err.ts > TAP > snapshots > EQUERY > bare > output 1`] = `
Query Error: Unsupported selector
`

exports[`test/print-err.ts > TAP > snapshots > EQUERY > suggestion > markdown 1`] = `
Query Error: Unsupported selector
  Found: .dev
  Did you mean: :dev
Run \`vlt help query\` for the query syntax
`

exports[`test/print-err.ts > TAP > snapshots > EQUERY > suggestion > output 1`] = `
Query Error: Unsupported selector
  Found: .dev
  Did you mean: :dev
`

exports[`test/print-err.ts > TAP > snapshots > EQUERY > valid options > markdown 1`] = `
Query Error: Unsupported combinator: +
  Found: +
  Valid Options: [ '>', '~', ' ' ]
Run \`vlt help query\` for the query syntax
`

exports[`test/print-err.ts > TAP > snapshots > EQUERY > valid options > output 1`] = `
Query Error: Unsupported combinator: +
  Found: +
  Valid Options: [ '>', '~', ' ' ]
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > internal cause > file 1`] = `
Error: oh no! my request!
    at {STACK_LINE} {
  [cause]: {
    code: 'EREQUEST',
    url: URL {
      href: 'https://x.y/',
      origin: 'https://x.y',
      protocol: 'https:',
      username: '',
      password: '',
      host: 'x.y',
      hostname: 'x.y',
      port: '',
      pathname: '/',
      search: '',
      searchParams: URLSearchParams {},
      hash: ''
    },
    method: 'GET',
    cause: Error: some internal thing
        at {STACK_LINE} {
      code: 'ECONNRESET',
      syscall: 'read',
      cause: { code: 'ECONNRESET', syscall: 'read' }
    }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > internal cause > markdown 1`] = `
Request Error: oh no! my request!
  Code: ECONNRESET
  Syscall: read
  URL: https://x.y/
  Method: GET

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-EREQUEST-internal-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > internal cause > markdown no file 1`] = `
Request Error: oh no! my request!
  Code: ECONNRESET
  Syscall: read
  URL: https://x.y/
  Method: GET
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > internal cause > output 1`] = `
Request Error: oh no! my request!
  Code: ECONNRESET
  Syscall: read
  URL: https://x.y/
  Method: GET

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-EREQUEST-internal-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > internal cause > output no file 1`] = `
Request Error: oh no! my request!
  Code: ECONNRESET
  Syscall: read
  URL: https://x.y/
  Method: GET
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > no cause > file 1`] = `
Error: oh no! my request!
    at {STACK_LINE} {
  [cause]: {
    code: 'EREQUEST',
    url: URL {
      href: 'https://x.y/',
      origin: 'https://x.y',
      protocol: 'https:',
      username: '',
      password: '',
      host: 'x.y',
      hostname: 'x.y',
      port: '',
      pathname: '/',
      search: '',
      searchParams: URLSearchParams {},
      hash: ''
    },
    method: 'GET'
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > no cause > markdown 1`] = `
Request Error: oh no! my request!
  URL: https://x.y/
  Method: GET

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-EREQUEST-no-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > no cause > markdown no file 1`] = `
Request Error: oh no! my request!
  URL: https://x.y/
  Method: GET
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > no cause > output 1`] = `
Request Error: oh no! my request!
  URL: https://x.y/
  Method: GET

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-EREQUEST-no-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > no cause > output no file 1`] = `
Request Error: oh no! my request!
  URL: https://x.y/
  Method: GET
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with cause > file 1`] = `
Error: oh no! my request!
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE} {
  [cause]: { code: 'EREQUEST' }
}
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with cause > markdown 1`] = `
Request Error: oh no! my request!

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-EREQUEST-with-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with cause > markdown no file 1`] = `
Request Error: oh no! my request!
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with cause > output 1`] = `
Request Error: oh no! my request!

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-EREQUEST-with-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with cause > output no file 1`] = `
Request Error: oh no! my request!
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with status > file 1`] = `
Error: Failed to list dist-tags: 404 Not Found
    at {STACK_LINE} {
  [cause]: {
    code: 'EREQUEST',
    url: URL {
      href: 'https://x.y/-/package/p/dist-tags',
      origin: 'https://x.y',
      protocol: 'https:',
      username: '',
      password: '',
      host: 'x.y',
      hostname: 'x.y',
      port: '',
      pathname: '/-/package/p/dist-tags',
      search: '',
      searchParams: URLSearchParams {},
      hash: ''
    },
    method: 'GET',
    status: 404
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with status > markdown 1`] = `
Request Error: Failed to list dist-tags: 404 Not Found
  URL: https://x.y/-/package/p/dist-tags
  Method: GET
  Status: 404

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-EREQUEST-with-status/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with status > markdown no file 1`] = `
Request Error: Failed to list dist-tags: 404 Not Found
  URL: https://x.y/-/package/p/dist-tags
  Method: GET
  Status: 404
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with status > output 1`] = `
Request Error: Failed to list dist-tags: 404 Not Found
  URL: https://x.y/-/package/p/dist-tags
  Method: GET
  Status: 404

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-EREQUEST-with-status/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > EREQUEST > with status > output no file 1`] = `
Request Error: Failed to list dist-tags: 404 Not Found
  URL: https://x.y/-/package/p/dist-tags
  Method: GET
  Status: 404
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > basic > file 1`] = `
Error: bloopy doop
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE}
    at {STACK_LINE} {
  [cause]: { code: 'ERESOLVE' }
}
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > basic > markdown 1`] = `
Resolve Error: bloopy doop

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-basic/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > basic > markdown no file 1`] = `
Resolve Error: bloopy doop
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > basic > output 1`] = `
Resolve Error: bloopy doop

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-basic/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > basic > output no file 1`] = `
Resolve Error: bloopy doop
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-instance > file 1`] = `
Error: missing tarball
    at {STACK_LINE} {
  [cause]: {
    code: 'ERESOLVE',
    spec: { type: 'registry', spec: 'y@2' },
    response: { statusCode: 0 }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-instance > markdown 1`] = `
Resolve Error: missing tarball
  To satisfy: y@2

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-spec-instance/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-instance > markdown no file 1`] = `
Resolve Error: missing tarball
  To satisfy: y@2
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-instance > output 1`] = `
Resolve Error: missing tarball
  To satisfy: y@2

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-spec-instance/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-instance > output no file 1`] = `
Resolve Error: missing tarball
  To satisfy: y@2
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-object > file 1`] = `
Error: missing tarball
    at {STACK_LINE} {
  [cause]: {
    code: 'ERESOLVE',
    spec: {
      type: 'registry',
      spec: 'next@*',
      toString: [Function: toString]
    }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-object > markdown 1`] = `
Resolve Error: missing tarball
  To satisfy: next@*

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-spec-object/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-object > markdown no file 1`] = `
Resolve Error: missing tarball
  To satisfy: next@*
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-object > output 1`] = `
Resolve Error: missing tarball
  To satisfy: next@*

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-spec-object/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-object > output no file 1`] = `
Resolve Error: missing tarball
  To satisfy: next@*
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-plain > file 1`] = `
Error: missing tarball
    at {STACK_LINE} {
  [cause]: { code: 'ERESOLVE', spec: { type: 'registry', spec: 'x@1' } }
}
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-plain > markdown 1`] = `
Resolve Error: missing tarball
  To satisfy: { type: 'registry', spec: 'x@1' }

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-spec-plain/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-plain > markdown no file 1`] = `
Resolve Error: missing tarball
  To satisfy: { type: 'registry', spec: 'x@1' }
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-plain > output 1`] = `
Resolve Error: missing tarball
  To satisfy: { type: 'registry', spec: 'x@1' }

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-spec-plain/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > spec-plain > output no file 1`] = `
Resolve Error: missing tarball
  To satisfy: { type: 'registry', spec: 'x@1' }
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > url > file 1`] = `
Error: bloopy doop
    at {STACK_LINE} {
  [cause]: {
    code: 'ERESOLVE',
    url: URL {
      href: 'https://x.y/',
      origin: 'https://x.y',
      protocol: 'https:',
      username: '',
      password: '',
      host: 'x.y',
      hostname: 'x.y',
      port: '',
      pathname: '/',
      search: '',
      searchParams: URLSearchParams {},
      hash: ''
    },
    spec: 'x@1.x',
    from: '/home/base',
    response: { statusCode: 200 }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > url > markdown 1`] = `
Resolve Error: bloopy doop
  While fetching: https://x.y/
  To satisfy: x@1.x
  From: /home/base
  Status: 200

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-url/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > url > markdown no file 1`] = `
Resolve Error: bloopy doop
  While fetching: https://x.y/
  To satisfy: x@1.x
  From: /home/base
  Status: 200
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > url > output 1`] = `
Resolve Error: bloopy doop
  While fetching: https://x.y/
  To satisfy: x@1.x
  From: /home/base
  Status: 200

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-ERESOLVE-url/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > ERESOLVE > url > output no file 1`] = `
Resolve Error: bloopy doop
  While fetching: https://x.y/
  To satisfy: x@1.x
  From: /home/base
  Status: 200
`

exports[`test/print-err.ts > TAP > snapshots > error with a missing code > file 1`] = `
Error: this is an error
    at {STACK_LINE} {
  [cause]: { found: 'wat' }
}
`

exports[`test/print-err.ts > TAP > snapshots > error with a missing code > markdown 1`] = `
Error: this is an error

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-error-with-a-missing-code/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > error with a missing code > markdown no file 1`] = `
Error: this is an error
`

exports[`test/print-err.ts > TAP > snapshots > error with a missing code > output 1`] = `
Error: this is an error

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-error-with-a-missing-code/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > error-cause > file 1`] = `
Error: root error
    at {STACK_LINE} {
  [cause]: {
    code: 'EUNKNOWN',
    name: 'root error name',
    cause: Error: cause 1
        at {STACK_LINE} {
      [cause]: {
        name: 'cause 1 name',
        min: 100,
        cause: Error: cause 2
            at {STACK_LINE} {
          [cause]: {
            name: 'cause 2 name',
            max: 200,
            cause: Error: cause 3
                at {STACK_LINE} {
              [cause]: { name: 'cause 3 name', wanted: 'what' }
            }
          }
        }
      }
    }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > error-cause > markdown 1`] = `
Error: root error

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-error-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > error-cause > markdown no file 1`] = `
Error: root error
`

exports[`test/print-err.ts > TAP > snapshots > error-cause > output 1`] = `
Error: root error

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-error-cause/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > EUSAGE > basic > markdown 1`] = `
Usage Error: bloopy doop
Run \`vlt help ls\` for usage
`

exports[`test/print-err.ts > TAP > snapshots > EUSAGE > basic > output 1`] = `
✖ Usage Error: bloopy doop

  usage

  Run \`vlt help install\` for all options.
`

exports[`test/print-err.ts > TAP > snapshots > EUSAGE > close match and usage lines > markdown 1`] = `
Usage Error: Invalid trust subcommand
  Found: revok
  Valid options: github, list, ls, revoke
Run \`vlt help trust\` for usage
`

exports[`test/print-err.ts > TAP > snapshots > EUSAGE > close match and usage lines > output 1`] = `
✖ Usage Error: Invalid trust subcommand

  Found: revok
  Did you mean \`revoke\`?
  Expected one of: github, list, ls, revoke

  Usage:
    vlt trust github
    vlt trust revoke

  Run \`vlt help trust\` for all options.
`

exports[`test/print-err.ts > TAP > snapshots > EUSAGE > unknown command > markdown 1`] = `
Usage Error: Unknown command
  Found: publsh
Run \`vlt help\` for usage
`

exports[`test/print-err.ts > TAP > snapshots > EUSAGE > unknown command > output 1`] = `
✖ Usage Error: Unknown command

  Found: publsh
  Did you mean \`vlt publish\`?

  Run \`vlt help\` to list all commands.
`

exports[`test/print-err.ts > TAP > snapshots > EUSAGE > validOptions > markdown 1`] = `
Usage Error: bloopy doop
  Found: x
  Valid options: a, b
Run \`vlt help ls\` for usage
`

exports[`test/print-err.ts > TAP > snapshots > EUSAGE > validOptions > output 1`] = `
✖ Usage Error: bloopy doop

  Found: x
  Expected one of: a, b

  usage

  Run \`vlt help install\` for all options.
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error no stdio output > file 1`] = `
Error: failed graph traversal
    at {STACK_LINE} {
  [cause]: {
    code: 'GRAPHRUN_TRAVERSAL',
    node: { id: 'workspace~www+docs' },
    path: [],
    cause: Error: command failed
        at {STACK_LINE} {
      [cause]: {
        command: 'astro sync',
        args: [],
        stdout: '',
        stderr: '',
        cwd: '/some/path/to/www/docs',
        status: null,
        signal: 'SIGINT'
      }
    }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error no stdio output > markdown 1`] = `
Graph traversal failure at: workspace www/docs
Command: astro sync
Cwd: /some/path/to/www/docs
Signal: SIGINT

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-graph-run-error-no-stdio-output/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error no stdio output > markdown no file 1`] = `
Graph traversal failure at: workspace www/docs
Command: astro sync
Cwd: /some/path/to/www/docs
Signal: SIGINT
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error no stdio output > output 1`] = `
Graph traversal failure at: workspace www/docs 
Command: astro sync
Cwd: /some/path/to/www/docs
Signal: SIGINT

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-graph-run-error-no-stdio-output/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error no stdio output > output no file 1`] = `
Graph traversal failure at: workspace www/docs 
Command: astro sync
Cwd: /some/path/to/www/docs
Signal: SIGINT
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stderr > file 1`] = `
Error: failed graph traversal
    at {STACK_LINE} {
  [cause]: {
    code: 'GRAPHRUN_TRAVERSAL',
    node: { id: 'workspace~www+docs' },
    path: [ { id: '~npm~a@1.2.3' } ],
    cause: Error: command failed
        at {STACK_LINE} {
      [cause]: {
        command: 'astro sync',
        args: [ 'x' ],
        stdout: '',
        stderr: 'error message',
        cwd: '/some/path/to/www/docs',
        status: 1,
        signal: null
      }
    }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stderr > markdown 1`] = `
Graph traversal failure at: workspace www/docs
  Path: ~npm~a@1.2.3
Command: astro sync
Args: "x"
Cwd: /some/path/to/www/docs
Output:
\`\`\`text
error message
\`\`\`
Status: 1

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-graph-run-error-with-stderr/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stderr > markdown no file 1`] = `
Graph traversal failure at: workspace www/docs
  Path: ~npm~a@1.2.3
Command: astro sync
Args: "x"
Cwd: /some/path/to/www/docs
Output:
\`\`\`text
error message
\`\`\`
Status: 1
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stderr > output 1`] = `
Graph traversal failure at: workspace www/docs 
  Path: ~npm~a@1.2.3
Command: astro sync
Args: "x"
Cwd: /some/path/to/www/docs

error message

Status: 1

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-graph-run-error-with-stderr/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stderr > output no file 1`] = `
Graph traversal failure at: workspace www/docs 
  Path: ~npm~a@1.2.3
Command: astro sync
Args: "x"
Cwd: /some/path/to/www/docs

error message

Status: 1
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stdout > file 1`] = `
Error: failed graph traversal
    at {STACK_LINE} {
  [cause]: {
    code: 'GRAPHRUN_TRAVERSAL',
    node: { id: 'workspace~www+docs' },
    path: [ { id: '~npm~a@1.2.3' } ],
    cause: Error: command failed
        at {STACK_LINE} {
      [cause]: {
        command: 'astro sync',
        args: [ 'x' ],
        stdout: 'output message',
        stderr: '',
        cwd: '/some/path/to/www/docs',
        status: 1,
        signal: null
      }
    }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stdout > markdown 1`] = `
Graph traversal failure at: workspace www/docs
  Path: ~npm~a@1.2.3
Command: astro sync
Args: "x"
Cwd: /some/path/to/www/docs
Output:
\`\`\`text
output message
\`\`\`
Status: 1

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-graph-run-error-with-stdout/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stdout > markdown no file 1`] = `
Graph traversal failure at: workspace www/docs
  Path: ~npm~a@1.2.3
Command: astro sync
Args: "x"
Cwd: /some/path/to/www/docs
Output:
\`\`\`text
output message
\`\`\`
Status: 1
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stdout > output 1`] = `
Graph traversal failure at: workspace www/docs 
  Path: ~npm~a@1.2.3
Command: astro sync
Args: "x"
Cwd: /some/path/to/www/docs

output message

Status: 1

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-graph-run-error-with-stdout/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error with stdout > output no file 1`] = `
Graph traversal failure at: workspace www/docs 
  Path: ~npm~a@1.2.3
Command: astro sync
Args: "x"
Cwd: /some/path/to/www/docs

output message

Status: 1
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error without spawn error > file 1`] = `
Error: failed graph traversal
    at {STACK_LINE} {
  [cause]: {
    code: 'GRAPHRUN_TRAVERSAL',
    node: { id: 'workspace~www+docs' },
    path: []
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error without spawn error > markdown 1`] = `
Error: failed graph traversal

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-graph-run-error-without-spawn-error/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error without spawn error > markdown no file 1`] = `
Error: failed graph traversal
`

exports[`test/print-err.ts > TAP > snapshots > graph-run error without spawn error > output 1`] = `
Error: failed graph traversal

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-graph-run-error-without-spawn-error/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > native error causes > file 1`] = `
Error: root error
    at {STACK_LINE} {
  [cause]: Error: cause 1
      at {STACK_LINE} {
    [cause]: Error: cause 2
        at {STACK_LINE} {
      [cause]: Error: cause 3
          at {STACK_LINE} {
        [cause]: { arbitrary: 'thing' }
      }
    }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > native error causes > markdown 1`] = `
Error: root error

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-native-error-causes/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > native error causes > markdown no file 1`] = `
Error: root error
`

exports[`test/print-err.ts > TAP > snapshots > native error causes > output 1`] = `
Error: root error

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-native-error-causes/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > not an error > file 1`] = `
false
`

exports[`test/print-err.ts > TAP > snapshots > not an error > markdown 1`] = `
Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-not-an-error/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > not an error > markdown no file 1`] = `
false
`

exports[`test/print-err.ts > TAP > snapshots > not an error > output 1`] = `

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-not-an-error/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > regular error with cause > file 1`] = `
Error: foo bar
    at {STACK_LINE} {
  [cause]: { this_is_why_i_errored: true }
}
`

exports[`test/print-err.ts > TAP > snapshots > regular error with cause > markdown 1`] = `
Error: foo bar

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-regular-error-with-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > regular error with cause > markdown no file 1`] = `
Error: foo bar
`

exports[`test/print-err.ts > TAP > snapshots > regular error with cause > output 1`] = `
Error: foo bar

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-regular-error-with-cause/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > regular error with no cause > file 1`] = `
Error: foo bar
    at {STACK_LINE}
`

exports[`test/print-err.ts > TAP > snapshots > regular error with no cause > markdown 1`] = `
Error: foo bar

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-regular-error-with-no-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > regular error with no cause > markdown no file 1`] = `
Error: foo bar
`

exports[`test/print-err.ts > TAP > snapshots > regular error with no cause > output 1`] = `
Error: foo bar

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-regular-error-with-no-cause/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > regular error with regular error cause > file 1`] = `
Error: foo bar
    at {STACK_LINE} {
  [cause]: Error: this_is_why_i_errored
      at {STACK_LINE}
}
`

exports[`test/print-err.ts > TAP > snapshots > regular error with regular error cause > markdown 1`] = `
Error: foo bar

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-regular-error-with-regular-error-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > regular error with regular error cause > markdown no file 1`] = `
Error: foo bar
`

exports[`test/print-err.ts > TAP > snapshots > regular error with regular error cause > output 1`] = `
Error: foo bar

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-regular-error-with-regular-error-cause/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > regular error with weird cause > file 1`] = `
Error: foo bar
    at {STACK_LINE} {
  [cause]: false
}
`

exports[`test/print-err.ts > TAP > snapshots > regular error with weird cause > markdown 1`] = `
Error: foo bar

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-regular-error-with-weird-cause/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > regular error with weird cause > markdown no file 1`] = `
Error: foo bar
`

exports[`test/print-err.ts > TAP > snapshots > regular error with weird cause > output 1`] = `
Error: foo bar

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-regular-error-with-weird-cause/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > unknown code and max lines > file 1`] = `
Error: this is an error
    at {STACK_LINE} {
  [cause]: {
    code: 'ENOTACODEWEKNOWABOUT',
    wanted: {
      __0__: 0,
      __1__: 1,
      __2__: 2,
      __3__: 3,
      __4__: 4,
      __5__: 5,
      __6__: 6,
      __7__: 7,
      __8__: 8,
      __9__: 9,
      __10__: 10,
      __11__: 11,
      __12__: 12,
      __13__: 13,
      __14__: 14,
      __15__: 15,
      __16__: 16,
      __17__: 17,
      __18__: 18,
      __19__: 19
    }
  }
}
`

exports[`test/print-err.ts > TAP > snapshots > unknown code and max lines > markdown 1`] = `
Error: this is an error

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-unknown-code-and-max-lines/vlt/error-logs/error-123.log
`

exports[`test/print-err.ts > TAP > snapshots > unknown code and max lines > markdown no file 1`] = `
Error: this is an error
`

exports[`test/print-err.ts > TAP > snapshots > unknown code and max lines > output 1`] = `
Error: this is an error

Full details written to: {CWD}/.tap/fixtures/test-print-err.ts-snapshots-unknown-code-and-max-lines/vlt/error-logs/error-123.log

Open an issue with the full error details at:
  https://github.com/vltpkg/vltpkg/issues/new
`

exports[`test/print-err.ts > TAP > snapshots > unknown code and max lines > output no file 1`] = `
Error: this is an error
    at {STACK_LINE} {
  [cause]: {
    code: 'ENOTACODEWEKNOWABOUT',
    wanted: {
... 23 lines hidden ...
`
