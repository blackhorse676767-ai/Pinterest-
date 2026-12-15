export const MAX_CUSTOM_IMAGE_PROMPT_WORDS = 1000;
export const MAX_CUSTOM_IMAGE_PROMPT_CHARS = 12000;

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
