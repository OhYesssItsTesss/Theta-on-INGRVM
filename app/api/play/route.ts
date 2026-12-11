import { pull } from "@/lib/bridge";
import { LAPTOP, mesh, VIEW_ONLY } from "@/lib/server";

// One play: the mesh books it (7 to the artist, 3 across the hosts), then we pull the ledger.
export async function POST(req: Request) {
  if (VIEW_ONLY || !LAPTOP) return Response.json({ error: "not available here" }, { status: 403 });
  const { song_id } = await req.json();
  try {
    const r = await mesh(LAPTOP, "/stream", { method: "POST", body: JSON.stringify({ song_id }) }, 8000);
    const body = await r.json();
    if (!r.ok) return Response.json({ error: body?.detail ?? `mesh said ${r.status}` }, { status: 502 });
    await pull();
    return Response.json(body);
  } catch (e) {
    return Response.json({ error: `mesh offline: ${(e as Error).message}` }, { status: 502 });
  }
}
