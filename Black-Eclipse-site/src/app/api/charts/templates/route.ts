import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api-guard";
import { prisma } from "@/lib/db";
import { normalizeChartsTemplates } from "@/lib/charts/layout";

export const dynamic = "force-dynamic";

// /api/charts/templates — user-saved full chart templates.
// Stored in JDdS SystemConfig under `charts_templates_v1`; the client keeps a
// localStorage cache for instant paint. Built-in templates live in code.

const KEY = "charts_templates_v1";

export async function GET() {
  try {
    const row = await prisma.systemConfig.findUnique({ where: { key: KEY } });
    if (!row?.value) return NextResponse.json({ templates: [] });
    let parsed: unknown = null;
    try { parsed = JSON.parse(row.value); } catch { return NextResponse.json({ templates: [] }); }
    return NextResponse.json({ templates: normalizeChartsTemplates(parsed) });
  } catch (err) {
    console.error("[api/charts/templates] GET error:", err);
    return NextResponse.json({ templates: [] });
  }
}

export async function PUT(request: Request) {
  const blocked = guardMutation(request, "charts-templates");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  try {
    const body = (await request.json().catch(() => ({}))) as { templates?: unknown };
    const templates = normalizeChartsTemplates(body.templates);
    await prisma.systemConfig.upsert({
      where: { key: KEY },
      update: { value: JSON.stringify(templates) },
      create: { key: KEY, value: JSON.stringify(templates) },
    });
    return NextResponse.json({ success: true, templates });
  } catch (err) {
    console.error("[api/charts/templates] PUT error:", err);
    return NextResponse.json({ error: "Failed to save chart templates" }, { status: 500 });
  }
}
