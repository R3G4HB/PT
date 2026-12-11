import { useState, type FormEvent } from "react";
import { supabase } from "../auth";

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError("");
    if (!supabase) { setError("Authentication is not configured. Check the Vercel environment variables."); return; }
    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) setError(error.message);
  };
  return <main className="mx-auto flex min-h-screen max-w-sm items-center px-4">
    <form onSubmit={submit} className="w-full rounded-2xl border border-line bg-surface p-6 shadow-sm">
      <h1 className="text-xl font-semibold">Portfolio Tracker</h1>
      <p className="mb-6 mt-1 text-sm text-muted">Sign in to access your private portfolio.</p>
      <label className="mb-1 block text-sm font-medium">Email</label>
      <input className="mb-4 w-full rounded-lg border border-line bg-transparent px-3 py-2" type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)} />
      <label className="mb-1 block text-sm font-medium">Password</label>
      <input className="mb-4 w-full rounded-lg border border-line bg-transparent px-3 py-2" type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} />
      {error && <p className="mb-3 text-sm text-loss">{error}</p>}
      <button disabled={busy} className="w-full rounded-lg bg-accent px-4 py-2 font-medium text-white disabled:opacity-50">{busy ? "Signing in…" : "Sign in"}</button>
    </form>
  </main>;
}
