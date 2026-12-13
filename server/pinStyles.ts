import crypto from 'node:crypto';
import type { EtsyProduct } from '../src/types.ts';

export interface PinVisualStyle {
  id: string;
  name: string;
  hasHumanHands: boolean;
  paletteName: string;
  scrimHex: string;
  kickerHex: string;
  accentHex: string;
  bgTintHex: string;
  surfaceHex: string;
  textHex: string;
  mutedTextHex: string;
  geminiArtDirection: string;
  buildSceneDescription: (tabletOrientationHint: string) => string;
}

export interface PickedProductPage {
  sourceUrl: string | null;
  pageLabel: string | null;
}

export const CURATED_PIN_STYLES: PinVisualStyle[] = [
  {
    id: 'sunlit_cafe_hands',
    name: 'Sunlit Cafe & Knit Sleeves',
    hasHumanHands: true,
    paletteName: 'Warm Oak & Cream Caramel',
    scrimHex: '#1D1411',
    kickerHex: '#F7D2A8',
    accentHex: '#C97B4B',
    bgTintHex: '#FAF3EB',
    surfaceHex: '#FDF9F5',
    textHex: '#251A16',
    mutedTextHex: '#634D44',
    geminiArtDirection:
      'First-person sunlit cafe editorial photo with warm honey oak table, iced caramel latte, cream knit sleeves and natural human hands holding the outer edges of the sleek tablet (strictly NO face or head).',
    buildSceneDescription: (tabletHint) =>
      `First-person editorial overhead photograph showing a person's natural hands and cozy cream knit sweater sleeves (strictly ONLY hands and wrists visible, NO face, NO head, NO upper body) gently holding the outer left and right black bezels of a ${tabletHint} above a warm sunlit honey-oak cafe table with an iced caramel latte and linen notebook. Keep fingers strictly on the outer black bezel so 100% of the screen and all four corners stay unobstructed in the upper-middle frame with generous margin from the top edge.`,
  },
  {
    id: 'sage_botanical_desk',
    name: 'Sage Linen & Botanicals',
    hasHumanHands: false,
    paletteName: 'Soft Sage & Eucalyptus Cream',
    scrimHex: '#101E18',
    kickerHex: '#AEE8C7',
    accentHex: '#4FA37C',
    bgTintHex: '#EFF6F2',
    surfaceHex: '#F9FCFA',
    textHex: '#15251E',
    mutedTextHex: '#4B6357',
    geminiArtDirection:
      'Serene natural morning daylight flatlay on soft sage-green washed linen and cream travertine stone, handmade olive ceramic matcha mug, fresh silver-dollar eucalyptus stems, crisp editorial DSLR photography.',
    buildSceneDescription: (tabletHint) =>
      `Overhead editorial photograph on soft muted sage-green washed linen draped over pale travertine marble in crisp morning daylight. Center a ${tabletHint} cleanly in the upper-middle frame with ~10% margin from the top edge and all four screen corners clearly visible, styled beside a handmade olive ceramic cup of matcha latte and fresh eucalyptus sprigs. Keep the lower quarter continuous uncluttered sage linen and stone surface.`,
  },
  {
    id: 'dusty_rose_champagne',
    name: 'Dusty Rose & Champagne Stone',
    hasHumanHands: false,
    paletteName: 'Blush Rose & Champagne Marble',
    scrimHex: '#211119',
    kickerHex: '#F8BED3',
    accentHex: '#D15B88',
    bgTintHex: '#FDF1F5',
    surfaceHex: '#FFF9FB',
    textHex: '#26141C',
    mutedTextHex: '#6C4F5B',
    geminiArtDirection:
      'Romantic blush champagne marble flatlay in soft golden morning window light, rose-gold metal pen, iced berry hibiscus tea in ribbed glass, cream silk ribbon and soft peony petals.',
    buildSceneDescription: (tabletHint) =>
      `Overhead 2:3 editorial lifestyle photograph on blush-toned champagne travertine stone bathed in soft morning window light. Place a ${tabletHint} cleanly centered in the upper-middle frame with ~10% top margin and all four screen corners visible, flanked by a rose-gold pen, an iced berry drink in clear ribbed glass, and subtle blush peony stems. Keep the lower quarter continuous uncluttered warm stone.`,
  },
  {
    id: 'stylus_hand_linen',
    name: 'Warm Linen & Stylus Hand',
    hasHumanHands: true,
    paletteName: 'Oatmeal Linen & Terracotta Clay',
    scrimHex: '#201511',
    kickerHex: '#F4C5A3',
    accentHex: '#C96D49',
    bgTintHex: '#FAF1EB',
    surfaceHex: '#FDF8F4',
    textHex: '#261813',
    mutedTextHex: '#6A5147',
    geminiArtDirection:
      'Natural realistic lifestyle photograph showing a person’s graceful hand in a soft oatmeal sleeve holding a slim digital stylus hovering near the outer corner of the tablet on warm terracotta linen (strictly NO face or head).',
    buildSceneDescription: (tabletHint) =>
      `Realistic lifestyle photograph showing one person's natural hand and soft oatmeal knit sleeve (strictly ONLY one hand and wrist visible, NO face, NO head, NO portrait) holding a sleek white digital stylus beside the outer right bezel of a ${tabletHint} resting on sunlit warm oatmeal linen with tortoiseshell glasses and a speckled terracotta mug. Keep 100% of the screen face and all four corners uncovered in the upper-middle frame.`,
  },
  {
    id: 'coastal_sky_rattan',
    name: 'Coastal Sky & Woven Rattan',
    hasHumanHands: false,
    paletteName: 'Misty Sky Blue & Warm Sand',
    scrimHex: '#101A24',
    kickerHex: '#B2DAFA',
    accentHex: '#4A8EC9',
    bgTintHex: '#EEF5FB',
    surfaceHex: '#F8FBFE',
    textHex: '#14202B',
    mutedTextHex: '#4B5F70',
    geminiArtDirection:
      'Breezy sunlit coastal desk flatlay on pale sand limestone and natural woven rattan coaster, misty sky-blue stoneware mug, iced coffee, airy morning seaside window light.',
    buildSceneDescription: (tabletHint) =>
      `Crisp overhead 2:3 lifestyle photograph on sun-washed warm sand limestone beside a woven natural rattan mat in bright airy morning daylight. Center a ${tabletHint} cleanly in the upper-middle frame with ~10% margin from the top edge and all four screen corners visible, styled with a misty sky-blue glazed ceramic mug and silver pen. Keep the lower quarter continuous uncluttered pale sand stone.`,
  },
  {
    id: 'nordic_birch_hands',
    name: 'Nordic Birch & Cozy Hands',
    hasHumanHands: true,
    paletteName: 'Pale Birch & Charcoal Slate',
    scrimHex: '#14181F',
    kickerHex: '#D5E1EE',
    accentHex: '#5C7FA3',
    bgTintHex: '#F1F4F8',
    surfaceHex: '#FAFBFD',
    textHex: '#181E27',
    mutedTextHex: '#556070',
    geminiArtDirection:
      'Scandinavian minimalist bright birch desk with soft window shadows, person’s hands in soft slate-blue sweater cuffs resting gently on outer tablet frame edges (strictly NO face or head), matte white ceramic tumbler.',
    buildSceneDescription: (tabletHint) =>
      `Minimalist Scandinavian editorial photograph on pale birch wood in crisp northern window light with soft dappled shadows. Show a person's natural hands wearing soft slate-blue knit sweater cuffs (strictly ONLY hands and forearms visible, NO face, NO head, NO portrait) gently steadying the outer bottom-side bezels of a ${tabletHint} in the upper-middle frame beside a matte white ceramic tumbler and linen notebook. Keep all four screen corners completely visible and unobstructed.`,
  },
  {
    id: 'terracotta_golden_hour',
    name: 'Terracotta & Golden Hour',
    hasHumanHands: false,
    paletteName: 'Sunlit Terracotta & Amber Glow',
    scrimHex: '#24140D',
    kickerHex: '#FACB9E',
    accentHex: '#D96B3E',
    bgTintHex: '#FCF2EA',
    surfaceHex: '#FFF9F4',
    textHex: '#2B170F',
    mutedTextHex: '#6F4E3F',
    geminiArtDirection:
      'Warm golden-hour editorial desk bathed in diagonal amber sunlight and soft window blind shadows, terracotta clay dish, brass fountain pen, warm walnut wood and cream linen.',
    buildSceneDescription: (tabletHint) =>
      `Slightly angled 2:3 editorial photograph bathed in warm golden-hour sunset light casting soft diagonal window shadows across natural walnut wood and warm terracotta linen. Place a ${tabletHint} upright on a slim brushed-brass desk stand in the upper-middle frame with ~10% top margin and all four screen corners completely visible, styled with a brass pen and warm amber glass tumbler. Keep the lower quarter continuous sunlit walnut tabletop.`,
  },
  {
    id: 'lavender_dusk_studio',
    name: 'Lavender Linen & Pearl Studio',
    hasHumanHands: false,
    paletteName: 'Soft Lavender & Pearl Cream',
    scrimHex: '#181224',
    kickerHex: '#DEC9FC',
    accentHex: '#8E67D4',
    bgTintHex: '#F4F0FA',
    surfaceHex: '#FAF8FE',
    textHex: '#1F172E',
    mutedTextHex: '#5E5078',
    geminiArtDirection:
      'Dreamy pastel lavender-grey linen flatlay in diffused studio light, pearl-glazed ceramic teacup, silver stylus, fresh white ranunculus stem, crisp serene aesthetic.',
    buildSceneDescription: (tabletHint) =>
      `Overhead 2:3 editorial flatlay on pale dusty-lavender woven linen and smooth cream marble in soft diffused morning light. Center a ${tabletHint} cleanly in the upper-middle frame with ~10% margin from the top edge and all four screen corners visible, surrounded by a pearl-white ceramic teacup, sleek silver stylus, and delicate white ranunculus petals. Keep the lower quarter continuous uncluttered lavender linen.`,
  },
  {
    id: 'moody_walnut_amber',
    name: 'Walnut Desk & Espresso Hand',
    hasHumanHands: true,
    paletteName: 'Deep Espresso & Warm Gold',
    scrimHex: '#17110D',
    kickerHex: '#F4D49C',
    accentHex: '#C68B3C',
    bgTintHex: '#F7F1E7',
    surfaceHex: '#FCF9F2',
    textHex: '#201812',
    mutedTextHex: '#645242',
    geminiArtDirection:
      'Rich moody walnut study desk with glowing amber glass candle, dark espresso cup, tortoiseshell glasses, and one realistic human hand resting near a leather notebook beside the tablet (strictly NO face or head).',
    buildSceneDescription: (tabletHint) =>
      `Three-quarter moody editorial photograph on rich dark walnut wood in warm golden afternoon window light. Place a ${tabletHint} cleanly in the upper-middle frame with ~10% margin and all four screen corners visible, beside a glowing amber glass candle, an espresso cup, and one person's hand in a camel cashmere cuff (strictly ONLY one hand resting on a closed leather notebook beside the tablet, NO face, NO head, NO portrait). Keep the lower quarter continuous natural walnut wood.`,
  },
  {
    id: 'greenhouse_sunroom',
    name: 'Sunroom Cedar & Monstera Light',
    hasHumanHands: false,
    paletteName: 'Warm Cedar & Botanical Emerald',
    scrimHex: '#111D15',
    kickerHex: '#B6E8BE',
    accentHex: '#439463',
    bgTintHex: '#EFF7F0',
    surfaceHex: '#F9FCF9',
    textHex: '#16241B',
    mutedTextHex: '#4B6353',
    geminiArtDirection:
      'Sun-drenched indoor botanical sunroom cedar table, crisp monstera and pothos leaf shadows dancing in sunlight, tall iced matcha glass, warm natural organic editorial photography.',
    buildSceneDescription: (tabletHint) =>
      `Crisp vertical 2:3 lifestyle photograph on a sun-drenched natural cedar table inside an airy botanical sunroom with soft dappled leaf shadows. Place a ${tabletHint} cleanly in the upper-middle frame with ~10% top margin and all four screen corners visible, flanked by lush green pothos leaves at the upper side edge and a tall iced matcha latte in ribbed glass. Keep the lower quarter continuous sunlit cedar tabletop.`,
  },
];

function shuffleCrypto<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function pickVariedStyles(count: number): PinVisualStyle[] {
  const handStyles = shuffleCrypto(CURATED_PIN_STYLES.filter((s) => s.hasHumanHands));
  const deskStyles = shuffleCrypto(CURATED_PIN_STYLES.filter((s) => !s.hasHumanHands));

  // Sometimes include realistic human hands (~40% per slot, capped cleanly so batches feel natural)
  const chosen: PinVisualStyle[] = [];
  let handPoolIdx = 0;
  let deskPoolIdx = 0;

  for (let i = 0; i < count; i++) {
    const wantsHand =
      handPoolIdx < handStyles.length &&
      handPoolIdx < Math.max(1, Math.floor(count * 0.7)) &&
      crypto.randomInt(0, 100) < 42;

    if (wantsHand) {
      chosen.push(handStyles[handPoolIdx++]);
    } else if (deskPoolIdx < deskStyles.length) {
      chosen.push(deskStyles[deskPoolIdx++]);
    } else if (handPoolIdx < handStyles.length) {
      chosen.push(handStyles[handPoolIdx++]);
    }
  }

  // Ensure at least one style from shuffled pool if anything fell short
  return shuffleCrypto(chosen);
}

export function getStyleByNameOrId(styleName?: string | null): PinVisualStyle {
  if (styleName) {
    const found = CURATED_PIN_STYLES.find((s) => s.id === styleName || s.name === styleName);
    if (found) return found;
  }
  return CURATED_PIN_STYLES[crypto.randomInt(0, CURATED_PIN_STYLES.length)];
}

export function pickRandomPagesForProduct(
  product: EtsyProduct,
  count: number,
  recentlyUsedLabels: Array<string | null>
): PickedProductPage[] {
  const seenBaseUrls = new Set<string>();
  const entries: PickedProductPage[] = [];

  const pdfTotal = product.pdfPages.length;
  product.pdfPages.forEach((url, idx) => {
    const base = url.split('?')[0];
    if (!seenBaseUrls.has(base)) {
      seenBaseUrls.add(base);
      entries.push({
        sourceUrl: url,
        pageLabel: `Page ${idx + 1} of ${pdfTotal}`,
      });
    }
  });

  const uniqueExtraPhotos = product.images.filter((url) => !seenBaseUrls.has(url.split('?')[0]));
  uniqueExtraPhotos.forEach((url, idx) => {
    const base = url.split('?')[0];
    if (!seenBaseUrls.has(base)) {
      seenBaseUrls.add(base);
      entries.push({
        sourceUrl: url,
        pageLabel:
          uniqueExtraPhotos.length > 1 || pdfTotal > 0
            ? `Photo ${idx + 1} of ${uniqueExtraPhotos.length}`
            : 'Product Photo',
      });
    }
  });

  if (entries.length === 0) {
    return Array.from({ length: count }, () => ({ sourceUrl: null, pageLabel: null }));
  }

  // Count recent usage so we cycle across all 20-30+ PDF pages fairly without quick repeats
  const usageCounts = new Map<string, number>();
  for (const lbl of recentlyUsedLabels) {
    if (!lbl) continue;
    usageCounts.set(lbl, (usageCounts.get(lbl) ?? 0) + 1);
  }

  // Group by usage count ascending, shuffle each tier randomly
  const tiers = new Map<number, PickedProductPage[]>();
  for (const entry of entries) {
    const usedCount = entry.pageLabel ? usageCounts.get(entry.pageLabel) ?? 0 : 0;
    const list = tiers.get(usedCount) ?? [];
    list.push(entry);
    tiers.set(usedCount, list);
  }

  const sortedCounts = Array.from(tiers.keys()).sort((a, b) => a - b);
  const prioritizedPool: PickedProductPage[] = [];
  for (const c of sortedCounts) {
    prioritizedPool.push(...shuffleCrypto(tiers.get(c) ?? []));
  }

  const picked: PickedProductPage[] = [];
  for (let i = 0; i < count; i++) {
    picked.push(prioritizedPool[i % prioritizedPool.length]);
  }
  return picked;
}
