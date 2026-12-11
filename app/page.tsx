"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, type Account, type NeuronRow, type Song, type Tx } from "@/lib/supabase";

const VIEW_ONLY = !!process.env.NEXT_PUBLIC_VIEW_ONLY;
const PALETTE = ["#a78bfa", "#34d399", "#f472b6", "#60a5fa", "#fbbf24", "#f87171", "#2dd4bf"];

const fmt = (n: number) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const shortSig = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

type Split = { to: string; dopa: number };
type Health = { online: boolean; health?: { model?: string; neurons_up?: number }; errors: string[] };

export default function Home() {
  const [songs, setSongs] = useState<Song[]>([]);
  const [songIdx, setSongIdx] = useState(0);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [neurons, setNeurons] = useState<NeuronRow[]>([]);
  const [status, setStatus] = useState<Health | null>(null);

  // ── initial load + Realtime ─────────────────────────────────────
  const loadAll = useCallback(async () => {
    const [s, a, t, n] = await Promise.all([
      supabase.from("songs").select("*").order("created_at"),
      supabase.from("accounts").select("*"),
      supabase.from("transactions").select("*").order("slot", { ascending: false }).limit(40),
      supabase.from("neurons").select("*").order("id"),
    ]);
    if (s.data) setSongs(s.data);
    if (a.data) setAccounts(a.data);
    if (t.data) setTxs(t.data);
    if (n.data) setNeurons(n.data);
  }, []);

  useEffect(() => {
    loadAll();
    const ch = supabase
      .channel("ledger")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "transactions" }, (p) =>
        setTxs((prev) => [p.new as Tx, ...prev.filter((x) => x.signature !== (p.new as Tx).signature)].slice(0, 40)))
      .on("postgres_changes", { event: "*", schema: "public", table: "accounts" }, (p) => {
        const row = p.new as Account;
        if (!row?.address) return;
        setAccounts((prev) => [...prev.filter((x) => x.address !== row.address), row]);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "neurons" }, (p) => {
        const row = p.new as NeuronRow;
        if (!row?.id) return;
        setNeurons((prev) => [...prev.filter((x) => x.id !== row.id), row].sort((a, b) => a.id.localeCompare(b.id)));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "songs" }, () => loadAll())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [loadAll]);

  // ── the bridge timer (presenter only) ───────────────────────────
  const bridge = useCallback(async () => {
    try {
      const r = await fetch("/api/bridge", { cache: "no-store" });
      setStatus(await r.json());
    } catch {
      setStatus({ online: false, errors: ["console server not reachable"] });
    }
  }, []);
  useEffect(() => {
    if (VIEW_ONLY) return;
    bridge();
    const t = setInterval(bridge, 3000);
    return () => clearInterval(t);
  }, [bridge]);

  const song = songs[songIdx];
  const creator = useMemo(
    () => accounts.find((a) => song && a.address === song.artist) ?? accounts.find((a) => a.kind === "creator"),
    [accounts, song]);
  const plays = useMemo(() => {
    const s = new Set(txs.filter((t) => t.kind === "stream").map((t) => t.memo?.split(" · ")[1]));
    return s.size;
  }, [txs]);
  const others = accounts
    .filter((a) => a.kind !== "mint" && a.address !== creator?.address)
    .sort((a, b) => Number(b.balance) - Number(a.balance));

  const colors = useMemo(() => {
    const m = new Map<string, string>();
    neurons.forEach((n, i) => m.set(n.id, PALETTE[i % PALETTE.length]));
    return m;
  }, [neurons]);

  return (
    <main className="min-h-screen bg-neutral-950 text-neutral-100 p-6 md:p-10 space-y-8">
      <header className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="text-4xl md:text-5xl font-black tracking-tight">Theta <span className="text-violet-400">on INGRVM</span></h1>
          <p className="text-neutral-400 mt-1">Every play pays the artist and the devices hosting the song. Live.</p>
        </div>
        {!VIEW_ONLY && <MeshBadge status={status} />}
      </header>

      <section className="grid lg:grid-cols-[1.4fr_1fr] gap-6">
        <Player songs={songs} idx={songIdx} setIdx={setSongIdx} onPlayed={bridge} />
        <div className="rounded-3xl bg-gradient-to-br from-violet-600/30 to-fuchsia-600/10 border border-violet-500/30 p-8 flex flex-col justify-center">
          <div className="text-neutral-300 text-lg">{creator?.address ?? song?.artist ?? "Artist"} has earned</div>
          <div className="text-7xl md:text-8xl font-black tabular-nums mt-2">{fmt(creator?.balance ?? 0)}</div>
          <div className="text-2xl text-violet-300 font-semibold">DOPA</div>
          <div className="text-neutral-400 mt-4">{plays} play{plays === 1 ? "" : "s"} on the ledger</div>
        </div>
      </section>

      <section>
        <h2 className="text-xl font-bold mb-3 text-neutral-300">Balances</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3">
          {others.map((a) => (
            <div key={a.address} className="rounded-2xl bg-neutral-900 border border-neutral-800 p-4">
              <div className="text-sm text-neutral-400 truncate">{a.address} <span className="text-neutral-600">· {a.kind}</span></div>
              <div className="text-3xl font-black tabular-nums" style={{ color: colors.get(a.address) }}>{fmt(a.balance)}</div>
            </div>
          ))}
          {!others.length && <div className="text-neutral-500">No accounts yet. They appear as the mesh pays.</div>}
        </div>
      </section>

      <section className="grid lg:grid-cols-[1.4fr_1fr] gap-6">
        <Feed txs={txs} />
        <div className="space-y-6">
          <Neurons neurons={neurons} colors={colors} />
          {!VIEW_ONLY && <Ask colors={colors} onDone={bridge} />}
        </div>
      </section>
    </main>
  );
}

function MeshBadge({ status }: { status: Health | null }) {
  if (!status) return <div className="text-neutral-500">connecting…</div>;
  if (!status.online)
    return <div className="rounded-full bg-red-500/15 text-red-300 px-4 py-2">{status.errors[0] ?? "mesh offline: check Tailscale"}</div>;
  return (
    <div className="rounded-full bg-emerald-500/15 text-emerald-300 px-4 py-2">
      ● mesh online · {status.health?.model} · {status.health?.neurons_up} neurons up
      {status.errors.length > 0 && <span className="text-amber-300" title={status.errors.join("\n")}> · {status.errors.length} warning</span>}
    </div>
  );
}

function Player({ songs, idx, setIdx, onPlayed }: { songs: Song[]; idx: number; setIdx: (i: number) => void; onPlayed: () => void }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [splits, setSplits] = useState<Split[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const song = songs[idx];

  async function play() {
    if (!song) return;
    setBusy(true); setErr("");
    audio.current?.play().catch(() => {});
    try {
      const r = await fetch("/api/play", { method: "POST", body: JSON.stringify({ song_id: song.id }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? "play failed");
      setSplits(body.splits);
      onPlayed();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setTimeout(() => setBusy(false), 5000);
    }
  }

  return (
    <div className="rounded-3xl bg-neutral-900 border border-neutral-800 p-8">
      <div className="text-sm uppercase tracking-widest text-neutral-500">Now playing</div>
      {song ? (
        <>
          <div className="text-4xl md:text-5xl font-black mt-2">{song.title}</div>
          <div className="text-2xl text-neutral-400">{song.artist}</div>
          <div className="text-neutral-500 mt-1">hosted by {song.hosts.join(", ") || "the mesh"}</div>
          {songs.length > 1 && (
            <div className="flex gap-2 mt-3 flex-wrap">
              {songs.map((s, i) => (
                <button key={s.id} onClick={() => setIdx(i)}
                  className={`px-3 py-1 rounded-full text-sm ${i === idx ? "bg-violet-500 text-white" : "bg-neutral-800 text-neutral-300"}`}>{s.title}</button>
              ))}
            </div>
          )}
          {song.audio_url && <audio ref={audio} src={song.audio_url} controls className="w-full mt-6" />}
          {!VIEW_ONLY && (
            <button onClick={play} disabled={busy}
              className="mt-6 w-full rounded-2xl bg-violet-500 hover:bg-violet-400 disabled:opacity-50 py-5 text-2xl font-black">
              {busy ? "Paying the network…" : "▶ Play  ·  10 DOPA"}
            </button>
          )}
          {splits && (
            <div className="mt-4 text-xl text-emerald-300">
              {splits.map((s) => `+${fmt(s.dopa)} ${s.to === "creator" ? song.artist : s.to}`).join("  ·  ")}
            </div>
          )}
          {err && <div className="mt-3 text-red-300">{err}</div>}
        </>
      ) : (
        <div className="text-neutral-500 mt-4">No song yet. Add one to the songs table.</div>
      )}
    </div>
  );
}

function Feed({ txs }: { txs: Tx[] }) {
  return (
    <div className="rounded-3xl bg-neutral-900 border border-neutral-800 p-6">
      <h2 className="text-xl font-bold mb-3 text-neutral-300">Ledger</h2>
      <div className="space-y-1 font-mono text-sm max-h-[520px] overflow-auto">
        {txs.map((t) => (
          <div key={t.signature} className="grid grid-cols-[4.5rem_5.5rem_1fr_auto] gap-3 py-1.5 border-b border-neutral-800/60 items-center">
            <span className="text-neutral-500">#{t.slot}</span>
            <span className="text-neutral-400">{shortSig(t.signature)}</span>
            <span className="truncate">
              <span className={t.kind === "stream" ? "text-violet-300" : t.kind === "genesis" ? "text-neutral-500" : "text-sky-300"}>{t.kind}</span>{" "}
              {t.from_address} → {t.to_address}
              <span className="text-neutral-500"> {t.memo}</span>
            </span>
            <span className="text-emerald-300 font-bold tabular-nums">+{fmt(t.amount)}</span>
          </div>
        ))}
        {!txs.length && <div className="text-neutral-500">Waiting for the first transaction…</div>}
      </div>
    </div>
  );
}

function Neurons({ neurons, colors }: { neurons: NeuronRow[]; colors: Map<string, string> }) {
  return (
    <div className="rounded-3xl bg-neutral-900 border border-neutral-800 p-6">
      <h2 className="text-xl font-bold mb-3 text-neutral-300">Neurons</h2>
      <div className="grid grid-cols-2 gap-3">
        {neurons.map((n) => {
          const fresh = Date.now() - new Date(n.last_seen).getTime() < 15000;
          const online = n.status !== "offline" && fresh;
          return (
            <div key={n.id} className="rounded-2xl bg-neutral-950 border border-neutral-800 p-3">
              <div className="flex items-center gap-2">
                <span className={`h-2.5 w-2.5 rounded-full ${online ? "bg-emerald-400" : "bg-neutral-600"}`} />
                <span className="font-bold" style={{ color: colors.get(n.id) }}>{n.id}</span>
              </div>
              <div className="text-xs text-neutral-400 mt-1">{n.tier === "browser" ? "phone" : n.tier} · {n.device}</div>
              <div className="text-xs text-neutral-500">layers {n.layers ?? "—"} · {n.status}</div>
            </div>
          );
        })}
        {!neurons.length && <div className="text-neutral-500">No neurons yet.</div>}
      </div>
    </div>
  );
}

type Word = { token: string; neuron: string };

function Ask({ colors, onDone }: { colors: Map<string, string>; onDone: () => void }) {
  const [prompt, setPrompt] = useState("");
  const [words, setWords] = useState<Word[]>([]);
  const [tally, setTally] = useState<Record<string, number>>({});
  const [note, setNote] = useState("");
  const [paid, setPaid] = useState<{ to: string; dopa: number }[]>([]);
  const [busy, setBusy] = useState(false);

  async function ask() {
    if (!prompt.trim() || busy) return;
    setBusy(true); setWords([]); setTally({}); setNote(""); setPaid([]);
    try {
      const r = await fetch("/api/ask", { method: "POST", body: JSON.stringify({ prompt }) });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).error ?? "ask failed");
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          const ev = JSON.parse(line.slice(5).trim());
          if (ev.token !== undefined) {
            setWords((w) => [...w, { token: ev.token, neuron: ev.neuron }]);
            setNote("");
            if (Array.isArray(ev.hops)) {
              setTally((t) => {
                const next = { ...t };
                for (const h of ev.hops) {
                  const [a, b] = String(h.layers ?? "").split("-").map(Number);
                  next[h.neuron] = (next[h.neuron] ?? 0) + (Number.isFinite(b) ? b - a + 1 : 1);
                }
                return next;
              });
            }
          }
          if (ev.waiting) setNote(`paused: ${ev.waiting}`);
          if (ev.error) setNote(`error: ${ev.error}`);
          if (ev.done && Array.isArray(ev.paid)) setPaid(ev.paid);
        }
      }
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
      onDone();
    }
  }

  const total = Object.values(tally).reduce((a, b) => a + b, 0) || 1;
  return (
    <div className="rounded-3xl bg-neutral-900 border border-neutral-800 p-6">
      <h2 className="text-xl font-bold mb-3 text-neutral-300">Ask the mesh</h2>
      <div className="flex gap-2">
        <input value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask()}
          placeholder="Ask anything…" className="flex-1 rounded-xl bg-neutral-950 border border-neutral-700 px-4 py-3 text-lg" />
        <button onClick={ask} disabled={busy} className="rounded-xl bg-sky-500 disabled:opacity-50 px-5 font-bold">{busy ? "…" : "Ask"}</button>
      </div>
      <p className="mt-4 text-2xl leading-relaxed min-h-[3rem]">
        {words.map((w, i) => <span key={i} style={{ color: colors.get(w.neuron) ?? "#e5e5e5" }}>{w.token}</span>)}
      </p>
      {Object.keys(tally).length > 0 && (
        <div className="mt-3 flex flex-wrap gap-3 text-sm">
          {Object.entries(tally).map(([n, c]) => (
            <span key={n} style={{ color: colors.get(n) }}>{n} {Math.round((c / total) * 100)}% of layers</span>
          ))}
        </div>
      )}
      {note && <div className="mt-2 text-amber-300">{note}</div>}
      {paid.length > 0 && (
        <div className="mt-2 text-emerald-300">paid: {paid.map((p) => `${p.to} +${fmt(p.dopa)}`).join(" · ")}</div>
      )}
    </div>
  );
}
