// Process-wide concurrency gates for heavy local work. The dev server is a single
// Node process, so these module-level semaphores cap how many heavy subprocesses
// run at once ACROSS every route — preventing the unbounded `claude -p` / Whisper /
// ffmpeg fan-out that thrashes the machine when several operations run together.

export interface Semaphore {
  /** Run `fn` once a slot is free; releases the slot when it settles. */
  run<T>(fn: () => Promise<T>): Promise<T>;
  /** Manual acquire — pair with release() in a finally. For generators/streams. */
  acquire(): Promise<void>;
  release(): void;
}

export function makeSemaphore(max: number): Semaphore {
  let active = 0;
  const queue: Array<() => void> = [];
  const acquire = (): Promise<void> =>
    new Promise((res) => {
      const start = () => { active++; res(); };
      if (active < max) start();
      else queue.push(start);
    });
  const release = (): void => {
    active--;
    if (queue.length && active < max) queue.shift()!();
  };
  const run = async <T>(fn: () => Promise<T>): Promise<T> => {
    await acquire();
    try { return await fn(); }
    finally { release(); }
  };
  return { run, acquire, release };
}

// Max simultaneous `claude -p` headless calls (each ~200MB + possible MCP/Chromium).
export const claudeSem = makeSemaphore(2);
// Max simultaneous transcription jobs (yt-dlp + Whisper + ffmpeg — CPU-bound).
export const transcribeSem = makeSemaphore(2);
