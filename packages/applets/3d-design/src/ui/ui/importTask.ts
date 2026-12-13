/** A replacement import owns the surface's pending result. Cancellation prevents stale commit and
 * reaches the host fetch; it does not claim to kill compute already accepted by the remote service. */
export function importTasks(documentId: () => string) {
  let active: AbortController | undefined;
  return {
    begin() {
      active?.abort();
      const controller = new AbortController(),
        destination = documentId();
      active = controller;
      return {
        signal: controller.signal,
        current: () =>
          active === controller && !controller.signal.aborted && documentId() === destination,
      };
    },
    cancel() {
      active?.abort();
      active = undefined;
    },
  };
}
