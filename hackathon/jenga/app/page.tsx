import Link from "next/link";
import { AuthStatus } from "@/components/AuthStatus";
import { RunBuilder } from "@/components/home/RunBuilder";

export default function Home() {
  return (
    <main className="relative min-h-dvh overflow-x-hidden px-4 py-10 md:px-8">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgb(62_207_142/0.12),transparent_55%)]"
      />
      <div className="relative mx-auto flex max-w-7xl flex-col gap-8">
        <header className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="text-[1rem] font-bold uppercase tracking-[0.2em] text-accent">Supabase Build Day</p>
            <h1 className="mt-2 text-[clamp(2.6rem,5.5vw,4.4rem)] font-extrabold leading-[0.95] tracking-tight">
              AGENTS.md Jenga
            </h1>
            <p className="mt-4 max-w-[46ch] text-[clamp(1.15rem,1.8vw,1.45rem)] leading-snug text-muted">
              Pull bricks out of your AGENTS.md until it&rsquo;s lean, while Postgres blocks the attacks.
            </p>
          </div>
          <div className="flex flex-col items-start gap-3 md:items-end">
            <Link
              href="/run/demo"
              className="inline-flex items-center gap-2 rounded-xl border border-line-2 px-5 py-3 text-[1.05rem] font-semibold hover:border-muted"
            >
              Watch the mock demo <span aria-hidden>→</span>
            </Link>
            <AuthStatus />
          </div>
        </header>
        <RunBuilder />
      </div>
    </main>
  );
}
