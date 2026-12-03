/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/diff/text-full.ts > TAP > a directory dependency added > its dependencies changed 1`] = `

In full
    local-a (file local-a)
      it is on both sides, reached by
        root: local-a@file:./local-a
      dependencies of it
        + minimist 1.2.8 (prod 1.2.8)
`

exports[`test/commands/diff/text-full.ts > TAP > a directory dependency added > must match snapshot 1`] = `

In full
    local-a (file local-a)
      it is on head, reached by
        root: local-a@file:./local-a
      dependencies of it on head
        ms 2.1.3 → 2.1.3
      artifact of it
        resolved local-a
        no integrity recorded
`

exports[`test/commands/diff/text-full.ts > TAP > a git dependency moved to another tag > must match snapshot 1`] = `

In full
    abbrev (git github:npm/abbrev-js)  1f98768 → 7dad0ef (other commit)
      1f98768 was on base, reached by
        root: abbrev@github:npm/abbrev-js#v4.0.0 → 1f98768
      7dad0ef is on head, reached by
        root: abbrev@github:npm/abbrev-js#v5.0.0 → 7dad0ef
      artifact of 7dad0ef
        resolved https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/7dad0ef8d3f10af8ebd462c3853b73247b5c00d5
        integrity sha512-C25dU/tOOQctivf9JwXqSUn/b7tulFyi3v675PzS731KlfEd3K/6V30kwkQCoihKb5NM6XyYoKzzyx2D4QM/Cw==
`

exports[`test/commands/diff/text-full.ts > TAP > a removed version > must match snapshot 1`] = `

In full
    chalk
      4.1.2 was on base, reached by
        root: chalk@4.1.2 → 4.1.2
      dependencies of 4.1.2 on base
        ansi-styles ^4.1.0 → 4.3.0
        supports-color ^7.1.0 → 7.2.0
`

exports[`test/commands/diff/text-full.ts > TAP > a replacement and a removal > must match snapshot 1`] = `

In full
    yargs  17.7.3 → 18.1.0 (major)
      17.7.3 was on base, reached by
        www/docs: @astrojs/check@^0.9.6 → 0.9.9 > yargs@^17.7.2 → 17.7.3
      18.1.0 is on head, reached by
        www/docs: @astrojs/check@^0.9.6 → 0.9.10 > yargs@^18.0.0 → 18.1.0
      dependencies, 17.7.3 → 18.1.0
        cliui (prod)  spec ^8.0.1 → ^9.0.1
        - require-directory 2.1.1 (prod ^2.1.1)
        string-width (prod)  spec ^4.2.3 → ^8.2.1
        yargs-parser (prod)  spec ^21.1.1 → ^22.0.0
      artifact of 18.1.0
        from https://registry.npmjs.org/
        format .tgz
        integrity sha512-2rAgRKu54VsHkqI0/tYkmluGXHD4KW7yZoycuqDQ15QOTnc2VVfy0nN/1eMhnQLO00A+dwtK20xuCnc1YGeUyg==
    require-directory
      2.1.1 was on base, reached by
        www/docs: @astrojs/check@^0.9.6 → 0.9.9 > yargs@^17.7.2 → 17.7.3 > require-directory@^2.1.1 → 2.1.1
`

exports[`test/commands/diff/text-full.ts > TAP > a version that adds a bin, and its optional dependency > must match snapshot 1`] = `

In full
    esbuild
      0.21.5 is on head, reached by
        root: esbuild@0.21.5 → 0.21.5
      dependencies of 0.21.5 on head
        @esbuild/aix-ppc64 (optional) 0.21.5 → 0.21.5
        @esbuild/android-arm (optional) 0.21.5 → 0.21.5
        @esbuild/android-arm64 (optional) 0.21.5 → 0.21.5
        @esbuild/android-x64 (optional) 0.21.5 → 0.21.5
        @esbuild/darwin-arm64 (optional) 0.21.5 → 0.21.5
        @esbuild/darwin-x64 (optional) 0.21.5 → 0.21.5
        @esbuild/freebsd-arm64 (optional) 0.21.5 → 0.21.5
        @esbuild/freebsd-x64 (optional) 0.21.5 → 0.21.5
        @esbuild/linux-arm (optional) 0.21.5 → 0.21.5
        @esbuild/linux-arm64 (optional) 0.21.5 → 0.21.5
        @esbuild/linux-ia32 (optional) 0.21.5 → 0.21.5
        @esbuild/linux-loong64 (optional) 0.21.5 → 0.21.5
        @esbuild/linux-mips64el (optional) 0.21.5 → 0.21.5
        @esbuild/linux-ppc64 (optional) 0.21.5 → 0.21.5
        @esbuild/linux-riscv64 (optional) 0.21.5 → 0.21.5
        @esbuild/linux-s390x (optional) 0.21.5 → 0.21.5
        @esbuild/linux-x64 (optional) 0.21.5 → 0.21.5
        @esbuild/netbsd-x64 (optional) 0.21.5 → 0.21.5
        @esbuild/openbsd-x64 (optional) 0.21.5 → 0.21.5
        @esbuild/sunos-x64 (optional) 0.21.5 → 0.21.5
        @esbuild/win32-arm64 (optional) 0.21.5 → 0.21.5
        @esbuild/win32-ia32 (optional) 0.21.5 → 0.21.5
        @esbuild/win32-x64 (optional) 0.21.5 → 0.21.5
      artifact of 0.21.5
        from https://registry.vlt.io/upstream/npm/
        format .tar.br
        integrity sha512-TEyCoHDIDFSDduJ4YDhsYQkT9fZaROlNg3mR1onqzTTE1iIuPJOGTl2RM1D2IuZPLhEx2HX4RGsoPUPARL5xZg==
        bins esbuild → bin/esbuild
    @esbuild/linux-x64
      0.21.5 is on head, reached by
        root: esbuild@0.21.5 → 0.21.5 > @esbuild/linux-x64@0.21.5 (optional) → 0.21.5
      artifact of 0.21.5
        from https://registry.vlt.io/upstream/npm/
        format .tar.br
        integrity sha512-ri2ojba/B3BlqyfnnbDnIlyA1rRlfFnlhJnb+CR1YK6tYJLQ6rxxNuZgrz0LdHngDNQLLMSQYH8cHpZ3GV4+UQ==
`

exports[`test/commands/diff/text-full.ts > TAP > an added version > must match snapshot 1`] = `

In full
    chalk
      4.1.2 is on head, reached by
        root: chalk@4.1.2 → 4.1.2
      dependencies of 4.1.2 on head
        ansi-styles ^4.1.0 → 4.3.0
        supports-color ^7.1.0 → 7.2.0
      artifact of 4.1.2
        from https://registry.vlt.io/upstream/npm/
        format .tar.br
        integrity sha512-h93UASIeCWTn7ymEiL1nAjMwVLecDSwL7ggIiIo5DsSAr8nbkQ0Fm0UCbRHrvHNkUasH5M/GvTZRs3EsV/g0GQ==
`

exports[`test/commands/diff/text-full.ts > TAP > an instance no graph holds > must match snapshot 1`] = `

In full
    gone
      1.0.0 was on base, and no workspace reaches it
`

exports[`test/commands/diff/text-full.ts > TAP > dependencies changed at one version > at one instance 1`] = `

In full
    chalk
      4.1.2 is on both sides, reached by
        root: chalk@4.1.2 → 4.1.2
      dependencies of 4.1.2
        supports-color (prod)  spec ^7.1.0 → 7.1.0
`

exports[`test/commands/diff/text-full.ts > TAP > dependencies changed at one version > between two instances 1`] = `

In full
    zustand
      4.5.5, instance 1 of 3 was on base, reached by
        packages/b: zustand@4.5.5 → 4.5.5
      4.5.5, instance 1 of 3 is on head, reached by
        2 workspaces: zustand@4.5.5 → 4.5.5
      4.5.5, instance 2 of 3 is on both sides, reached by
        packages/c: zustand@4.5.5 → 4.5.5
      4.5.5, instance 3 of 3 was on base, reached by
        packages/a: zustand@4.5.5 → 4.5.5
      dependencies of 4.5.5, between two instances
        immer (peerOptional)  (unresolved) → immer 10.1.1
      dependencies of 4.5.5 on base (1 instance)
        @types/react (peerOptional) >=16.8 → (unresolved)
        immer (peerOptional) >=9.0.6 → (unresolved)
        react (peerOptional) >=16.8 → 18.2.0
        use-sync-external-store 1.2.2 → 1.2.2
`

exports[`test/commands/diff/text-full.ts > TAP > peer variants regrouped > must match snapshot 1`] = `

In full
    zustand
      4.5.5, instance 1 of 3 is on both sides, reached by
        packages/b: zustand@4.5.5 → 4.5.5
      4.5.5, instance 2 of 3 is on head, reached by
        packages/c: zustand@4.5.5 → 4.5.5
      4.5.5, instance 3 of 3 is on both sides, reached by
        packages/a: zustand@4.5.5 → 4.5.5
      dependencies of 4.5.5 on head (1 instance)
        @types/react (peerOptional) >=16.8 → 18.3.3
        immer (peerOptional) >=9.0.6 → (unresolved)
        react (peerOptional) >=16.8 → 18.2.0
        use-sync-external-store 1.2.2 → 1.2.2
`

exports[`test/commands/diff/text-full.ts > TAP > several versions across workspaces > must match snapshot 1`] = `

In full
    ms  0.7.2 → 0.7.3 (patch), 2.1.2 → 2.1.3 (patch)
      0.7.2 was on base, reached by
        packages/a: ms@0.7.2 → 0.7.2
      0.7.3 is on head, reached by
        packages/a: ms@0.7.3 → 0.7.3
      1.0.0 is on head, reached by
        packages/c: ms@1.0.0 → 1.0.0
      2.1.2 was on base, reached by
        packages/b: ms@2.1.2 → 2.1.2
      2.1.3 is on head, reached by
        packages/b: ms@2.1.3 → 2.1.3
      artifact of 0.7.3
        from https://registry.vlt.io/upstream/npm/
        format .tgz
        integrity sha512-lrKNzMWqQZgwJahtrtrM+9NgOoDUveDrVmm5aGXrf3BdtL0mq7X6IVzoZaw+TfNti29eHd1/8GI+h45K5cQ6/w==
      artifact of 1.0.0
        from https://registry.vlt.io/upstream/npm/
        format .tgz
        integrity sha512-85ytwCiGUnD84ui6ULG1KBFMaZgHW3jg5KPr9jt+ZPYt75+XK+JGbYddGrBQ+RSHXOhekCnCZwJywBoFvFl0kw==
      artifact of 2.1.3
        from https://registry.vlt.io/upstream/npm/
        format .tar.br
        integrity sha512-HIi0+JymwtYoEoGiei07w61t95JkwRnzJs+Sgdjzz859UnhyrCpqMxNBxX7gqWkRQEVC7ZV3Cmh3hkUvzceh1A==
`

exports[`test/commands/diff/text-full.ts > TAP > text from a lockfile prints as data > must match snapshot 1`] = `

In full
    ev\\u{9b}\\u{202e}\\u{200b}il
      1.0.0 is on head, reached by
        packages/w\\u{9b}\\u{202e}\\u{200b}: ev\\u{9b}\\u{202e}\\u{200b}il@file:./^1\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f} → 1.0.0
      artifact of 1.0.0
        from https://x.example/\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://
        format .tgz
        resolved https://x.example/\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}.tgz
        integrity sha512-\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}
        bins b\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f} → ./\\u{0}\\u{7}\\u{1b}[2J\\u{1b}]8;;https://x.example\\u{7}\\u{d}\\u{a}\\u{7f}
`

exports[`test/commands/diff/text-full.ts > TAP > workspaces that take the same way > all names them 1`] = `

In full
    ms  1.0.0 → 2.0.0 (major)
      1.0.0 was on base, reached by
        packages/c: ms@1.0.0 → 1.0.0
      2.0.0 is on head, reached by
        packages/c: ms@2.0.0 → 2.0.0
      2.1.2 was on base, reached by
        packages/a: ms@2.1.2 → 2.1.2
      2.1.3 was on base, reached by
        packages/b: ms@2.1.3 → 2.1.3
      2.1.3 is on head, reached by
        2 workspaces (packages/a, packages/b): ms@2.1.3 → 2.1.3
      artifact of 2.0.0
        from https://registry.vlt.io/upstream/npm/
        format .tar.br
        integrity sha512-LFKPCGttPO1wLPW3ag83nLF7tLRmEizCZYe0Oby9GFOCIWeU08NKopoBLuMJ7jW75DC6CJL7UbM7kyFDYHxPXA==
`

exports[`test/commands/diff/text-full.ts > TAP > workspaces that take the same way > must match snapshot 1`] = `

In full
    ms  1.0.0 → 2.0.0 (major)
      1.0.0 was on base, reached by
        packages/c: ms@1.0.0 → 1.0.0
      2.0.0 is on head, reached by
        packages/c: ms@2.0.0 → 2.0.0
      2.1.2 was on base, reached by
        packages/a: ms@2.1.2 → 2.1.2
      2.1.3 was on base, reached by
        packages/b: ms@2.1.3 → 2.1.3
      2.1.3 is on head, reached by
        2 workspaces: ms@2.1.3 → 2.1.3
      artifact of 2.0.0
        from https://registry.vlt.io/upstream/npm/
        format .tar.br
        integrity sha512-LFKPCGttPO1wLPW3ag83nLF7tLRmEizCZYe0Oby9GFOCIWeU08NKopoBLuMJ7jW75DC6CJL7UbM7kyFDYHxPXA==
`
