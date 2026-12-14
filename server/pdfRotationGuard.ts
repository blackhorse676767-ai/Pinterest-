import { GoogleGenAI, Type } from '@google/genai';
import type { EtsyProduct } from '../src/types.ts';
import { generateGeminiWithFallback } from './geminiRetry.ts';

export interface RotationSelectionDecision {
  product: EtsyProduct;
  cyclePosition: number;
  cycleTotal: number;
  usedProductIdsBefore: number[];
  usedProductIdsAfter: number[];
  cycleRepeated: boolean;
  lastProductId: number | null;
  lastProductName: string | null;
  checkedWithAi: boolean;
  reason: string;
}

export interface CycleCandidateComputation {
  orderedActive: EtsyProduct[];
  eligiblePool: EtsyProduct[];
  candidate: EtsyProduct;
  usedBefore: number[];
  cycleRepeated: boolean;
}

export function computeNextCycleCandidates(
  activeProducts: EtsyProduct[],
  usedInCycleIds: number[],
  lastProductId: number | null
): CycleCandidateComputation | null {
  if (activeProducts.length === 0) return null;

  // Deterministic catalog order: PDF #1, PDF #2, PDF #3...
  const orderedActive = [...activeProducts].sort((a, b) => a.id - b.id);
  const activeIdSet = new Set(orderedActive.map((p) => p.id));
  const validUsed = Array.from(new Set(usedInCycleIds.filter((id) => activeIdSet.has(id))));
  const validUsedSet = new Set(validUsed);

  const unused = orderedActive.filter((p) => !validUsedSet.has(p.id));
  const cycleRepeated = unused.length === 0;
  const usedBefore = cycleRepeated ? [] : validUsed;
  const roundPool = cycleRepeated ? orderedActive : unused;

  // Never repeat the exact same PDF back-to-back if any other active PDF exists
  const eligiblePool =
    roundPool.length > 1 && lastProductId !== null
      ? roundPool.filter((p) => p.id !== lastProductId)
      : roundPool;

  // Round-robin step: pick the first eligible PDF after lastProductId, else wrap to the first eligible PDF
  const nextAfterLast =
    lastProductId !== null ? eligiblePool.find((p) => p.id > lastProductId) : undefined;
  const candidate = nextAfterLast ?? eligiblePool[0];

  return {
    orderedActive,
    eligiblePool,
    candidate,
    usedBefore,
    cycleRepeated,
  };
}

export function getOrderedCycleQueue(
  activeProducts: EtsyProduct[],
  usedInCycleIds: number[],
  lastProductId: number | null
): {
  queue: EtsyProduct[];
  usedInCycleIds: number[];
  cycleRepeated: boolean;
} {
  const comp = computeNextCycleCandidates(activeProducts, usedInCycleIds, lastProductId);
  if (!comp) {
    return { queue: [], usedInCycleIds: [], cycleRepeated: false };
  }

  // Order remaining unused items in round-robin starting at candidate, then already-used items for next cycle
  const remainingStartIdx = comp.eligiblePool.findIndex((p) => p.id === comp.candidate.id);
  const rotatedRemaining =
    remainingStartIdx >= 0
      ? [...comp.eligiblePool.slice(remainingStartIdx), ...comp.eligiblePool.slice(0, remainingStartIdx)]
      : [...comp.eligiblePool];

  const remainingSet = new Set(rotatedRemaining.map((p) => p.id));
  const nextCyclePool = comp.orderedActive.filter((p) => !remainingSet.has(p.id));

  return {
    queue: [...rotatedRemaining, ...nextCyclePool],
    usedInCycleIds: comp.usedBefore,
    cycleRepeated: comp.cycleRepeated,
  };
}

export async function selectNextPdfWithAiRotationGuard(
  ai: GoogleGenAI | null,
  params: {
    activeProducts: EtsyProduct[];
    usedInCycleIds: number[];
    lastProductId: number | null;
    recentRuns?: Array<{ productId: number | null; productName: string; createdAt: string; eventType: string }>;
  }
): Promise<RotationSelectionDecision | null> {
  const comp = computeNextCycleCandidates(
    params.activeProducts,
    params.usedInCycleIds,
    params.lastProductId
  );
  if (!comp) return null;

  const lastProduct =
    params.lastProductId !== null
      ? comp.orderedActive.find((p) => p.id === params.lastProductId) ?? null
      : null;

  let chosen = comp.candidate;
  let checkedWithAi = false;
  const cycleTotal = comp.orderedActive.length;
  const defaultPos = comp.usedBefore.length + 1;

  let reason = comp.cycleRepeated
    ? `All ${cycleTotal} active PDFs completed the previous cycle — starting a fresh rotation from "${chosen.name}" (${defaultPos}/${cycleTotal}) with zero back-to-back duplication.`
    : `Selected "${chosen.name}" (${defaultPos}/${cycleTotal} in current PDF rotation cycle) to prevent consecutive PDF duplication.`;

  if (ai && comp.orderedActive.length > 1) {
    try {
      const catalogSummary = comp.orderedActive.map((p, idx) => ({
        order: idx + 1,
        id: p.id,
        name: p.name,
        alreadyUsedInCurrentCycle: comp.usedBefore.includes(p.id),
        eligibleNext: comp.eligiblePool.some((e) => e.id === p.id),
        promotionCount: p.promotionCount,
        lastPromotedAt: p.lastPromotedAt,
        pdfPagesCount: p.pdfPages.length,
      }));

      const res = await generateGeminiWithFallback(ai, {
        contents: {
          parts: [
            {
              text: `You are the Pinterest PDF Rotation Auditor for BloomCraft Studio.
Goal: Ensure daily pins rotate cleanly through all active PDF products (Day 1 -> PDF #1, Day 2 -> PDF #2, Day 3 -> PDF #3, etc.), automatically repeating the cycle once every active PDF has had its turn, and strictly avoiding duplicate consecutive PDFs.

Active PDF Catalog (ordered):
${JSON.stringify(catalogSummary, null, 2)}

Last Promoted PDF: ${lastProduct ? `#${lastProduct.id} "${lastProduct.name}"` : 'None'}
Cycle Reset Triggered (no unused PDFs left in previous round): ${comp.cycleRepeated}
Deterministic Candidate Selected: #${comp.candidate.id} "${comp.candidate.name}"
Recent Generation History (newest first):
${JSON.stringify((params.recentRuns ?? []).slice(0, 8), null, 2)}

Verify whether the deterministic candidate is valid and non-duplicating. Only choose a different "recommendedProductId" from items with eligibleNext=true if there is a clear rotation anomaly. Return strict JSON.`,
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              approved: { type: Type.BOOLEAN },
              recommendedProductId: { type: Type.INTEGER },
              duplicateRiskDetected: { type: Type.BOOLEAN },
              reason: { type: Type.STRING },
            },
            required: ['approved', 'recommendedProductId', 'duplicateRiskDetected', 'reason'],
          },
        },
      });

      const raw = (res.text ?? '')
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const parsed = JSON.parse(raw) as {
        approved?: boolean;
        recommendedProductId?: number;
        duplicateRiskDetected?: boolean;
        reason?: string;
      };

      checkedWithAi = true;
      const aiPick = comp.eligiblePool.find((p) => p.id === Number(parsed.recommendedProductId));
      if (aiPick) {
        chosen = aiPick;
      }
      if (parsed.reason?.trim()) {
        reason = parsed.reason.trim();
      }
    } catch (err) {
      console.warn(
        '[pdfRotationGuard] AI rotation verification skipped:',
        err instanceof Error ? err.message : err
      );
    }
  }

  const usedAfter = Array.from(new Set([...comp.usedBefore, chosen.id]));

  return {
    product: chosen,
    cyclePosition: usedAfter.length,
    cycleTotal,
    usedProductIdsBefore: comp.usedBefore,
    usedProductIdsAfter: usedAfter,
    cycleRepeated: comp.cycleRepeated,
    lastProductId: params.lastProductId,
    lastProductName: lastProduct?.name ?? null,
    checkedWithAi,
    reason,
  };
}

export function areTitlesNearDuplicate(titleA: string, titleB: string): boolean {
  const tokenize = (s: string): Set<string> =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3)
    );
  const setA = tokenize(titleA);
  const setB = tokenize(titleB);
  if (setA.size === 0 || setB.size === 0) return false;
  let overlap = 0;
  for (const w of setA) {
    if (setB.has(w)) overlap += 1;
  }
  const minSize = Math.min(setA.size, setB.size);
  return overlap / minSize >= 0.85;
}
