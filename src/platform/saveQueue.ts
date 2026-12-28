import type { Library } from '../core/model'

type Commit = (library: Library) => Promise<void>
type Job = { library: Library; start?: () => void }

// Every snapshot is complete and immutable. Only the most recent unsent
// autosave matters, but an explicit removal must get its own transaction.
export function createSaveQueue(write: Commit, batchMs = 0) {
  let saved: Library | undefined
  let pending: Job | undefined
  let tail = Promise.resolve()

  function enqueue(library: Library, remove?: Commit) {
    if (!remove && pending) {
      pending.library = library
      return tail
    }
    if (remove) pending?.start?.()
    const job: Job = { library }
    // A fixed window combines rapid photo changes before cloning the
    // manifest. Continuous input never postpones this job's deadline.
    const delay = !remove && batchMs > 0 && library !== saved
      ? new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, batchMs)
          job.start = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      : undefined
    pending = remove ? undefined : job
    tail = tail.catch(() => {}).then(async () => {
      if (delay) await delay
      if (pending === job) pending = undefined
      const snapshot = job.library
      if (!remove && snapshot === saved) return
      await (remove ?? write)(snapshot)
      saved = snapshot
    })
    return tail
  }

  // A newer edit may arrive while the close/relocate request is waiting.
  async function flush() {
    for (;;) {
      pending?.start?.()
      const last = tail
      try {
        await last
      } catch (error) {
        if (last === tail) throw error
      }
      if (last === tail) return
    }
  }

  return {
    restored(library: Library) {
      saved = library
      return library
    },
    save: (library: Library) => enqueue(library),
    remove: (library: Library, commit = write) => enqueue(library, commit),
    flush,
  }
}
