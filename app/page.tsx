"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, type Account, type NeuronRow, type Song, type Tx } from "@/lib/supabase";

const VIEW_ONLY = !!process.env.NEXT_PUBLIC_VIEW_ONLY;
const PALETTE = ["#a78bfa", "#34d399", "#f472b6", "#60a5fa", "#fbbf24", "#f87171", "#2dd4bf"];
const COVERS = ["from-violet-500 to-fuchsia-500", "from-emerald-400 to-cyan-500", "from-amber-400 to-rose-500", "from-sky-400 to-indigo-500"];

const fmt = (n: number) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const shortSig = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;
const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};

type Split = { to: string; dopa: number };
type Health = { online: boolean; health?: { model?: string; neurons_up?: number }; errors: string[] };

export default function Home() {
  if (!supabase) {
    return (
      <main className="min-h-screen grid place-items-center p-10 text-center">
        <div>
          <h1 className="text-3xl font-black">Theta on INGRVM</h1>
          <p className="text-neutral-400 mt-3">Supabase isn&apos;t configured on this deployment yet:<br />
            set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY, then redeploy.</p>
        </div>
      </main>
    );
  }
  return <App />;
}

function App() {
  const sb = supabase!;
  const [songs, setSongs] = useState<Song[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [streams, setStreams] = useState<Tx[]>([]);
  const [neurons, setNeurons] = useState<NeuronRow[]>([]);
  const [status, setStatus] = useState<Health | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [splits, setSplits] = useState<Split[] | null>(null);
  const [playErr, setPlayErr] = useState("");
  const [paying, setPaying] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);

  const loadAll = useCallback(async () => {
    const [s, a, t, st, n] = await Promise.all([
      sb.from("songs").select("*").order("created_at"),
      sb.from("accounts").select("*"),
      sb.from("transactions").select("*").order("slot", { ascending: false }).limit(40),
      sb.from("transactions").select("*").eq("kind", "stream").order("slot", { ascending: false }).limit(500),
      sb.from("neurons").select("*").order("id"),
    ]);
    if (s.data) setSongs(s.data);
    if (a.data) setAccounts(a.data);
    if (t.data) setTxs(t.data);
    if (st.data) setStreams(st.data);
    if (n.data) setNeurons(n.data);
  }, [sb]);

  useEffect(() => {
    loadAll();
    const ch = sb
      .channel("ledger")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "transactions" }, (p) => {
        const row = p.new as Tx;
        setTxs((prev) => [row, ...prev.filter((x) => x.signature !== row.signature)].slice(0, 40));
        if (row.kind === "stream") {
          setStreams((prev) => [row, ...prev.filter((x) => x.signature !== row.signature)]);
          if (VIEW_ONLY) setPaying(false);
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "accounts" }, (p) => {
        const row = p.new as Account;
        if (row?.address) setAccounts((prev) => [...prev.filter((x) => x.address !== row.address), row]);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "neurons" }, (p) => {
        const row = p.new as NeuronRow;
        if (row?.id) setNeurons((prev) => [...prev.filter((x) => x.id !== row.id), row].sort((a, b) => a.id.localeCompare(b.id)));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "songs" }, () => loadAll())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [sb, loadAll]);

  // the bridge runs on the presenter's machine only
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

  // per-song stats from the stream payments (one payment to the artist = one play)
  const stats = useMemo(() => {
    const m = new Map<string, { plays: number; earned: number }>();
    for (const s of songs) {
      const mine = streams.filter((t) => t.to_address === s.artist && t.memo?.startsWith(`${s.title} · `));
      m.set(s.id, { plays: mine.length, earned: mine.reduce((a, t) => a + Number(t.amount), 0) });
    }
    return m;
  }, [songs, streams]);

  const lastStream = streams[0];
  const liveSong = songs.find((s) => lastStream?.memo?.startsWith(`${s.title} · `));
  const song = songs.find((s) => s.id === current) ?? (VIEW_ONLY ? liveSong : undefined) ?? songs[0];

  const colors = useMemo(() => {
    const m = new Map<string, string>();
    neurons.forEach((n, i) => m.set(n.id, PALETTE[i % PALETTE.length]));
    return m;
  }, [neurons]);

  async function play(s: Song) {
    setCurrent(s.id);
    setPlayErr("");
    // start the audio straight away (this click is the user gesture browsers need)
    setTimeout(() => audio.current?.play().catch(() => {}), 0);
    if (VIEW_ONLY) {
      // the public page can't reach the mesh: it asks the stage console to book the play
      setPaying(true);
      setSplits(null);
      const { error } = await sb.from("play_requests").insert({ song_id: s.id });
      if (error) { setPlayErr(error.message); setPaying(false); return; }
      setTimeout(() => setPaying(false), 10000);
      return;
    }
    setPaying(true);
    try {
      const r = await fetch("/api/play", { method: "POST", body: JSON.stringify({ song_id: s.id }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? "play failed");
      setSplits(body.splits);
      bridge();
    } catch (e) {
      setPlayErr((e as Error).message);
    } finally {
      setTimeout(() => setPaying(false), 3000);
    }
  }

  const balances = accounts
    .filter((a) => a.kind !== "mint")
    .sort((a, b) => (a.kind === "creator" ? -1 : b.kind === "creator" ? 1 : Number(b.balance) - Number(a.balance)));

  return (
    <div className="min-h-screen pb-28">
      {/* top bar */}
      <header className="sticky top-0 z-10 bg-neutral-950/90 backdrop-blur border-b border-neutral-900 px-5 py-3 flex items-center gap-4">
        <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-violet-500 to-fuchsia-500" />
        <div className="font-black text-xl tracking-tight">Theta <span className="text-neutral-500 font-semibold">on INGRVM</span></div>
        <div className="ml-auto">{VIEW_ONLY ? <LiveBadge /> : <MeshBadge status={status} />}</div>
      </header>

      <div className="grid lg:grid-cols-[300px_1fr] xl:grid-cols-[300px_1fr_360px] gap-5 p-5">
        {/* left: what is this + the network */}
        <aside className="space-y-5">
          <Explainer />
          <Network neurons={neurons} colors={colors} />
        </aside>

        {/* main: tracks + where the money goes */}
        <main className="space-y-5 min-w-0">
          <section className="rounded-2xl bg-neutral-900/60 border border-neutral-800 p-5">
            <div className="flex items-end justify-between mb-4">
              <div>
                <h2 className="text-2xl font-black">Songs on the network</h2>
                <p className="text-neutral-400 text-sm">Hosted by devices on the mesh, not a platform. Every play pays the artist and the hosts.</p>
              </div>
            </div>
            <div className="text-xs uppercase tracking-wider text-neutral-500 grid grid-cols-[2rem_1fr_8rem_5rem_6rem] gap-3 px-3 pb-2 border-b border-neutral-800">
              <span>#</span><span>Title</span><span className="hidden sm:block">Hosted by</span><span className="text-right">Plays</span><span className="text-right">Artist earned</span>
            </div>
            {songs.map((s, i) => {
              const st = stats.get(s.id);
              const active = song?.id === s.id;
              return (
                <button key={s.id} onClick={() => play(s)} disabled={paying}
                  className={`w-full text-left grid grid-cols-[2rem_1fr_8rem_5rem_6rem] gap-3 items-center px-3 py-3 rounded-xl hover:bg-neutral-800/70 transition ${active ? "bg-neutral-800/60" : ""}`}>
                  <span className={active ? "text-violet-400" : "text-neutral-500"}>{active ? "▶" : i + 1}</span>
                  <span className="flex items-center gap-3 min-w-0">
                    <span className={`h-10 w-10 shrink-0 rounded-md bg-gradient-to-br ${COVERS[i % COVERS.length]}`} />
                    <span className="min-w-0">
                      <span className={`block font-semibold truncate ${active ? "text-violet-300" : ""}`}>{s.title}</span>
                      <span className="block text-sm text-neutral-400 truncate">{s.artist}</span>
                    </span>
                  </span>
                  <span className="hidden sm:block text-sm text-neutral-400 truncate">{s.hosts.join(", ")}</span>
                  <span className="text-right tabular-nums">{st?.plays ?? 0}</span>
                  <span className="text-right tabular-nums text-emerald-300">{fmt(st?.earned ?? 0)} DOPA</span>
                </button>
              );
            })}
            {!songs.length && <div className="text-neutral-500 p-3">No songs yet.</div>}
          </section>

          <section className="rounded-2xl bg-neutral-900/60 border border-neutral-800 p-5">
            <h2 className="text-xl font-black">Where your play goes</h2>
            <p className="text-neutral-400 text-sm mb-4">
              A play costs 10 DOPA: 7 to the artist, 3 split between the devices hosting the song. Devices that answer AI prompts get paid
              too. Every payment below comes from the mesh&apos;s own ledger, mirrored live into Supabase.
            </p>
            <div className="grid grid-cols-2 md:grid-cols-3 2xl:grid-cols-5 gap-3 mb-5">
              {balances.map((a) => (
                <div key={a.address} className={`rounded-xl p-3 border ${a.kind === "creator" ? "bg-violet-500/15 border-violet-500/40" : "bg-neutral-950 border-neutral-800"}`}>
                  <div className="text-xs text-neutral-400 truncate">{a.kind === "creator" ? "artist" : a.kind} · <span className="text-neutral-200">{a.address}</span></div>
                  <div className="text-2xl font-black tabular-nums" style={{ color: a.kind === "creator" ? "#c4b5fd" : colors.get(a.address) }}>{fmt(a.balance)}</div>
                </div>
              ))}
            </div>
            <Feed txs={txs} />
          </section>
        </main>

        {/* right: ask the network */}
        <aside className="space-y-5 lg:col-span-2 xl:col-span-1">
          {VIEW_ONLY ? <WatchCard /> : <Ask colors={colors} onDone={bridge} />}
        </aside>
      </div>

      {/* bottom player bar */}
      <footer className="fixed bottom-0 inset-x-0 z-20 bg-neutral-950/95 backdrop-blur border-t border-neutral-800 px-5 py-3">
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-3 min-w-[200px]">
            <span className={`h-12 w-12 rounded-md bg-gradient-to-br ${COVERS[Math.max(0, songs.findIndex((s) => s.id === song?.id)) % COVERS.length]}`} />
            <div className="min-w-0">
              <div className="font-semibold truncate">{song?.title ?? "Nothing playing"}</div>
              <div className="text-sm text-neutral-400 truncate">{song?.artist ?? ""}</div>
            </div>
          </div>
          {song?.audio_url && <audio ref={audio} src={song.audio_url} controls className="flex-1 min-w-[240px] h-10" />}
          <div className="text-sm min-w-[220px] text-right">
            {playErr ? <span className="text-red-300">{playErr}</span>
              : paying ? <span className="text-violet-300">Paying the network…</span>
              : splits ? <span className="text-emerald-300">Last play paid {splits.map((s) => `+${fmt(s.dopa)} ${s.to === "creator" ? song?.artist : s.to}`).join(" · ")}</span>
              : VIEW_ONLY && lastStream ? <span className="text-emerald-300">Last play {ago(lastStream.created_at)}: +7 {lastStream.to_address === song?.artist ? song?.artist : "artist"} · +3 hosts</span>
              : <span className="text-neutral-500">Click a song to play it · every play pays 10 DOPA</span>}
          </div>
        </div>
      </footer>
    </div>
  );
}

function Explainer() {
  return (
    <section className="rounded-2xl bg-gradient-to-br from-violet-600/20 to-neutral-900 border border-violet-500/30 p-5">
      <h2 className="font-black text-lg">What is this?</h2>
      <p className="text-sm text-neutral-300 mt-2">
        <b>INGRVM</b> is a network of everyday devices (a PC, a laptop, phones in this room) that share the work of running AI
        and hosting music. Each device is a <b>neuron</b>.
      </p>
      <ol className="text-sm text-neutral-300 mt-3 space-y-2 list-decimal list-inside">
        <li>An artist puts a song on the network. Neurons host it.</li>
        <li>Each play pays <b>DOPA</b>, the network&apos;s token: 7 to the artist, 3 to the hosts.</li>
        <li>Phones that scan the QR join as neurons, run part of the AI model, and earn DOPA too.</li>
        <li>Every payment lands on this public ledger (Supabase, built like an offline Solana) in real time.</li>
      </ol>
      <p className="text-xs text-neutral-500 mt-3">No label, no platform cut. The network that serves the music pays the people who make and host it.</p>
    </section>
  );
}

function Network({ neurons, colors }: { neurons: NeuronRow[]; colors: Map<string, string> }) {
  return (
    <section className="rounded-2xl bg-neutral-900/60 border border-neutral-800 p-5">
      <h2 className="font-black text-lg">The network right now</h2>
      <div className="mt-3 space-y-2">
        {neurons.map((n) => {
          const online = n.status !== "offline" && Date.now() - new Date(n.last_seen).getTime() < 20000;
          return (
            <div key={n.id} className="flex items-center gap-3">
              <span className={`h-2.5 w-2.5 rounded-full ${online ? "bg-emerald-400" : "bg-neutral-600"}`} />
              <span className="font-semibold" style={{ color: colors.get(n.id) }}>{n.id}</span>
              <span className="text-xs text-neutral-500 ml-auto">{n.tier === "browser" ? "phone" : n.tier} · layers {n.layers ?? "—"}</span>
            </div>
          );
        })}
        {!neurons.length && <div className="text-neutral-500 text-sm">No neurons yet.</div>}
      </div>
    </section>
  );
}

function MeshBadge({ status }: { status: Health | null }) {
  if (!status) return <span className="text-neutral-500 text-sm">connecting…</span>;
  if (!status.online)
    return <span className="rounded-full bg-red-500/15 text-red-300 px-3 py-1 text-sm">{status.errors[0] ?? "mesh offline: check Tailscale"}</span>;
  return (
    <span className="rounded-full bg-emerald-500/15 text-emerald-300 px-3 py-1 text-sm" title={status.errors.join("\n")}>
      ● mesh online · {status.health?.model} · {status.health?.neurons_up} neurons
    </span>
  );
}

function LiveBadge() {
  return <span className="rounded-full bg-emerald-500/15 text-emerald-300 px-3 py-1 text-sm">● live ledger</span>;
}

function WatchCard() {
  return (
    <section className="rounded-2xl bg-neutral-900/60 border border-neutral-800 p-5">
      <h2 className="font-black text-lg">Play from your phone</h2>
      <p className="text-sm text-neutral-300 mt-2">
        Tap a song. Your play is sent to the network on stage, the mesh pays the artist and the hosts, and the payment shows up
        here for everyone within seconds. The phone on stage is a neuron too: it runs part of the AI model and earns DOPA for it.
      </p>
    </section>
  );
}

function Feed({ txs }: { txs: Tx[] }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wider text-neutral-500 mb-2">Ledger · newest first</div>
      <div className="space-y-0.5 font-mono text-xs sm:text-sm max-h-[420px] overflow-auto">
        {txs.map((t) => (
          <div key={t.signature} className="grid grid-cols-[3.5rem_5rem_1fr_auto] gap-3 py-1.5 border-b border-neutral-800/60 items-center">
            <span className="text-neutral-500">#{t.slot}</span>
            <span className="text-neutral-500">{shortSig(t.signature)}</span>
            <span className="truncate">
              <span className={t.kind === "stream" ? "text-violet-300" : t.kind === "genesis" ? "text-neutral-500" : "text-sky-300"}>
                {t.kind === "stream" ? "play" : t.kind === "compute" ? "AI work" : t.kind}
              </span>{" "}
              {t.from_address} → {t.to_address}
              <span className="text-neutral-500"> {t.memo}</span>
            </span>
            <span className="text-emerald-300 font-bold tabular-nums">+{fmt(t.amount)}</span>
          </div>
        ))}
        {!txs.length && <div className="text-neutral-500">Waiting for the first payment…</div>}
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
    <section className="rounded-2xl bg-neutral-900/60 border border-neutral-800 p-5">
      <h2 className="font-black text-lg">Ask the network</h2>
      <p className="text-sm text-neutral-400 mt-1">The same devices run an AI model (Qwen3), split across them. Each word is colored by the device that computed it.</p>
      <div className="flex gap-2 mt-3">
        <input value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask()}
          placeholder="Ask anything…" className="flex-1 min-w-0 rounded-xl bg-neutral-950 border border-neutral-700 px-3 py-2" />
        <button onClick={ask} disabled={busy} className="rounded-xl bg-sky-500 disabled:opacity-50 px-4 font-bold">{busy ? "…" : "Ask"}</button>
      </div>
      <p className="mt-4 text-lg leading-relaxed min-h-[3rem]">
        {words.map((w, i) => <span key={i} style={{ color: colors.get(w.neuron) ?? "#e5e5e5" }}>{w.token}</span>)}
      </p>
      {Object.keys(tally).length > 0 && (
        <div className="mt-3 flex flex-wrap gap-3 text-sm">
          {Object.entries(tally).map(([n, c]) => (
            <span key={n} style={{ color: colors.get(n) }}>{n} {Math.round((c / total) * 100)}% of the work</span>
          ))}
        </div>
      )}
      {note && <div className="mt-2 text-amber-300 text-sm">{note}</div>}
      {paid.length > 0 && <div className="mt-2 text-emerald-300 text-sm">paid for the work: {paid.map((p) => `${p.to} +${fmt(p.dopa)}`).join(" · ")}</div>}
    </section>
  );
}
