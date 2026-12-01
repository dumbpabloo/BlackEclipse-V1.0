import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// NASA GIBS — public-domain satellite imagery (no key). We request a regional
// true-colour crop for the selected place and stream the JPEG back. It is a
// recent daily composite, not a live feed: VIIRS true colour lags ~1–2 days and
// clouds are part of the image.
const GIBS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
const CACHE_TTL_MS = 60 * 60 * 1000;

interface CacheEntry {
  at: number;
  body: ArrayBuffer;
  contentType: string;
  meta: Record<string, string>;
}
const cache = new Map<string, CacheEntry>();

function isoDate(daysAgo: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const lat = Number(searchParams.get('lat') ?? '20');
  const lon = Number(searchParams.get('lon') ?? '0');
  const span = clamp(Number(searchParams.get('span') ?? '18'), 4, 60);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return NextResponse.json({ error: 'lat/lon required' }, { status: 400 });
  }
  const west = clamp(lon - span, -180, 180);
  const east = clamp(lon + span, -180, 180);
  const south = clamp(lat - span * 0.7, -85, 85);
  const north = clamp(lat + span * 0.7, -85, 85);
  const date = isoDate(2);
  const layer = 'VIIRS_SNPP_CorrectedReflectance_TrueColor';
  const key = `${layer}:${date}:${west.toFixed(1)}:${south.toFixed(1)}:${east.toFixed(1)}:${north.toFixed(1)}`;

  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return new NextResponse(cached.body, {
      headers: { 'Content-Type': cached.contentType, ...cached.meta },
    });
  }

  // VIIRS can be missing for a region on a given day (the service returns a
  // near-empty tile). MODIS Terra is more consistently available, and we walk
  // back a few days before giving up. A tiny body is treated as "no imagery",
  // never rendered as a black rectangle.
  const dates = [isoDate(2), isoDate(5), isoDate(10)];
  for (const imageryDate of dates) {
    const params = new URLSearchParams({
      SERVICE: 'WMS',
      VERSION: '1.1.1',
      REQUEST: 'GetMap',
      LAYERS: 'MODIS_Terra_CorrectedReflectance_TrueColor',
      STYLES: '',
      FORMAT: 'image/jpeg',
      SRS: 'EPSG:4326',
      BBOX: `${west},${south},${east},${north}`,
      WIDTH: '900',
      HEIGHT: '620',
      TIME: imageryDate,
    });
    try {
      const res = await fetch(`${GIBS}?${params.toString()}`, {
        headers: { Accept: 'image/jpeg', 'User-Agent': 'BlackEclipse/0.4 (investor-eye)' },
        signal: AbortSignal.timeout(30_000),
        cache: 'no-store',
      });
      const type = res.headers.get('content-type') ?? 'image/jpeg';
      if (!res.ok || !type.startsWith('image/')) continue;
      const body = await res.arrayBuffer();
      if (body.byteLength < 12_000) continue;
      const actualKey = `${layer}:${imageryDate}:${west.toFixed(1)}:${south.toFixed(1)}:${east.toFixed(1)}:${north.toFixed(1)}`;
      const meta = {
        'Cache-Control': 'private, max-age=3600',
        'X-Imagery-Date': imageryDate,
        'X-Imagery-Layer': layer,
        'X-Imagery-Source': 'NASA GIBS',
      };
      cache.set(actualKey, { at: Date.now(), body, contentType: type, meta });
      return new NextResponse(body, { headers: { 'Content-Type': type, ...meta } });
    } catch {
      // Try the next date.
    }
  }

  return NextResponse.json(
    { error: 'NASA GIBS returned no usable imagery for this region.' },
    { status: 502 },
  );
}
