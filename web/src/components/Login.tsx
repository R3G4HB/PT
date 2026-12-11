import { useState } from "react";
import { supabase } from "../auth";

export function Login() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const signInWithGoogle = async () => {
    setError("");
    if (!supabase) {
      setError("Authentication is not configured. Check the Vercel environment variables.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin },
    });
    if (error) {
      setBusy(false);
      setError(error.message);
    }
    // On success Supabase redirects the browser to Google; keep the busy state until navigation.
  };

  return <main className="mx-auto flex min-h-screen max-w-sm items-center px-4">
    <section className="w-full rounded-2xl border border-line bg-surface p-6 shadow-sm">
      <h1 className="text-xl font-semibold">Portfolio Tracker</h1>
      <p className="mb-6 mt-1 text-sm text-muted">Sign in with your Google account to access your private portfolio.</p>
      {error && <p role="alert" className="mb-3 text-sm text-loss">{error}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={signInWithGoogle}
        className="w-full rounded-lg bg-accent px-4 py-2 font-medium text-white disabled:opacity-50"
      >
        {busy ? "Redirecting to Google…" : "Continue with Google"}
      </button>
    </section>
  </main>;
}
