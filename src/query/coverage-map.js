// Credit table-driven tests for every source file they cover.
// List each source by name: a glob would credit tests for sources
// they were not written for.
const extra = {
  'test/pseudo/security-alerts.ts': [
    'src/pseudo/abandoned.ts',
    'src/pseudo/debug.ts',
    'src/pseudo/deprecated.ts',
    'src/pseudo/dynamic.ts',
    'src/pseudo/entropic.ts',
    'src/pseudo/env.ts',
    'src/pseudo/eval.ts',
    'src/pseudo/fs.ts',
    'src/pseudo/minified.ts',
    'src/pseudo/native.ts',
    'src/pseudo/network.ts',
    'src/pseudo/obfuscated.ts',
    'src/pseudo/shell.ts',
    'src/pseudo/shrinkwrap.ts',
    'src/pseudo/suspicious.ts',
    'src/pseudo/tracker.ts',
    'src/pseudo/trivial.ts',
    'src/pseudo/undesirable.ts',
    'src/pseudo/unknown.ts',
    'src/pseudo/unmaintained.ts',
    'src/pseudo/unpopular.ts',
    'src/pseudo/unstable.ts',
  ],
  'test/pseudo.ts': [
    'src/pseudo.ts',
    'src/pseudo/dev.ts',
    'src/pseudo/empty.ts',
    'src/pseudo/missing.ts',
    'src/pseudo/private.ts',
    'src/pseudo/root.ts',
  ],
}

export default t => extra[t] ?? t.replace(/^test/, 'src')
