// The Prompt Lab card renders the operator surface without activating anything.

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/i18n/use-t", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key,
}));

import { PromptLabCard } from "./prompt-lab-card";

describe("the prompt lab card", () => {
  it("renders the operator shell and loading state", () => {
    const markup = renderToStaticMarkup(<PromptLabCard />);
    expect(markup).toContain("evolution.promptLab.title");
    expect(markup).toContain("evolution.promptLab.subtitle");
    expect(markup).toContain("evolution.promptLab.loading");
    expect(markup).toContain("glass-card-subtle");
  });
});
