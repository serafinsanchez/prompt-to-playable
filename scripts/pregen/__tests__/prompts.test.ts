import { describe, expect, it } from "vitest";

import { readManifest } from "../manifest";
import { GALLERY_PROMPTS, inPromptOrder } from "../prompts";

describe("inPromptOrder", () => {
  it("puts characters back in list order however they finished, strangers last", () => {
    const finished = ["goblin-scout", "someone-else", "robot-butler", "knight"].map((slug) => ({ slug }));
    expect(inPromptOrder(finished).map((entry) => entry.slug)).toEqual([
      "knight",
      "robot-butler",
      "goblin-scout",
      "someone-else",
    ]);
  });

  it("matches the committed gallery, prompts included", () => {
    const committed = readManifest("public/gallery").map(({ slug, prompt }) => ({ slug, prompt }));
    expect(committed).toEqual(GALLERY_PROMPTS.map(({ slug, prompt }) => ({ slug, prompt })));
  });
});
