import { basename } from 'node:path'
import { parentPort } from 'node:worker_threads'
import type { LinkJob, LinkReply } from '../../src/link-worker.ts'

// A stand-in link worker, to drive the pool's bail and failure
// handling. The basename of the job's target selects the behaviour:
//   'bail'         -> bail
//   'split'        -> split, then every part and the finish succeed
//   'bail-part'    -> split, then the parts bail
//   'bail-finish'  -> split, then the finish bails
//   'hang'         -> never reply, so the job is held until close()
//   'crash'        -> throw, which the worker reports as an 'error'
//   'exit'         -> exit the thread, which arrives as an 'exit'
//   anything else  -> a store miss
// With STUB_LINK_WORKER_BOOT=exit it exits before taking any job.
const info = {
  how: 'link',
  normalized: false,
  bindingGyp: false,
  scripts: false,
} as const
const port = parentPort
if (port) {
  if (process.env.STUB_LINK_WORKER_BOOT === 'exit') process.exit(1)
  const reply = (r: LinkReply) => port.postMessage(r)
  port.on('message', (job: LinkJob) => {
    const how = basename(job.target)
    if (how === 'hang') return
    if (how === 'crash') throw new Error('worker boom')
    if (how === 'exit') return process.exit(1)
    if (how === 'bail') return reply({ bail: true })
    if (how === 'split' || how.startsWith('bail-')) {
      if (job.kind === 'link') return reply({ split: { info } })
      if (how === 'bail-' + job.kind) return reply({ bail: true })
      return reply({ done: true })
    }
    reply({ result: false })
  })
}
