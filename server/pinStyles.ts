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
    id: 'sunlit_oak_cafe',
    name: 'Sunlit Oak & Ceramic Espresso',
    hasHumanHands: false,
    paletteName: 'Warm Oak & Cream Caramel',
    scrimHex: '#1D1411',
    kickerHex: '#F7D2A8',
    accentHex: '#C97B4B',
    bgTintHex: '#FAF3EB',
    surfaceHex: '#FDF9F5',
    textHex: '#251A16',
    mutedTextHex: '#634D44',
    geminiArtDirection:
      'Sunlit warm honey-oak desk flatlay with soft diagonal morning window shadows, sleek tablet centered in upper frame beside a solid matte cream ceramic latte cup and slim brass pen (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Overhead 2:3 editorial studio photograph on continuous warm sunlit honey-oak wood bathed in soft diagonal morning window light. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% margin from the top and side edges and all four screen corners completely unobstructed, styled delicately in the upper-right margin beside a solid matte cream ceramic espresso cup and slim brass pen. Keep the lower quarter continuous uncluttered honey-oak wood grain. Strictly NO human hands, NO fingers, NO faces, and NO clutter touching the tablet.`,
  },
  {
    id: 'sage_botanical_desk',
    name: 'Sage Linen & Eucalyptus',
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
      'Serene natural morning daylight flatlay on soft sage-green washed linen over pale travertine stone, sleek tablet beside a matte olive ceramic matcha mug and fresh eucalyptus sprigs (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Overhead 2:3 editorial studio photograph on soft muted sage-green washed linen draped smoothly over pale travertine marble in crisp morning daylight. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% margin from the top and side edges and all four screen corners completely visible, styled in the upper corner beside a solid matte olive ceramic mug and fresh eucalyptus sprigs. Keep the lower quarter continuous uncluttered sage linen and stone. Strictly NO human hands, NO fingers, NO faces, and NO leaves overlapping the screen.`,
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
      'Minimalist blush champagne travertine flatlay in soft golden morning window light, sleek tablet flanked by a rose-gold pen, matte blush ceramic teacup, and delicate peony stem (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Overhead 2:3 luxury lifestyle photograph on smooth blush-toned champagne travertine stone bathed in soft morning window light. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% top and side margins and all four screen corners completely unobstructed, styled minimally in the upper margin with a sleek rose-gold pen, solid matte blush ceramic teacup, and soft peony stem. Keep the lower quarter continuous uncluttered warm stone. Strictly NO human hands, NO fingers, and NO faces.`,
  },
  {
    id: 'oatmeal_linen_clay',
    name: 'Oatmeal Linen & Terracotta',
    hasHumanHands: false,
    paletteName: 'Oatmeal Linen & Terracotta Clay',
    scrimHex: '#201511',
    kickerHex: '#F4C5A3',
    accentHex: '#C96D49',
    bgTintHex: '#FAF1EB',
    surfaceHex: '#FDF8F4',
    textHex: '#261813',
    mutedTextHex: '#6A5147',
    geminiArtDirection:
      'Warm sunlit oatmeal woven linen flatlay with a sleek tablet beside a speckled terracotta mug, sleek white digital stylus resting cleanly beside the bezel, and soft window shadows (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Realistic overhead 2:3 editorial photograph on sunlit warm oatmeal woven natural linen. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% top and side margins and all four screen corners completely unobstructed. Rest a sleek white digital stylus neatly on the linen beside the tablet bezel and place a solid speckled terracotta ceramic mug in the upper-left corner. Keep the lower quarter continuous uncluttered linen. Strictly NO human hands, NO fingers, and NO faces.`,
  },
  {
    id: 'coastal_sky_rattan',
    name: 'Coastal Limestone & Rattan',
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
      'Breezy sunlit coastal flatlay on pale sand limestone and woven natural rattan coaster, sleek tablet beside a misty sky-blue stoneware mug and slim silver pen (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Crisp overhead 2:3 coastal lifestyle photograph on sun-washed warm sand limestone beside a woven natural rattan coaster in bright airy morning daylight. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% top and side margins and all four screen corners completely visible, styled lightly in the upper margin with a solid misty sky-blue glazed ceramic mug and slim silver pen. Keep the lower quarter continuous uncluttered pale sand stone. Strictly NO human hands, NO fingers, and NO faces.`,
  },
  {
    id: 'nordic_birch_minimal',
    name: 'Nordic Birch & Soft Shadows',
    hasHumanHands: false,
    paletteName: 'Pale Birch & Charcoal Slate',
    scrimHex: '#14181F',
    kickerHex: '#D5E1EE',
    accentHex: '#5C7FA3',
    bgTintHex: '#F1F4F8',
    surfaceHex: '#FAFBFD',
    textHex: '#181E27',
    mutedTextHex: '#556070',
    geminiArtDirection:
      'Scandinavian minimalist pale birch wood desk with soft northern window shadows, sleek tablet beside a matte white ceramic tumbler and closed slate-grey linen notebook (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Minimalist Scandinavian overhead 2:3 editorial photograph on pale birch wood in crisp northern window light with soft dappled architectural shadows. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% top and side margins and all four screen corners unobstructed, styled minimally in the upper margin beside a matte white ceramic tumbler and slim charcoal stylus. Keep the lower quarter continuous uncluttered birch wood. Strictly NO human hands, NO fingers, and NO faces.`,
  },
  {
    id: 'terracotta_golden_hour',
    name: 'Walnut & Golden Hour Glow',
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
      'Warm golden-hour walnut wood desk bathed in diagonal amber sunlight and soft window blind shadows, sleek tablet with a slim brass pen and warm terracotta dish (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Clean overhead 2:3 editorial photograph bathed in warm golden-hour sunlight casting soft diagonal window-blind shadows across rich natural walnut wood. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% top and side margins and all four screen corners completely visible, styled minimally with a slim brass pen resting beside it. Keep the lower quarter continuous sunlit walnut tabletop. Strictly NO human hands, NO fingers, and NO faces.`,
  },
  {
    id: 'lavender_dusk_studio',
    name: 'Lavender Linen & Pearl Stone',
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
      'Dreamy pale dusty-lavender linen and smooth cream marble flatlay in soft studio light, sleek tablet beside a pearl ceramic teacup and silver stylus (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Overhead 2:3 editorial flatlay on pale dusty-lavender woven linen beside smooth cream marble in soft diffused morning studio light. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% top and side margins and all four screen corners completely unobstructed, styled lightly with a pearl-white ceramic teacup and sleek silver stylus in the upper margin. Keep the lower quarter continuous uncluttered lavender linen. Strictly NO human hands, NO fingers, and NO faces.`,
  },
  {
    id: 'moody_walnut_amber',
    name: 'Dark Espresso & Warm Amber',
    hasHumanHands: false,
    paletteName: 'Deep Espresso & Warm Gold',
    scrimHex: '#17110D',
    kickerHex: '#F4D49C',
    accentHex: '#C68B3C',
    bgTintHex: '#F7F1E7',
    surfaceHex: '#FCF9F2',
    textHex: '#201812',
    mutedTextHex: '#645242',
    geminiArtDirection:
      'Rich moody dark walnut study desk in warm golden afternoon light, sleek tablet with a dark stoneware espresso cup and warm amber glass candle in the upper corner (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Clean overhead 2:3 editorial photograph on continuous rich dark walnut wood in warm golden afternoon window light. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% top and side margins and all four screen corners visible, lightly styled in the upper outer corner with a solid dark stoneware espresso cup and warm amber glass candle. Keep the lower quarter continuous natural walnut wood. Strictly NO human hands, NO fingers, and NO faces.`,
  },
  {
    id: 'greenhouse_sunroom',
    name: 'Sunroom Cedar & Leaf Shadows',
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
      'Sun-drenched natural cedar table in an airy botanical sunroom with soft leaf shadows, sleek tablet beside a solid ceramic mug and green pothos leaves at the top corner (no hands, no faces).',
    buildSceneDescription: (tabletHint) =>
      `Crisp overhead 2:3 lifestyle photograph on a sun-drenched natural cedar table inside an airy botanical sunroom with soft dappled leaf shadows. Center a ${tabletHint} cleanly in the upper 65% of the frame with ~12% top and side margins and all four screen corners completely visible, accented lightly in the upper-left corner with green pothos leaves and a solid ceramic mug. Keep the lower quarter continuous sunlit cedar tabletop. Strictly NO human hands, NO fingers, and NO leaves touching the tablet.`,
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
  const pool = shuffleCrypto(CURATED_PIN_STYLES);
  const chosen: PinVisualStyle[] = [];
  for (let i = 0; i < count; i++) {
    chosen.push(pool[i % pool.length]);
  }
  return chosen;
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
