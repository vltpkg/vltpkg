/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/config/index.ts > TAP > load both configs, layers merge with project taking precedence > formatted options uses custom inspect 1`] = `
{
  cache: '{CWD}/.tap/fixtures/test-config-index.ts-load-both-configs-layers-merge-with-project-taking-precedence',
  'git-hosts': {
    github: 'https://github',
    bitbucket: 'git+ssh://git@bitbucket.org:$1/$2.git',
    gitlab: 'git+ssh://git@gitlab.com:$1/$2.git',
    gist: 'git+ssh://git@gist.github.com/$1.git',
    asdfasdf: 'https://example.com'
  },
  projectRoot: '{CWD}/.tap/fixtures/test-config-index.ts-load-both-configs-layers-merge-with-project-taking-precedence',
  storeRoot: '{CWD}/.tap/fixtures/test-config-index.ts-load-both-configs-layers-merge-with-project-taking-precedence/store/v1',
  catalog: {},
  catalogs: undefined,
  'jsr-registries': { jsr: 'https://npm.jsr.io/' },
  registry: 'https://registry.vlt.io/upstream/npm/',
  'default-registry-alias': 'npm',
  'scoped-registries': { '@jsr': 'https://npm.jsr.io/' },
  registries: {
    gh: 'https://npm.pkg.github.com/',
    npm: 'https://registry.vlt.io/upstream/npm/'
  },
  'git-host-archives': {
    github: 'https://codeload.github.com/$1/$2/legacy.tar.gz/$committish',
    bitbucket: 'https://bitbucket.org/$1/$2/get/$committish.tar.gz',
    gist: 'https://codeload.github.com/gist/$1/tar.gz/$committish',
    gitlab: 'https://gitlab.com/api/v4/projects/$1%2F$2/repository/archive.tar.gz?sha=$committish'
  },
  registryIsDefault: true
}
`
