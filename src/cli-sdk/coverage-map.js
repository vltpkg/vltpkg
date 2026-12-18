// these command tests also cover src/exec-command.ts
const execCommandTests = new Set([
  'test/commands/exec-local.ts',
  'test/commands/run-exec.ts',
  'test/commands/run.ts',
])

export default t => {
  const src = t.replace(/^test/, 'src')
  return execCommandTests.has(t) ? [src, 'src/exec-command.ts'] : src
}
