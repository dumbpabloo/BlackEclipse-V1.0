/* Preview shims for Next.js client navigation. They are intentionally inert: scenarios never navigate. */
const router = {
  push() {},
  replace() {},
  refresh() {},
  back() {},
  forward() {},
  prefetch() {},
};

export function useRouter() {
  return router;
}
export function usePathname() {
  return '/';
}
export function useSearchParams() {
  return new URLSearchParams();
}
export function useParams() {
  return {};
}
export function useSelectedLayoutSegment() {
  return null;
}
export function useSelectedLayoutSegments() {
  return [];
}
export function redirect(): never {
  throw new Error('Navigation is disabled in Eclipse Component Studio previews.');
}
export function notFound(): never {
  throw new Error('notFound() is not available in Eclipse Component Studio previews.');
}
