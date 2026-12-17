"use client";

import { useEffect, useState } from "react";
import { ensureAnonSession } from "@/lib/supabase";

export function AuthStatus() {
  const [state, setState] = useState<{ userId?: string; error?: string }>({});

  useEffect(() => {
    ensureAnonSession()
      .then((userId) => setState({ userId }))
      .catch((e: Error) => setState({ error: e.message }));
  }, []);

  if (state.error) return <p className="text-sm text-red-600">Auth error: {state.error}</p>;
  if (!state.userId) return <p className="text-sm text-neutral-500">Signing in…</p>;
  return (
    <p className="text-sm text-neutral-500">
      Signed in anonymously as <code className="font-mono">{state.userId.slice(0, 8)}</code>
    </p>
  );
}
