/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/help.ts > TAP > basic > all usage 1`] = `
⚡️ vlt /vōlt/ - next-gen package management {{VERSION}}

USAGE

  vlt <command>

COMMANDS

                 access       <command> [<a... Manage package access and team permissions
                 audit        [--audit-leve... Check installed dependencies for security issues

                 bugs         [<spec>]         Open the bug tracker for a package
  b,             build        <selector>       Build packages with lifecycle scripts

                 cache        [add|ls|info|... Manage the package cache
                 ci                            Clean install (frozen lockfile)
                 config       [get|pick|lis... Get or set configuration
                 create       <initializer>... Create a new project from a template

                 deploy       <target-dir>     Copy a workspace and its production dependencies into a folder
                 deprecate    <pkg>[@<versi... Deprecate a package or version range
                 diff         lockfile [<a>... Show what changed between two lockfiles
                 dist-tag     [add|rm|ls] [... Manage package distribution tags
                 docs                          Open the docs of the current project

  x,             exec         <executable>     Execute a package bin
  xc,            exec-cache   [ls|delete|in... Manage the exec cache
  xl,            exec-local   <command>        Execute a local package bin

  h, ?,          help         [<command>]      Show help for a command

                 init                          Initialize a new project
  i, add,        install      [<package>...]   Install dependencies

  ls,            list                          List installed packages
                 login                         Authenticate with a registry
                 logout                        Log out from a registry

                 outdated     [package-name... List dependencies with newer versions available

                 pack                          Create a tarball from a package
                 ping         [<registry-al... Ping configured registries
  p,             pkg          <command>        Manage package metadata
                 profile      <command> [<a... Get or set registry profile properties
  pub,           publish                       Publish package to registry

  q,             query        <selector>       Query for packages in the project

                 registry     <alias> <comm... Run an account command against a named registry
                 repo         [<spec>]         Open the repository page for a package
  r, run-script, run          <script>         Run a script defined in package.json
  rx,            run-exec     <script>         Run a script &/or fallback to executing a binary

                 setup        [<account>]      Configure your vlt.io account registries
                 skills       [list|link|init] Manage agent skills
                 stage        [publish|list... Stage a package for a person to approve and publish

                 token        [add|rm]         Manage authentication tokens
                 trust        [github|list|... Manage the CI workflows trusted to publish a package

  rm,            uninstall    [<package>...]   Remove dependencies
                 unpublish    <pkg>[@<versi... Remove a package from the registry
  u,             update                        Update package versions to latest in-range

                 version      <increment>      Bump package version
  info, show,    view         <pkg>[@<versi... View registry information about a package

                 whoami                        Display the current user

COMPANION BINS

  vlr    eq. vlt run
  vlx    eq. vlt exec

FLAGS

  -a,    --all                        Show all commands, bins, and flags
  -c,    --color                      Enable color output
  -h,    --help                       Print helpful information
         --no-color                   Disable color output
         --registry  <url>            Set the registry to resolve packages against
  -v,    --version                    Print the version
  -y,    --yes                        Automatically accept prompts

Learn more: https://vlt.sh
Get support: https://vlt.community

Run \`vlt help <command>\` for detailed information about a specific command.
`

exports[`test/commands/help.ts > TAP > basic > default usage 1`] = `
⚡️ vlt /vōlt/ next-gen package management {{VERSION}}

USAGE

  vlt <command>

COMMON COMMANDS

       setup     [<account>]      Configure your vlt.io account registries
       init                       Initialize a new project
  i,   install   [<package>...]   Install dependencies
  q,   query     <selector>       Query for packages in the project
  b,   build     <selector>       Build packages with lifecycle scripts
  r,   run       <script>         Run a script defined in package.json
  x,   exec      <executable>     Execute a package bin
  p,   pkg       <command>        Manage package metadata
  pub, publish                    Publish package to registry
       registry  <alias> <command> Run an account command against a named registry
 
COMPANION BINS

  vlr            eq. vlt run
  vlx            eq. vlt exec
  
COMMON FLAGS

  -v, --version                  Log the cli version
  -a, --all                      List all commands, bins & flags

Learn more: https://vlt.sh
Get support: https://vlt.community

This is not the full usage information, run \`vlt -a\` for more.

`

exports[`test/commands/help.ts > TAP > basic > jack usage 1`] = `
Usage:
  vlt help [<command>]

Print the full help output for the CLI, or help for a specific command

  Aliases

    ​h, ?

  Examples

    Show general CLI help

    ​vlt help

    Show help for the install command

    ​vlt help install

    Show help for the run command

    ​vlt help run

  Options

    all
      Show all commands, bins, and flags.

      ​--all

`

exports[`test/commands/help.ts > TAP > markdown view > index 1`] = `
vlt {{VERSION}}: 44 commands. Run \`vlt help <command>\` for the usage and options of one.

\`\`\`text
access <command> [<args>]: Manage package access and team permissions
audit [--audit-level=<level>]: Check installed dependencies for security issues
bugs [<spec>]: Open the bug tracker for a package
build (b) <selector>: Build packages with lifecycle scripts
cache [add|ls|info|clean|delete|delete-before|delete-all|verify|prune-store]: Manage the package cache
ci: Clean install (frozen lockfile)
config [get|pick|list|set|delete|edit|location]: Get or set configuration
create <initializer> [args...]: Create a new project from a template
deploy <target-dir>: Copy a workspace and its production dependencies into a folder
deprecate <pkg>[@<version>] <message>: Deprecate a package or version range
diff lockfile [<a>] [<b>]: Show what changed between two lockfiles
dist-tag [add|rm|ls] [<args>]: Manage package distribution tags
docs: Open the docs of the current project
exec (x) <executable>: Execute a package bin
exec-cache (xc) [ls|delete|info|install]: Manage the exec cache
exec-local (xl) <command>: Execute a local package bin
help (h, ?) [<command>]: Show help for a command
init: Initialize a new project
install (i, add) [<package>...]: Install dependencies
list (ls): List installed packages
login: Authenticate with a registry
logout: Log out from a registry
outdated [package-names...]: List dependencies with newer versions available
pack: Create a tarball from a package
ping [<registry-alias>]: Ping configured registries
pkg (p) <command>: Manage package metadata
profile <command> [<args>]: Get or set registry profile properties
publish (pub): Publish package to registry
query (q) <selector>: Query for packages in the project
registry <alias> <command>: Run an account command against a named registry
repo [<spec>]: Open the repository page for a package
run (r, run-script) <script>: Run a script defined in package.json
run-exec (rx) <script>: Run a script &/or fallback to executing a binary
setup [<account>]: Configure your vlt.io account registries
skills [list|link|init]: Manage agent skills
stage [publish|list|view|approve|reject|download]: Stage a package for a person to approve and publish
token [add|rm]: Manage authentication tokens
trust [github|list|revoke]: Manage the CI workflows trusted to publish a package
uninstall (rm) [<package>...]: Remove dependencies
unpublish <pkg>[@<version>]: Remove a package from the registry
update (u): Update package versions to latest in-range
version <increment>: Bump package version
view (info, show) <pkg>[@<version>] [<field>]: View registry information about a package
whoami: Display the current user
\`\`\`
`
