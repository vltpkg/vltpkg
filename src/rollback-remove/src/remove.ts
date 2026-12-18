import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { rimraf } from 'rimraf'

export const __CODE_SPLIT_SCRIPT_NAME = import.meta.filename

const isMain = (path?: string) =>
  path === __CODE_SPLIT_SCRIPT_NAME ||
  path === pathToFileURL(__CODE_SPLIT_SCRIPT_NAME).toString()

// This is run as a background process, with the path of a file that
// lists the paths to be removed, `\0`-separated. The list file is
// removed with them.
const main = async (list?: string) => {
  if (!list) return
  const paths = await readFile(list, 'utf8').then(
    s => s.split('\0').filter(i => !!i),
    () => [],
  )
  await rimraf([...paths, list])
}

if (isMain(process.argv[1])) {
  await main(process.argv[2])
}
