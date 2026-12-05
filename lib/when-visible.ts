/**
 * Wrap a polling callback so it does nothing while the tab is hidden.
 *
 * Every live view here polls on a few-second interval, and those intervals kept firing in
 * background tabs — a dashboard left open all day made thousands of Supabase reads nobody was
 * looking at. Combined with the 4s durable-job poller that was the bulk of the project's egress.
 *
 * The next tick after the tab regains focus catches up, so nothing is lost — an idle tab just
 * stops paying for updates it isn't rendering.
 */
export function whenVisible<A extends unknown[]>(fn: (...args: A) => void) {
  return (...args: A) => {
    if (typeof document !== "undefined" && document.hidden) return;
    fn(...args);
  };
}
