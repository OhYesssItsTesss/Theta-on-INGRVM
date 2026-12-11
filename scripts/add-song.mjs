// Upload a song to Supabase Storage and add (or update) its row.
// Usage: node --env-file=.env.local scripts/add-song.mjs <file.mp3> <song_id> "<title>" "<artist>" pc laptop
// The song_id must match the id in neuromorphic_env/builderday.json on the laptop.
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { createClient } from "@supabase/supabase-js";

const [file, id, title, artist, ...hosts] = process.argv.slice(2);
if (!file || !id || !title || !artist) {
  console.error('usage: node --env-file=.env.local scripts/add-song.mjs <file> <song_id> "<title>" "<artist>" [hosts...]');
  process.exit(1);
}
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const ext = extname(file).toLowerCase();
const type = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".flac": "audio/flac" }[ext] ?? "application/octet-stream";
const path = `${id}${ext}`;
const up = await sb.storage.from("songs").upload(path, readFileSync(file), { contentType: type, upsert: true });
if (up.error) { console.error("upload:", up.error.message); process.exit(1); }
const audio_url = sb.storage.from("songs").getPublicUrl(path).data.publicUrl;
const { error } = await sb.from("songs").upsert({ id, title, artist, audio_url, hosts: hosts.length ? hosts : ["pc", "laptop"] });
if (error) { console.error("songs row:", error.message); process.exit(1); }
console.log(`ok: ${basename(file)} -> ${audio_url}`);
