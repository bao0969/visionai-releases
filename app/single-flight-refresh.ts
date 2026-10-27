/** Polls share one bounded request; no timer tick queues another network call. */
export function singleFlightRefresh(operation: () => Promise<void>): (fresh?: boolean) => Promise<void> {
  let pending: Promise<void> | null = null;
  return function refresh(fresh = false): Promise<void> {
    if (pending) return fresh ? pending.then(() => refresh(), () => refresh()) : pending;
    const attempt = Promise.resolve().then(operation).finally(() => {
      if (pending === attempt) pending = null;
    });
    pending = attempt;
    return attempt;
  };
}
