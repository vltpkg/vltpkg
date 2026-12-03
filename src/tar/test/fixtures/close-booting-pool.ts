import { PlacementPool } from '../../src/placement-pool.ts'

// Nothing else is on the event loop. The workers boot and post 'ready'
// while this thread is blocked, so close() terminates them with their
// 'ready' still unread.
const pool = new PlacementPool(2)
void pool.warm(100)
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000)
await pool.close()
