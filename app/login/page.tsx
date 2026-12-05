"use client";

import { useState } from "react";
import { Lock } from "lucide-react";
import { Button, Input } from "@/components/hub";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setWorking(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? "Wrong password");
      }
      window.location.href = "/today";
    } catch (e) {
      setError(e instanceof Error ? e.message : "Wrong password");
    } finally {
      setWorking(false);
    }
  }

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
      <form onSubmit={submit} className="panel fade-up" style={{ width: "min(380px, 100%)", padding: 30, display: "flex", flexDirection: "column", gap: 18 }}>
        <div className="brand" style={{ padding: 0 }}>
          <div className="mark">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/bv-mark.svg" alt="" style={{ borderRadius: 0 }} />
            <span><b>BJRN—VNTRS™</b><small>Hub</small></span>
          </div>
        </div>
        <div>
          <h1 className="display" style={{ fontSize: 26, margin: 0 }}>Welcome back</h1>
          <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>The hub password, then you are in.</p>
        </div>
        <label className="field">
          <span>Password</span>
          <Input type="password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <div className="banner bad" role="alert" style={{ margin: 0 }}>{error}</div>}
        <Button type="submit" variant="primary" disabled={working || !password}>
          <Lock /> {working ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </main>
  );
}
