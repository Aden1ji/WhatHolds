import type { Metadata } from "next";
import { RunView } from "@/components/run/RunView";

type Params = Promise<{ id: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  return { title: id === "demo" ? "Demo run · AGENTS.md Jenga" : `Run ${id.slice(0, 8)} · AGENTS.md Jenga` };
}

export default async function RunPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { id } = await params;
  const sp = await searchParams;
  const mockParam = Array.isArray(sp.mock) ? sp.mock[0] : sp.mock;
  const mock = id === "demo" || mockParam === "1" || mockParam === "true";
  const autostart = (Array.isArray(sp.autostart) ? sp.autostart[0] : sp.autostart) === "1";
  return <RunView runId={id} mock={mock} autostart={autostart && !mock} />;
}
