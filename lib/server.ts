import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// The neurons this console talks to. URLs include /v1, e.g. http://127.0.0.1:8000/v1
export type Neuron = { name: string; url: string; token: string };

export const NEURONS: Neuron[] = [
  { name: "laptop", url: process.env.MESH_LAPTOP_URL ?? "", token: process.env.MESH_LAPTOP_TOKEN ?? "" },
  { name: "pc", url: process.env.MESH_PC_URL ?? "", token: process.env.MESH_PC_TOKEN ?? "" },
].filter((n) => n.url && n.token);

export const LAPTOP = NEURONS.find((n) => n.name === "laptop");

export const VIEW_ONLY = !!process.env.NEXT_PUBLIC_VIEW_ONLY;

export function mesh(n: Neuron, path: string, init: RequestInit = {}, timeoutMs = 4000) {
  return fetch(`${n.url.replace(/\/$/, "")}${path}`, {
    ...init,
    cache: "no-store",
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    headers: { Authorization: `Bearer ${n.token}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

let _admin: SupabaseClient | null = null;
// Created on first use, so a missing service key (e.g. on Vercel) never breaks the build.
export function admin(): SupabaseClient {
  if (!_admin) {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY not set in .env.local");
    _admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", key, { auth: { persistSession: false } });
  }
  return _admin;
}
