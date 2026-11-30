import { NextResponse } from 'next/server';
import type { MaritimeNode, MaritimePayload } from '@/lib/investor-eye/maritime';
import { MARITIME_ATTRIBUTION, MARITIME_DISCLAIMER, maritimeStatus } from '@/lib/investor-eye/maritime';

export const dynamic = 'force-dynamic';

// IMF PortWatch — daily AIS-derived port and chokepoint activity. Public ArcGIS
// Feature Services, no key. We proxy and normalize them so the browser never
// talks to a third-party host and the HUD can label the source honestly.
//
// This is a DAILY BASELINE, not live AIS: the UI says so wherever it appears.
const ARCGIS =
  'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services';
const CACHE_TTL_MS = 30 * 60 * 1000;
const PORT_LIMIT = 24;
const WINDOW_DAYS = 40;

interface CacheEntry {
  at: number;
  payload: MaritimePayload;
}
let cache: CacheEntry | null = null;

interface ArcFeature {
  attributes?: Record<string, unknown>;
}

interface ArcResponse {
  features?: ArcFeature[];
  error?: { message?: string };
}

function isoDate(daysAgo: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

async function query(
  service: string,
  params: Record<string, string>,
  timeoutMs = 25_000,
): Promise<ArcResponse> {
  const url = new URL(`${ARCGIS}/${service}/FeatureServer/0/query`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  // URLSearchParams serializes a space as "+". ArcGIS' SQL parser does NOT
  // decode "+" in `where`/`orderByFields` and answers a misleading
  // "Invalid URL", so force %20.
  const href = url.toString().replace(/\+/g, '%20');
  const res = await fetch(href, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`${service}: HTTP ${res.status}`);
  const json = (await res.json()) as ArcResponse;
  if (json.error) throw new Error(`${service}: ${json.error.message ?? 'provider error'}`);
  return json;
}

/**
 * Query one id's daily rows.
 *
 * WHY THE FALLBACK: PortWatch's ArcGIS service is unusually strict about the
 * `where` grammar. It rejects an uppercase `DATE` literal and rejects
 * `orderByFields=date` (the date field is DateOnly), both surfacing as a
 * misleading `Invalid URL` error. `returnGeometry=false` is also required
 * because these are tables. The working query uses lowercase `date '...'`.
 *
 * If the filtered query still fails, the fallback sorts by ObjectId (monotonic,
 * so newest last) and takes the newest rows without a date predicate. The
 * fallback is still real provider data — nothing is estimated or interpolated.
 */
async function queryDaily(
  service: string,
  id: string,
  fields: string,
  fromDate: string,
): Promise<ArcFeature[]> {
  const safeId = id.replace(/'/g, "''");
  const attempts: Array<Record<string, string>> = [
    {
      where: `portid = '${safeId}' AND date >= date '${fromDate}'`,
      outFields: fields,
      returnGeometry: 'false',
      outSR: '4326',
      resultRecordCount: '2000',
      f: 'json',
    },
    // No date predicate: newest rows by ObjectId. Survives a date-grammar change
    // and is the fallback when the provider throttles the filtered query.
    {
      where: `portid = '${safeId}'`,
      outFields: fields,
      returnGeometry: 'false',
      outSR: '4326',
      resultRecordCount: '60',
      orderByFields: 'ObjectId DESC',
      f: 'json',
    },
  ];

  for (const params of attempts) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await query(service, params, 10_000);
        const features = res.features ?? [];
        if (features.length > 0) return features;
        break;
      } catch {
        // A throttled request gets one short backoff; a grammar rejection does
        // not, so the fallback is tried immediately.
        await new Promise((resolve) => setTimeout(resolve, 400 + attempt * 800));
      }
    }
  }
  throw new Error(`${service}: no usable daily rows for ${id}`);
}

function attr(feature: ArcFeature): Record<string, unknown> {
  return feature.attributes ?? {};
}

function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

interface DailyRow {
  date: string;
  total: number;
  capacity: number | null;
  capacityTanker: number | null;
}

function dailyByPort(features: ArcFeature[], kind: 'chokepoint' | 'port', since: string): Map<string, DailyRow[]> {
  const map = new Map<string, DailyRow[]>();
  for (const feature of features) {
    const a = attr(feature);
    const id = str(a.portid);
    const date = String(a.date ?? '').slice(0, 10);
    const total = kind === 'port' ? num(a.portcalls) : num(a.n_total);
    const capacity = kind === 'port'
      ? (num(a.import) ?? 0) + (num(a.export) ?? 0)
      : num(a.capacity);
    if (!id || !date || date < since || total == null) continue;
    const rows = map.get(id) ?? [];
    rows.push({
      date,
      total,
      capacity,
      capacityTanker: kind === 'port' ? num(a.portcalls_tanker) : num(a.capacity_tanker),
    });
    map.set(id, rows);
  }
  for (const rows of map.values()) rows.sort((a, b) => a.date.localeCompare(b.date));
  return map;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      out[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function normalizeNode(
  a: Record<string, unknown>,
  kind: 'chokepoint' | 'port',
  rows: DailyRow[] | undefined,
): MaritimeNode | null {
  const id = str(a.portid);
  const name = str(a.portname);
  const lon = num(a.lon);
  const lat = num(a.lat);
  if (!id || !name || lon == null || lat == null) return null;

  const ordered = rows ?? [];
  const latestRow = ordered[ordered.length - 1] ?? null;
  const last7 = ordered.slice(-7).map((r) => r.total);
  const prior7 = ordered.slice(-14, -7).map((r) => r.total);
  const avg7 = average(last7);
  const priorAvg = average(prior7);
  const changePct = avg7 != null && priorAvg != null && priorAvg > 0
    ? ((avg7 - priorAvg) / priorAvg) * 100
    : null;
  const status = latestRow ? maritimeStatus(changePct) : 'unavailable';
  const industries = [a.industry_top1, a.industry_top2, a.industry_top3]
    .map(str)
    .filter(Boolean);

  return {
    id,
    kind,
    name,
    country: str(a.country) || undefined,
    iso3: str(a.ISO3) || undefined,
    lon,
    lat,
    latest: latestRow?.total ?? null,
    date: latestRow?.date ?? null,
    avg7: avg7 != null ? Number(avg7.toFixed(2)) : null,
    prior7: priorAvg != null ? Number(priorAvg.toFixed(2)) : null,
    changePct: changePct != null ? Number(changePct.toFixed(1)) : null,
    status,
    annualVessels: num(a.vessel_count_total) ?? undefined,
    industries,
    capacity: latestRow?.capacity ?? null,
    capacityTanker: latestRow?.capacityTanker ?? null,
  };
}

/**
 * Fetch daily rows for many ids with the fewest requests the service tolerates.
 *
 * A combined `date` predicate is rejected once an OR is present, so the bulk
 * pass drops the date predicate, orders by ObjectId DESC (newest first) and
 * trims to the window locally. Ids the bulk pass did not cover fall back to
 * narrow per-id queries. Fewer requests materially reduces the provider's
 * intermittent "Invalid URL" / throttling responses.
 */
async function fetchDailyGroups(
  service: string,
  ids: string[],
  fields: string,
  fromDate: string,
  errors: string[],
): Promise<ArcFeature[]> {
  const byId = new Map<string, ArcFeature[]>();
  const chunks: string[][] = [];
  const deadline = Date.now() + 16_000;
  for (let i = 0; i < ids.length; i += 6) chunks.push(ids.slice(i, i + 6));

  const work = (async () => {
    await mapLimit(chunks, 2, async (chunk) => {
      const where = chunk
        .map((id) => `portid = '${id.replace(/'/g, "''")}'`)
        .join(' OR ');
      try {
        const res = await query(service, {
          where,
          outFields: fields,
          returnGeometry: 'false',
          outSR: '4326',
          resultRecordCount: '2000',
          orderByFields: 'ObjectId DESC',
          f: 'json',
        }, 8_000);
        for (const feature of res.features ?? []) {
          const id = str(attr(feature).portid);
          if (!id || !chunk.includes(id)) continue;
          const rows = byId.get(id) ?? [];
          rows.push(feature);
          byId.set(id, rows);
        }
      } catch (err) {
        errors.push(String(err instanceof Error ? err.message : err));
      }
    });

    const missing = ids.filter((id) => !byId.has(id));
    await mapLimit(missing, 2, async (id) => {
      if (Date.now() > deadline) return;
      try {
        byId.set(id, await queryDaily(service, id, fields, fromDate));
      } catch (err) {
        errors.push(String(err instanceof Error ? err.message : err));
      }
    });
  })();

  // The provider can hang a request for its full timeout. A response with the
  // rows collected so far is more useful than waiting: the panel labels those
  // ids missing instead of showing a spinner for a minute.
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 12_000))]);

  return [...byId.values()].flat();
}

export async function GET() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return NextResponse.json(cache.payload, {
      headers: { 'Cache-Control': 'private, max-age=300' },
    });
  }

  const errors: string[] = [];
  const fromDate = isoDate(WINDOW_DAYS);

  const [chokeRef, portRef] = await Promise.all([
    query('PortWatch_chokepoints_database', {
      where: '1=1',
      outFields:
        'portid,portname,lat,lon,vessel_count_total,industry_top1,industry_top2,industry_top3',
      resultRecordCount: '100',
      outSR: '4326',
      f: 'json',
    }).catch((err) => {
      errors.push(String(err instanceof Error ? err.message : err));
      return { features: [] } as ArcResponse;
    }),
    query('PortWatch_ports_database', {
      where: '1=1',
      outFields:
        'portid,portname,country,ISO3,lat,lon,vessel_count_total,industry_top1,industry_top2,industry_top3',
      orderByFields: 'vessel_count_total DESC',
      resultRecordCount: String(PORT_LIMIT),
      outSR: '4326',
      f: 'json',
    }).catch((err) => {
      errors.push(String(err instanceof Error ? err.message : err));
      return { features: [] } as ArcResponse;
    }),
  ]);

  const portIds = (portRef.features ?? [])
    .map((f) => str(attr(f).portid))
    .filter(Boolean);
  const chokeIds = (chokeRef.features ?? [])
    .map((f) => str(attr(f).portid))
    .filter(Boolean);

  // Bulk-by-chunk first, narrow per-id only for ids the bulk pass missed.
  const [chokeDailyFeatures, portDailyFeatures] = await Promise.all([
    fetchDailyGroups(
      'Daily_Chokepoints_Data', chokeIds,
      'date,portid,n_total,capacity,capacity_tanker', fromDate, errors,
    ),
    fetchDailyGroups(
      'Daily_Ports_Data', portIds,
      'date,portid,portcalls,portcalls_tanker,import,export', fromDate, errors,
    ),
  ]);

  const chokeRows = dailyByPort(chokeDailyFeatures, 'chokepoint', fromDate);
  const portRows = dailyByPort(portDailyFeatures, 'port', fromDate);

  const nodes: MaritimeNode[] = [
    ...(chokeRef.features ?? [])
      .map((f) => normalizeNode(attr(f), 'chokepoint', chokeRows.get(str(attr(f).portid))))
      .filter((n): n is MaritimeNode => Boolean(n)),
    ...(portRef.features ?? [])
      .map((f) => normalizeNode(attr(f), 'port', portRows.get(str(attr(f).portid))))
      .filter((n): n is MaritimeNode => Boolean(n)),
  ];

  const payload: MaritimePayload = {
    generatedAt: new Date().toISOString(),
    status: nodes.some((n) => n.latest != null) ? 'ok' : 'unavailable',
    source: 'IMF_PORTWATCH',
    nodes,
    errors,
    attribution: MARITIME_ATTRIBUTION,
    disclaimer: MARITIME_DISCLAIMER,
  };

  if (payload.status === 'ok') cache = { at: Date.now(), payload };
  return NextResponse.json(payload, {
    headers: { 'Cache-Control': 'private, max-age=300' },
  });
}
