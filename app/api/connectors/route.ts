import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { CONNECTORS } from "@/lib/connectors";

/** Registry metadata for the generic source-config UI. */
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(
    Object.values(CONNECTORS).map((c) => ({
      type: c.type,
      label: c.label,
      metrics: c.metrics,
      configFields: c.configFields,
    }))
  );
}
