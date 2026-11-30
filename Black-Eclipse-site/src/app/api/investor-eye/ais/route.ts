import { NextResponse } from 'next/server';
import { resolveProviderKey } from '@/lib/provider-keys';
import {
  AIS_ATTRIBUTION, AIS_DISCLAIMER,
  type AisNode, type AisPayload,
} from '@/lib/investor-eye/ais';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// AISStream — optional live AIS WebSocket. The key lives in the encrypted vault
// (Settings → Investor Eye → AISStream) or AISSTREAM_API_KEY in the environment.
//
// We intentionally sample regions around the tracked chokepoints/ports instead
// of subscribing to the whole planet: free-tier volume is bounded, and this is
// an investment-context layer, not a global VTS. The result is a SAMPLE and the
// UI says so.
const STREAM_URL = 'wss://stream.aisstream.io/v0/stream';
const SAMPLE_MS = 12_000;
const CACHE_TTL_MS = 45_000;
const MAX_NODES = 800;

/** [south, west] → [north, east] boxes around key maritime nodes. */
const BOXES: Array<[[number, number], [number, number]]> = [
  [[24, 54], [28, 58]],     // Hormuz
  [[11, 41], [15, 45]],     // Bab el-Mandeb
  [[28, 31], [32, 34]],     // Suez
  [[1, 99], [6, 105]],      // Malacca / Singapore
  [[7, -81], [11, -77]],    // Panama
  [[34, -8], [38, -4]],     // Gibraltar
  [[21, 118], [26, 122]],   // Taiwan
  [[29, 120], [34, 124]],   // Shanghai / Yangtze
  [[50, 2], [53, 6]],       // Rotterdam
  [[32, -120], [35, -117]], // LA / Long Beach
  [[33, 127], [37, 131]],   // Busan
  [[-35, 17], [-32, 20]],   // Cape of Good Hope
];

interface CacheEntry {
  at: number;
  payload: AisPayload;
}
let cache: CacheEntry | null = null;
let pending: Promise<AisPayload> | null = null;

interface AisMessage {
  MessageType?: string;
  MetaData?: {
    MMSI?: number | string;
    ShipName?: string;
    latitude?: number;
    longitude?: number;
    time_utc?: string;
  };
  Message?: {
    PositionReport?: {
      Latitude?: number;
      Longitude?: number;
      Sog?: number;
      Cog?: number;
      TrueHeading?: number;
      NavigationalStatus?: number;
      UserID?: number;
    };
  };
  error?: string;
}

function emptyPayload(error: string): AisPayload {
  return {
    generatedAt: new Date().toISOString(),
    status: 'unavailable',
    source: 'AISSTREAM',
    nodes: [],
    error,
    attribution: AIS_ATTRIBUTION,
    disclaimer: AIS_DISCLAIMER,
  };
}

/**
 * Open one short subscription, collect PositionReports until the timer fires,
 * then close. The promise always resolves — a provider failure is a labelled
 * payload, never a thrown 500 that the HUD would have to guess about.
 */
function sampleAis(apiKey: string): Promise<AisPayload> {
  return new Promise((resolve) => {
    let settled = false;
    let opened = false;
    const nodes = new Map<string, AisNode>();

    const finish = (payload: AisPayload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* already closed */ }
      resolve(payload);
    };

    const collected = (): AisPayload => {
      const list = [...nodes.values()].slice(0, MAX_NODES);
      return {
        generatedAt: new Date().toISOString(),
        status: list.length > 0 ? 'ok' : 'unavailable',
        source: 'AISSTREAM',
        nodes: list,
        error: list.length === 0 ? 'No position reports arrived in the live sample window.' : null,
        attribution: AIS_ATTRIBUTION,
        disclaimer: AIS_DISCLAIMER,
      };
    };

    let ws: WebSocket;
    try {
      ws = new WebSocket(STREAM_URL);
    } catch (err) {
      resolve(emptyPayload(`AISStream connection failed: ${String(err)}`));
      return;
    }

    const timer = setTimeout(() => {
      if (!opened) {
        finish(emptyPayload('AISStream did not open within the sample window.'));
        return;
      }
      finish(collected());
    }, SAMPLE_MS);

    ws.addEventListener('open', () => {
      opened = true;
      try {
        ws.send(JSON.stringify({
          APIKey: apiKey,
          BoundingBoxes: BOXES,
          FilterMessageTypes: ['PositionReport'],
        }));
      } catch (err) {
        finish(emptyPayload(`AISStream subscribe failed: ${String(err)}`));
      }
    });

    ws.addEventListener('error', () => {
      finish(emptyPayload('AISStream WebSocket error.'));
    });

    ws.addEventListener('close', () => {
      if (!settled && opened) finish(collected());
    });

    ws.addEventListener('message', (event) => {
      let msg: AisMessage;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }
      if (msg.error || msg.MessageType !== 'PositionReport') return;
      const p = msg.Message?.PositionReport;
      const meta = msg.MetaData;
      if (!p || !meta) return;
      const mmsi = String(p.UserID ?? meta.MMSI ?? '').trim();
      const lat = Number(p.Latitude ?? meta.latitude);
      const lon = Number(p.Longitude ?? meta.longitude);
      if (!mmsi || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return;
      nodes.set(mmsi, {
        mmsi,
        name: String(meta.ShipName ?? '').trim() || `MMSI ${mmsi}`,
        lat,
        lon,
        sog: Number.isFinite(Number(p.Sog)) ? Number(p.Sog) : null,
        cog: Number.isFinite(Number(p.Cog)) ? Number(p.Cog) : null,
        heading: Number.isFinite(Number(p.TrueHeading)) && Number(p.TrueHeading) !== 511
          ? Number(p.TrueHeading)
          : null,
        navStatus: Number.isFinite(Number(p.NavigationalStatus)) ? Number(p.NavigationalStatus) : null,
        time: meta.time_utc ?? null,
      });
    });
  });
}

export async function GET() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return NextResponse.json(cache.payload, { headers: { 'Cache-Control': 'private, max-age=15' } });
  }

  const apiKey = await resolveProviderKey('AISSTREAM_API_KEY').catch(() => null);
  if (!apiKey) {
    const payload: AisPayload = {
      generatedAt: new Date().toISOString(),
      status: 'key_required',
      source: 'AISSTREAM',
      nodes: [],
      error: 'Add an AISStream key in Settings → Investor Eye.',
      attribution: AIS_ATTRIBUTION,
      disclaimer: AIS_DISCLAIMER,
    };
    return NextResponse.json(payload);
  }

  if (!pending) {
    pending = sampleAis(apiKey)
      .then((payload) => {
        if (payload.status === 'ok') cache = { at: Date.now(), payload };
        return payload;
      })
      .finally(() => { pending = null; });
  }
  const payload = await pending;
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, max-age=15' } });
}
