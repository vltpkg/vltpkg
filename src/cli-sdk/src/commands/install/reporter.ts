import { emitter } from '@vltpkg/output'
import type { Events } from '@vltpkg/output'
import { Box, render, Text } from 'ink'
import type { Instance } from 'ink'
import Spinner from 'ink-spinner'
import {
  createElement as $,
  Fragment,
  useEffect,
  useState,
} from 'react'
import { ViewClass } from '../../view.ts'
import { asError } from '@vltpkg/types'
import type { InstallResult } from '../install.ts'
import { isSelfUpdateArgs } from '../../global-project.ts'
import { selfUpdateLines } from '../../self-update.ts'
import { persistedEntries } from '../../persist-spec-config.ts'
import { keptLine, savedLine } from '../../allow-query.ts'
import { linkLines } from '../../allow-skills.ts'
import { globalBinsLines } from '../../global.ts'
import { offerPathSetup } from '../../shell-setup/index.ts'

type Step = {
  state: 'waiting' | 'in_progress' | 'completed'
}

const labels: Record<Events['graphStep']['step'], string> = {
  build: 'resolving dependencies',
  actual: '',
  reify: 'extracting files',
}

const GraphStep = ({ text, step }: { text: string; step: Step }) => {
  if (step.state === 'waiting') {
    return $(Text, { color: 'gray' }, text)
  }
  if (step.state === 'in_progress') {
    return $(
      Text,
      { color: 'yellow' },
      text + ' ',
      $(Spinner, { type: 'dots' }),
    )
  }
  return $(Text, { color: 'green' }, text, ' ✓')
}

const App = ({ trailer }: { trailer?: string }) => {
  const [requests, setRequests] = useState(0)
  const [cacheHit, setCacheHit] = useState(0)

  const [steps, setSteps] = useState<
    Record<Events['graphStep']['step'], Step>
  >({
    build: {
      state: 'waiting',
    },
    actual: {
      state: 'waiting',
    },
    reify: {
      state: 'waiting',
    },
  })

  useEffect(() => {
    const updateRequests = ({ state }: Events['request']) => {
      if (state === 'start') {
        setRequests(p => p + 1)
      } else if (
        state === 'cache' ||
        state === 'stale' ||
        state === 'store'
      ) {
        setCacheHit(p => p + 1)
      }
    }
    emitter.on('request', updateRequests)
    return () => emitter.off('request', updateRequests)
  }, [])

  useEffect(() => {
    const update = ({ step, state }: Events['graphStep']) => {
      setSteps(p => ({
        ...p,
        [step]: {
          ...p[step],
          state: state === 'start' ? 'in_progress' : 'completed',
        },
      }))
    }
    emitter.on('graphStep', update)
    return () => emitter.off('graphStep', update)
  }, [])

  return $(
    Fragment,
    null,
    $(
      Box,
      null,
      ...(['build', 'actual', 'reify'] as const).map(
        (step, idx, list) => {
          const separator = idx === list.length - 1 ? '' : ' > '
          const label = labels[step]
          if (!label) return null
          return $(
            Text,
            { key: step },
            $(GraphStep, { text: label, step: steps[step] }),
            $(Text, { color: 'gray' }, separator),
          )
        },
      ),
    ),
    cacheHit > 0 ?
      $(Text, null, `${cacheHit} cache hit${cacheHit > 1 ? 's' : ''}`)
    : null,
    requests > 0 ?
      $(Text, null, `${requests} request${requests > 1 ? 's' : ''}`)
    : null,
    trailer ? $(Text, null, trailer) : null,
  )
}

export class InstallReporter extends ViewClass {
  #instance: Instance | null = null
  #plain = false

  start() {
    // Ink measures the terminal on every render, and when stdout has no
    // width or height (a pipe, a CI log) it does so by spawning `tput
    // cols` and `tput lines`: thousands of processes over one install.
    // Give a non-TTY stdout the 80x24 Ink would fall back to anyway, so
    // the output is the same and nothing is spawned.
    if (!process.stdout.isTTY) {
      // only a sane COLUMNS counts; -1 or Infinity would be truthy
      const cols = Number(process.env.COLUMNS)
      process.stdout.columns ||=
        Number.isInteger(cols) && cols > 0 ? cols : 80
      process.stdout.rows ||= 24
    }
    // npm may write to the terminal: no live view
    if (isSelfUpdateArgs(this.config)) {
      this.#plain = true
      return
    }
    this.#instance = render($(App))
  }

  async done(
    _result: Partial<InstallResult>,
    { time }: { time: number },
  ) {
    const { self } = _result
    let out = self && !_result.graph ? '' : `Done in ${time}ms`

    // prints a very complete message explaining users the next steps
    // in case there are packages to be built
    const g = _result.global ? ' -g' : ''
    if (_result.buildQueue?.length) {
      out += `\n\n📦 ${_result.buildQueue.length} packages have install scripts defined & were not fully built\n`
      out += `🔎 Run \`vlt query${g} :scripts\` to list them\n`
      out += `🔨 Run \`vlt build${g}\` to run all required scripts to build installed packages.\n`
    }
    if (self) {
      for (const l of selfUpdateLines(self)) out += out ? `\n${l}` : l
    }
    if (_result.global) {
      // the self-update line says why
      const bins =
        self?.status === 'updated' && self.case === 'bootstrap' ?
          { ..._result.global, notWritable: undefined }
        : _result.global
      for (const l of globalBinsLines(bins)) out += `\n${l}`
    }
    const skills = linkLines(_result.skills)
    if (skills.length) out += `\n${skills.join('\n')}\n`
    const saved = _result.persistedConfig
    if (saved) {
      for (const e of persistedEntries(saved.values)) {
        out += `\nSaved ${e} to ${saved.which} vlt.json`
      }
    }
    const migrated = _result.migratedWorkspaces
    if (migrated?.source) {
      out += `\nSaved workspaces from ${migrated.source} to vlt.json`
    }
    if (migrated?.specs) {
      const n = migrated.specs.length
      const files = [
        ...new Set(
          migrated.specs.map(m =>
            m.importer === '.' ?
              'package.json'
            : `${m.importer}/package.json`,
          ),
        ),
      ]
      out += `\nRewrote ${n} workspace reference${n === 1 ? '' : 's'} to workspace:* in ${files.join(', ')}`
    }
    for (const [key, a] of [
      ['allow-skills', _result.allowSkills],
      ['allow-scripts', _result.allowScripts],
    ] as const) {
      if (a?.stored) out += `\n${keptLine(key, a.stored)}`
      else if (a) out += `\n${savedLine(key, a.query, 'project')}`
    }
    // failed: npm already said why
    if (!out) return undefined
    if (this.#plain) this.#instance = render($(Text, null, out))
    else this.#instance?.rerender($(App, { trailer: out }))
    if (_result.global) {
      await offerPathSetup(_result.global, {
        globalDir: this.config.projectRoot,
        yes: !!this.config.get('yes'),
        noModifyPath: !!this.config.get('no-modify-path'),
        // ink owns the terminal until unmounted
        beforeOutput: () => {
          this.#instance?.unmount()
          this.#instance = null
        },
      })
    }
    // later output (update notice) must land below, not above the view
    this.#instance?.unmount()
    this.#instance = null
    return undefined
  }

  error(err: unknown) {
    this.#instance?.unmount(asError(err))
  }
}
