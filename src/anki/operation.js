/**
 * operation.js — one package import operation at a time on the Anki screen.
 *
 * A file read + preview is asynchronous, and the user may pick another file
 * before the first preview finishes. Each read takes a token; only the latest
 * token may publish its operation, and the confirm button acts on the
 * operation object it was built from, never on mutable screen state.
 *
 *   const operations = createOperationQueue();
 *   const token = operations.begin();
 *   ... await read/preview ...
 *   const op = operations.accept(token, { result, preview, name, target });
 *   if (!op) return;              // a newer read won: discard this one
 *   if (operations.current() !== op) return;   // a newer preview replaced it
 */

export function createOperationQueue() {
  let seq = 0;
  let current = null;
  return {
    /** Starts one read; older tokens stop being accepted. */
    begin() {
      seq += 1;
      return seq;
    },
    /** True while this token is still the newest read. */
    isCurrent(token) {
      return token === seq;
    },
    /** Publishes an operation only if no newer read started meanwhile. */
    accept(token, operation) {
      if (token !== seq) return null;
      current = operation;
      return operation;
    },
    /** The operation the visible preview and its button belong to. */
    current() {
      return current;
    },
    clear() {
      current = null;
    },
  };
}
