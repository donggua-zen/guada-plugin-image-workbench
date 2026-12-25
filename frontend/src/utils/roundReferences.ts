import type { GenerationRound, RoundReference } from "../types";

/** 轮次来源以有效的多图列表为准，兼容只有 reference 的历史记录。 */
export function getRoundReferences(
  round: Pick<GenerationRound, "reference" | "references">,
): RoundReference[] {
  function normalize(items: unknown[]): RoundReference[] {
    const seen = new Set<string>();
    const result: RoundReference[] = [];
    for (const raw of items) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Partial<RoundReference>;
      const uploadId = String(item.uploadId || "").trim() || null;
      const galleryId = String(item.galleryId || "").trim() || null;
      const key = uploadId ? `upload:${uploadId}` : galleryId ? `gallery:${galleryId}` : "";
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push({ uploadId, galleryId, mediaType: item.mediaType || null });
    }
    return result;
  }

  const references = normalize(Array.isArray(round.references) ? round.references : []);
  return references.length ? references : normalize([round.reference]);
}
