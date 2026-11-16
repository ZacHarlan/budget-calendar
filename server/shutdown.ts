/**
 * Waits for background work to finish — a sync's categorizing stores
 * answers already paid for — but never longer than `graceMs`, so a stuck
 * request cannot hold the server open. Resolves true when everything
 * finished, false when the grace period ran out first.
 */
export async function drain(work: Promise<unknown>[], graceMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), graceMs);
  });
  const finished = Promise.allSettled(work).then(() => true as const);
  try {
    return await Promise.race([finished, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
