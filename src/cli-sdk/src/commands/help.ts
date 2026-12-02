import { error } from '@vltpkg/error-cause'
import { commandUsage } from '../config/usage.ts'
import type { CommandFn, CommandUsage } from '../load-command.ts'
import { loadCommand } from '../load-command.ts'
import { commands, getCommand } from '../config/definition.ts'
import {
  commandMarkdownHelp,
  generateDefaultHelp,
  generateFullHelp,
  generateMarkdownHelp,
} from '../custom-help.ts'

export const usage: CommandUsage = () =>
  commandUsage({
    command: 'help',
    usage: '[<command>]',
    description:
      'Print the full help output for the CLI, or help for a specific command',
    examples: {
      '': { description: 'Show general CLI help' },
      install: { description: 'Show help for the install command' },
      run: { description: 'Show help for the run command' },
    },
    options: {
      all: {
        description: 'Show all commands, bins, and flags.',
      },
    },
  })

export const command: CommandFn<string> = async conf => {
  const markdown = conf.values.view === 'markdown'

  // If no positional arguments, show general help
  if (conf.positionals.length === 0) {
    // the markdown view lists every command, with or without --all
    if (markdown) return generateMarkdownHelp()

    // Check for color support (prefer explicit config, fall back to TTY detection)
    const colors = conf.values.color ?? process.stdout.isTTY

    // Use full custom help if --all flag is set
    if (conf.values.all) {
      return generateFullHelp(colors)
    }
    return generateDefaultHelp(colors)
  }

  // Get the command name from the first positional argument
  const cmdName = conf.positionals[0]
  const canonicalCmd = getCommand(cmdName)

  if (!canonicalCmd) {
    throw error('Unknown command', {
      found: cmdName,
      code: 'EUSAGE',
      validOptions: [...new Set(Object.values(commands))],
    })
  }

  const command = await loadCommand(canonicalCmd)
  return markdown ?
      commandMarkdownHelp(command.usage)
    : command.usage().usage()
}
