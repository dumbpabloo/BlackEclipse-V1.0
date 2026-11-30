// ── Investor Eye — submarine cable systems (curated) ────────────────────────
// Cable landing points and trunk routes for the major systems an investor cares
// about (transatlantic, transpacific, Africa, Middle East–Asia, South America).
//
// LICENSING: TeleGeography's cable map is CC BY-NC-SA (NonCommercial) and is
// therefore NOT bundled. This file instead stores authored facts — system name,
// ready-for-service year, design capacity where publicly stated, and the landing
// cities — with approximate great-circle trunks between landings. Facts are not
// copyrightable; the coordinates here are approximate public landing locations
// and must not be used for survey or navigation. No TeleGeography geometry is
// copied. Attribution: curated by BlackEclipse from public cable-system records.
//
// Routes are intentionally trunk-only: branches and unrepeatered spurs are
// omitted, so a cable shows where its main capacity lands, not every spur.

export interface CableLanding {
  name: string;
  country: string;
  /** [lon, lat] */
  coord: [number, number];
}

export interface CableSystem {
  id: string;
  name: string;
  /** Ready-for-service year, when public. */
  rfs: number | null;
  /** Design capacity in Tbps, when publicly stated. */
  capacityTbps: number | null;
  /** Principal owners/consortium, abbreviated. */
  owners: string[];
  landings: CableLanding[];
}

export const CABLE_ATTRIBUTION =
  'Curated by BlackEclipse from public cable-system landing records. Approximate trunks, not survey geometry.';

export const CABLE_DISCLAIMER =
  'Trunk routes only; branches and spurs are omitted. Landing coordinates are approximate and not for navigation.';

const L = {
  virginiaBeach: { name: 'Virginia Beach, US', country: 'United States', coord: [-75.97, 36.85] as [number, number] },
  sopelana: { name: 'Sopelana, ES', country: 'Spain', coord: [-2.98, 43.38] as [number, number] },
  saintHilaire: { name: 'Saint-Hilaire-de-Riez, FR', country: 'France', coord: [-1.95, 46.72] as [number, number] },
  newYork: { name: 'New York, US', country: 'United States', coord: [-73.94, 40.62] as [number, number] },
  bude: { name: 'Bude, GB', country: 'United Kingdom', coord: [-4.55, 50.83] as [number, number] },
  bilbao: { name: 'Bilbao, ES', country: 'Spain', coord: [-3.05, 43.35] as [number, number] },
  lynn: { name: 'Lynn, US', country: 'United States', coord: [-70.95, 42.46] as [number, number] },
  lePorge: { name: 'Le Porge, FR', country: 'France', coord: [-1.19, 44.86] as [number, number] },
  shirley: { name: 'Shirley, US', country: 'United States', coord: [-72.87, 40.79] as [number, number] },
  killala: { name: 'Killala, IE', country: 'Ireland', coord: [-9.22, 54.22] as [number, number] },
  wall: { name: 'Wall Township, US', country: 'United States', coord: [-74.05, 40.15] as [number, number] },
  blaabjerg: { name: 'Blaabjerg, DK', country: 'Denmark', coord: [8.12, 55.53] as [number, number] },
  bandon: { name: 'Bandon, US', country: 'United States', coord: [-124.41, 43.12] as [number, number] },
  ajigaura: { name: 'Ajigaura, JP', country: 'Japan', coord: [140.60, 36.40] as [number, number] },
  shima: { name: 'Shima, JP', country: 'Japan', coord: [136.80, 34.30] as [number, number] },
  maruyama: { name: 'Maruyama, JP', country: 'Japan', coord: [139.90, 35.00] as [number, number] },
  hermosa: { name: 'Hermosa Beach, US', country: 'United States', coord: [-118.40, 33.86] as [number, number] },
  sydney: { name: 'Sydney, AU', country: 'Australia', coord: [151.21, -33.86] as [number, number] },
  auckland: { name: 'Auckland, NZ', country: 'New Zealand', coord: [174.76, -36.85] as [number, number] },
  suva: { name: 'Suva, FJ', country: 'Fiji', coord: [178.44, -18.14] as [number, number] },
  hawaii: { name: 'Hawaii, US', country: 'United States', coord: [-157.86, 21.30] as [number, number] },
  morroBay: { name: 'Morro Bay, US', country: 'United States', coord: [-120.85, 35.37] as [number, number] },
  oregon: { name: 'Pacific City, US', country: 'United States', coord: [-123.96, 45.48] as [number, number] },
  losAngeles: { name: 'Los Angeles, US', country: 'United States', coord: [-118.27, 33.74] as [number, number] },
  valparaiso: { name: 'Valparaíso, CL', country: 'Chile', coord: [-71.62, -33.05] as [number, number] },
  sines: { name: 'Sines, PT', country: 'Portugal', coord: [-8.87, 37.95] as [number, number] },
  fortaleza: { name: 'Fortaleza, BR', country: 'Brazil', coord: [-38.54, -3.72] as [number, number] },
  bocaRaton: { name: 'Boca Raton, US', country: 'United States', coord: [-80.08, 26.36] as [number, number] },
  santos: { name: 'Santos, BR', country: 'Brazil', coord: [-46.33, -23.96] as [number, number] },
  praiaGrande: { name: 'Praia Grande, BR', country: 'Brazil', coord: [-46.40, -24.00] as [number, number] },
  portSaid: { name: 'Port Said, EG', country: 'Egypt', coord: [32.30, 31.26] as [number, number] },
  djibouti: { name: 'Djibouti, DJ', country: 'Djibouti', coord: [43.15, 11.59] as [number, number] },
  mombasa: { name: 'Mombasa, KE', country: 'Kenya', coord: [39.67, -4.05] as [number, number] },
  darEsSalaam: { name: 'Dar es Salaam, TZ', country: 'Tanzania', coord: [39.21, -6.79] as [number, number] },
  beira: { name: 'Beira, MZ', country: 'Mozambique', coord: [34.84, -19.83] as [number, number] },
  durban: { name: 'Durban, ZA', country: 'South Africa', coord: [31.02, -29.86] as [number, number] },
  capeTown: { name: 'Cape Town, ZA', country: 'South Africa', coord: [18.42, -33.92] as [number, number] },
  lagos: { name: 'Lagos, NG', country: 'Nigeria', coord: [3.39, 6.45] as [number, number] },
  accra: { name: 'Accra, GH', country: 'Ghana', coord: [-0.20, 5.56] as [number, number] },
  abidjan: { name: 'Abidjan, CI', country: "Côte d'Ivoire", coord: [-4.02, 5.32] as [number, number] },
  casablanca: { name: 'Casablanca, MA', country: 'Morocco', coord: [-7.59, 33.57] as [number, number] },
  marseille: { name: 'Marseille, FR', country: 'France', coord: [5.37, 43.30] as [number, number] },
  lisbon: { name: 'Lisbon, PT', country: 'Portugal', coord: [-9.14, 38.72] as [number, number] },
  swakopmund: { name: 'Swakopmund, NA', country: 'Namibia', coord: [14.53, -22.68] as [number, number] },
  singapore: { name: 'Singapore, SG', country: 'Singapore', coord: [103.85, 1.29] as [number, number] },
  mumbai: { name: 'Mumbai, IN', country: 'India', coord: [72.88, 19.08] as [number, number] },
  chennai: { name: 'Chennai, IN', country: 'India', coord: [80.27, 13.08] as [number, number] },
  karachi: { name: 'Karachi, PK', country: 'Pakistan', coord: [67.01, 24.86] as [number, number] },
  suez: { name: 'Suez, EG', country: 'Egypt', coord: [32.55, 29.97] as [number, number] },
  alexandria: { name: 'Alexandria, EG', country: 'Egypt', coord: [29.92, 31.20] as [number, number] },
  colombo: { name: 'Colombo, LK', country: 'Sri Lanka', coord: [79.85, 6.93] as [number, number] },
  chikura: { name: 'Chikura, JP', country: 'Japan', coord: [139.95, 34.95] as [number, number] },
  busan: { name: 'Busan, KR', country: 'South Korea', coord: [129.08, 35.18] as [number, number] },
  hongKong: { name: 'Hong Kong, HK', country: 'Hong Kong', coord: [114.17, 22.30] as [number, number] },
  chongming: { name: 'Chongming, CN', country: 'China', coord: [121.40, 31.62] as [number, number] },
  guam: { name: 'Guam, US', country: 'United States', coord: [144.79, 13.44] as [number, number] },
  portMoresby: { name: 'Port Moresby, PG', country: 'Papua New Guinea', coord: [147.18, -9.44] as [number, number] },
  honiara: { name: 'Honiara, SB', country: 'Solomon Islands', coord: [159.95, -9.43] as [number, number] },
  perth: { name: 'Perth, AU', country: 'Australia', coord: [115.86, -31.95] as [number, number] },
  jakarta: { name: 'Jakarta, ID', country: 'Indonesia', coord: [106.85, -6.21] as [number, number] },
  muscat: { name: 'Muscat, OM', country: 'Oman', coord: [58.41, 23.59] as [number, number] },
  portAlberni: { name: 'Port Alberni, CA', country: 'Canada', coord: [-124.81, 49.23] as [number, number] },
};

/**
 * Major systems, ordered by strategic weight rather than alphabetically.
 * Every entry lists only its trunk landings; coordinates are approximate.
 */
export const CABLE_SYSTEMS: CableSystem[] = [
  {
    id: 'marea', name: 'MAREA', rfs: 2017, capacityTbps: 224,
    owners: ['Meta', 'Microsoft', 'Telxius'],
    landings: [L.virginiaBeach, L.sopelana],
  },
  {
    id: 'dunant', name: 'Dunant', rfs: 2021, capacityTbps: 250,
    owners: ['Google'],
    landings: [L.virginiaBeach, L.saintHilaire],
  },
  {
    id: 'grace-hopper', name: 'Grace Hopper', rfs: 2022, capacityTbps: 352,
    owners: ['Google'],
    landings: [L.newYork, L.bude, L.bilbao],
  },
  {
    id: 'amitie', name: 'Amitié', rfs: 2023, capacityTbps: 400,
    owners: ['Meta', 'Microsoft', 'Orange', 'Vodafone'],
    landings: [L.lynn, L.lePorge, L.bude],
  },
  {
    id: 'aeconnect', name: 'AEConnect-1', rfs: 2016, capacityTbps: 52,
    owners: ['Aqua Comms'],
    landings: [L.shirley, L.killala],
  },
  {
    id: 'havfrue', name: 'Havfrue / AEC-2', rfs: 2020, capacityTbps: 108,
    owners: ['Google', 'Meta', 'Bulk Infrastructure'],
    landings: [L.wall, L.blaabjerg],
  },
  {
    id: 'faster', name: 'FASTER', rfs: 2016, capacityTbps: 60,
    owners: ['Google', 'KDDI', 'China Mobile', 'Singtel'],
    landings: [L.bandon, L.ajigaura, L.shima],
  },
  {
    id: 'jupiter', name: 'Jupiter', rfs: 2019, capacityTbps: 60,
    owners: ['Amazon', 'Meta', 'SoftBank', 'NTT'],
    landings: [L.hermosa, L.maruyama],
  },
  {
    id: 'topaz', name: 'Topaz', rfs: 2023, capacityTbps: 36,
    owners: ['Google'],
    landings: [L.portAlberni, L.shima],
  },
  {
    id: 'southern-cross', name: 'Southern Cross', rfs: 2000, capacityTbps: 72,
    owners: ['Southern Cross Cables'],
    landings: [L.sydney, L.auckland, L.suva, L.hawaii, L.morroBay],
  },
  {
    id: 'hawaiki', name: 'Hawaiki', rfs: 2018, capacityTbps: 67,
    owners: ['Hawaiki Submarine Cable'],
    landings: [L.sydney, L.auckland, L.hawaii, L.oregon],
  },
  {
    id: 'curie', name: 'Curie', rfs: 2020, capacityTbps: 72,
    owners: ['Google'],
    landings: [L.losAngeles, L.valparaiso],
  },
  {
    id: 'ellaLink', name: 'EllaLink', rfs: 2021, capacityTbps: 100,
    owners: ['EllaLink', 'Marguerite'],
    landings: [L.sines, L.fortaleza],
  },
  {
    id: 'monet', name: 'Monet', rfs: 2017, capacityTbps: 64,
    owners: ['Google', 'Algar', 'Antel'],
    landings: [L.bocaRaton, L.fortaleza, L.santos],
  },
  {
    id: 'seabras-1', name: 'Seabras-1', rfs: 2017, capacityTbps: 72,
    owners: ['Seaborn Networks'],
    landings: [L.wall, L.praiaGrande],
  },
  {
    id: 'firmina', name: 'Firmina', rfs: 2023, capacityTbps: null,
    owners: ['Google'],
    landings: [L.lynn, L.praiaGrande],
  },
  {
    id: '2africa', name: '2Africa', rfs: 2024, capacityTbps: 180,
    owners: ['Meta', 'China Mobile', 'Orange', 'Vodafone', 'MTN'],
    landings: [
      L.portSaid, L.djibouti, L.mombasa, L.darEsSalaam, L.beira, L.durban,
      L.capeTown, L.lagos, L.accra, L.abidjan, L.casablanca, L.marseille,
    ],
  },
  {
    id: 'equiano', name: 'Equiano', rfs: 2023, capacityTbps: 144,
    owners: ['Google'],
    landings: [L.lisbon, L.lagos, L.swakopmund, L.capeTown],
  },
  {
    id: 'seamewe3', name: 'SEA-ME-WE 3', rfs: 2000, capacityTbps: 48,
    owners: ['Consortium of 92 carriers'],
    landings: [L.singapore, L.mumbai, L.karachi, L.djibouti, L.suez, L.alexandria, L.marseille],
  },
  {
    id: 'seamewe5', name: 'SEA-ME-WE 5', rfs: 2016, capacityTbps: 96,
    owners: ['Consortium of 19 carriers'],
    landings: [L.singapore, L.colombo, L.mumbai, L.djibouti, L.suez, L.marseille],
  },
  {
    id: 'seamewe4', name: 'SEA-ME-WE 4', rfs: 2005, capacityTbps: 48,
    owners: ['Consortium of 16 carriers'],
    landings: [L.singapore, L.chennai, L.mumbai, L.karachi, L.suez, L.alexandria, L.marseille],
  },
  {
    id: 'iax', name: 'India-Asia-Xpress', rfs: 2023, capacityTbps: null,
    owners: ['Reliance Jio', 'Meta'],
    landings: [L.mumbai, L.chennai, L.singapore],
  },
  {
    id: 'apg', name: 'Asia Pacific Gateway', rfs: 2016, capacityTbps: 55,
    owners: ['Consortium of 8 carriers'],
    landings: [L.chikura, L.busan, L.hongKong, L.singapore],
  },
  {
    id: 'sjc', name: 'SJC', rfs: 2013, capacityTbps: 28,
    owners: ['Consortium of 9 carriers'],
    landings: [L.singapore, L.hongKong, L.chikura],
  },
  {
    id: 'ncp', name: 'New Cross Pacific', rfs: 2018, capacityTbps: 80,
    owners: ['Consortium of 8 carriers'],
    landings: [L.chongming, L.busan, L.maruyama, L.oregon],
  },
  {
    id: 'plcn', name: 'Pacific Light', rfs: 2022, capacityTbps: 144,
    owners: ['Google', 'Meta'],
    landings: [L.hongKong, L.losAngeles],
  },
  {
    id: 'hka', name: 'Hong Kong-Americas', rfs: 2021, capacityTbps: 74,
    owners: ['Consortium of 7 carriers'],
    landings: [L.hongKong, L.guam, L.hawaii, L.losAngeles],
  },
  {
    id: 'jga', name: 'Japan-Guam-Australia', rfs: 2020, capacityTbps: 58,
    owners: ['Google', 'RTI', 'AARNet'],
    landings: [L.maruyama, L.guam, L.sydney],
  },
  {
    id: 'coral-sea', name: 'Coral Sea Cable', rfs: 2019, capacityTbps: 20,
    owners: ['Australian Government', 'Solomon Islands'],
    landings: [L.sydney, L.portMoresby, L.honiara],
  },
  {
    id: 'asc', name: 'Australia-Singapore Cable', rfs: 2018, capacityTbps: 40,
    owners: ['Vocus', 'Nextgen'],
    landings: [L.perth, L.jakarta, L.singapore],
  },
  {
    id: 'oac', name: 'Oman Australia Cable', rfs: 2022, capacityTbps: 48,
    owners: ['SUBCO'],
    landings: [L.muscat, L.perth],
  },
];

export interface CableSegment {
  id: string;
  systemId: string;
  systemName: string;
  from: [number, number];
  to: [number, number];
  fromName: string;
  toName: string;
}

/**
 * Split a trunk into drawable segments. Segments that cross the antimeridian
 * are split at ±180 so the map never draws a line the long way around the
 * world. `map-echarts` renders `lines` as explicit coordinate pairs, so this is
 * where a multi-waypoint cable becomes several segments.
 */
export function cableSegments(systems: CableSystem[] = CABLE_SYSTEMS): CableSegment[] {
  const out: CableSegment[] = [];
  for (const system of systems) {
    for (let i = 0; i < system.landings.length - 1; i++) {
      const a = system.landings[i];
      const b = system.landings[i + 1];
      const [lonA, latA] = a.coord;
      const [lonB, latB] = b.coord;
      if (Math.abs(lonB - lonA) <= 180) {
        out.push({
          id: `${system.id}-${i}`,
          systemId: system.id,
          systemName: system.name,
          from: a.coord,
          to: b.coord,
          fromName: a.name,
          toName: b.name,
        });
        continue;
      }
      // Unwrap to the shorter direction, then split where it crosses ±180.
      const delta = ((lonB - lonA + 540) % 360) - 180;
      const lonBUnwrapped = lonA + delta;
      const crossing = lonA + delta > 180 ? 180 : -180;
      const t = (crossing - lonA) / delta;
      const latCross = latA + (latB - latA) * t;
      const aEdge: [number, number] = [crossing, latCross];
      const bEdge: [number, number] = [crossing > 0 ? -180 : 180, latCross];
      out.push({
        id: `${system.id}-${i}a`,
        systemId: system.id,
        systemName: system.name,
        from: a.coord,
        to: aEdge,
        fromName: a.name,
        toName: b.name,
      });
      out.push({
        id: `${system.id}-${i}b`,
        systemId: system.id,
        systemName: system.name,
        from: bEdge,
        to: b.coord,
        fromName: a.name,
        toName: b.name,
      });
    }
  }
  return out;
}

/** Landing stations, deduped by name, for counts and the panel list. */
export function cableLandingCount(): number {
  const seen = new Set<string>();
  for (const system of CABLE_SYSTEMS) {
    for (const landing of system.landings) seen.add(landing.name);
  }
  return seen.size;
}
