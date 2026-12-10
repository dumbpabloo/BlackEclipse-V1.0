import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

// The bootstrap is CommonJS; test the pure policy it shares with the CLI.
const require = createRequire(import.meta.url);
const ownership = require("../../../scripts/lib/desktop-ownership.js") as {
  ownerPids: (info: unknown) => number[];
  commandIsFromInstall: (commandLine: string, root: string) => boolean;
  reclaimTargets: (input: {
    owner: unknown;
    selfPid: number;
    isAlive: (pid: number) => boolean;
    isVerified: (pid: number) => boolean;
    listenerPids?: number[];
  }) => number[];
  parseNetstatListeners: (text: string, port: number) => number[];
  markerHasLivePid: (info: unknown, isAlive: (pid: number) => boolean) => boolean;
};

const CHECKOUT = "C:\\Users\\demo\\Documents\\Default Project\\black eclipse\\Black-Eclipse-site";

describe("commandIsFromInstall", () => {
  it("recognises the bootstrap it spawned", () => {
    expect(
      ownership.commandIsFromInstall(
        `"C:\\Program Files\\nodejs\\node.exe" "${CHECKOUT}\\scripts\\desktop-server.js"`,
        CHECKOUT,
      ),
    ).toBe(true);
  });

  it("recognises the Next CLI child of a checkout", () => {
    expect(
      ownership.commandIsFromInstall(
        `node.exe "${CHECKOUT}\\node_modules\\next\\dist\\bin\\next" start -p 3100 -H 127.0.0.1`,
        CHECKOUT,
      ),
    ).toBe(true);
    expect(
      ownership.commandIsFromInstall(
        `node.exe "${CHECKOUT}\\node_modules\\next\\dist\\server\\lib\\start-server.js"`,
        CHECKOUT,
      ),
    ).toBe(true);
  });

  it("recognises the packaged standalone entry", () => {
    const root = "C:\\Users\\demo\\AppData\\Local\\Programs\\BlackEclipse\\app";
    expect(
      ownership.commandIsFromInstall(
        `"C:\\Users\\demo\\AppData\\Local\\Programs\\BlackEclipse\\runtime\\node.exe" "${root}\\server.js"`,
        root,
      ),
    ).toBe(true);
  });

  it("refuses a server from a different directory", () => {
    expect(
      ownership.commandIsFromInstall(
        'node.exe "C:\\Users\\demo\\Documents\\Default Project\\black eclipse clone\\Black-Eclipse-site\\scripts\\desktop-server.js"',
        CHECKOUT,
      ),
    ).toBe(false);
  });

  it("refuses an unrelated process", () => {
    expect(ownership.commandIsFromInstall("C:\\Windows\\System32\\svchost.exe -k netsvcs", CHECKOUT)).toBe(
      false,
    );
    expect(ownership.commandIsFromInstall("", CHECKOUT)).toBe(false);
  });
});

describe("ownerPids", () => {
  it("names the listener first and de-duplicates", () => {
    expect(ownership.ownerPids({ pid: 10, serverPid: 20 })).toEqual([20, 10]);
    expect(ownership.ownerPids({ pid: 10, serverPid: 10 })).toEqual([10]);
  });

  it("ignores malformed records", () => {
    expect(ownership.ownerPids(null)).toEqual([]);
    expect(ownership.ownerPids({ pid: "nope", serverPid: -1 })).toEqual([]);
  });

  it("fills in for a pointer that only carries a build id", () => {
    expect(ownership.ownerPids({ pid: 7 })).toEqual([7]);
  });
});

describe("parseNetstatListeners", () => {
  const netstat = [
    "",
    "  Active Connections",
    "",
    "  Proto  Local Address          Foreign Address        State           PID",
    "  TCP    127.0.0.1:3100         0.0.0.0:0              LISTENING       18444",
    "  TCP    127.0.0.1:3101         0.0.0.0:0              LISTENING       22222",
    "  TCP    127.0.0.1:3100         127.0.0.1:52100        ESTABLISHED     18444",
    "  TCP    [::1]:3100             [::]:0                 LISTENING       18444",
    "",
  ].join("\r\n");

  it("returns only LISTENING sockets on the requested port", () => {
    expect(ownership.parseNetstatListeners(netstat, 3100)).toEqual([18444]);
    expect(ownership.parseNetstatListeners(netstat, 3101)).toEqual([22222]);
  });

  it("does not match a port by prefix", () => {
    expect(ownership.parseNetstatListeners(netstat, 310)).toEqual([]);
  });
});

describe("reclaimTargets", () => {
  const alive = new Set([100, 200, 300]);
  const ours = new Set([100, 200, 300]);
  const base = {
    selfPid: 999,
    isAlive: (pid: number) => alive.has(pid),
    isVerified: (pid: number) => ours.has(pid),
  };

  it("reclaims through a live listener when the bootstrap pid is dead", () => {
    // The crash case: bootstrap 100 died, its next child 200 still holds 3100.
    expect(
      ownership.reclaimTargets({
        ...base,
        isAlive: (pid: number) => pid === 200,
        owner: { pid: 100, serverPid: 200 },
        listenerPids: [200],
      }),
    ).toEqual([200]);
  });

  it("reclaims an unmarked listener from this install", () => {
    // The packaged-install case: no marker was ever written.
    expect(
      ownership.reclaimTargets({ ...base, owner: null, listenerPids: [300] }),
    ).toEqual([300]);
  });

  it("never touches a listener it cannot verify as its own", () => {
    expect(
      ownership.reclaimTargets({
        ...base,
        owner: null,
        isVerified: () => false,
        listenerPids: [300],
      }),
    ).toEqual([]);
  });

  it("never targets itself", () => {
    expect(
      ownership.reclaimTargets({ ...base, owner: { pid: 999 }, listenerPids: [999] }),
    ).toEqual([]);
  });

  it("does not claim a marker pid that is dead", () => {
    // 555 is neither alive nor the listener: there is nothing safe to stop.
    expect(
      ownership.reclaimTargets({ ...base, owner: { pid: 555 }, listenerPids: [] }),
    ).toEqual([]);
  });
});

describe("markerHasLivePid", () => {
  it("is true when the server child outlives the bootstrap", () => {
    expect(
      ownership.markerHasLivePid({ pid: 100, serverPid: 200 }, (pid) => pid === 200),
    ).toBe(true);
  });

  it("is false when every recorded pid is gone", () => {
    expect(ownership.markerHasLivePid({ pid: 100, serverPid: 200 }, () => false)).toBe(false);
  });
});
