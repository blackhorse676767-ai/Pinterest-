export const MAX_CUSTOM_IMAGE_PROMPT_WORDS = 1000;
export const MAX_CUSTOM_IMAGE_PROMPT_CHARS = 12000;

export const UNIVERSAL_PLANNER_IMAGE_PROMPT = `Universal AI Planner Image Generation Prompt

Create a collection of high-quality, realistic, professional Pinterest and Etsy promotional images for my uploaded planner PDF.

First, carefully analyze the uploaded PDF to understand its:

- Planner type and target audience
- Theme, colours and design style
- Page layouts and sections
- Features, trackers, templates and benefits
- Page size and format (A4, US Letter, or other)
- Digital features such as hyperlinks, clickable tabs, navigation and interactive sections, if actually included.

1. Preserve the Original Planner

Use the actual uploaded planner pages as the reference. Keep their original text,
headings, layout, colours, sections and design. Do not invent features, hyperlinks or pages. Do not change the planner's content.

2. Create Realistic Lifestyle Mockups

Show the planner in attractive, realistic settings:

- A person using the planner with a pen or stylus.
- A laptop, tablet, smartphone or printed pages, depending on the product.
- Natural human hands and realistic surroundings.
- Coffee, stationery, plants, books and other suitable desk accessories.
- Different camera angles, backgrounds, lighting and compositions.

For hyperlinked digital planners, show the planner on a tablet with realistic navigation tabs and page layouts. For printable A4 or US Letter planners, show printed pages on a desk, in a binder or being written on. For other planners, choose mockups that match their actual format.

3. Create Different Promotional Designs

Generate separate images featuring:

- Main planner cover
- Inside planner pages
- Daily and weekly layouts
- Special features and trackers
- Important benefits
- Bonus pages, if included
- A complete planner overview

4. Image Quality

- Realistic professional product photography.
- High resolution and sharp details.
- Natural lighting and realistic shadows.
- Premium Etsy product mockup style.
- Attractive Pinterest vertical 2:3 format.
- Human touch, not artificial-looking.
- Different scenes and compositions for every image.

5. Text and Marketing

Add attractive, correctly spelled promotional headlines based on the actual planner. Use short benefit-focused text. Make the planner the main focus and keep text easy to read.

6. Important Instructions

- Generate images one by one, not as a collage.
- Make every image visually different.
- Do not add unrelated objects or fake planner features.
- Do not claim the planner is editable, hyperlinked or printable unless the PDF confirms it.
- Match the mockup to the actual planner format.
- Keep the original planner pages accurate.
- Create professional images suitable for Etsy listings and Pinterest marketing.`;

export function countPromptWords(text: string): number {
  const trimmed = String(text || '').trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function clampCustomImagePrompt(
  text: string | null | undefined,
  maxWords = MAX_CUSTOM_IMAGE_PROMPT_WORDS,
  maxChars = MAX_CUSTOM_IMAGE_PROMPT_CHARS
): string {
  const raw = String(text ?? '');
  if (!raw.trim()) return '';

  const wordRegex = /\S+/g;
  let count = 0;
  let endIndex = raw.length;
  let match: RegExpExecArray | null;
  while ((match = wordRegex.exec(raw)) !== null) {
    count++;
    if (count > maxWords) {
      endIndex = match.index;
      break;
    }
  }

  let sliced = raw.slice(0, endIndex);
  if (sliced.length > maxChars) {
    sliced = sliced.slice(0, maxChars);
  }
  return sliced.trim();
}

export function enforceWordLimitWhileTyping(
  nextValue: string,
  maxWords = MAX_CUSTOM_IMAGE_PROMPT_WORDS,
  maxChars = MAX_CUSTOM_IMAGE_PROMPT_CHARS
): string {
  if (countPromptWords(nextValue) <= maxWords && nextValue.length <= maxChars) {
    return nextValue;
  }
  return clampCustomImagePrompt(nextValue, maxWords, maxChars);
}
