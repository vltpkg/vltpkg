# `vlt/config`

Configuration management for vlt.

## USAGE

```js
import { Config } from 'vlt/config'
import chalk from 'chalk'

const config = await Config.load()

if (config.get('color')) {
  console.log(chalk.green('hello world'))
} else {
  console.log('hello world')
}

// print usage
console.log(config.jack.usage())

// print usage as markdown
console.log(config.jack.usageMarkdown())
```

## Config Files

This module will walk up from the current working directory seeking a
project root. This is indicated by the following algorithm:

- If a `node_modules` or `package.json` file is found, record this
  path as the "likely root", but keep searching.
- If the current directory is `$HOME` or the XDG config home, stop
  searching.
- If a `.git` or `vlt.json` file is found, use this directory as the
  project root and stop searching.
- If a `vlt.json` file is found and successfully loaded, use this
  directory as the project root and stop searching.
- If continuing to search, restart in the parent directory.
- If the search was ended without a definitive root, but a likely root
  was found, use that.
- If the search was ended without a definitive root or a likely root,
  then use the current working directory.

The project root `vlt.json` file will override values that are found
in the XDG config home `vlt/vlt.json` file.

These are further overridden by any matching `VLT_*` fields in the
environment, or options specified on the command line.

### The `registry` option defaults to the npm alias

When the user sets no `registry`, `conf.options.registry` is the URL
of the `--default-registry-alias` alias, `npm` by default, whose
built-in URL is vlt's public, read-only npm mirror
(`https://registry.vlt.io/upstream/npm/`). It is derived after the
config layers merge, so it follows the user's `registries`, while
`conf.get('registry')` is the user's value. A defaulted value sets
`conf.options.registryIsDefault`, which keeps it out of the lockfile:
only a `registry` the user configured is recorded there. Command
modules that hit a registry export `needsRegistry = 'read'` (they only
fetch, so the built-in mirror is enough) or `needsRegistry = 'write'`
(they publish or authenticate, so the user must configure a registry:
`--registry`, `VLT_REGISTRY`, a `vlt.json` file, `vlt setup`, or a
non-built-in alias). `outputCommand()` throws an `ECONFIG` error
before invoking them when that need is not met. `--help` is still
answered first, so usage is readable with nothing set up. Export a
`(conf) => 'read' | 'write' | undefined` instead when only some
subcommands need one (`vlt skills init` doesn't). Inside a command,
use the `requireRegistry(conf)` / `resolveRegistry(conf)` helpers
rather than `conf.options.registry`; they never resolve to the
built-in mirror.

`publish` and `unpublish` skip that gate: a package's
`publishConfig.registry` alone is enough, so they resolve the registry
in-command and throw the same `ECONFIG` error when neither it nor any
configured registry is set. `publish` resolves every target's registry
before running scripts or uploading anything.

Commands that install packages (`install`, `update`, `uninstall`,
`ci`, `exec`/`vlx`) also export `needsNpmRegistry = true`. That gate
lives next to `needsRegistry` in `outputCommand()` and throws when the
alias bare specs resolve through has no URL -- `registries.npm` (built
in) by default, or the alias named by `default-registry-alias`. A
scalar `--registry` or some unrelated alias is not enough.

### The built-in `npm` alias

Bare specifiers (`foo`, `foo@latest`) and transitive dependencies
without an explicit registry protocol resolve through the registry
alias named by `--default-registry-alias` (`npm` by default). The
`npm` alias is built in as vlt's public, read-only npm mirror
(`https://registry.vlt.io/upstream/npm/`, which has usage limits).
`vlt setup` points it at your vlt.io account's npm mirror, or
configure `registries.npm` yourself (e.g.
`https://registry.npmjs.org/`). The `gh:` and `jsr:` aliases (and the
`@jsr` scope mapping) are built in too; all aliases are
user-overridable within their own map. A name in more than one of
`registries` / `jsr-registries` / `git-hosts`, or a built-in protocol
name, is an `ECONFIG` error at load (`vlt config` exempt).

## Configuration Definitions and Patterns

All configuration options are defined in `./definition.ts`. See
[jackspeak docs](http://npm.im/jackspeak) for a full description of
the format.

`{ type: 'string', multiple: true }` options can be interpreted as a
set of `key=value` pairs, and will be saved back to a config file in
this shape. For example, you could put this in a `vlt.json` file:

```json
{
  "registries": {
    "vlt": "https://registry.vlt.sh",
    "npm": "https://registry.npmjs.org",
    "acme": "https://registry.acme.internal"
  }
}
```

However, in the environment and on the command line, where all values
_must_ be strings, these are expressed as a set of `key=value` pairs.
So these would be equivalent to the above example:

```bash
$ vlt \
  --registries npm=https://registry.npmjs.org \
  --registries vlt=https://vlt.sh
```

```bash
$ VLT_REGISTRIES=$'npm=https://registry.npmjs.org\nvlt=https://vlt.sh' \
  vlt
```

An invalid `key=value` pair (eg, lacking a `=` character) will be
parsed as `{ [key]: '' }` in the resulting Record.

## Passing to Other `@vltpkg` Modules

After loading and parsing the config files, environment, and command
line, `config.options` will be a flattened object representing the
effective current configuration.

All `@vltpkg` modules must register their user-configurable options in
the definitions provided here, such that they can be called with
`config.options` as an options argument.

Example:

```js
import { Config } from 'vlt/config'
import { PackageInfo } from '@vltpkg/package-info'

const config = await Config.load()
const pi = new PackageInfo(config.options)
const manifest = await pi.manifest('abbrev', config.options)
```

## Command Specific Configuration

Any values can be overridden in a configuration file for a given
command using a `command` object with a key of the command name.

```json
{
  "registry": "https://registry.npmjs.org/",
  "command": {
    "publish": {
      "registry": "https://internal.registry/"
    }
  }
}
```
