import crypto from 'node:crypto';
import type { EtsyProduct } from '../src/types.ts';

export type PinPresentationMedium = 'tablet' | 'paper';

export type PromotionalStyleMode =
  | 'lifestyle_mockup'
  | 'minimalist_ad'
  | 'colourful_poster'
  | 'desk_feature_poster'
  | 'page_transform'
  | 'custom_freeform';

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
  getArtDirection: (medium?: PinPresentationMedium) => string;
  buildSceneDescription: (subjectHint: string, medium?: PinPresentationMedium) => string;
}

export interface PickedProductPage {
  sourceUrl: string | null;
  pageLabel: string | null;
}

function buildMediumScene(
  surfaceDesc: string,
  lightingDesc: string,
  propsDesc: string,
  lowerQuarterDesc: string,
  subjectHint: string,
  medium: PinPresentationMedium = 'tablet',
  extraForbidden = ''
): string {
  const isPaper = medium === 'paper';
  const placement = isPaper
    ? `Center a single crisp flat matte white ${subjectHint} resting cleanly on the surface in the upper 65% of the frame with ~12% margin from the top and side edges and all four paper corners completely flat, sharp, and unobstructed`
    : `Center a ${subjectHint} cleanly in the upper 65% of the frame with ~12% margin from the top and side edges and all four screen corners completely unobstructed`;
  const noDeviceClutter = isPaper
    ? 'Strictly NO tablets, NO iPads, NO laptops, NO phones, NO stylus, NO binder clips covering text, NO human hands, NO fingers, NO faces, and NO clutter touching the paper sheet.'
    : 'Strictly NO human hands, NO fingers, NO faces, and NO clutter touching the tablet.';
  return `Overhead 2:3 editorial studio photograph on ${surfaceDesc} ${lightingDesc}. ${placement}, styled delicately in the upper outer margin beside ${propsDesc}. Keep the lower quarter ${lowerQuarterDesc}. ${noDeviceClutter}${extraForbidden ? ` ${extraForbidden}` : ''}`;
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
      'Sunlit warm honey-oak desk flatlay with soft diagonal morning window shadows, centered hero product in upper frame beside a solid matte cream ceramic latte cup and slim brass pen (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Sunlit warm honey-oak desk flatlay with soft diagonal morning window shadows, crisp printed A4/US Letter sheet resting flat in upper frame beside a solid matte cream ceramic latte cup and slim brass ballpoint pen (no tablet, no hands, no faces).'
        : 'Sunlit warm honey-oak desk flatlay with soft diagonal morning window shadows, sleek tablet centered in upper frame beside a solid matte cream ceramic latte cup and slim brass pen (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'continuous warm sunlit honey-oak wood',
        'bathed in soft diagonal morning window light',
        'a solid matte cream ceramic espresso cup and slim brass pen',
        'continuous uncluttered honey-oak wood grain',
        hint,
        medium
      ),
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
      'Serene natural morning daylight flatlay on soft sage-green washed linen over pale travertine stone beside a matte olive ceramic matcha mug and fresh eucalyptus sprigs (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Serene natural morning daylight flatlay on soft sage-green washed linen over pale travertine stone, crisp printed paper page resting flat beside a matte olive ceramic matcha mug and fresh eucalyptus sprigs in the upper corner (no tablet, no hands, no faces).'
        : 'Serene natural morning daylight flatlay on soft sage-green washed linen over pale travertine stone, sleek tablet beside a matte olive ceramic matcha mug and fresh eucalyptus sprigs (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'soft muted sage-green washed linen draped smoothly over pale travertine marble',
        'in crisp morning daylight',
        'a solid matte olive ceramic mug and fresh eucalyptus sprigs in the upper outer corner',
        'continuous uncluttered sage linen and stone',
        hint,
        medium,
        'Keep leaves completely away from the hero edges.'
      ),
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
      'Minimalist blush champagne travertine flatlay in soft golden morning window light flanked by a rose-gold pen, matte blush ceramic teacup, and delicate peony stem (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Minimalist blush champagne travertine flatlay in soft golden morning window light, crisp printed A4/Letter sheet flanked in the outer margin by a rose-gold pen, matte blush ceramic teacup, and delicate peony stem (no tablet, no hands, no faces).'
        : 'Minimalist blush champagne travertine flatlay in soft golden morning window light, sleek tablet flanked by a rose-gold pen, matte blush ceramic teacup, and delicate peony stem (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'smooth blush-toned champagne travertine stone',
        'bathed in soft morning window light',
        'a sleek rose-gold pen, solid matte blush ceramic teacup, and soft peony stem in the upper outer margin',
        'continuous uncluttered warm stone',
        hint,
        medium
      ),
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
      'Warm sunlit oatmeal woven linen flatlay beside a speckled terracotta ceramic mug and writing pen in soft window shadows (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Warm sunlit oatmeal woven linen flatlay with a crisp printed A4/Letter paper sheet beside a speckled terracotta ceramic mug, fine-liner ink pen, and soft window shadows (no tablet, no hands, no faces).'
        : 'Warm sunlit oatmeal woven linen flatlay with a sleek tablet beside a speckled terracotta mug, sleek white digital stylus resting cleanly beside the bezel, and soft window shadows (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'sunlit warm oatmeal woven natural linen',
        'with gentle diagonal morning window light',
        medium === 'paper'
          ? 'a solid speckled terracotta ceramic mug in the upper-left corner and a slim terracotta-toned fine-liner pen resting neatly beside the paper'
          : 'a solid speckled terracotta ceramic mug in the upper-left corner and a sleek white digital stylus resting neatly beside the bezel',
        'continuous uncluttered linen',
        hint,
        medium
      ),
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
      'Breezy sunlit coastal flatlay on pale sand limestone and woven natural rattan coaster beside a misty sky-blue stoneware mug and slim silver pen (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Breezy sunlit coastal flatlay on pale sand limestone and woven natural rattan coaster, crisp printed sheet resting flat beside a misty sky-blue stoneware mug and slim silver fountain pen (no tablet, no hands, no faces).'
        : 'Breezy sunlit coastal flatlay on pale sand limestone and woven natural rattan coaster, sleek tablet beside a misty sky-blue stoneware mug and slim silver pen (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'sun-washed warm sand limestone beside a woven natural rattan coaster',
        'in bright airy morning daylight',
        'a solid misty sky-blue glazed ceramic mug and slim silver pen in the upper outer margin',
        'continuous uncluttered pale sand stone',
        hint,
        medium
      ),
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
      'Scandinavian minimalist pale birch wood desk with soft northern window shadows beside a matte white ceramic tumbler and slim charcoal pen (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Scandinavian minimalist pale birch wood desk with soft northern window shadows, crisp printed paper planner page resting cleanly beside a matte slate tumbler, brass paperclip, and slim charcoal gel pen (no tablet, no hands, no faces).'
        : 'Scandinavian minimalist pale birch wood desk with soft northern window shadows, sleek tablet beside a matte white ceramic tumbler and slim charcoal stylus (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'pale birch wood',
        'in crisp northern window light with soft dappled architectural shadows',
        medium === 'paper'
          ? 'a matte charcoal ceramic tumbler, small brass paperclip, and slim gel pen in the upper outer margin'
          : 'a matte white ceramic tumbler and slim charcoal stylus in the upper outer margin',
        'continuous uncluttered birch wood',
        hint,
        medium
      ),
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
      'Warm golden-hour walnut wood desk bathed in diagonal amber sunlight and soft window blind shadows with a slim brass pen and warm terracotta dish (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Warm golden-hour walnut wood desk bathed in diagonal amber sunlight and soft window blind shadows, crisp printed A4/Letter sheet resting cleanly beside a slim brass pen and warm terracotta dish (no tablet, no hands, no faces).'
        : 'Warm golden-hour walnut wood desk bathed in diagonal amber sunlight and soft window blind shadows, sleek tablet with a slim brass pen and warm terracotta dish (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'rich natural walnut wood',
        'bathed in warm golden-hour sunlight casting soft diagonal window-blind shadows',
        'a slim brass pen and small matte terracotta tray resting neatly in the upper outer margin',
        'continuous sunlit walnut tabletop',
        hint,
        medium
      ),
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
      'Dreamy pale dusty-lavender linen and smooth cream marble flatlay in soft studio light beside a pearl ceramic teacup and silver pen (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Dreamy pale dusty-lavender linen and smooth cream marble flatlay in soft studio light, crisp printed planner sheet resting flat beside a pearl ceramic teacup and silver rollerball pen (no tablet, no hands, no faces).'
        : 'Dreamy pale dusty-lavender linen and smooth cream marble flatlay in soft studio light, sleek tablet beside a pearl ceramic teacup and silver stylus (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'pale dusty-lavender woven linen beside smooth cream marble',
        'in soft diffused morning studio light',
        medium === 'paper'
          ? 'a pearl-white ceramic teacup and sleek silver rollerball pen in the upper outer margin'
          : 'a pearl-white ceramic teacup and sleek silver stylus in the upper outer margin',
        'continuous uncluttered lavender linen',
        hint,
        medium
      ),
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
      'Rich moody dark walnut study desk in warm golden afternoon light with a dark stoneware espresso cup and warm amber glass candle in the upper corner (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Rich moody dark walnut study desk in warm golden afternoon light, crisp white printed paper sheet resting flat with a dark stoneware espresso cup, brass pen, and warm amber glass candle in the upper outer corner (no tablet, no hands, no faces).'
        : 'Rich moody dark walnut study desk in warm golden afternoon light, sleek tablet with a dark stoneware espresso cup and warm amber glass candle in the upper corner (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'continuous rich dark walnut wood',
        'in warm golden afternoon window light',
        'a solid dark stoneware espresso cup and warm amber glass candle in the upper outer corner',
        'continuous natural walnut wood',
        hint,
        medium
      ),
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
      'Sun-drenched natural cedar table in an airy botanical sunroom with soft leaf shadows beside a solid ceramic mug and green pothos leaves at the top corner (no hands, no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Sun-drenched natural cedar table in an airy botanical sunroom with soft leaf shadows, crisp printed paper page resting flat beside a solid ceramic mug, fountain pen, and green pothos leaves at the top corner (no tablet, no hands, no faces).'
        : 'Sun-drenched natural cedar table in an airy botanical sunroom with soft leaf shadows, sleek tablet beside a solid ceramic mug and green pothos leaves at the top corner (no hands, no faces).',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'a sun-drenched natural cedar table inside an airy botanical sunroom',
        'with soft dappled leaf shadows',
        'green pothos leaves and a solid ceramic mug in the upper-left corner',
        'continuous sunlit cedar tabletop',
        hint,
        medium,
        'Keep leaves completely away from the hero edges.'
      ),
  },
  {
    id: 'charcoal_lavender_cozy',
    name: 'Charcoal Slate & Lavender Knit',
    hasHumanHands: false,
    paletteName: 'Charcoal Slate & Soft Lavender',
    scrimHex: '#181421',
    kickerHex: '#DAC7FA',
    accentHex: '#7B5EA7',
    bgTintHex: '#F3EFFA',
    surfaceHex: '#FAF8FE',
    textHex: '#1F1A2B',
    mutedTextHex: '#5E5375',
    geminiArtDirection:
      'Cozy dark charcoal stone study desk with dappled afternoon window light beside a pastel lavender ceramic teacup on a cork coaster, closed blank purple notebook, wire-frame glasses, and fresh lavender sprigs (no faces).',
    getArtDirection: (medium = 'tablet') =>
      medium === 'paper'
        ? 'Cozy dark charcoal stone study desk in soft window sunlight, crisp printed paper planner page resting cleanly beside a pastel lavender ceramic mug on a cork coaster, wire-frame glasses, closed blank purple notebook, and fresh lavender sprigs (no tablet, no hands, no faces).'
        : 'Cozy dark charcoal stone study desk in soft window sunlight, sleek dark-bezel tablet beside a pastel lavender ceramic teacup on a cork coaster, round wire-frame glasses, closed blank purple leather notebook, and fresh lavender sprigs.',
    buildSceneDescription: (hint, medium = 'tablet') =>
      buildMediumScene(
        'smooth dark charcoal matte slate stone',
        'in soft afternoon window sunlight with gentle shadows',
        'a pastel lavender ceramic mug on a cork coaster, round wire-frame glasses, closed blank purple notebook, and fresh lavender stems in the outer margin',
        'continuous uncluttered dark charcoal stone',
        hint,
        medium
      ),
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

export function promptAllowsHumanHands(
  customPrompt?: string | null,
  styleMode?: PromotionalStyleMode | null
): boolean {
  if (styleMode === 'lifestyle_mockup') return true;
  if (!customPrompt || !customPrompt.trim()) return false;
  const text = customPrompt.trim();
  if (/\b(?:no\s+(?:human\s+)?hands?|without\s+hands?|no\s+fingers?)\b/i.test(text)) {
    return false;
  }
  return /\b(?:hand|hands|holding|stylus|writing|using\s+the\s+planner|person\s+using|fingers?|human\s+touch)\b/i.test(
    text
  );
}

export function extractAllowedStyleModes(
  customPrompt: string | null | undefined,
  hasProductVisual = true
): PromotionalStyleMode[] {
  const allDistinctModes: PromotionalStyleMode[] = hasProductVisual
    ? ['lifestyle_mockup', 'minimalist_ad', 'colourful_poster', 'desk_feature_poster', 'page_transform']
    : ['lifestyle_mockup', 'minimalist_ad', 'colourful_poster', 'desk_feature_poster'];

  const raw = String(customPrompt || '').trim();
  if (!raw) {
    return allDistinctModes;
  }

  const wantsVariedStyles =
    /\b(?:different\s+(?:promotional\s+)?(?:image\s+)?styles?|do\s+not\s+force\s+every\s+image|make\s+every\s+image\s+visually\s+different|varied\s+styles?|multiple\s+styles?|three\s+distinct\s+visual\s+styles?|universal\s+ai\s+planner)\b/i.test(
      raw
    );

  const hasLifestyle =
    /\bSTYLE\s*A\b|\bREALISTIC\s+LIFESTYLE\s+MOCKUP\b|\blifestyle\s+(?:product\s+)?mockup|\bhuman\s+hands?\s+using\s+a\s+stylus\b/i.test(
      raw
    );
  const hasMinimalist =
    /\bSTYLE\s*B\b|\bMINIMALIST\s+PREMIUM\s+ETSY|\bdark\s+translucent\s+gradient\b|\bmarble,\s*stone\s+or\s+neutral\b|\bminimalist\s+(?:ad|advertisement)\b/i.test(
      raw
    );
  const hasColourful =
    /\bSTYLE\s*C\b|\bCOLOU?RFUL\s+ETSY\s+PROMOTIONAL\s+POSTER\b|\bhand-drawn\s+arrows,\s*stars\s+and\s+hearts\b|\bpastel\s+pink,\s*purple,\s*yellow,\s*mint\b|\bcolou?rful\s+(?:etsy\s+)?poster/i.test(
      raw
    );
  const hasDeskFeaturePoster =
    /\bSTYLE\s*D\b|\bDESK\s+FEATURE\s+POSTER\b|\bCALLOUT\s+(?:BADGES?|PILLS?)\b|\bSTICKY\s+NOTE\b|\bSCALLOPED\b/i.test(
      raw
    );
  const hasPageTransform =
    hasProductVisual &&
    /\bSTEP\s*7\b|\bAI\s+PDF\s+PAGE\s+VISUAL\s+TRANSFORMATION\b|\bPAGE\s+TRANSFORMATION\s+MODES\b|\brecreate\s+the\s+page\s+as\s+an?\s+attractive\b|\btransform(?:ing)?\s+(?:individual\s+)?(?:uploaded\s+)?pdf\s+pages?\b/i.test(
      raw
    );

  const pool: PromotionalStyleMode[] = [];
  if (hasLifestyle) pool.push('lifestyle_mockup');
  if (hasMinimalist) pool.push('minimalist_ad');
  if (hasColourful) pool.push('colourful_poster');
  if (hasDeskFeaturePoster) pool.push('desk_feature_poster');
  if (hasPageTransform) pool.push('page_transform');

  if (pool.length >= 2) {
    // Even if user saved the earlier v4 Universal prompt (Styles A, B, C, Step 7), automatically include Style D when all 3+ universal styles are active
    if (pool.length >= 3 && !pool.includes('desk_feature_poster') && /\bSTYLE\s*A\b/i.test(raw) && /\bSTYLE\s*C\b/i.test(raw)) {
      pool.push('desk_feature_poster');
    }
    return pool;
  }

  if (wantsVariedStyles) {
    return allDistinctModes;
  }

  if (pool.length === 1) {
    return [pool[0]];
  }

  // Shorter single-intent prompts
  if (
    hasProductVisual &&
    /\b(transform|redesign|recreate|enhance|modify|upgrade|beautify|restyle)\s+(?:the\s+|this\s+|my\s+)?(?:pdf\s+)?page\b/i.test(raw) &&
    !/\b(tablet|desk|coffee|mockup)\b/i.test(raw)
  ) {
    return ['page_transform'];
  }

  if (/\b(desk\s+feature\s+poster|callout\s+badges?|sticky\s+note|seal\s+badge)\b/i.test(raw)) {
    return ['desk_feature_poster'];
  }

  if (/\b(colou?rful\s+(?:etsy\s+)?poster|promotional\s+poster|illustrated\s+poster|stickers?\s+and\s+arrows)\b/i.test(raw)) {
    return ['colourful_poster'];
  }

  return ['custom_freeform'];
}

export function detectCustomPromptStylePlan(
  customPrompt: string | null | undefined,
  count: number,
  rotationOffset = 0,
  hasProductVisual = true
): PromotionalStyleMode[] {
  const allowed = extractAllowedStyleModes(customPrompt, hasProductVisual);
  if (allowed.length >= 2) {
    const startIdx = Math.abs(rotationOffset) % allowed.length;
    return Array.from({ length: count }, (_, idx) => allowed[(startIdx + idx) % allowed.length]);
  }
  const only = allowed[0] ?? 'minimalist_ad';
  return Array.from({ length: count }, () => only);
}

export function getStyleModeLabel(mode: PromotionalStyleMode, baseStyleName?: string): string {
  switch (mode) {
    case 'lifestyle_mockup':
      return baseStyleName ? `Style A · Lifestyle Mockup (${baseStyleName})` : 'Style A · Lifestyle Mockup';
    case 'minimalist_ad':
      return baseStyleName ? `Style B · Minimalist Etsy Ad (${baseStyleName})` : 'Style B · Minimalist Etsy Ad';
    case 'colourful_poster':
      return 'Style C · Colourful Etsy Poster';
    case 'desk_feature_poster':
      return 'Style D · Etsy Desk Feature Poster';
    case 'page_transform':
      return 'Step 7 · Transformed Planner Page';
    case 'custom_freeform':
      return baseStyleName ? `Custom Prompt · ${baseStyleName}` : 'Custom Prompt Design';
  }
}

export function inferStyleModeFromStyleName(styleName?: string | null): PromotionalStyleMode | undefined {
  const s = String(styleName || '').toLowerCase();
  if (!s) return undefined;
  if (s.includes('style a') || s.includes('lifestyle mockup')) return 'lifestyle_mockup';
  if (s.includes('style b') || s.includes('minimalist etsy ad')) return 'minimalist_ad';
  if (s.includes('style c') || s.includes('colourful etsy poster') || s.includes('colorful etsy poster')) {
    return 'colourful_poster';
  }
  if (s.includes('style d') || s.includes('desk feature poster')) return 'desk_feature_poster';
  if (s.includes('step 7') || s.includes('transformed planner page')) return 'page_transform';
  if (s.includes('custom prompt')) return 'custom_freeform';
  return undefined;
}
