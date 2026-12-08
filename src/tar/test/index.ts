import t from 'tap'
import * as unpack from '../src/unpack.ts'
import * as readEntries from '../src/read-entries.ts'
import * as gitArchiveCommit from '../src/git-archive-commit.ts'
import * as clonefile from '../src/clonefile.ts'
import * as linkTree from '../src/link-tree.ts'
import * as placementPool from '../src/placement-pool.ts'
import * as pool from '../src/pool.ts'
import * as storeEntry from '../src/store-entry.ts'
import * as storeIndex from '../src/store-index.ts'
import * as index from '../src/index.ts'

t.strictSame(
  index,
  Object.assign(Object.create(null), {
    unpack: unpack.unpack,
    unpackToStoreSync: unpack.unpackToStoreSync,
    readEntries: readEntries.readEntries,
    gitArchiveCommit: gitArchiveCommit.gitArchiveCommit,
    cloneAvailable: clonefile.cloneAvailable,
    ...linkTree,
    ...placementPool,
    ...pool,
    ...storeEntry,
    readStoreIndex: storeIndex.readStoreIndex,
    storeIndexPath: storeIndex.storeIndexPath,
  }),
)
