// Shared settings types that live in `lib` so non-UI modules (nav config,
// search index) do not have to import upward from `components/`.

export type SettingsScope = "device" | "workspace" | "draft" | "mixed";
