"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabase } from "@/lib/supabase";
import { runChannel, STEP_EVENT, type StepEvent } from "@/lib/contract";

/**
 * One shared channel per run topic (`run:${run_id}`) per browser tab.
 * Runner publishes via publishStep(); UI listens via onStep()/onPresence().
 * Local listeners get the event immediately (self broadcast is off, so a tab
 * never sees its own event twice). Presence counts every tab on the topic.
 */

type StepListener = (ev: StepEvent) => void;
type PresenceListener = (watching: number) => void;

interface Entry {
  channel: RealtimeChannel;
  ready: Promise<void>;
  step: Set<StepListener>;
  presence: Set<PresenceListener>;
  watching: number;
  refs: number;
}

const entries = new Map<string, Entry>();

function acquire(run_id: string): Entry {
  const topic = runChannel(run_id);
  const e = entries.get(topic);
  if (e) {
    e.refs++;
    return e;
  }
  const channel = getSupabase().channel(topic, {
    config: { broadcast: { self: false, ack: false }, presence: { key: crypto.randomUUID() } },
  });
  const entry: Entry = {
    channel,
    ready: Promise.resolve(),
    step: new Set(),
    presence: new Set(),
    watching: 0,
    refs: 1,
  };
  channel
    .on("broadcast", { event: STEP_EVENT }, ({ payload }) => {
      entry.step.forEach((l) => l(payload as StepEvent));
    })
    .on("presence", { event: "sync" }, () => {
      entry.watching = Object.keys(channel.presenceState()).length;
      entry.presence.forEach((l) => l(entry.watching));
    });
  entry.ready = new Promise<void>((resolve) => {
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        void channel.track({ joined_at: new Date().toISOString() });
        resolve();
      }
    });
  });
  entries.set(topic, entry);
  return entry;
}

function release(run_id: string) {
  const topic = runChannel(run_id);
  const e = entries.get(topic);
  if (!e) return;
  if (--e.refs <= 0) {
    entries.delete(topic);
    void getSupabase().removeChannel(e.channel);
  }
}

/** Subscribe to step events for a run. Returns an unsubscribe function. */
export function onStep(run_id: string, cb: StepListener): () => void {
  const e = acquire(run_id);
  e.step.add(cb);
  return () => {
    e.step.delete(cb);
    release(run_id);
  };
}

/** Subscribe to the "N watching" presence count. Returns an unsubscribe function. */
export function onPresence(run_id: string, cb: PresenceListener): () => void {
  const e = acquire(run_id);
  e.presence.add(cb);
  cb(e.watching);
  return () => {
    e.presence.delete(cb);
    release(run_id);
  };
}

/** Deliver to local listeners now, and broadcast to other tabs/viewers. */
export async function publishStep(ev: StepEvent): Promise<void> {
  const e = acquire(ev.run_id);
  try {
    e.step.forEach((l) => l(ev));
    await e.ready;
    await e.channel.send({ type: "broadcast", event: STEP_EVENT, payload: ev });
  } finally {
    release(ev.run_id);
  }
}
