import "server-only";
import { admin, LAPTOP, mesh, NEURONS } from "./server";

// Pulls the mesh into Supabase. Every ledger row comes from /v1/ledger,
// keyed on (source_neuron, mesh_id), so running it again never double counts.

type MeshNeuron = { id: string; device?: string; status?: string; layers?: string; tier?: string };
type MeshTx = {
  id: string; kind: "stream" | "compute" | "received"; from: string; to: string; dopa: number;
  gen_id?: string; play_id?: string; song_id?: string; tokens?: number | null;
};
type Song = { id: string; title: string; artist: string };

export type BridgeResult = {
  online: boolean;
  health?: unknown;
  neurons: number;
  inserted: number;
  errors: string[];
};

let running: Promise<BridgeResult> | null = null;

export function pull(): Promise<BridgeResult> {
  // one pull at a time; callers during a pull share its result
  if (!running) running = doPull()
    .catch((e): BridgeResult => ({ online: false, neurons: 0, inserted: 0, errors: [(e as Error).message] }))
    .finally(() => { running = null; });
  return running;
}

async function json<T>(p: Promise<Response>): Promise<T> {
  const r = await p;
  if (!r.ok) throw new Error(`${r.status} ${await r.text().catch(() => "")}`.slice(0, 200));
  return r.json() as Promise<T>;
}

async function doPull(): Promise<BridgeResult> {
  const out: BridgeResult = { online: false, neurons: 0, inserted: 0, errors: [] };
  if (!LAPTOP) {
    out.errors.push("MESH_LAPTOP_URL / MESH_LAPTOP_TOKEN not set");
    return out;
  }

  // health + neurons (laptop)
  try {
    out.health = await json(mesh(LAPTOP, "/health"));
    out.online = true;
  } catch (e) {
    out.errors.push(`mesh offline: check Tailscale (${(e as Error).message})`);
    return out;
  }

  try {
    const { neurons } = await json<{ neurons: MeshNeuron[] }>(mesh(LAPTOP, "/neurons"));
    out.neurons = neurons.length;
    if (neurons.length) {
      const { error } = await admin().from("neurons").upsert(
        neurons.map((n) => ({
          id: n.id, device: n.device ?? null, status: n.status ?? null,
          layers: n.layers ?? null, tier: n.tier ?? null, last_seen: new Date().toISOString(),
        })),
      );
      if (error) out.errors.push(`neurons: ${error.message}`);
      // genesis: 1000 from mint to every non-phone neuron, once
      const big = neurons.filter((n) => n.tier !== "browser").map((n) => n.id);
      out.inserted += await insertNew(
        big.map((id) => ({
          kind: "genesis", from_address: "mint", to_address: id, amount: 1000,
          memo: "genesis", source_neuron: id, mesh_id: "genesis",
        })),
        out,
      );
    }
  } catch (e) {
    out.errors.push(`neurons: ${(e as Error).message}`);
  }

  // songs: Supabase rows first, the mesh's list fills gaps
  const songs = new Map<string, Song>();
  try {
    const { songs: ms } = await json<{ songs: Song[] }>(mesh(LAPTOP, "/songs"));
    ms.forEach((s) => songs.set(s.id, s));
  } catch { /* the Supabase rows are enough */ }
  const { data: dbSongs } = await admin().from("songs").select("id,title,artist");
  (dbSongs ?? []).forEach((s) => songs.set(s.id, s));

  // plays requested from the public page: book each on the mesh (a few per pull, recent only)
  try {
    const since = new Date(Date.now() - 2 * 60_000).toISOString();
    const { data: reqs } = await admin().from("play_requests").select("id,song_id")
      .eq("status", "pending").gte("created_at", since).order("id").limit(3);
    for (const r of reqs ?? []) {
      try {
        const res = await mesh(LAPTOP, "/stream", { method: "POST", body: JSON.stringify({ song_id: r.song_id }) }, 8000);
        const body = await res.json();
        await admin().from("play_requests").update(res.ok
          ? { status: "paid", play_id: body.play_id }
          : { status: "failed", error: String(body?.detail ?? res.status) }).eq("id", r.id);
      } catch (e) {
        await admin().from("play_requests").update({ status: "failed", error: (e as Error).message }).eq("id", r.id);
      }
    }
    // anything older than 2 minutes is dropped, so a flood can't replay later
    await admin().from("play_requests").update({ status: "expired" }).eq("status", "pending").lt("created_at", since);
  } catch (e) {
    out.errors.push(`play requests: ${(e as Error).message}`);
  }

  // ledgers from every neuron we have a token for
  for (const n of NEURONS) {
    try {
      const { transactions } = await json<{ transactions: MeshTx[] }>(mesh(n, "/ledger?limit=500"));
      const rows = transactions
        .filter((t) => (t.kind === "stream" || t.kind === "compute") && t.dopa > 0)
        .sort((a, b) => Number(a.id) - Number(b.id)) // oldest first, so slots go up in order
        .map((t) => {
          if (t.kind === "stream") {
            const song = songs.get(t.song_id ?? "");
            return {
              kind: "stream", from_address: "mint",
              to_address: t.to === "creator" ? song?.artist ?? "creator" : t.to,
              amount: t.dopa, memo: `${song?.title ?? t.song_id} · ${t.play_id}`,
              source_neuron: n.name, mesh_id: t.id,
            };
          }
          return {
            kind: "compute", from_address: t.from, to_address: t.to, amount: t.dopa,
            memo: `answer ${t.gen_id ?? ""}${t.tokens ? ` · ${t.tokens} words` : ""}`,
            source_neuron: n.name, mesh_id: t.id,
          };
        });
      out.inserted += await insertNew(rows, out);
    } catch (e) {
      out.errors.push(`${n.name} ledger: ${(e as Error).message}`);
    }
  }
  return out;
}

type TxRow = {
  kind: string; from_address: string; to_address: string; amount: number;
  memo: string; source_neuron: string; mesh_id: string;
};

// Insert only rows not already there (checked first so slots stay gapless).
async function insertNew(rows: TxRow[], out: BridgeResult): Promise<number> {
  if (!rows.length) return 0;
  const bySource = new Map<string, TxRow[]>();
  rows.forEach((r) => bySource.set(r.source_neuron, [...(bySource.get(r.source_neuron) ?? []), r]));
  let n = 0;
  for (const [source, list] of bySource) {
    const { data, error } = await admin().from("transactions").select("mesh_id")
      .eq("source_neuron", source).in("mesh_id", list.map((r) => r.mesh_id));
    if (error) { out.errors.push(`check: ${error.message}`); continue; }
    const have = new Set((data ?? []).map((d) => d.mesh_id));
    const fresh = list.filter((r) => !have.has(r.mesh_id));
    if (!fresh.length) continue;
    const { error: e2 } = await admin().from("transactions")
      .upsert(fresh, { onConflict: "source_neuron,mesh_id", ignoreDuplicates: true });
    if (e2) out.errors.push(`insert: ${e2.message}`);
    else n += fresh.length;
  }
  return n;
}
