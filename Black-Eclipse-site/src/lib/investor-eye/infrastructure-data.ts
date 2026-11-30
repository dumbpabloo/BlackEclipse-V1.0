// ── Investor Eye — strategic infrastructure catalogue ───────────────────────
// A curated subset of OpenStreetMap infrastructure, derived from the same ODbL
// extract used by God's Eye View (datacenters via OSM; dams via OpenInfraMap /
// OSM). This is a DATABASE, not MIT code: the data portion is ODbL 1.0 and must
// keep the attribution below. Coordinates are polygon centroids, not rooftop
// precision; use them for regional context, not site due diligence.
//
// Attribution: © OpenStreetMap contributors (ODbL 1.0); Open Infrastructure Map.
// Source: https://www.openstreetmap.org/copyright · https://openinframap.org/
//
// Generated 2026-11-30 from the GEV ODbL extract; 140 datacenter
// nodes (one per 4° cell, named only) and the 120
// highest-output dams with >=20 MW nameplate output.

export type InfrastructureKind = 'datacenter' | 'dam';

export interface InfrastructureNode {
  id: string;
  kind: InfrastructureKind;
  name: string;
  operator?: string;
  lon: number;
  lat: number;
  /** Nameplate output for hydro dams, MW. Absent for datacenters. */
  capacityMw?: number;
  source?: string;
}

export const INFRASTRUCTURE_NODES: InfrastructureNode[] = [
  {
    "id": "dc-1176042553",
    "kind": "datacenter",
    "name": "AWS",
    "operator": "Amazon Web Services",
    "lon": -70.8501,
    "lat": -52.94216
  },
  {
    "id": "dc-703242718",
    "kind": "datacenter",
    "name": "Equinix data center - ST4",
    "operator": "Equinix",
    "lon": -71.3997,
    "lat": -33.95613
  },
  {
    "id": "dc-1472876777",
    "kind": "datacenter",
    "name": "KM 0 Silica Networks AVC",
    "operator": "",
    "lon": -56.7089,
    "lat": -36.48636
  },
  {
    "id": "dc-263818700",
    "kind": "datacenter",
    "name": "Datacenter Telecom",
    "operator": "TELECOM ARGENTINA S.A.",
    "lon": -58.6821,
    "lat": -34.46728
  },
  {
    "id": "dc-1394574558",
    "kind": "datacenter",
    "name": "Datacenter Ingeniero José Luis Massera",
    "operator": "ANTEL",
    "lon": -55.94724,
    "lat": -34.72509
  },
  {
    "id": "dc-1471853439",
    "kind": "datacenter",
    "name": "Edificio de Telecomunicaciones",
    "operator": "",
    "lon": -64.42709,
    "lat": -31.41401
  },
  {
    "id": "dc-1293731091",
    "kind": "datacenter",
    "name": "G2K Argentina SA",
    "operator": "",
    "lon": -60.22239,
    "lat": -33.32838
  },
  {
    "id": "dc-1064447685",
    "kind": "datacenter",
    "name": "Armazém Cloud",
    "operator": "",
    "lon": -48.8835,
    "lat": -26.23582
  },
  {
    "id": "dc-856975112",
    "kind": "datacenter",
    "name": "Central telefônica da Vivo",
    "operator": "VIVO SA",
    "lon": -48.05253,
    "lat": -23.59194
  },
  {
    "id": "dc-1175053016",
    "kind": "datacenter",
    "name": "Condomínio Galpões Comericiais (DATA CENTER)",
    "operator": "Ubatã Empreendimentos Imobiliários e Lazer LTDA",
    "lon": -47.10676,
    "lat": -22.77135
  },
  {
    "id": "dc-1332106440",
    "kind": "datacenter",
    "name": "Centro de Entrenamiento Tecnológico",
    "operator": "UNMSM - Huawei",
    "lon": -77.08549,
    "lat": -12.05296
  },
  {
    "id": "dc-1447472694",
    "kind": "datacenter",
    "name": "Centro de Datos - CNT",
    "operator": "",
    "lon": -80.08548,
    "lat": -2.19928
  },
  {
    "id": "dc-1437038742",
    "kind": "datacenter",
    "name": "CNT - Nodo Bastión CTG",
    "operator": "",
    "lon": -79.93001,
    "lat": -2.10618
  },
  {
    "id": "dc-304507029",
    "kind": "datacenter",
    "name": "Centro de Informática (CPD)",
    "operator": "",
    "lon": -47.86584,
    "lat": -15.77277
  },
  {
    "id": "dc-1427547793",
    "kind": "datacenter",
    "name": "Rio AI City",
    "operator": "",
    "lon": -43.37804,
    "lat": -22.96596
  },
  {
    "id": "dc-1105703906",
    "kind": "datacenter",
    "name": "Data Center (Ministério Público de Minas Gerais)",
    "operator": "",
    "lon": -43.97867,
    "lat": -19.92902
  },
  {
    "id": "dc-695745461",
    "kind": "datacenter",
    "name": "Centro de Processamento de Dados - UEFS",
    "operator": "Universidade Estadual de Feira de Santana",
    "lon": -38.97301,
    "lat": -12.20248
  },
  {
    "id": "dc-808900331",
    "kind": "datacenter",
    "name": "AngoNap Fortaleza",
    "operator": "Angola Cables",
    "lon": -38.46179,
    "lat": -3.73525
  },
  {
    "id": "dc-1360441669",
    "kind": "datacenter",
    "name": "Grupo IDDEA",
    "operator": "",
    "lon": -103.37076,
    "lat": 20.63734
  },
  {
    "id": "dc-771466445",
    "kind": "datacenter",
    "name": "Centro de datos KIO MEX6",
    "operator": "KIO",
    "lon": -99.55552,
    "lat": 19.20219
  },
  {
    "id": "dc-209117217",
    "kind": "datacenter",
    "name": "Evocative Santa Clara SJC11",
    "operator": "",
    "lon": -121.96202,
    "lat": 37.38953
  },
  {
    "id": "dc-531709017",
    "kind": "datacenter",
    "name": "AT&T Center",
    "operator": "American Telephone & Telegraph",
    "lon": -117.15899,
    "lat": 32.74768
  },
  {
    "id": "dc-172739950",
    "kind": "datacenter",
    "name": "Switch12",
    "operator": "Switch",
    "lon": -115.21341,
    "lat": 36.06143
  },
  {
    "id": "dc-967131562",
    "kind": "datacenter",
    "name": "Date Center West - Eugene",
    "operator": "Data Center West, Inc.",
    "lon": -122.88043,
    "lat": 42.33244
  },
  {
    "id": "dc-965755845",
    "kind": "datacenter",
    "name": "CenturyLink",
    "operator": "CenturyLink",
    "lon": -123.03376,
    "lat": 44.93803
  },
  {
    "id": "dc-1448293080",
    "kind": "datacenter",
    "name": "Centro de datos KIO HER1",
    "operator": "KIO",
    "lon": -110.96078,
    "lat": 29.08547
  },
  {
    "id": "dc-828228235",
    "kind": "datacenter",
    "name": "StrongMind",
    "operator": "",
    "lon": -111.84103,
    "lat": 33.34258
  },
  {
    "id": "dc-795384117",
    "kind": "datacenter",
    "name": "PHX-10",
    "operator": "Microsoft",
    "lon": -112.36525,
    "lat": 33.408
  },
  {
    "id": "dc-597876724",
    "kind": "datacenter",
    "name": "Digital Realty Dallas DFW28",
    "operator": "Digital Realty",
    "lon": -96.71286,
    "lat": 32.96722
  },
  {
    "id": "dc-671838900",
    "kind": "datacenter",
    "name": "Rice Data Center",
    "operator": "",
    "lon": -95.44344,
    "lat": 29.65818
  },
  {
    "id": "dc-1504463315",
    "kind": "datacenter",
    "name": "MDC",
    "operator": "",
    "lon": -106.31,
    "lat": 31.75002
  },
  {
    "id": "dc-1455361421",
    "kind": "datacenter",
    "name": "IONIC Digital Cedarvale",
    "operator": "IONIC Digital",
    "lon": -103.44874,
    "lat": 31.51258
  },
  {
    "id": "dc-1448291730",
    "kind": "datacenter",
    "name": "Centro de datos KIO MTY1",
    "operator": "KIO",
    "lon": -100.35862,
    "lat": 25.64917
  },
  {
    "id": "dc-1344366214",
    "kind": "datacenter",
    "name": "CyrusOne SAT10 & SAT11",
    "operator": "CyrusOne",
    "lon": -98.78799,
    "lat": 29.41852
  },
  {
    "id": "dc-1510517631",
    "kind": "datacenter",
    "name": "Amazon Web Services",
    "operator": "Amazon Web Services",
    "lon": -90.18799,
    "lat": 32.41181
  },
  {
    "id": "dc-578412815",
    "kind": "datacenter",
    "name": "Meta Los Lunas Data Center",
    "operator": "Meta",
    "lon": -106.77907,
    "lat": 34.83041
  },
  {
    "id": "dc-1083841125",
    "kind": "datacenter",
    "name": "T5@Colorado Springs",
    "operator": "",
    "lon": -104.78845,
    "lat": 38.78612
  },
  {
    "id": "dc-1282875386",
    "kind": "datacenter",
    "name": "MineOne Wyoming Data Center",
    "operator": "MineOne",
    "lon": -104.89524,
    "lat": 41.12525
  },
  {
    "id": "dc-1024051963",
    "kind": "datacenter",
    "name": "Meta Eagle Mountain Data Center",
    "operator": "Meta",
    "lon": -112.01507,
    "lat": 40.26851
  },
  {
    "id": "dc-1056658555",
    "kind": "datacenter",
    "name": "Flexential Salt Lake City - Millcreek",
    "operator": "Flexential",
    "lon": -111.88499,
    "lat": 40.68539
  },
  {
    "id": "dc-1490401523",
    "kind": "datacenter",
    "name": "Argo Data Center",
    "operator": "",
    "lon": -100.86897,
    "lat": 33.77833
  },
  {
    "id": "dc-159959672",
    "kind": "datacenter",
    "name": "TierPoint",
    "operator": "",
    "lon": -95.98869,
    "lat": 36.15861
  },
  {
    "id": "dc-438077632",
    "kind": "datacenter",
    "name": "Microsoft",
    "operator": "Microsoft",
    "lon": -93.825,
    "lat": 41.54062
  },
  {
    "id": "dc-581234765",
    "kind": "datacenter",
    "name": "Cloud Storage Corp",
    "operator": "",
    "lon": -99.30024,
    "lat": 38.87215
  },
  {
    "id": "dc-837139011",
    "kind": "datacenter",
    "name": "ForceAmp.com",
    "operator": "",
    "lon": -91.58709,
    "lat": 41.70402
  },
  {
    "id": "dc-52227492",
    "kind": "datacenter",
    "name": "Flexential Minneapolis - Chaska",
    "operator": "Flexential",
    "lon": -93.59911,
    "lat": 44.85149
  },
  {
    "id": "dc-388148510",
    "kind": "datacenter",
    "name": "TierPoint Little Rock",
    "operator": "",
    "lon": -92.44473,
    "lat": 34.75627
  },
  {
    "id": "dc-1386017490",
    "kind": "datacenter",
    "name": "Amazon Web Services",
    "operator": "Amazon Web Services",
    "lon": -119.61983,
    "lat": 45.8517
  },
  {
    "id": "dc-617511179",
    "kind": "datacenter",
    "name": "Genome Data Center",
    "operator": "Washington University in St. Louis",
    "lon": -90.25557,
    "lat": 38.63659
  },
  {
    "id": "dc-1092757323",
    "kind": "datacenter",
    "name": "Compute North",
    "operator": "",
    "lon": -99.03863,
    "lat": 40.72627
  },
  {
    "id": "dc-376627431",
    "kind": "datacenter",
    "name": "CSSNW Bellingham",
    "operator": "CSS Communications",
    "lon": -122.48053,
    "lat": 48.75728
  },
  {
    "id": "dc-523833987",
    "kind": "datacenter",
    "name": "CANTV Alta Vista",
    "operator": "CANTV",
    "lon": -62.72998,
    "lat": 8.29296
  },
  {
    "id": "dc-1079323317",
    "kind": "datacenter",
    "name": "Central CANTV",
    "operator": "CANTV",
    "lon": -66.91015,
    "lat": 10.50836
  },
  {
    "id": "dc-292128594",
    "kind": "datacenter",
    "name": "Telus Calgary Internet Data Centre",
    "operator": "",
    "lon": -114.09605,
    "lat": 51.044
  },
  {
    "id": "dc-836908998",
    "kind": "datacenter",
    "name": "Sungard Systems International",
    "operator": "",
    "lon": -86.91122,
    "lat": 33.4043
  },
  {
    "id": "dc-1092751673",
    "kind": "datacenter",
    "name": "Hut 8",
    "operator": "Hut 8",
    "lon": -110.73864,
    "lat": 50.09335
  },
  {
    "id": "dc-828606781",
    "kind": "datacenter",
    "name": "SaskTel",
    "operator": "",
    "lon": -107.82588,
    "lat": 50.28765
  },
  {
    "id": "dc-1417637306",
    "kind": "datacenter",
    "name": "State of Montana Data Center",
    "operator": "State of Montana",
    "lon": -105.82075,
    "lat": 46.40688
  },
  {
    "id": "dc-627266016",
    "kind": "datacenter",
    "name": "Telus",
    "operator": "",
    "lon": -102.99454,
    "lat": 49.14321
  },
  {
    "id": "dc-1422191450",
    "kind": "datacenter",
    "name": "Applied Digital / Ellendale Data Center",
    "operator": "Applied Digital",
    "lon": -98.5721,
    "lat": 46.01341
  },
  {
    "id": "dc-958728802",
    "kind": "datacenter",
    "name": "E-Foam",
    "operator": "",
    "lon": -81.56461,
    "lat": 28.57795
  },
  {
    "id": "dc-869252064",
    "kind": "datacenter",
    "name": "Equinix IBX (WI1)",
    "operator": "Equinix",
    "lon": -97.17813,
    "lat": 49.82504
  },
  {
    "id": "dc-1054387470",
    "kind": "datacenter",
    "name": "Meta Stanton Springs Data Center",
    "operator": "Meta",
    "lon": -83.70194,
    "lat": 33.60081
  },
  {
    "id": "dc-98627758",
    "kind": "datacenter",
    "name": "Edificio de Operaciones",
    "operator": "",
    "lon": -85.65263,
    "lat": 10.64831
  },
  {
    "id": "dc-922257441",
    "kind": "datacenter",
    "name": "ICE - Centro de Datos",
    "operator": "ICE",
    "lon": -83.94352,
    "lat": 9.82163
  },
  {
    "id": "dc-1278659480",
    "kind": "datacenter",
    "name": "Cable & Wireless",
    "operator": "",
    "lon": -79.53265,
    "lat": 9.00683
  },
  {
    "id": "dc-1320038649",
    "kind": "datacenter",
    "name": "DC BLOX Myrtle Beach Cable Landing Station",
    "operator": "",
    "lon": -78.94356,
    "lat": 33.67461
  },
  {
    "id": "dc-1252669642",
    "kind": "datacenter",
    "name": "VIVE DIGITAL",
    "operator": "",
    "lon": -72.28651,
    "lat": 4.82037
  },
  {
    "id": "dc--13642887",
    "kind": "datacenter",
    "name": "TELECOM",
    "operator": "",
    "lon": -75.12204,
    "lat": 9.71563
  },
  {
    "id": "dc-1118732098",
    "kind": "datacenter",
    "name": "Estacion Terrena Izalco",
    "operator": "",
    "lon": -89.58935,
    "lat": 13.73782
  },
  {
    "id": "dc-1448297728",
    "kind": "datacenter",
    "name": "Centro de datos KIO MER1",
    "operator": "KIO",
    "lon": -89.68151,
    "lat": 20.92939
  },
  {
    "id": "dc-1061914050",
    "kind": "datacenter",
    "name": "Telmex",
    "operator": "",
    "lon": -87.45183,
    "lat": 20.21814
  },
  {
    "id": "dc-674001379",
    "kind": "datacenter",
    "name": "Bluenap Americas",
    "operator": "",
    "lon": -68.95512,
    "lat": 12.1778
  },
  {
    "id": "dc-523886201",
    "kind": "datacenter",
    "name": "Cyxtera Tampa TP1",
    "operator": "Cyxtera",
    "lon": -82.35106,
    "lat": 27.94544
  },
  {
    "id": "dc-819981891",
    "kind": "datacenter",
    "name": "HCA Information Technology & Services Data Center",
    "operator": "",
    "lon": -86.63804,
    "lat": 36.03225
  },
  {
    "id": "dc-626281456",
    "kind": "datacenter",
    "name": "AngelTrax Data Center",
    "operator": "AngelTrax Mobile Video Surveillance Solutions",
    "lon": -85.45588,
    "lat": 31.23188
  },
  {
    "id": "dc-1154349280",
    "kind": "datacenter",
    "name": "Datacenter (386)",
    "operator": "UChicago Argonne LLC",
    "lon": -87.97597,
    "lat": 41.70708
  },
  {
    "id": "dc-1456953254",
    "kind": "datacenter",
    "name": "East Kentucky Network Datacenter",
    "operator": "",
    "lon": -82.67887,
    "lat": 37.60012
  },
  {
    "id": "dc-876120402",
    "kind": "datacenter",
    "name": "DBT Data - Harrisonburg Center",
    "operator": "",
    "lon": -78.8571,
    "lat": 38.46286
  },
  {
    "id": "dc-562775657",
    "kind": "datacenter",
    "name": "Amazon Web Services  CMH50",
    "operator": "Amazon Web Services",
    "lon": -82.75163,
    "lat": 40.09459
  },
  {
    "id": "dc-302107922",
    "kind": "datacenter",
    "name": "Equinix TR2",
    "operator": "Equinix",
    "lon": -79.36171,
    "lat": 43.65101
  },
  {
    "id": "dc-29827954",
    "kind": "datacenter",
    "name": "CoreSite BO1",
    "operator": "",
    "lon": -71.07988,
    "lat": 42.37682
  },
  {
    "id": "dc-334264478",
    "kind": "datacenter",
    "name": "Terminal Commerce Building",
    "operator": "",
    "lon": -75.16063,
    "lat": 39.95978
  },
  {
    "id": "dc-1109881281",
    "kind": "datacenter",
    "name": "TierPoint Valley Forge",
    "operator": "TierPoint",
    "lon": -75.42098,
    "lat": 40.12196
  },
  {
    "id": "dc-1318323893",
    "kind": "datacenter",
    "name": "Raxio CIV1",
    "operator": "Raxio",
    "lon": -3.75911,
    "lat": 5.22769
  },
  {
    "id": "dc-477747581",
    "kind": "datacenter",
    "name": "Aire Canarias",
    "operator": "AIRE",
    "lon": -15.42914,
    "lat": 28.11871
  },
  {
    "id": "dc-852059645",
    "kind": "datacenter",
    "name": "Data Center",
    "operator": "OCP/UM6P",
    "lon": -7.93013,
    "lat": 32.22251
  },
  {
    "id": "dc-1266541682",
    "kind": "datacenter",
    "name": "Start SIN01",
    "operator": "",
    "lon": -8.81263,
    "lat": 37.93509
  },
  {
    "id": "dc-591288487",
    "kind": "datacenter",
    "name": "Cloud Center Andalucía",
    "operator": "",
    "lon": -3.65701,
    "lat": 37.20075
  },
  {
    "id": "dc-42000820",
    "kind": "datacenter",
    "name": "Old Main",
    "operator": "Clarkson University",
    "lon": -74.98061,
    "lat": 44.6681
  },
  {
    "id": "dc-667333147",
    "kind": "datacenter",
    "name": "Data Center Portugal Telecom da Covilhã",
    "operator": "Portugal Telecom",
    "lon": -7.47961,
    "lat": 40.2655
  },
  {
    "id": "dc-770046636",
    "kind": "datacenter",
    "name": "Datacenter de Riba d'Ave",
    "operator": "REN;NOS",
    "lon": -8.39169,
    "lat": 41.4037
  },
  {
    "id": "dc-139706219",
    "kind": "datacenter",
    "name": "Interoute Bordeaux",
    "operator": "Interoute",
    "lon": -0.53752,
    "lat": 44.78103
  },
  {
    "id": "dc-1226425870",
    "kind": "datacenter",
    "name": "Equinix MD6",
    "operator": "Equinix",
    "lon": -3.66259,
    "lat": 40.53437
  },
  {
    "id": "dc-1171439340",
    "kind": "datacenter",
    "name": "QScale",
    "operator": "",
    "lon": -71.32515,
    "lat": 46.67605
  },
  {
    "id": "dc-103363234",
    "kind": "datacenter",
    "name": "Marysville Place",
    "operator": "",
    "lon": -66.58886,
    "lat": 45.97813
  },
  {
    "id": "dc-489387401",
    "kind": "datacenter",
    "name": "Bell Aliant PEI",
    "operator": "Bell Canada",
    "lon": -63.14368,
    "lat": 46.25101
  },
  {
    "id": "dc--17995325",
    "kind": "datacenter",
    "name": "Verne Global Campus",
    "operator": "",
    "lon": -22.5774,
    "lat": 63.97686
  },
  {
    "id": "dc-458603189",
    "kind": "datacenter",
    "name": "ESAT 1 Cable Landing Station",
    "operator": "BT Ireland",
    "lon": -5.67522,
    "lat": 50.08117
  },
  {
    "id": "dc-82943291",
    "kind": "datacenter",
    "name": "BT Blue",
    "operator": "",
    "lon": -1.40382,
    "lat": 48.10067
  },
  {
    "id": "dc-68996550",
    "kind": "datacenter",
    "name": "Cork Internet Exchange (CIX)",
    "operator": "Cork Internet Exchange (CIX)",
    "lon": -8.51254,
    "lat": 51.90365
  },
  {
    "id": "dc-51335423",
    "kind": "datacenter",
    "name": "Eir Hosting Services",
    "operator": "Eir",
    "lon": -6.41611,
    "lat": 53.29537
  },
  {
    "id": "dc-256764286",
    "kind": "datacenter",
    "name": "nLighten Chester",
    "operator": "nLighten UK Ltd",
    "lon": -2.92969,
    "lat": 53.24529
  },
  {
    "id": "dc-746481930",
    "kind": "datacenter",
    "name": "Reykjavík DC",
    "operator": "Borealis",
    "lon": -21.75351,
    "lat": 64.14548
  },
  {
    "id": "dc-213481983",
    "kind": "datacenter",
    "name": "OADC Rondebosch",
    "operator": "Open Access Data Centres",
    "lon": 18.4722,
    "lat": -33.9604
  },
  {
    "id": "dc-1286348825",
    "kind": "datacenter",
    "name": "MTN Newlands",
    "operator": "MTN",
    "lon": 27.96581,
    "lat": -26.17749
  },
  {
    "id": "dc-734813487",
    "kind": "datacenter",
    "name": "Grade 1 classes",
    "operator": "",
    "lon": 28.02657,
    "lat": -26.15675
  },
  {
    "id": "dc-455411492",
    "kind": "datacenter",
    "name": "Computer Labs",
    "operator": "",
    "lon": 35.02691,
    "lat": -15.77605
  },
  {
    "id": "dc-1347276275",
    "kind": "datacenter",
    "name": "Data",
    "operator": "ITH Center",
    "lon": 45.22519,
    "lat": -12.77846
  },
  {
    "id": "dc-746248943",
    "kind": "datacenter",
    "name": "Emtel Data Center Arsenal",
    "operator": "Emtel",
    "lon": 57.54321,
    "lat": -20.10371
  },
  {
    "id": "dc-967421070",
    "kind": "datacenter",
    "name": "ANZ Data Centre",
    "operator": "ANZ",
    "lon": 144.87686,
    "lat": -37.68803
  },
  {
    "id": "dc-245183722",
    "kind": "datacenter",
    "name": "Pier Data Centre",
    "operator": "DC Alliance",
    "lon": 115.91623,
    "lat": -32.05944
  },
  {
    "id": "dc-986296358",
    "kind": "datacenter",
    "name": "Equinix PE2",
    "operator": "Equinix",
    "lon": 115.79797,
    "lat": -31.95591
  },
  {
    "id": "dc-1133447252",
    "kind": "datacenter",
    "name": "42-24 Derwent Park",
    "operator": "42 - 24 Pty Ltd",
    "lon": 147.29706,
    "lat": -42.83923
  },
  {
    "id": "dc-485764312",
    "kind": "datacenter",
    "name": "Yellowstone Data Center",
    "operator": "",
    "lon": 106.83694,
    "lat": -6.21547
  },
  {
    "id": "dc-1455893453",
    "kind": "datacenter",
    "name": "Purwokerto Data Center",
    "operator": "Neutral DataCenter",
    "lon": 109.24403,
    "lat": -7.41051
  },
  {
    "id": "dc-1307941180",
    "kind": "datacenter",
    "name": "NEXTDC Darwin D1",
    "operator": "NextDC",
    "lon": 130.84389,
    "lat": -12.4563
  },
  {
    "id": "dc-409707108",
    "kind": "datacenter",
    "name": "Pusdatin Unpatti",
    "operator": "Universitas Pattimura",
    "lon": 128.19449,
    "lat": -3.65431
  },
  {
    "id": "dc-812989671",
    "kind": "datacenter",
    "name": "YourDC",
    "operator": "YourDC",
    "lon": 138.60828,
    "lat": -34.96846
  },
  {
    "id": "dc-1150357328",
    "kind": "datacenter",
    "name": "LEDC - WGA1 - Wagga Wagga",
    "operator": "Leading Edge Data Centres",
    "lon": 147.34889,
    "lat": -35.12611
  },
  {
    "id": "dc-1010496550",
    "kind": "datacenter",
    "name": "Hume 4",
    "operator": "Canberra Data Centres",
    "lon": 149.1639,
    "lat": -35.39608
  },
  {
    "id": "dc-908492330",
    "kind": "datacenter",
    "name": "SC1 Sunshine Coast Data Centre",
    "operator": "NextDC",
    "lon": 153.09284,
    "lat": -26.6597
  },
  {
    "id": "dc-409891699",
    "kind": "datacenter",
    "name": "HP Secure",
    "operator": "",
    "lon": 172.54145,
    "lat": -43.50072
  },
  {
    "id": "dc-1248945224",
    "kind": "datacenter",
    "name": "LEDC - TMW1 - Tamworth",
    "operator": "Leading Edge Data Centre",
    "lon": 150.92157,
    "lat": -31.07422
  },
  {
    "id": "dc-1441548723",
    "kind": "datacenter",
    "name": "LEDC - CFS1 - Coffs Harbour",
    "operator": "Leading Edge Data Centres",
    "lon": 153.11701,
    "lat": -30.31442
  },
  {
    "id": "dc-333031338",
    "kind": "datacenter",
    "name": "Data Centre",
    "operator": "",
    "lon": 174.9021,
    "lat": -36.948
  },
  {
    "id": "dc-1372715027",
    "kind": "datacenter",
    "name": "Vodafone Data Centre",
    "operator": "",
    "lon": 146.99053,
    "lat": -6.73743
  },
  {
    "id": "dc-909192653",
    "kind": "datacenter",
    "name": "Felix Datacenter",
    "operator": "Nautile",
    "lon": 166.46099,
    "lat": -22.26943
  },
  {
    "id": "dc-136839517",
    "kind": "datacenter",
    "name": "Telecom HUB",
    "operator": "",
    "lon": 179.19341,
    "lat": -8.52561
  },
  {
    "id": "dc-1318324329",
    "kind": "datacenter",
    "name": "Raxio UG1",
    "operator": "",
    "lon": 32.6897,
    "lat": 0.34697
  },
  {
    "id": "dc-368613614",
    "kind": "datacenter",
    "name": "Centre de Processament de Dades IBM",
    "operator": "",
    "lon": 2.10815,
    "lat": 41.48991
  },
  {
    "id": "dc-97770086",
    "kind": "datacenter",
    "name": "Verizon Marseille",
    "operator": "Verizon",
    "lon": 5.36669,
    "lat": 43.33925
  },
  {
    "id": "dc--14662947",
    "kind": "datacenter",
    "name": "Datacenter TIM-Google",
    "operator": "TIM - Google",
    "lon": 7.72439,
    "lat": 44.97585
  },
  {
    "id": "dc-79191279",
    "kind": "datacenter",
    "name": "Quadrivium QGEN01",
    "operator": "Quadrivium Digital",
    "lon": 8.98264,
    "lat": 44.40124
  },
  {
    "id": "dc-1349035496",
    "kind": "datacenter",
    "name": "Κέντρο Δεδομένων Λούρος",
    "operator": "GRNET / ΕΔΥΤΕ",
    "lon": 20.86535,
    "lat": 39.25044
  },
  {
    "id": "dc--7129758",
    "kind": "datacenter",
    "name": "TIER IV",
    "operator": "TIM",
    "lon": 12.34423,
    "lat": 41.76455
  },
  {
    "id": "dc-182828550",
    "kind": "datacenter",
    "name": "Data Center Aruba IT1",
    "operator": "Aruba s.p.a.",
    "lon": 11.83802,
    "lat": 43.4597
  },
  {
    "id": "dc-1022683867",
    "kind": "datacenter",
    "name": "A1 Data centar",
    "operator": "A1",
    "lon": 20.93418,
    "lat": 44.0262
  },
  {
    "id": "dc-1323864443",
    "kind": "datacenter",
    "name": "Neom Hyper Scale Data Center",
    "operator": "",
    "lon": 35.60231,
    "lat": 27.47444
  },
  {
    "id": "dc-973206678",
    "kind": "datacenter",
    "name": "סרברפארם",
    "operator": "",
    "lon": 34.87324,
    "lat": 32.22129
  },
  {
    "id": "dam-113308943",
    "kind": "dam",
    "name": "Dnieper Hydroelectric Station",
    "operator": "",
    "lon": 35.08632,
    "lat": 47.86863,
    "capacityMw": 15786,
    "source": "hydro"
  },
  {
    "id": "dam--19685440",
    "kind": "dam",
    "name": "Itaipu Dam",
    "operator": "Itaipú Binacional",
    "lon": -54.58375,
    "lat": -25.41357,
    "capacityMw": 14000,
    "source": "hydro"
  },
  {
    "id": "dam-652591257",
    "kind": "dam",
    "name": "Wudongde Dam",
    "operator": "",
    "lon": 102.634,
    "lat": 26.32453,
    "capacityMw": 10200,
    "source": "hydro"
  },
  {
    "id": "dam-215429821",
    "kind": "dam",
    "name": "Usina Hidrelétrica de Tucuruí",
    "operator": "",
    "lon": -49.64684,
    "lat": -3.83184,
    "capacityMw": 8370,
    "source": "hydro"
  },
  {
    "id": "dam--898986",
    "kind": "dam",
    "name": "Grand Coulee Dam",
    "operator": "Bureau of Reclamation",
    "lon": -118.98322,
    "lat": 47.95639,
    "capacityMw": 6809,
    "source": "hydro"
  },
  {
    "id": "dam-113557354",
    "kind": "dam",
    "name": "Bratsk Hydroelectric Power Station",
    "operator": "Иркутскэнерго",
    "lon": 101.78638,
    "lat": 56.286,
    "capacityMw": 4500,
    "source": "hydro"
  },
  {
    "id": "dam-255891175",
    "kind": "dam",
    "name": "Xiaowan Dam",
    "operator": "中国华能集团",
    "lon": 100.09096,
    "lat": 24.70457,
    "capacityMw": 4200,
    "source": "hydro"
  },
  {
    "id": "dam-653876448",
    "kind": "dam",
    "name": "Jinping-I Hydropower Station",
    "operator": "",
    "lon": 101.63086,
    "lat": 28.18295,
    "capacityMw": 3600,
    "source": "hydro"
  },
  {
    "id": "dam--9413892",
    "kind": "dam",
    "name": "UHE Santo Antonio",
    "operator": "Santo Antônio Energia S.A.",
    "lon": -63.95164,
    "lat": -8.80038,
    "capacityMw": 3580,
    "source": "hydro"
  },
  {
    "id": "dam-219443743",
    "kind": "dam",
    "name": "Pubugou Dam",
    "operator": "",
    "lon": 102.83883,
    "lat": 29.20893,
    "capacityMw": 3300,
    "source": "hydro"
  },
  {
    "id": "dam-595421810",
    "kind": "dam",
    "name": "Ertan hydropower station",
    "operator": "Yalong Hydro",
    "lon": 101.78533,
    "lat": 26.8231,
    "capacityMw": 3300,
    "source": "hydro"
  },
  {
    "id": "dam-923582772",
    "kind": "dam",
    "name": "Lianghekou Dam",
    "operator": "",
    "lon": 101.01148,
    "lat": 30.19341,
    "capacityMw": 3000,
    "source": "hydro"
  },
  {
    "id": "dam-697321111",
    "kind": "dam",
    "name": "Changheba Dam",
    "operator": "",
    "lon": 102.19553,
    "lat": 30.26126,
    "capacityMw": 2600,
    "source": "hydro"
  },
  {
    "id": "dam-245072101",
    "kind": "dam",
    "name": "Zhigulyovskaya Dam",
    "operator": "ОАО РусГидро",
    "lon": 49.47933,
    "lat": 53.42706,
    "capacityMw": 2488,
    "source": "hydro"
  },
  {
    "id": "dam-246381798",
    "kind": "dam",
    "name": "Usina Paulo Afonso IV",
    "operator": "Companhia Hidro-Elétrica do São Francisco",
    "lon": -38.20666,
    "lat": -9.41599,
    "capacityMw": 2462.4,
    "source": "hydro"
  },
  {
    "id": "dam-111646277",
    "kind": "dam",
    "name": "Robert Moses Power Plant",
    "operator": "New York Power Authority",
    "lon": -79.03985,
    "lat": 43.14233,
    "capacityMw": 2429.1,
    "source": "hydro"
  },
  {
    "id": "dam-353307082",
    "kind": "dam",
    "name": "Manuel Moreno Torres Dam",
    "operator": "Comisión Federal de Electricidad",
    "lon": -93.09977,
    "lat": 16.94226,
    "capacityMw": 2400,
    "source": "hydro"
  },
  {
    "id": "dam-485543356",
    "kind": "dam",
    "name": "Sơn La Dam",
    "operator": "",
    "lon": 103.99642,
    "lat": 21.49632,
    "capacityMw": 2400,
    "source": "hydro"
  },
  {
    "id": "dam--5357608",
    "kind": "dam",
    "name": "Bureya Dam",
    "operator": "РусГидро",
    "lon": 130.30894,
    "lat": 50.26928,
    "capacityMw": 2010,
    "source": "hydro"
  },
  {
    "id": "dam-312422888",
    "kind": "dam",
    "name": "Lijiaxia Dam",
    "operator": "",
    "lon": 101.80854,
    "lat": 36.1186,
    "capacityMw": 2000,
    "source": "hydro"
  },
  {
    "id": "dam-1316610168",
    "kind": "dam",
    "name": "Hoa Binh Dam",
    "operator": "",
    "lon": 105.32694,
    "lat": 20.80822,
    "capacityMw": 1920,
    "source": "hydro"
  },
  {
    "id": "dam-471631886",
    "kind": "dam",
    "name": "Huangdeng Dam",
    "operator": "",
    "lon": 99.11626,
    "lat": 26.55931,
    "capacityMw": 1900,
    "source": "hydro"
  },
  {
    "id": "dam-882870973",
    "kind": "dam",
    "name": "Barragem da Usina Hidrelétrica Ponte de Pedra",
    "operator": "Engie",
    "lon": -54.82606,
    "lat": -17.60849,
    "capacityMw": 1761,
    "source": "hydro"
  },
  {
    "id": "dam-255891176",
    "kind": "dam",
    "name": "Manwan Dam",
    "operator": "",
    "lon": 100.44817,
    "lat": 24.62176,
    "capacityMw": 1750,
    "source": "hydro"
  },
  {
    "id": "dam-843180333",
    "kind": "dam",
    "name": "Jinghong Dam",
    "operator": "",
    "lon": 100.76666,
    "lat": 22.05275,
    "capacityMw": 1750,
    "source": "hydro"
  },
  {
    "id": "dam-143581084",
    "kind": "dam",
    "name": "Usina Hidrelétrica Engenheiro Souza Dias",
    "operator": "China Three Gorges Brasil Energia Ltda.",
    "lon": -51.62853,
    "lat": -20.77758,
    "capacityMw": 1551.2,
    "source": "hydro"
  },
  {
    "id": "dam-430539526",
    "kind": "dam",
    "name": "Usina Paulo Afonso I, II e III",
    "operator": "Companhia Hidro-Elétrica do São Francisco",
    "lon": -38.2025,
    "lat": -9.39704,
    "capacityMw": 1417.2,
    "source": "hydro"
  },
  {
    "id": "dam-37339258",
    "kind": "dam",
    "name": "Саратовская ГЭС",
    "operator": "РусГидро",
    "lon": 47.75964,
    "lat": 52.04965,
    "capacityMw": 1391,
    "source": "hydro"
  },
  {
    "id": "dam-255891174",
    "kind": "dam",
    "name": "Dachaoshan Dam",
    "operator": "",
    "lon": 100.36935,
    "lat": 24.02483,
    "capacityMw": 1350,
    "source": "hydro"
  },
  {
    "id": "dam--3873625",
    "kind": "dam",
    "name": "UHE Ney Braga",
    "operator": "Copel",
    "lon": -52.11351,
    "lat": -25.79065,
    "capacityMw": 1260,
    "source": "hydro"
  },
  {
    "id": "dam--11748234",
    "kind": "dam",
    "name": "Usina Hidrelétrica Governador José Richa",
    "operator": "Copel",
    "lon": -53.49599,
    "lat": -25.54305,
    "capacityMw": 1240,
    "source": "hydro"
  },
  {
    "id": "dam-131505885",
    "kind": "dam",
    "name": "Nizhnekamsk Dam",
    "operator": "Татэнерго",
    "lon": 52.27845,
    "lat": 55.70012,
    "capacityMw": 1205,
    "source": "hydro"
  },
  {
    "id": "dam-83913812",
    "kind": "dam",
    "name": "Toktogul Hydroelectric Station",
    "operator": "",
    "lon": 72.63577,
    "lat": 41.65659,
    "capacityMw": 1200,
    "source": "hydro"
  },
  {
    "id": "dam-533891403",
    "kind": "dam",
    "name": "Shatuo Dam",
    "operator": "",
    "lon": 108.47131,
    "lat": 28.49627,
    "capacityMw": 1120,
    "source": "hydro"
  },
  {
    "id": "dam-375928045",
    "kind": "dam",
    "name": "Wunonglong Hydropower Station",
    "operator": "",
    "lon": 98.92371,
    "lat": 27.93832,
    "capacityMw": 990,
    "source": "hydro"
  },
  {
    "id": "dam-189660115",
    "kind": "dam",
    "name": "Presa Aguamilpa",
    "operator": "",
    "lon": -104.8027,
    "lat": 21.8383,
    "capacityMw": 960,
    "source": "hydro"
  },
  {
    "id": "dam-119073566",
    "kind": "dam",
    "name": "Pļaviņas Hydro Power Plant",
    "operator": "AS „Latvenergo“",
    "lon": 25.23847,
    "lat": 56.58265,
    "capacityMw": 908,
    "source": "hydro"
  },
  {
    "id": "dam-254327683",
    "kind": "dam",
    "name": "Presa La Angostura",
    "operator": "Comisión Federal de Electricidad",
    "lon": -92.77941,
    "lat": 16.40224,
    "capacityMw": 900,
    "source": "hydro"
  },
  {
    "id": "dam-184879657",
    "kind": "dam",
    "name": "Xin'anjiang Hydropower Station",
    "operator": "",
    "lon": 119.21381,
    "lat": 29.48353,
    "capacityMw": 845,
    "source": "hydro"
  },
  {
    "id": "dam-534655160",
    "kind": "dam",
    "name": "Tuokou Power Station",
    "operator": "",
    "lon": 109.68184,
    "lat": 27.11361,
    "capacityMw": 830,
    "source": "hydro"
  },
  {
    "id": "dam-30903917",
    "kind": "dam",
    "name": "Fengtan Dam",
    "operator": "",
    "lon": 110.27518,
    "lat": 28.71952,
    "capacityMw": 800,
    "source": "hydro"
  },
  {
    "id": "dam-57871388",
    "kind": "dam",
    "name": "Wells Dam",
    "operator": "PUD No 1 of Douglas County",
    "lon": -119.86515,
    "lat": 47.94708,
    "capacityMw": 774,
    "source": "hydro"
  },
  {
    "id": "dam-464513393",
    "kind": "dam",
    "name": "Angu Hydropower Station",
    "operator": "",
    "lon": 103.63122,
    "lat": 29.5015,
    "capacityMw": 772,
    "source": "hydro"
  },
  {
    "id": "dam-221656476",
    "kind": "dam",
    "name": "Presa El Cajón",
    "operator": "",
    "lon": -104.45313,
    "lat": 21.42919,
    "capacityMw": 750,
    "source": "hydro"
  },
  {
    "id": "dam-222066432",
    "kind": "dam",
    "name": "Presa La Yesca",
    "operator": "",
    "lon": -104.1067,
    "lat": 21.19533,
    "capacityMw": 750,
    "source": "hydro"
  },
  {
    "id": "dam-401638972",
    "kind": "dam",
    "name": "Zhenzhuba I Hydropower Station",
    "operator": "",
    "lon": 103.04501,
    "lat": 29.23587,
    "capacityMw": 720,
    "source": "hydro"
  },
  {
    "id": "dam-700595151",
    "kind": "dam",
    "name": "Usina Hidrelétrica São Manoel",
    "operator": "",
    "lon": -57.05176,
    "lat": -9.18863,
    "capacityMw": 700,
    "source": "hydro"
  },
  {
    "id": "dam-368784611",
    "kind": "dam",
    "name": "Вилюйская ГЭС",
    "operator": "ПАО «Якутскэнерго»",
    "lon": 112.47553,
    "lat": 63.03172,
    "capacityMw": 680,
    "source": "hydro"
  },
  {
    "id": "dam-182490294",
    "kind": "dam",
    "name": "Bukhtarma Hydroelectric Power Plant",
    "operator": "",
    "lon": 83.34702,
    "lat": 49.65881,
    "capacityMw": 675,
    "source": "hydro"
  },
  {
    "id": "dam-926037694",
    "kind": "dam",
    "name": "Shenxigou Power Plant",
    "operator": "",
    "lon": 102.93349,
    "lat": 29.30091,
    "capacityMw": 660,
    "source": "hydro"
  },
  {
    "id": "dam-684314668",
    "kind": "dam",
    "name": "Dagu Hydroelectric Plant",
    "operator": "",
    "lon": 92.39709,
    "lat": 29.24648,
    "capacityMw": 640,
    "source": "hydro"
  },
  {
    "id": "dam--1144261",
    "kind": "dam",
    "name": "Ice Harbor Dam",
    "operator": "USACE Northwestern Division",
    "lon": -118.88054,
    "lat": 46.249,
    "capacityMw": 603,
    "source": "hydro"
  },
  {
    "id": "dam-449507010",
    "kind": "dam",
    "name": "Tongjiezi Hydropower Station",
    "operator": "",
    "lon": 103.63299,
    "lat": 29.25677,
    "capacityMw": 600,
    "source": "hydro"
  },
  {
    "id": "dam-450364019",
    "kind": "dam",
    "name": "Mianhuatan Dam",
    "operator": "",
    "lon": 116.59596,
    "lat": 24.66105,
    "capacityMw": 600,
    "source": "hydro"
  },
  {
    "id": "dam-621791563",
    "kind": "dam",
    "name": "Yinpan Dam",
    "operator": "",
    "lon": 107.88991,
    "lat": 29.27481,
    "capacityMw": 600,
    "source": "hydro"
  },
  {
    "id": "dam-956666969",
    "kind": "dam",
    "name": "Tongzilin Hydropower Station",
    "operator": "",
    "lon": 101.85012,
    "lat": 26.70754,
    "capacityMw": 600,
    "source": "hydro"
  },
  {
    "id": "dam-697553010",
    "kind": "dam",
    "name": "Dahua Dam",
    "operator": "",
    "lon": 107.97915,
    "lat": 23.72893,
    "capacityMw": 566,
    "source": "hydro"
  },
  {
    "id": "dam-653420643",
    "kind": "dam",
    "name": "Jinsha Dam",
    "operator": "",
    "lon": 101.64235,
    "lat": 26.57386,
    "capacityMw": 560,
    "source": "hydro"
  },
  {
    "id": "dam--13857722",
    "kind": "dam",
    "name": "Smith Mountain Dam",
    "operator": "Appalachian Power",
    "lon": -79.53556,
    "lat": 37.04105,
    "capacityMw": 547.5,
    "source": "hydro"
  },
  {
    "id": "dam-200364985",
    "kind": "dam",
    "name": "Usina Hidrelétrica de Itaúba",
    "operator": "",
    "lon": -53.23635,
    "lat": -29.26137,
    "capacityMw": 500,
    "source": "hydro"
  },
  {
    "id": "dam-680556817",
    "kind": "dam",
    "name": "Wan'an Power Plant",
    "operator": "",
    "lon": 114.79407,
    "lat": 26.44535,
    "capacityMw": 500,
    "source": "hydro"
  },
  {
    "id": "dam-788874983",
    "kind": "dam",
    "name": "Caojie Power Station",
    "operator": "",
    "lon": 106.3905,
    "lat": 29.90254,
    "capacityMw": 500,
    "source": "hydro"
  },
  {
    "id": "dam-181216989",
    "kind": "dam",
    "name": "Noxon Rapids Dam",
    "operator": "Avista Corp",
    "lon": -115.73381,
    "lat": 47.96095,
    "capacityMw": 487.8,
    "source": "hydro"
  },
  {
    "id": "dam-464513374",
    "kind": "dam",
    "name": "Shawan Power Plant",
    "operator": "",
    "lon": 103.60964,
    "lat": 29.33479,
    "capacityMw": 480,
    "source": "hydro"
  },
  {
    "id": "dam-315136737",
    "kind": "dam",
    "name": "Yanguoxia Dam",
    "operator": "",
    "lon": 103.27307,
    "lat": 36.05867,
    "capacityMw": 471,
    "source": "hydro"
  },
  {
    "id": "dam-335658430",
    "kind": "dam",
    "name": "Presa Pangue",
    "operator": "Enel",
    "lon": -71.61229,
    "lat": -37.9109,
    "capacityMw": 467,
    "source": "hydro"
  },
  {
    "id": "dam-130697711",
    "kind": "dam",
    "name": "Kiev Hydroelectric Power Plant",
    "operator": "",
    "lon": 30.51225,
    "lat": 50.58838,
    "capacityMw": 440,
    "source": "hydro"
  },
  {
    "id": "dam-24046583",
    "kind": "dam",
    "name": "Usina Hidrelétrica de Jaguara",
    "operator": "Engie Brasil Energia",
    "lon": -47.43445,
    "lat": -20.02262,
    "capacityMw": 424,
    "source": "hydro"
  },
  {
    "id": "dam-80667335",
    "kind": "dam",
    "name": "Barrage de Génissiat",
    "operator": "CNR",
    "lon": 5.81273,
    "lat": 46.05251,
    "capacityMw": 420,
    "source": "hydro"
  },
  {
    "id": "dam-375928041",
    "kind": "dam",
    "name": "Lidi Hydropower Station",
    "operator": "",
    "lon": 99.03514,
    "lat": 27.8336,
    "capacityMw": 420,
    "source": "hydro"
  },
  {
    "id": "dam--12795602",
    "kind": "dam",
    "name": "Central hidroeléctrica Miel I",
    "operator": "ISAGEN",
    "lon": -74.88653,
    "lat": 5.56063,
    "capacityMw": 396,
    "source": "hydro"
  },
  {
    "id": "dam--6192767",
    "kind": "dam",
    "name": "Hells Canyon Dam",
    "operator": "Idaho Power",
    "lon": -116.70112,
    "lat": 45.24291,
    "capacityMw": 391.5,
    "source": "hydro"
  },
  {
    "id": "dam-30752840",
    "kind": "dam",
    "name": "Wiwon Dam",
    "operator": "",
    "lon": 125.97261,
    "lat": 40.90179,
    "capacityMw": 390,
    "source": "hydro"
  },
  {
    "id": "dam-44172216",
    "kind": "dam",
    "name": "Усть-Каменогорская ГЭС",
    "operator": "",
    "lon": 82.71925,
    "lat": 49.90137,
    "capacityMw": 367.8,
    "source": "hydro"
  },
  {
    "id": "dam-59914639",
    "kind": "dam",
    "name": "Barrage de Monteynard",
    "operator": "EDF",
    "lon": 5.68853,
    "lat": 44.96145,
    "capacityMw": 366,
    "source": "hydro"
  },
  {
    "id": "dam-844679320",
    "kind": "dam",
    "name": "Jiacha Hydropower Station",
    "operator": "",
    "lon": 92.5479,
    "lat": 29.14039,
    "capacityMw": 360,
    "source": "hydro"
  },
  {
    "id": "dam-150158208",
    "kind": "dam",
    "name": "Середньодніпровська ГЕС",
    "operator": "",
    "lon": 34.54139,
    "lat": 48.54879,
    "capacityMw": 352,
    "source": "hydro"
  },
  {
    "id": "dam-1270868257",
    "kind": "dam",
    "name": "Toba Hydropower Station",
    "operator": "",
    "lon": 99.1075,
    "lat": 27.19353,
    "capacityMw": 350,
    "source": "hydro"
  },
  {
    "id": "dam-744378058",
    "kind": "dam",
    "name": "Shaping Power Plant",
    "operator": "",
    "lon": 103.20836,
    "lat": 29.23705,
    "capacityMw": 348,
    "source": "hydro"
  },
  {
    "id": "dam-255045610",
    "kind": "dam",
    "name": "Usina Hidrelétrica de Aimorés",
    "operator": "Aliança Geração de Energia S.A.",
    "lon": -41.02359,
    "lat": -19.4984,
    "capacityMw": 330,
    "source": "hydro"
  },
  {
    "id": "dam-424959032",
    "kind": "dam",
    "name": "Daxia Hydropower Station",
    "operator": "",
    "lon": 104.16049,
    "lat": 36.30644,
    "capacityMw": 324.5,
    "source": "hydro"
  },
  {
    "id": "dam-330388003",
    "kind": "dam",
    "name": "Baspa 2",
    "operator": "JSW Energy",
    "lon": 78.18875,
    "lat": 31.49586,
    "capacityMw": 300,
    "source": "hydro"
  },
  {
    "id": "dam-583372104",
    "kind": "dam",
    "name": "Barrage du Chastang",
    "operator": "EDF",
    "lon": 2.00984,
    "lat": 45.15164,
    "capacityMw": 293,
    "source": "hydro"
  },
  {
    "id": "dam--11662893",
    "kind": "dam",
    "name": "Светлинская ГЭС",
    "operator": "Алроса",
    "lon": 113.49092,
    "lat": 63.07188,
    "capacityMw": 277.5,
    "source": "hydro"
  },
  {
    "id": "dam-477145794",
    "kind": "dam",
    "name": "Barrage hydroélectrique d'Édéa",
    "operator": "",
    "lon": 10.12791,
    "lat": 3.8132,
    "capacityMw": 276,
    "source": "hydro"
  },
  {
    "id": "dam-268061755",
    "kind": "dam",
    "name": "Central hidroelèctrica de Riba-roja",
    "operator": "Enel Green Power",
    "lon": 0.43282,
    "lat": 41.24354,
    "capacityMw": 261.3,
    "source": "hydro"
  },
  {
    "id": "dam-409163571",
    "kind": "dam",
    "name": "Sihwa Lake Tidal Power Station",
    "operator": "한국수자원공사",
    "lon": 126.61275,
    "lat": 37.31347,
    "capacityMw": 254,
    "source": "tidal"
  },
  {
    "id": "dam-368942941",
    "kind": "dam",
    "name": "Gaobazhou Dam",
    "operator": "",
    "lon": 111.34203,
    "lat": 30.3989,
    "capacityMw": 252,
    "source": "hydro"
  },
  {
    "id": "dam-133117561",
    "kind": "dam",
    "name": "Kelsey Generating Station",
    "operator": "Manitoba Hydro",
    "lon": -96.53804,
    "lat": 56.04062,
    "capacityMw": 250,
    "source": "hydro"
  },
  {
    "id": "dam-94449902",
    "kind": "dam",
    "name": "Presa de Valdecañas",
    "operator": "Ibedrola",
    "lon": -5.61232,
    "lat": 39.77748,
    "capacityMw": 249,
    "source": "hydro"
  },
  {
    "id": "dam-111646274",
    "kind": "dam",
    "name": "Lewiston Pump-Generating Plant",
    "operator": "New York Power Authority",
    "lon": -79.02188,
    "lat": 43.14252,
    "capacityMw": 240,
    "source": "hydro"
  },
  {
    "id": "dam-312950310",
    "kind": "dam",
    "name": "Bingling Dam",
    "operator": "",
    "lon": 103.00852,
    "lat": 35.80522,
    "capacityMw": 240,
    "source": "hydro"
  },
  {
    "id": "dam-472968510",
    "kind": "dam",
    "name": "Nam Ou 5 Hydropower Plant",
    "operator": "",
    "lon": 102.34458,
    "lat": 21.41114,
    "capacityMw": 240,
    "source": "hydro"
  },
  {
    "id": "dam-599145068",
    "kind": "dam",
    "name": "Wanmipo Hydropower Station",
    "operator": "",
    "lon": 109.50573,
    "lat": 28.76028,
    "capacityMw": 240,
    "source": "hydro"
  },
  {
    "id": "dam-694618013",
    "kind": "dam",
    "name": "Jiangxi Longtoushan Power Plant",
    "operator": "",
    "lon": 115.79644,
    "lat": 28.2322,
    "capacityMw": 240,
    "source": "hydro"
  },
  {
    "id": "dam--18850085",
    "kind": "dam",
    "name": "Barragem Pimental",
    "operator": "",
    "lon": -51.93408,
    "lat": -3.4353,
    "capacityMw": 233.1,
    "source": "hydro"
  },
  {
    "id": "dam-406507318",
    "kind": "dam",
    "name": "Xiaoxia Power Station",
    "operator": "",
    "lon": 104.01375,
    "lat": 36.14682,
    "capacityMw": 230,
    "source": "hydro"
  },
  {
    "id": "dam-412348687",
    "kind": "dam",
    "name": "Bapanxia Powerplant",
    "operator": "",
    "lon": 103.40861,
    "lat": 36.13818,
    "capacityMw": 226.4,
    "source": "hydro"
  },
  {
    "id": "dam-320994578",
    "kind": "dam",
    "name": "Suzhi Dam",
    "operator": "",
    "lon": 102.33752,
    "lat": 35.87223,
    "capacityMw": 225,
    "source": "hydro"
  },
  {
    "id": "dam-1009757711",
    "kind": "dam",
    "name": "Thủy điện Bản Chát",
    "operator": "",
    "lon": 103.82791,
    "lat": 21.86096,
    "capacityMw": 220,
    "source": "hydro"
  },
  {
    "id": "dam--17646284",
    "kind": "dam",
    "name": "Salakovac Hydroelectric Power Station",
    "operator": "JP Elektroprivreda Bosne i Hercegovine",
    "lon": 17.83717,
    "lat": 43.44763,
    "capacityMw": 210,
    "source": "hydro"
  },
  {
    "id": "dam-392308130",
    "kind": "dam",
    "name": "Centrale Hydroélectrique de Beaucaire",
    "operator": "CNR",
    "lon": 4.64349,
    "lat": 43.82445,
    "capacityMw": 210,
    "source": "hydro"
  },
  {
    "id": "dam-771345539",
    "kind": "dam",
    "name": "Dongxiguan Hydropower Station",
    "operator": "",
    "lon": 106.14446,
    "lat": 30.46675,
    "capacityMw": 210,
    "source": "hydro"
  },
  {
    "id": "dam-249573944",
    "kind": "dam",
    "name": "Bagnell Dam",
    "operator": "Ameren Missouri",
    "lon": -92.62584,
    "lat": 38.20289,
    "capacityMw": 208,
    "source": "hydro"
  },
  {
    "id": "dam-171254362",
    "kind": "dam",
    "name": "Kiira Power Station",
    "operator": "UEGCL",
    "lon": 33.18565,
    "lat": 0.45031,
    "capacityMw": 200,
    "source": "hydro"
  },
  {
    "id": "dam-495564979",
    "kind": "dam",
    "name": "Moore Dam",
    "operator": "Great River Hydro, LLC",
    "lon": -71.87348,
    "lat": 44.33693,
    "capacityMw": 190.8,
    "source": "hydro"
  },
  {
    "id": "dam-1150865361",
    "kind": "dam",
    "name": "新疆錾高水电站",
    "operator": "中核新华",
    "lon": 76.55985,
    "lat": 37.92642,
    "capacityMw": 185,
    "source": "hydro"
  },
  {
    "id": "dam-255478124",
    "kind": "dam",
    "name": "Stewartville Generating Station",
    "operator": "Ontario Power Generation",
    "lon": -76.50677,
    "lat": 45.40727,
    "capacityMw": 182,
    "source": "hydro"
  },
  {
    "id": "dam-64684464",
    "kind": "dam",
    "name": "Üç-Korgon Hydroelectric Power Station",
    "operator": "",
    "lon": 72.1604,
    "lat": 41.18793,
    "capacityMw": 180,
    "source": "hydro"
  },
  {
    "id": "dam-506145556",
    "kind": "dam",
    "name": "Nalubaale Power Station",
    "operator": "UEGCL",
    "lon": 33.18462,
    "lat": 0.44355,
    "capacityMw": 180,
    "source": "hydro"
  },
  {
    "id": "dam-158460599",
    "kind": "dam",
    "name": "Sir Adam Beck Pump Generating Station",
    "operator": "",
    "lon": -79.06062,
    "lat": 43.14433,
    "capacityMw": 174,
    "source": "hydro"
  },
  {
    "id": "dam-39994852",
    "kind": "dam",
    "name": "Mitchell Dam",
    "operator": "Alabama Power",
    "lon": -86.44507,
    "lat": 32.80552,
    "capacityMw": 170,
    "source": "hydro"
  },
  {
    "id": "dam-495564974",
    "kind": "dam",
    "name": "Comerford Station Dam",
    "operator": "Great River Hydro, LLC",
    "lon": -72.00047,
    "lat": 44.32562,
    "capacityMw": 167.8,
    "source": "hydro"
  },
  {
    "id": "dam-736530301",
    "kind": "dam",
    "name": "Tukahe Dam",
    "operator": "",
    "lon": 102.25627,
    "lat": 22.60821,
    "capacityMw": 165,
    "source": "hydro"
  },
  {
    "id": "dam--2576143",
    "kind": "dam",
    "name": "Upper Svir Hydroelectric Station",
    "operator": "ТГК-1",
    "lon": 34.19093,
    "lat": 60.9189,
    "capacityMw": 160,
    "source": "hydro"
  },
  {
    "id": "dam-652042171",
    "kind": "dam",
    "name": "Fengshuba Dam",
    "operator": "",
    "lon": 115.35982,
    "lat": 24.41237,
    "capacityMw": 160,
    "source": "hydro"
  },
  {
    "id": "dam-231680649",
    "kind": "dam",
    "name": "Barrage de Caderousse",
    "operator": "CNR",
    "lon": 4.72281,
    "lat": 44.09589,
    "capacityMw": 156,
    "source": "hydro"
  },
  {
    "id": "dam-312422841",
    "kind": "dam",
    "name": "Zhiganglaka Dam",
    "operator": "",
    "lon": 101.87338,
    "lat": 36.11194,
    "capacityMw": 152,
    "source": "hydro"
  },
  {
    "id": "dam-270131139",
    "kind": "dam",
    "name": "Centrale Hydroélectrique de Rhinau",
    "operator": "EDF",
    "lon": 7.6774,
    "lat": 48.28402,
    "capacityMw": 150,
    "source": "hydro"
  },
  {
    "id": "dam-365736568",
    "kind": "dam",
    "name": "Sigölduvirkjun",
    "operator": "",
    "lon": -19.12546,
    "lat": 64.17297,
    "capacityMw": 150,
    "source": "hydro"
  }
];

export const INFRASTRUCTURE_ATTRIBUTION =
  '© OpenStreetMap contributors (ODbL 1.0); Open Infrastructure Map';
