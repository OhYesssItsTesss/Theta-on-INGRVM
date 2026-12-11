# Theta on INGRVM

Music on a mesh of real devices: press Play, the song plays, and DOPA flows to the artist and to the neurons hosting it, live on a public Supabase ledger built like an offline Solana (addresses, signatures, slots, balances that only move through transactions, Realtime).

**Built at Supabase Builder Day in 90 minutes.** The mesh (INGRVM: Qwen3 split across a PC, a laptop and audience phones, with its own DOPA payments) is my pre-existing API; this app reads it and mirrors it. The app, the Supabase ledger and its Storage-hosted audio were built in the window.

## How it fits together

- **Bridge + presenter** (`npm run dev` on the laptop): pulls `/v1/neurons` and `/v1/ledger` from the mesh every 3 s and writes to Supabase with the service key. Play calls `/v1/stream`; Ask streams `/v1/generate`.
- **Public page** (Vercel, `NEXT_PUBLIC_VIEW_ONLY=1`): Supabase only, anon key, read-only, live via Realtime.
- Every ledger row comes from the mesh's own ledger, keyed on `(source_neuron, mesh_id)`, so pulls never double count. A trigger moves balances on insert.

## Honest limits

- The audio plays from Supabase Storage; the neurons don't serve it yet. The hosts are the accounts the mesh pays.
- Plays are minted for the demo (10 DOPA: 7 to the artist, 3 across the hosts). Next: the listener's own neuron pays.
- Security: row-level security on every table, anon can only read; all writes go through the local bridge.

## Run it

```
cp .env.example .env.local   # fill in the keys and mesh tokens
npm install
npm run dev
node --env-file=.env.local scripts/add-song.mjs song.mp3 song-1 "Title" "Artist" pc laptop
```
