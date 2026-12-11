# Builder Day build plan (Thursday Dec 10, 2026)

> The definite plan for the 90 minutes. It replaces sections 5–9 of the
> original handoff plan where they differ. Mesh side: the INGRVM
> runbook (in the private INGRVM repo; the mesh is a pre-existing API).
> Nothing here is code. The console, its tables and its repo are all created
> during the build window, per the rules.

## What you're building, in one line

**A music app on Supabase ("Theta on Supabase"): play a song, and the mesh
pays the artist and the hosts for real, shown on a live ledger that works
like an offline Solana (accounts, transactions with a signature and a slot,
balances that only move through transactions, Realtime).** Next to the
player: the neurons as cards, and an "Ask the mesh" panel that streams an
answer word by word, each word colored by the device that computed it.

The story: an artist puts a song on the network, the people in the room host
it, and every play pays both, the artist more.

"Offline Solana" here means a ledger in Supabase Postgres built the way
Solana's is, with no real chain. Real on-chain settlement is after the event.

**Honest limit (say it on stage):** the payouts are real mesh transactions,
but the audio file plays from Supabase Storage. The neurons don't serve the
audio yet; the hosts are the names the mesh pays.

**If a judge asks "who pays for a play?":** each play mints 10 DOPA (7 to
the artist, 3 across the hosts); the listener pays nothing yet. Say it:
"Plays are minted for the demo; next, the listener's neuron pays for the
play, the same way phones already pay for their prompts."

## What already exists (don't rebuild it at the event)

The mesh already does all of this. The console only **reads** it and
**mirrors** it:

- Qwen3-0.6B split across PC (home) + laptop + phone, streaming word by word,
  each word tagged with the neurons that computed it.
- Audience phones join **the mesh** by scanning the QR code on the laptop's
  neuron page (not a Supabase page). They show up in `/v1/neurons` with tier
  `browser`, run real layers, and get paid. At most 3 work at once; the rest
  stand by.
- DOPA: the neuron that takes a prompt pays the others (0.1 per word, split
  by layers computed). Stream plays pay 7 to the creator and 3 to the hosts.
- `/v1/ledger` on each neuron lists what *it* paid.

`/v1/songs` and `/v1/stream` are the music side, already built. So the
original plan's Supabase "join page" and song-fragment download are
**cut**. The room joins through the mesh, which is more real and is already
built.

## The one architecture rule that matters

**Vercel can't reach Tailscale.** A deployed app's server routes run in
Vercel's cloud, and the mesh is only on your Tailscale addresses. So the
console has two halves:

| Half | Where it runs | Talks to |
|---|---|---|
| **Bridge + presenter screen** | your laptop, `npm run dev` (localhost) | the mesh (`http://127.0.0.1:8000/v1` on the laptop, and the PC's Tailscale address) **and** Supabase, with the service key |
| **Public screen** (audience opens it) | Vercel | Supabase only, with the anon key, read-only, via Realtime |

The bridge pulls from the mesh and writes to Supabase. The public screen just
watches Supabase. If the bridge stops, the public screen freezes but nothing
breaks. That is also the honest story: Supabase is the window, the mesh is
the network.

## Before you leave home (Thursday afternoon)

1. PC: neuron running (desktop icon), Proton VPN off, Tailscale up.
2. Laptop: neuron running, **Take prompts here** done, Tailscale up.
3. From the laptop's page: **Copy token**, saved somewhere private (it goes in
   the console's `.env.local`, never in browser code or a commit). From the
   PC's page: the same for the PC's token. Each neuron has its own token.
4. Write down the PC's Tailscale address (its page shows it under
   **Add a phone**). The mesh API is `http://<that address>:8000/v1`.
5. Song: on the **laptop**, put `neuromorphic_env/builderday.json` with your
   song (format in the runbook §"songs"). Check `GET /v1/songs` on the laptop
   returns it. Hosts: `["pc", "laptop"]`.
6. Pick the prompt for Act 1 and write it here: ______________________
7. Do one full run on the hotspot: ask from the laptop, check the payment line.

## Supabase tables (create them during the build)

Described in words; let the AI tool write the SQL in the window.

**`accounts`**: one row per address. **Realtime on**: the balance cards
read it, and without Realtime they don't move even while the feed ticks.
- `address` (text, primary key): `pc`, `laptop`, a phone's label, the
  artist's name (the bridge turns the mesh's `creator` into it), `mint`
- `kind`: `neuron`, `phone`, `creator`, `mint`
- `balance` (numeric, default 0)
- `updated_at`

**`transactions`**: the ledger. Realtime on.
- `signature` (text, primary key): a hash of `source_neuron + ":" + mesh_id`, shown shortened like a Solana signature
- `slot` (bigint): a counter that goes up by one per transaction (a sequence)
- `kind`: `genesis`, `compute`, `stream`
- `from_address`, `to_address`, `amount` (numeric)
- `memo`: `gen_id` or `play_id` (and the song for streams)
- `source_neuron` (text) and `mesh_id` (text), **unique together**: this is what makes mirroring safe to repeat
- `created_at`

**One trigger** on insert into `transactions`: subtract `amount` from
`from_address` (unless it is `mint`), add it to `to_address`, and create
either account if it doesn't exist. Balances then only ever change through
transactions, like a real chain.

**`songs`**: `id` (same as the mesh's `song_id`, e.g. `song-1`), `title`,
`artist`, `audio_url` (a Supabase Storage public URL), `hosts` (text array).
Seed one row by hand: your song, uploaded to a public Storage bucket.

**`plays`** (optional): `play_id`, `song_id`, `created_at`, for a play counter.

**`neurons`**: Realtime on. `id` (label), `device`, `tier` (GPU/CPU/browser),
`status`, `layers`, `last_seen`.

**`generations`** (optional, last to build; skip it if short on time): `gen_id`, `prompt`, `text`,
`tokens`, `ms`, `by_neuron_layers` (json), `created_at`.

**Genesis:** when the bridge first sees a neuron that isn't a phone, insert a
`genesis` transaction of 1000 from `mint` to it, with `mesh_id = genesis`.
This matches the 1000 every neuron starts with on the mesh, so Supabase
balances match the payers' records. Phones start at 0, as on the mesh.

**Security for a 90-minute demo:** row-level security on every table, one
`SELECT` policy for `anon` on each, no write policies; writes only through
the bridge with the service key. **Realtime sends anon nothing without that
SELECT policy**, which is the usual reason a feed never ticks. Say so in the
README.

## The API connection points (what the bridge does)

All calls send `Authorization: Bearer <token>` from server code only.

| Mesh call | When | What the bridge does with it |
|---|---|---|
| `GET /v1/health` (laptop) | every 5 s | header shows "mesh online, Qwen3 0.6B, N neurons up", or "mesh offline: check Tailscale" when it fails |
| `GET /v1/neurons` (laptop) | every 3 s | upsert each into `neurons` (`id` = label, `status`, `layers`, `tier`). Phones show up as tier `browser`. New non-phone neuron → genesis transaction |
| `POST /v1/generate` `{prompt, max_tokens: 60}` (laptop) | the presenter's Ask button | proxy the SSE stream to the presenter screen. Events: `token` + `neuron` + `hops` per word; maybe one `waiting` (a neuron dropped; it resumes on its own); then `done` with `text`, `tokens`, `ms`, `by_neuron_layers`, `gen_id`, `paid`. On `done`: insert into `generations`, then **run the ledger pull right away** |
| `GET /v1/songs` (laptop) | page load | check the song's `id` matches your `songs` row and show its hosts |
| `POST /v1/stream` `{song_id}` (laptop) | the Play button, once per play | returns `splits` (7 to the creator, 3 across the hosts); start the audio, show the splits, then **run the ledger pull right away** |
| `GET /v1/ledger?kind=compute&limit=500` and `?kind=stream&limit=500` (laptop **and** PC) | every 3 s, and right after Ask/Play | for each row insert a transaction with `source_neuron` = which neuron you asked, `mesh_id` = row `id`. A duplicate means it's already there; skip it. Compute: `from` → `to`, `memo` = `gen_id`. Stream: `mint` → the row's `to`, with `creator` replaced by the song's `artist` (look it up by the row's `song_id`), `memo` = title + `play_id` |

Rules that keep the ledger right:
- **Every ledger row comes from `/v1/ledger`.** Ask and Play only trigger a
  pull. One path, safe to repeat, so nothing is counted twice.
- **Never mirror `kind=received`.** Those are the payees' copies of the same
  payments.
- **Always pass `limit=500`.** The default is 50, so a busy stretch between
  pulls could skip rows.
- **Keep the presenter tab in front.** The bridge timer runs in it, and
  Chrome slows timers in background or minimised tabs.
- Pull from **both** the laptop and the PC. A prompt asked on the PC's page
  is on the PC's ledger, and a phone's prompt is on the laptop's.
- The phone's label is its address. A phone that rejoins keeps its label and
  its mesh balance.

## The screens

**One page, two modes** (the same app; the presenter mode runs on localhost,
the public mode on Vercel):

1. **Player (top, big):** song title and artist, a Play button and an audio
   player. Play = call the bridge's play route (which calls `/v1/stream`),
   then start the audio. Under it: "7 DOPA to Jade, 1.5 to pc, 1.5 to laptop…"
   from the returned `splits`.
2. **Ledger (center):** balance cards per address (artist, pc, laptop,
   phones), and the transaction feed (short signature, slot, from → to,
   amount, memo), newest first, ticking via Realtime.
3. **Neuron cards:** from `neurons` (Realtime), with phones appearing as
   people join.
4. **Ask the mesh (side panel, presenter only):** prompt box, streamed answer
   with colored words and a per-neuron tally. First thing to cut if short.

The public (Vercel) page is the same page without the Play and Ask controls:
it only watches. Two QR codes on stage: the **laptop neuron page's QR**
(join the mesh, run layers, get paid) and the **Vercel URL** (watch the
ledger).

## 90-minute timeline

| Min | Do |
|---|---|
| 0–10 | New public repo. Next.js + Tailwind + Supabase client. Supabase project, keys in `.env.local` (and the two mesh tokens + addresses). Check `GET /v1/health` on both neurons says Qwen3 (if it says gpt2, restart with `INGRVM_MODEL=qwen3-0.6b`). First push. |
| 10–25 | Tables (with `songs`), trigger, RLS + anon SELECT policies, Realtime on `accounts`, `transactions` and `neurons`. Create the public Storage bucket, upload your song, seed its `songs` row. Push. |
| 25–45 | The bridge: health, neurons and ledger pulls on a timer, writing to Supabase. Check rows appear when you ask from the laptop's neuron page. Push. |
| 45–65 | The player: Play button → `/v1/stream` → audio plays → ledger pull → balances move. Ledger and neuron screens via Realtime. Push. |
| 65–75 | Ask panel (streamed, colored words). Deploy the public page to Vercel. Push. |
| 75–83 | Rehearse twice with the room flow: QR, phones join, Play, the ledger ticks, then Ask. Fix only what breaks the demo. |
| 83–90 | README (2 sentences + "the mesh is a pre-existing API; this app was built in 90 minutes") and submit. |

**Cut order if time slips:** (1) `generations` and `plays`, (2) the Ask
panel, (3) the Vercel public page (show the presenter screen only), (4) the
neuron cards' polish. **Never cut:** Play with its audio, and the ledger
ticking from real mesh payments.

## Prompts to paste into the AI tool (in order)

1. *Scaffold:* "Next.js App Router + Tailwind + @supabase/supabase-js. Dark,
   huge readable numbers. One page `/` that works as a music player + live
   ledger; the app runs in two ways: locally with controls (Play, Ask) and
   on Vercel read-only, decided by an env var `NEXT_PUBLIC_VIEW_ONLY`. Env:
   Supabase URL, anon key, service key (server only), `MESH_LAPTOP_URL`,
   `MESH_LAPTOP_TOKEN`, `MESH_PC_URL`, `MESH_PC_TOKEN`."
2. *Ledger + songs:* "In Supabase create tables accounts, transactions,
   neurons, songs as follows: [paste the Supabase tables section above]. Add
   the insert trigger that moves balances and creates missing accounts.
   Turn on row-level security on every table with a SELECT policy for anon
   and no write policies. Enable Realtime on accounts, transactions and
   neurons. Create a
   public Storage bucket `songs`. I will upload my song and add its row."
3. *Bridge:* "Add a server-side loop (a route the presenter page calls every
   3 s) that: GETs /v1/neurons from MESH_LAPTOP_URL and upserts neurons
   (genesis 1000 from 'mint' for new non-browser neurons); GETs
   /v1/ledger?kind=compute&limit=500 and ?kind=stream&limit=500 from both
   the laptop and the PC and inserts each row as a transaction keyed on
   (source_neuron, mesh_id), ignoring duplicates. Stream rows go from 'mint'
   to the row's `to`, with 'creator' replaced by the song's artist from the
   songs table (by song_id), memo = title + play_id. Never use kind=received. Bearer tokens from env,
   server only. If the mesh is unreachable, return 'mesh offline' instead of
   throwing."
4. *Player:* "Build the player card: the song from the songs table (title,
   artist, an audio element on audio_url) and a Play button. Play calls a
   server route that POSTs /v1/stream {song_id} to MESH_LAPTOP_URL with the
   bearer token, returns the splits, then triggers one bridge pull. The page
   starts the audio and shows the splits ('7 DOPA to Jade, 1.5 to pc…').
   Disable Play for 5 seconds after a click so plays can't pile up. Hide
   Play when NEXT_PUBLIC_VIEW_ONLY is set."
5. *Ledger + neurons screens:* "Show account balances as big cards and a live
   transaction feed (short signature, slot, from → to, amount, memo) via
   Supabase Realtime on transactions; neuron cards via Realtime on neurons.
   Handle 'mesh offline' with a banner."
6. *Ask panel (if time):* "Add an Ask panel: a server route that POSTs
   /v1/generate {prompt, max_tokens: 60} to MESH_LAPTOP_URL with the bearer
   token and streams the SSE events through. Show each token as it arrives,
   colored by its `neuron`, a per-neuron tally from `hops`, a 'paused: …'
   note on a `waiting` event, and the `paid` list from `done`; then trigger
   one bridge pull. One prompt at a time: disable Ask while one is running.
   Hide it when NEXT_PUBLIC_VIEW_ONLY is set."
7. *Submit:* "README: what it is in two sentences; the mesh (INGRVM) is my
   pre-existing API that this app reads; the app and its Supabase ledger were
   built in 90 minutes; the song plays from Supabase Storage while the
   payouts are real mesh transactions."

## If something goes wrong on stage

| Symptom | Fix |
|---|---|
| Mesh offline on the console | Tailscale on? Proton VPN off? Open `http://127.0.0.1:8000/app` on the laptop: is the neuron running? |
| PC shows offline | The answer pauses until the PC is back (the laptop doesn't hold the PC's layers). Check the PC over Tailscale; if it's down for good, say so and show the ledger. |
| Answer says "paused" | A neuron dropped; it resumes when it's back, or after 60 s with an error. |
| Play does nothing | Check `/v1/songs` on the laptop returns the song, and that the song's `id` matches the `songs` row. |
| Audio won't play | The Storage bucket must be public; try the `audio_url` in a browser tab. |
| Ledger not ticking | Is the presenter tab open **and in front**? The bridge timer runs there. Rows only come from `/v1/ledger`. |
| Feed ticks, balances don't move | Realtime is off for `accounts`. Turn it on in the dashboard, refresh. |
| Nothing ticks on the Vercel page | anon has no SELECT policy on that table, or Realtime is off for it. |
| No sound | Audio output set to the venue speaker? |
| Balances look doubled | Something mirrored `kind=received`; remove it. |
| A phone isn't in the route | Only 3 work at once; the rest show "standing by". |
