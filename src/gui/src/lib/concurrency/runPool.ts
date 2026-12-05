// Tiny bounded-concurrency worker pool — keeps at most `limit` workers in
// flight over `items`, in order. Used by the bulk admin-account import to
// overlap per-account latency (the TAP step can wait out directory
// replication) without flooding Graph with hundreds of parallel writes.
//
// The worker must handle its own errors: a rejection from `worker` propagates
// out of runPool and aborts the run. Callers that want one bad item not to
// stop the rest (the bulk run does) must catch inside the worker.

export async function runPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const workers = Math.max(1, Math.min(limit, items.length));
  const runners = Array.from({ length: workers }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}
