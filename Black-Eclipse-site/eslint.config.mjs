// Flat ESLint config for the Vite/Rust app (Next.js retired).
// Uses ESLint 9 core rules (no new deps required); add `typescript-eslint`
// + `eslint-plugin-react-hooks` once installed for full TS/React hook linting.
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
      "desktop/src-tauri/target-dev/**",
      ".black-eclipse/**",
      ".tmp-*/**",
      ".desktop-payload/**",
      "releases/**",
      ".next*/**",
    ],
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
    rules: {
      "no-debugger": "error",
      "no-dupe-keys": "error",
      "no-duplicate-case": "error",
      "no-empty": ["warn", { allowEmptyCatch: false }],
      "no-unreachable": "error",
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "eqeqeq": ["warn", "smart"],
    },
  },
];
