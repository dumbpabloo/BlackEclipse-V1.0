// Ambient shim for the retired Next.js type import still carried by the
// Vite SPA page files (`import type { Metadata } from "next"`). Next is not a
// dependency anymore, so typecheck would otherwise fail on a clean install.
declare module "next" {
  export type Metadata = Record<string, unknown>;
}
