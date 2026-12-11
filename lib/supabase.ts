import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// null when the env vars are missing, so the page can say so instead of crashing
export const supabase: SupabaseClient | null = url && key ? createClient(url, key) : null;

export type Song = { id: string; title: string; artist: string; audio_url: string | null; hosts: string[] };
export type Account = { address: string; kind: string; balance: number; updated_at: string };
export type Tx = {
  signature: string; slot: number; kind: string; from_address: string; to_address: string;
  amount: number; memo: string | null; source_neuron: string; created_at: string;
};
export type NeuronRow = { id: string; device: string | null; tier: string | null; status: string | null; layers: string | null; last_seen: string };
