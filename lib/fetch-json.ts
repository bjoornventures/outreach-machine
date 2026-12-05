// Shared client-side fetch wrapper. Every dashboard load/write path goes through
// this so failures are loud instead of silent:
//  - 401 (session expired / logged out in another tab) → hard redirect to /login.
//    Without this the SPA keeps polling, error objects land in array state, and
//    the app white-screens with no hint to re-login.
//  - non-2xx → throws ApiError carrying the server's { error } message.
//  - fetchArray never lets a non-array (e.g. an error object) reach array state.

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function fetchJson<T = unknown>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  const res = await fetch(input, init);
  if (res.status === 401) {
    if (typeof window !== "undefined") window.location.assign("/login");
    throw new ApiError("Session expired — redirecting to login", 401);
  }
  let body: unknown = null;
  try { body = await res.json(); } catch { /* empty or non-JSON body */ }
  // The hosted hub answers 202 {reason:"worker"} where only the Mac can act. That is not data.
  if (res.status === 202 && body && typeof body === "object" && (body as { reason?: string }).reason === "worker") {
    const msg = (body as { error?: string }).error ?? "This runs on the Mac worker, not on the hosted hub.";
    throw new ApiError(msg, 202);
  }
  if (!res.ok) {
    const msg = body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string"
      ? (body as { error: string }).error
      : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }
  return body as T;
}

// For endpoints that return a list: guarantees an array even if the server
// misbehaves, so `.filter is not a function` render crashes are impossible.
export async function fetchArray<T = unknown>(input: RequestInfo | URL, init?: RequestInit): Promise<T[]> {
  const data = await fetchJson<unknown>(input, init);
  return Array.isArray(data) ? (data as T[]) : [];
}
