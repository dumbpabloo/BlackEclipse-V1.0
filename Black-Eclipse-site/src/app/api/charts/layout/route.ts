import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api-guard";
import { prisma } from "@/lib/db";
import { normalizeChartsLayout } from "@/lib/charts/layout";

export const dynamic = "force-dynamic";

// /api/charts/layout — the Terminal › Charts page layout.
//
// Stored in JDdS `SystemConfig` under one stable key (same tier as the app
// theme), so panes, indicators and the chosen symbol survive a reinstall and
// follow the user across windows. The browser keeps a localStorage cache for
// instant paint (src/lib/charts/layout-store.ts).
//
// GET → { layout: ChartsLayout | null }   (null = never saved)
// PUT { layout } → { success, layout }    (normalized before storage)

const KEY = "charts_layout_v1";

export async function GET() {
  try {
    const row = await prisma.systemConfig.findUnique({ where: { key: KEY } });
    if (!row?.value) return NextResponse.json({ layout: null });
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      // A corrupt server copy is reported as absent; the client cache wins and
      // the next save repairs it. Never 500 the whole page over it.
      return NextResponse.json({ layout: null });
    }
    return NextResponse.json({ layout: normalizeChartsLayout(parsed) });
  } catch (err) {
    console.error("[api/charts/layout] GET error:", err);
    return NextResponse.json({ layout: null });
  }
}

export async function PUT(request: Request) {
  const blocked = guardMutation(request, "charts-layout");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  try {
    const body = (await request.json().catch(() => ({}))) as { layout?: unknown };
    const layout = normalizeChartsLayout(body.layout);
    await prisma.systemConfig.upsert({
      where: { key: KEY },
      update: { value: JSON.stringify(layout) },
      create: { key: KEY, value: JSON.stringify(layout) },
    });
    return NextResponse.json({ success: true, layout });
  } catch (err) {
    console.error("[api/charts/layout] PUT error:", err);
    return NextResponse.json({ error: "Failed to save chart layout" }, { status: 500 });
  }
}
