import { Type, type GoogleGenAI } from '@google/genai';
import type { Font } from 'opentype.js';
import sharp from 'sharp';
import { generateGeminiWithFallback } from './geminiRetry.ts';
import type { PinVisualStyle } from './pinStyles.ts';

export type PlannerSectionKind = 'checklist' | 'lines' | 'table' | 'grid' | 'notes' | 'tracker';

export interface PlannerPageSection {
  heading: string;
  kind: PlannerSectionKind;
  items: string[];
  columns?: string[];
  lineCount?: number;
  widthSpan?: 'full' | 'half';
}

export interface ExtractedPlannerPage {
  pageTitle: string;
  subtitle: string;
  isVisualCoverOnly: boolean;
  sections: PlannerPageSection[];
}

export interface VectorTextTools {
  fonts: { display: Font; body: Font; bold: Font };
  wrapLinesForFont: (font: Font, text: string, fontSize: number, maxWidth: number, maxLines: number) => string[];
  fitWrappedText: (
    font: Font,
    text: string,
    candidateSizes: number[],
    maxWidth: number,
    maxLines: number
  ) => { lines: string[]; fontSize: number };
  renderVectorText: (
    font: Font,
    text: string,
    x: number,
    y: number,
    fontSize: number,
    fill: string,
    align?: 'left' | 'center',
    letterSpacing?: number
  ) => string;
}

function clampAtWordBoundary(text: string, maxLen: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const wordSafe = clean.slice(0, maxLen).replace(/\s+\S*$/, '').trim();
  return wordSafe || clean.slice(0, maxLen).trim();
}

export async function extractPlannerPageStructure(
  ai: GoogleGenAI,
  pageBuf: Buffer
): Promise<ExtractedPlannerPage | null> {
  try {
    const thumb = await sharp(pageBuf).resize(1400, 1900, { fit: 'inside' }).png().toBuffer();
    const res = await generateGeminiWithFallback(ai, {
      contents: {
        parts: [
          { inlineData: { data: thumb.toString('base64'), mimeType: 'image/png' } },
          {
            text: `Extract the exact text structure of this digital/printable planner PDF page so it can be visually redesigned with ZERO spelling mistakes.

CRITICAL RULES:
1. Read EVERY visible heading, label, prompt, tracker category, day name, and column header carefully at high resolution. Copy wording faithfully with 100% accurate standard English spelling. Never invent, guess illegible characters, rename, or truncate words.
2. If this image is purely a decorative cover graphic or photograph without structured planner sections/tables/checklists/writing lines, set isVisualCoverOnly = true.
3. For each visible section (max 8 sections), classify kind as:
   - "checklist": checkboxes or bulleted tasks
   - "tracker": habit/mood/progress tracker grid with columns (e.g. M, T, W, T, F, S, S or 1..7)
   - "table": structured columns & rows (e.g. Time/Task, Date/Amount, Meal/Prep)
   - "grid": day boxes or multi-box blocks (e.g. Monday..Sunday)
   - "notes": open notes/reflection box
   - "lines": labeled prompts or lined writing area
4. Set widthSpan = "half" if two sections sit side-by-side in the original layout, otherwise "full".
5. Proofread every extracted word letter by letter before returning JSON.`,
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            pageTitle: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            isVisualCoverOnly: { type: Type.BOOLEAN },
            sections: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  heading: { type: Type.STRING },
                  kind: {
                    type: Type.STRING,
                    enum: ['checklist', 'lines', 'table', 'grid', 'notes', 'tracker'],
                  },
                  items: { type: Type.ARRAY, items: { type: Type.STRING } },
                  columns: { type: Type.ARRAY, items: { type: Type.STRING } },
                  lineCount: { type: Type.INTEGER },
                  widthSpan: { type: Type.STRING, enum: ['full', 'half'] },
                },
                required: ['heading', 'kind', 'items'],
              },
            },
          },
          required: ['pageTitle', 'subtitle', 'isVisualCoverOnly', 'sections'],
        },
      },
    });

    const raw = (res.text ?? '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    if (!raw) return null;

    const parsed = JSON.parse(raw) as ExtractedPlannerPage;
    if (parsed.isVisualCoverOnly || !Array.isArray(parsed.sections) || parsed.sections.length === 0) {
      return null;
    }

    const cleanSections = parsed.sections
      .slice(0, 8)
      .map((sec) => ({
        heading: clampAtWordBoundary(String(sec.heading || ''), 56),
        kind: sec.kind || 'lines',
        items: Array.isArray(sec.items)
          ? sec.items.map((item) => clampAtWordBoundary(String(item || ''), 52)).filter(Boolean).slice(0, 12)
          : [],
        columns: Array.isArray(sec.columns)
          ? sec.columns.map((col) => clampAtWordBoundary(String(col || ''), 18)).filter(Boolean).slice(0, 10)
          : undefined,
        lineCount: Number.isFinite(sec.lineCount) ? Math.max(2, Math.min(10, Number(sec.lineCount))) : undefined,
        widthSpan: sec.widthSpan === 'half' ? ('half' as const) : ('full' as const),
      }))
      .filter((sec) => sec.heading || sec.items.length > 0);

    if (cleanSections.length === 0) {
      return null;
    }

    return {
      pageTitle: clampAtWordBoundary(String(parsed.pageTitle || ''), 64),
      subtitle: clampAtWordBoundary(String(parsed.subtitle || ''), 80),
      isVisualCoverOnly: false,
      sections: cleanSections,
    };
  } catch (err) {
    console.warn('[pageTransform] Structure extraction fallback:', err instanceof Error ? err.message : err);
    return null;
  }
}

export async function renderTransformedPlannerSheet(options: {
  structure: ExtractedPlannerPage;
  style: PinVisualStyle;
  textTools: VectorTextTools;
  fallbackTitle: string;
  width?: number;
  height?: number;
}): Promise<Buffer> {
  const { structure, style, textTools, fallbackTitle, width = 840, height = 1150 } = options;
  const { fonts, fitWrappedText, renderVectorText } = textTools;

  const accent = style.accentHex || '#C84B78';
  const bgTint = style.bgTintHex || '#FAF3EE';
  const surface = style.surfaceHex || '#FFFDFB';
  const textHex = style.textHex || '#22181C';
  const mutedHex = style.mutedTextHex || '#6B5860';

  const padX = 44;
  const contentW = width - padX * 2;
  const titleText = structure.pageTitle || clampAtWordBoundary(fallbackTitle, 48) || 'Planner Page';
  const titleFit = fitWrappedText(fonts.display, titleText, [38, 32, 27, 23], contentW - 60, 2);
  const titlePaths = titleFit.lines
    .map((line, idx) =>
      renderVectorText(
        fonts.display,
        line,
        width / 2,
        74 + idx * Math.round(titleFit.fontSize * 1.15),
        titleFit.fontSize,
        textHex,
        'center'
      )
    )
    .join('\n');

  const afterTitleY = 74 + Math.max(1, titleFit.lines.length) * Math.round(titleFit.fontSize * 1.15);
  const subFit = structure.subtitle
    ? fitWrappedText(fonts.bold, structure.subtitle.toUpperCase(), [13, 11.5, 10], contentW - 80, 1)
    : { lines: [], fontSize: 13 };
  const subText = subFit.lines[0] || '';
  const subPath = subText
    ? renderVectorText(fonts.bold, subText, width / 2, afterTitleY + 12, subFit.fontSize, accent, 'center', 2.0)
    : '';
  const gridTopY = subText ? afterTitleY + 40 : afterTitleY + 24;
  const bottomPad = 34;
  const availableH = Math.max(420, height - gridTopY - bottomPad);

  // Group sections into visual rows (supporting 2-up half-width side-by-side cards!)
  const rows: PlannerPageSection[][] = [];
  const list = structure.sections;
  for (let i = 0; i < list.length; i++) {
    const curr = list[i];
    const next = list[i + 1];
    if (curr.widthSpan === 'half' && next && next.widthSpan === 'half') {
      rows.push([curr, next]);
      i++;
    } else {
      rows.push([curr]);
    }
  }

  const rowGap = 16;
  const colGap = 16;
  const totalGaps = Math.max(0, rows.length - 1) * rowGap;

  // Weight each row height proportionally to its item/line count
  const rowWeights = rows.map((row) => {
    const maxItemsInRow = Math.max(
      ...row.map((sec) => {
        const baseCount = Math.max(sec.items.length, sec.lineCount ?? 4);
        return Math.max(3, Math.min(9, baseCount));
      })
    );
    return 1 + maxItemsInRow * 0.42;
  });
  const totalWeight = rowWeights.reduce((acc, w) => acc + w, 0) || 1;
  const usableHeight = availableH - totalGaps;

  const sectionSvgParts: string[] = [];
  let cursorY = gridTopY;

  rows.forEach((row, rIdx) => {
    const rowH = Math.max(108, Math.floor((usableHeight * rowWeights[rIdx]) / totalWeight));
    const colCount = row.length;
    const cardW = colCount === 2 ? Math.floor((contentW - colGap) / 2) : contentW;

    row.forEach((sec, cIdx) => {
      const cardX = padX + cIdx * (cardW + colGap);
      const cardY = cursorY;
      const headerH = 38;
      const bodyTop = cardY + headerH + 14;
      const bodyH = Math.max(48, rowH - headerH - 22);

      // Card container + tinted header strip
      sectionSvgParts.push(`
        <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${rowH}" rx="14" fill="#FFFFFF" stroke="${accent}" stroke-opacity="0.28" stroke-width="1.6" />
        <path d="M ${cardX + 14} ${cardY} H ${cardX + cardW - 14} Q ${cardX + cardW} ${cardY} ${cardX + cardW} ${cardY + 14} V ${cardY + headerH} H ${cardX} V ${cardY + 14} Q ${cardX} ${cardY} ${cardX + 14} ${cardY} Z" fill="${bgTint}" />
        <line x1="${cardX}" y1="${cardY + headerH}" x2="${cardX + cardW}" y2="${cardY + headerH}" stroke="${accent}" stroke-opacity="0.2" stroke-width="1" />
        <circle cx="${cardX + 18}" cy="${cardY + headerH / 2}" r="4.5" fill="${accent}" opacity="0.85" />
      `);

      const headingFit = fitWrappedText(fonts.bold, sec.heading || 'Section', [15, 13.5, 12, 10.5], cardW - 44, 1);
      const headingLine = headingFit.lines[0] || '';
      if (headingLine) {
        sectionSvgParts.push(
          renderVectorText(fonts.bold, headingLine, cardX + 30, cardY + 25, headingFit.fontSize, textHex, 'left', 0.4)
        );
      }

      if (sec.kind === 'tracker' || sec.kind === 'table') {
        const cols =
          sec.columns && sec.columns.length > 0
            ? sec.columns
            : sec.kind === 'tracker'
            ? ['M', 'T', 'W', 'T', 'F', 'S', 'S']
            : ['Item', 'Details'];
        const labelRows =
          sec.items.length > 0
            ? sec.items
            : Array.from({ length: Math.min(5, sec.lineCount ?? 4) }, () => '');
        const maxRowsFit = Math.max(2, Math.min(labelRows.length, Math.floor(bodyH / 24)));
        const rowStep = Math.floor((bodyH - 20) / maxRowsFit);
        const labelColW = sec.kind === 'tracker' ? Math.round(cardW * 0.44) : Math.round(cardW * 0.36);
        const gridAreaW = cardW - 28 - labelColW;
        const colStep = Math.max(18, Math.floor(gridAreaW / cols.length));

        // Column headers
        cols.forEach((colLabel, ci) => {
          const cx = cardX + 14 + labelColW + ci * colStep + colStep / 2;
          const colFit = fitWrappedText(fonts.bold, colLabel, [11, 9.5, 8], Math.max(12, colStep - 4), 1);
          const cleanCol = colFit.lines[0] || '';
          if (cleanCol) {
            sectionSvgParts.push(
              renderVectorText(fonts.bold, cleanCol, cx, bodyTop + 8, colFit.fontSize, mutedHex, 'center')
            );
          }
        });

        for (let ri = 0; ri < maxRowsFit; ri++) {
          const ry = bodyTop + 22 + ri * rowStep;
          const lbl = labelRows[ri] || '';
          if (lbl) {
            const lblFit = fitWrappedText(fonts.body, lbl, [12.5, 11, 9.5], Math.max(40, labelColW - 10), 1);
            const fitLbl = lblFit.lines[0] || '';
            if (fitLbl) {
              sectionSvgParts.push(
                renderVectorText(fonts.body, fitLbl, cardX + 14, ry + Math.min(14, rowStep - 6), lblFit.fontSize, textHex, 'left')
              );
            }
          }
          sectionSvgParts.push(
            `<line x1="${cardX + 14}" y1="${ry + rowStep - 3}" x2="${cardX + cardW - 14}" y2="${ry + rowStep - 3}" stroke="${accent}" stroke-opacity="0.16" stroke-width="1" />`
          );

          if (sec.kind === 'tracker') {
            cols.forEach((_, ci) => {
              const cx = cardX + 14 + labelColW + ci * colStep + colStep / 2;
              const cy = ry + Math.round((rowStep - 4) / 2);
              sectionSvgParts.push(
                `<circle cx="${cx}" cy="${cy}" r="6.5" fill="${bgTint}" fill-opacity="0.45" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.2" />`
              );
            });
          } else {
            cols.slice(1).forEach((_, ci) => {
              const lx = cardX + 14 + labelColW + (ci + 1) * colStep;
              sectionSvgParts.push(
                `<line x1="${lx}" y1="${bodyTop + 14}" x2="${lx}" y2="${bodyTop + 22 + maxRowsFit * rowStep - 3}" stroke="${accent}" stroke-opacity="0.14" stroke-width="1" />`
              );
            });
          }
        }
      } else if (sec.kind === 'grid' && sec.items.length >= 2) {
        const boxes = sec.items.slice(0, 7);
        const gridCols = boxes.length <= 3 ? boxes.length : boxes.length === 4 ? 2 : 3;
        const gridRows = Math.ceil(boxes.length / gridCols);
        const innerGap = 10;
        const subW = Math.floor((cardW - 28 - (gridCols - 1) * innerGap) / gridCols);
        const subH = Math.floor((bodyH - (gridRows - 1) * innerGap) / gridRows);

        boxes.forEach((boxTitle, bi) => {
          const gc = bi % gridCols;
          const gr = Math.floor(bi / gridCols);
          const bx = cardX + 14 + gc * (subW + innerGap);
          const by = bodyTop + gr * (subH + innerGap);
          const boxFit = fitWrappedText(fonts.bold, boxTitle, [12, 10.5, 9.5], Math.max(40, subW - 16), 1);
          const cleanBoxTitle = boxFit.lines[0] || '';
          sectionSvgParts.push(`
            <rect x="${bx}" y="${by}" width="${subW}" height="${subH}" rx="10" fill="${surface}" stroke="${accent}" stroke-opacity="0.22" stroke-width="1.1" />
            ${cleanBoxTitle ? renderVectorText(fonts.bold, cleanBoxTitle, bx + 10, by + 20, boxFit.fontSize, accent, 'left') : ''}
          `);
          const subLines = Math.max(2, Math.floor((subH - 30) / 18));
          for (let li = 0; li < subLines; li++) {
            const ly = by + 36 + li * 18;
            if (ly < by + subH - 6) {
              sectionSvgParts.push(
                `<line x1="${bx + 10}" y1="${ly}" x2="${bx + subW - 10}" y2="${ly}" stroke="${accent}" stroke-opacity="0.18" stroke-width="1" />`
              );
            }
          }
        });
      } else {
        // checklist, lines, or notes
        const targetCount = Math.max(
          sec.items.length,
          sec.kind === 'notes' ? 4 : Math.min(7, sec.lineCount ?? 4)
        );
        const maxFit = Math.max(2, Math.min(targetCount, Math.floor(bodyH / 24)));
        const stepY = Math.floor(bodyH / maxFit);

        for (let i = 0; i < maxFit; i++) {
          const lineY = bodyTop + i * stepY + Math.min(18, stepY - 5);
          const itemLabel = sec.items[i] || '';
          const isCheck = sec.kind === 'checklist';

          if (isCheck) {
            sectionSvgParts.push(
              `<rect x="${cardX + 16}" y="${lineY - 12}" width="14" height="14" rx="4" fill="#FFFFFF" stroke="${accent}" stroke-opacity="0.72" stroke-width="1.5" />`
            );
          }

          const textStartX = isCheck ? cardX + 38 : cardX + 16;
          if (itemLabel) {
            const itemFit = fitWrappedText(fonts.body, itemLabel, [13, 11.5, 10], Math.max(60, cardW - (textStartX - cardX) - 18), 1);
            const cleanItem = itemFit.lines[0] || '';
            if (cleanItem) {
              sectionSvgParts.push(
                renderVectorText(fonts.body, cleanItem, textStartX, lineY - 1, itemFit.fontSize, textHex, 'left')
              );
            }
          }

          sectionSvgParts.push(
            `<line x1="${textStartX}" y1="${lineY + 5}" x2="${cardX + cardW - 16}" y2="${lineY + 5}" stroke="${accent}" stroke-opacity="0.22" stroke-width="1" />`
          );
        }
      }
    });

    cursorY += rowH + rowGap;
  });

  const sheetSvg = `
  <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="sheetPaperGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${surface}" />
        <stop offset="55%" stop-color="#FFFFFF" />
        <stop offset="100%" stop-color="${bgTint}" />
      </linearGradient>
    </defs>
    <rect width="${width}" height="${height}" rx="20" fill="url(#sheetPaperGrad)" />
    <rect x="0" y="0" width="${width}" height="12" rx="6" fill="${accent}" opacity="0.85" />
    <!-- Subtle decorative botanical/sparkle accents in top corners -->
    <circle cx="48" cy="52" r="18" fill="${bgTint}" stroke="${accent}" stroke-opacity="0.28" stroke-width="1.5" />
    <path d="M48 39 L51 49 L61 52 L51 55 L48 65 L45 55 L35 52 L45 49 Z" fill="${accent}" opacity="0.55" />
    <circle cx="${width - 48}" cy="52" r="18" fill="${bgTint}" stroke="${accent}" stroke-opacity="0.28" stroke-width="1.5" />
    <path d="M${width - 48} 39 L${width - 45} 49 L${width - 35} 52 L${width - 45} 55 L${width - 48} 65 L${width - 51} 55 L${width - 61} 52 L${width - 51} 49 Z" fill="${accent}" opacity="0.55" />
    ${titlePaths}
    ${subPath}
    <line x1="${width / 2 - 120}" y1="${gridTopY - 14}" x2="${width / 2 + 120}" y2="${gridTopY - 14}" stroke="${accent}" stroke-opacity="0.4" stroke-width="1.8" />
    ${sectionSvgParts.join('\n')}
  </svg>`;

  return sharp(Buffer.from(sheetSvg)).png().toBuffer();
}
