// Flat ESLint config for the Vite/Rust app (Next.js retired).
// Next-specific plugin/config packages are no longer dependencies; linting is
// intentionally minimal until the TypeScript-aware flat config is reintroduced.
export default [
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "dist-spa/**",
      "out/**",
      "build/**",
      "src/generated/**",
      "scripts/**",
      "bin/**",
      "desktop/src-tauri/target/**",
      ".black-eclipse/**",
      ".tmp-*/**",
      ".desktop-payload/**",
      "releases/**",
      ".next*/**",
    ],
  },
];
