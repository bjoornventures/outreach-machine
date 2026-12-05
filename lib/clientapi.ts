// Client-safe fetch helpers (no server imports).

// When the 30-day session cookie expires or is rotated, every API call starts returning 401. The
// (dash) layout only checks auth on a full load, not on soft navigation, so without this the SPA
// keeps polling, 401 error objects land in state, and pages silently show empty/loading forever.
// A hard redirect to /login is the one place this is caught for every jget/jpost caller.
function redirectIfUnauthed(status: number): void {
  if (status === 401 && typeof window !== "undefined") window.location.assign("/login");
}

/** The hosted hub answers 202 {reason:"worker"} on routes that only run on the Mac. Surface it as an error. */
export function workerOnlyMessage(status: number, d: unknown): string | null {
  if (status !== 202) return null;
  const body = (d ?? {}) as { reason?: string; error?: string };
  if (body.reason !== "worker") return null;
  return body.error ?? "This runs on the Mac worker, not on the hosted hub. Open the hub on your Mac for this one.";
}

export async function jget<T = unknown>(url: string): Promise<T> {
  const r = await fetch(url);
  const d = await r.json().catch(() => ({}));
  const worker = workerOnlyMessage(r.status, d);
  if (worker) throw new Error(worker);
  if (!r.ok) {
    redirectIfUnauthed(r.status);
    throw new Error((d as { error?: string }).error ?? `GET ${url} failed (${r.status})`);
  }
  return d as T;
}

export async function jpost<T = unknown>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const d = await r.json().catch(() => ({}));
  const worker = workerOnlyMessage(r.status, d);
  if (worker) throw new Error(worker);
  if (!r.ok) {
    redirectIfUnauthed(r.status);
    throw new Error((d as { error?: string }).error ?? `POST ${url} failed (${r.status})`);
  }
  return d as T;
}
