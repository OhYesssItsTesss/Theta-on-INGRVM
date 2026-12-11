import { connection } from "next/server";
import { pull } from "@/lib/bridge";
import { VIEW_ONLY } from "@/lib/server";

export async function GET() {
  await connection(); // always run at request time
  if (VIEW_ONLY) return Response.json({ error: "view only" }, { status: 403 });
  return Response.json(await pull());
}
