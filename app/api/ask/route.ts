import { LAPTOP, mesh, VIEW_ONLY } from "@/lib/server";

// Proxies the mesh's SSE stream straight through to the page.
export async function POST(req: Request) {
  if (VIEW_ONLY || !LAPTOP) return Response.json({ error: "not available here" }, { status: 403 });
  const { prompt } = await req.json();
  try {
    const r = await mesh(LAPTOP, "/generate", {
      method: "POST", body: JSON.stringify({ prompt, max_tokens: 60 }),
    }, 0);
    if (!r.ok || !r.body) return Response.json({ error: `mesh said ${r.status}` }, { status: 502 });
    return new Response(r.body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" },
    });
  } catch (e) {
    return Response.json({ error: `mesh offline: ${(e as Error).message}` }, { status: 502 });
  }
}
