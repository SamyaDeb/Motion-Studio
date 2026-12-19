// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { resolveMediaPreviewUrl } from "../components/thumbnailUtils";
import { canonicalProjectPreviewUrl } from "./previewMediaUrl";

const studioOrigin = "https://studio.example.test";
const previewOrigin = "https://preview.example.test";
const prefix = "/api/projects/project-a/preview/";

describe("project preview media URL normalization", () => {
  it("uses the same lease stripping and query preservation for both callers", () => {
    const url = new URL(previewOrigin + prefix + "~assets/lease/assets/My%20clip.mp4?pt=preview&v=1#t=2");
    const canonical = studioOrigin + prefix + "assets/My%20clip.mp4?v=1#t=2";
    expect(canonicalProjectPreviewUrl(url, prefix, studioOrigin, false)).toBe(canonical);
    expect(canonicalProjectPreviewUrl(url, prefix, studioOrigin, true)).toBe(canonical);
  });

  it("keeps non-leased manifest URLs supported but requires a lease for direct reads", () => {
    const url = new URL(previewOrigin + prefix + "assets/clip.mp4?pt=preview");
    expect(canonicalProjectPreviewUrl(url, prefix, studioOrigin, false)).toBe(studioOrigin + prefix + "assets/clip.mp4");
    expect(canonicalProjectPreviewUrl(url, prefix, studioOrigin, true)).toBeUndefined();
  });

  it("requires the configured isolated origin, a credential-free URL and a nonempty active-project lease path", () => {
    const meta = document.createElement("meta");
    meta.name = "openmotion-preview-origin";
    meta.content = previewOrigin;
    document.head.append(meta);
    try {
      const leased = previewOrigin + prefix + "~assets/lease/assets/clip.mp4?pt=preview#t=1";
      expect(resolveMediaPreviewUrl(leased, "project-a", studioOrigin)).toBe(studioOrigin + prefix + "assets/clip.mp4#t=1");
      for (const url of [
        "https://user@preview.example.test" + prefix + "~assets/lease/assets/clip.mp4",
        previewOrigin + "/api/projects/project-b/preview/~assets/lease/assets/clip.mp4",
        previewOrigin + prefix + "~assets//assets/clip.mp4",
        previewOrigin + prefix + "~assets/lease/",
        previewOrigin + prefix + "assets/clip.mp4",
        "https://cdn.example.test" + prefix + "~assets/lease/assets/clip.mp4",
      ]) {
        expect(resolveMediaPreviewUrl(url, "project-a", studioOrigin)).toBe(url);
      }
      meta.content = "not an origin";
      expect(resolveMediaPreviewUrl(leased, "project-a", studioOrigin)).toBe(leased);
      meta.remove();
      expect(resolveMediaPreviewUrl(leased, "project-a", studioOrigin)).toBe(leased);
    } finally {
      meta.remove();
    }
  });
});
