import { describe, expect, it } from "vitest";
import packageJson from "../../../../package.json";
import { GET } from "./route";

describe("/api/health", () => {
  it("answers the desktop liveness probe cheaply with the installed identity", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.json()).toEqual({
      ok: true,
      app: "black-eclipse",
      version: packageJson.version,
    });
  });
});
