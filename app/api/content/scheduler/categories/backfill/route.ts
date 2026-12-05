import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { suggestCategoryId, type PostCategory } from "@/lib/content/post-categories";

export const runtime = "nodejs";

// Tags every UNTAGGED post (category_id is null) of a client by filename rule. Idempotent —
// only touches untagged rows, so re-running never overwrites a manual choice.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { account_id } = await req.json() as { account_id: string };
  if (!account_id) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data: categories } = await supabaseAdmin
    .from("post_categories").select("*").eq("account_id", account_id);
  const cats = (categories ?? []) as PostCategory[];

  const { data: posts } = await supabaseAdmin
    .from("scheduled_posts").select("id, mp4_url")
    .eq("account_id", account_id).is("category_id", null);

  let tagged = 0;
  for (const p of posts ?? []) {
    const filename = (p.mp4_url ?? "").split("/").pop()?.split("?")[0] ?? "";
    const categoryId = suggestCategoryId(filename, cats);
    if (!categoryId) continue;
    await supabaseAdmin.from("scheduled_posts").update({ category_id: categoryId }).eq("id", p.id);
    tagged++;
  }
  return NextResponse.json({ tagged });
}
