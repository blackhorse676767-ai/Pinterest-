import type { Font } from 'opentype.js';
import sharp from 'sharp';

export type DeskPosterVariant = 'emerald_seal' | 'sticky_pastel';

export interface VectorTextTools {
  fonts: { display: Font; body: Font; bold: Font };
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
  wordSafeClamp: (text: string, maxLen: number) => string;
}

export interface DeskFeaturePosterParams {
  backdropBuf: Buffer | null;
  pageBuf: Buffer;
  variant: DeskPosterVariant;
  headline: string;
  subtitle: string;
  sellingPoints: string[];
  formatLabel: string;
  pageCount: number;
  pageTagLabel?: string | null;
  isPaperMedium: boolean;
  textTools: VectorTextTools;
}

function buildFeatureIconSvg(label: string, cx: number, cy: number, color: string, index: number): string {
  const lower = label.toLowerCase();
  const kind =
    /\b(save|saving|money|budget|piggy|income|finance|profit)\b/.test(lower)
      ? 'chart'
      : /\b(goal|target|focus|priority|habit|track)\b/.test(lower)
      ? 'target'
      : /\b(daily|weekly|monthly|calendar|schedule|plan|routine)\b/.test(lower)
      ? 'calendar'
      : /\b(tip|idea|smart|guide|note|checklist|study)\b/.test(lower)
      ? 'bulb'
      : /\b(self|care|mood|well|love|gratitude|mind|happy)\b/.test(lower)
      ? 'heart'
      : (['chart', 'target', 'calendar', 'bulb'] as const)[index % 4];

  if (kind === 'chart') {
    return `
      <g transform="translate(${cx - 18}, ${cy - 18})">
        <rect x="3" y="21" width="6" height="12" rx="1.5" fill="${color}" />
        <rect x="13" y="14" width="6" height="19" rx="1.5" fill="${color}" />
        <rect x="23" y="7" width="6" height="26" rx="1.5" fill="${color}" />
        <path d="M3 14 L14 8 L28 3" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" />
      </g>`;
  }
  if (kind === 'target') {
    return `
      <g transform="translate(${cx}, ${cy})">
        <circle cx="0" cy="0" r="16" fill="none" stroke="${color}" stroke-width="2.6" />
        <circle cx="0" cy="0" r="9.5" fill="none" stroke="${color}" stroke-width="2.4" />
        <circle cx="0" cy="0" r="3.8" fill="${color}" />
      </g>`;
  }
  if (kind === 'calendar') {
    return `
      <g transform="translate(${cx - 16}, ${cy - 16})">
        <rect x="2" y="5" width="28" height="24" rx="4" fill="none" stroke="${color}" stroke-width="2.6" />
        <line x1="2" y1="13" x2="30" y2="13" stroke="${color}" stroke-width="2.4" />
        <line x1="9" y1="2" x2="9" y2="8" stroke="${color}" stroke-width="2.6" stroke-linecap="round" />
        <line x1="23" y1="2" x2="23" y2="8" stroke="${color}" stroke-width="2.6" stroke-linecap="round" />
        <circle cx="10" cy="20" r="2.2" fill="${color}" />
        <circle cx="16" cy="20" r="2.2" fill="${color}" />
        <circle cx="22" cy="20" r="2.2" fill="${color}" />
      </g>`;
  }
  if (kind === 'heart') {
    return `
      <g transform="translate(${cx}, ${cy + 2})">
        <path d="M0 13 C0 13 -16 3 -16 -6 C-16 -12 -11 -16 -5 -16 C-2 -16 0 -14 0 -12 C0 -14 2 -16 5 -16 C11 -16 16 -12 16 -6 C16 3 0 13 0 13 Z" fill="none" stroke="${color}" stroke-width="2.6" stroke-linejoin="round" />
      </g>`;
  }
  return `
    <g transform="translate(${cx}, ${cy})">
      <circle cx="0" cy="-3" r="10" fill="none" stroke="${color}" stroke-width="2.6" />
      <line x1="-5" y1="11" x2="5" y2="11" stroke="${color}" stroke-width="2.6" stroke-linecap="round" />
      <line x1="-4" y1="15" x2="4" y2="15" stroke="${color}" stroke-width="2.6" stroke-linecap="round" />
      <line x1="0" y1="-19" x2="0" y2="-16" stroke="${color}" stroke-width="2.4" stroke-linecap="round" />
      <line x1="-15" y1="-8" x2="-12" y2="-6" stroke="${color}" stroke-width="2.4" stroke-linecap="round" />
      <line x1="15" y1="-8" x2="12" y2="-6" stroke="${color}" stroke-width="2.4" stroke-linecap="round" />
    </g>`;
}

function buildScallopedSealPoints(cx: number, cy: number, outerR: number, innerR: number, points = 20): string {
  const coords: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (Math.PI * i) / points;
    const px = (cx + Math.cos(angle) * r).toFixed(1);
    const py = (cy + Math.sin(angle) * r).toFixed(1);
    coords.push(`${px},${py}`);
  }
  return coords.join(' ');
}

function buildEditorialWoodDeskSvg(variant: DeskPosterVariant): string {
  const isWarmGold = variant === 'emerald_seal';
  return `
  <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="woodDeskBase" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${isWarmGold ? '#DFC19E' : '#DFC3A0'}" />
        <stop offset="48%" stop-color="${isWarmGold ? '#CCA57B' : '#C99E72'}" />
        <stop offset="100%" stop-color="${isWarmGold ? '#B38559' : '#AF8053'}" />
      </linearGradient>
      <radialGradient id="topSunlight" cx="0.5" cy="0.14" r="0.65">
        <stop offset="0%" stop-color="#FFFDF8" stop-opacity="0.88" />
        <stop offset="55%" stop-color="#FFF9EC" stop-opacity="0.35" />
        <stop offset="100%" stop-color="#FFF9EC" stop-opacity="0" />
      </radialGradient>
    </defs>
    <rect width="1000" height="1500" fill="url(#woodDeskBase)" />
    <!-- Subtle oak wood plank lines -->
    <line x1="0" y1="240" x2="1000" y2="232" stroke="#8C613B" stroke-opacity="0.16" stroke-width="2" />
    <line x1="0" y1="530" x2="1000" y2="520" stroke="#8C613B" stroke-opacity="0.18" stroke-width="2" />
    <line x1="0" y1="840" x2="1000" y2="830" stroke="#8C613B" stroke-opacity="0.16" stroke-width="2" />
    <line x1="0" y1="1160" x2="1000" y2="1152" stroke="#8C613B" stroke-opacity="0.18" stroke-width="2" />
    <rect width="1000" height="1500" fill="url(#topSunlight)" />
    <!-- Potted greenery in top-left corner -->
    <circle cx="52" cy="140" r="118" fill="#FAF6EE" opacity="0.82" />
    <ellipse cx="98" cy="108" rx="48" ry="24" transform="rotate(-24 98 108)" fill="#587D49" opacity="0.82" />
    <ellipse cx="52" cy="64" rx="44" ry="22" transform="rotate(32 52 64)" fill="#6C945B" opacity="0.85" />
    <ellipse cx="118" cy="176" rx="42" ry="20" transform="rotate(14 118 176)" fill="#4D7040" opacity="0.78" />
    <!-- Greenery shadow leaves bottom-left -->
    <ellipse cx="48" cy="1170" rx="58" ry="24" transform="rotate(-18 48 1170)" fill="#5D844C" opacity="0.72" />
    <ellipse cx="96" cy="1215" rx="52" ry="22" transform="rotate(20 96 1215)" fill="#709A5E" opacity="0.65" />
    <!-- Ceramic latte coffee cup & cork coaster in upper/mid right -->
    <circle cx="945" cy="${isWarmGold ? 410 : 120}" r="118" fill="#A6764C" opacity="0.78" />
    <circle cx="945" cy="${isWarmGold ? 410 : 120}" r="94" fill="#FAF6F0" />
    <circle cx="945" cy="${isWarmGold ? 410 : 120}" r="76" fill="${isWarmGold ? '#C89262' : '#3B2316'}" />
    <!-- Gold & black fountain pen prop -->
    <g transform="translate(${isWarmGold ? 12 : 918}, ${isWarmGold ? 680 : 620}) rotate(${isWarmGold ? 28 : 14})">
      <rect x="0" y="0" width="18" height="290" rx="9" fill="#1F2429" />
      <rect x="2" y="105" width="14" height="12" fill="#D4A64A" />
      <polygon points="3,290 15,290 9,318" fill="#D4A64A" />
    </g>
  </svg>`;
}

export async function renderDeskFeaturePosterOntoBackdrop(params: DeskFeaturePosterParams): Promise<Buffer> {
  const {
    backdropBuf,
    pageBuf,
    variant,
    headline,
    subtitle,
    sellingPoints,
    formatLabel,
    pageCount,
    pageTagLabel,
    isPaperMedium,
    textTools,
  } = params;
  const { fonts, fitWrappedText, renderVectorText, wordSafeClamp } = textTools;

  const baseBackdrop = backdropBuf
    ? await sharp(backdropBuf)
        .resize(1000, 1500, { fit: 'cover', position: 'centre' })
        .png()
        .toBuffer()
    : await sharp(Buffer.from(buildEditorialWoodDeskSvg(variant))).png().toBuffer();

  const defaultBenefits = [
    'Clean Organized Layout',
    'Instant Digital PDF',
    'Track Your Goals Easily',
    'Reusable Any Time',
  ];
  const rawCallouts = [0, 1, 2, 3].map((idx) =>
    wordSafeClamp(sellingPoints[idx] || defaultBenefits[idx], 28)
  );

  if (variant === 'emerald_seal') {
    // Variant 1 (Screenshot 1): Forest-green headline + golden burst + cream tagline pill + angled planner book + right icon pills + gold seal + bottom ribbon
    const resizedPage = await sharp(pageBuf)
      .resize(525, 710, { fit: 'inside', withoutEnlargement: false })
      .sharpen({ sigma: 0.6 })
      .png()
      .toBuffer();
    const pMeta = await sharp(resizedPage).metadata();
    const pw = pMeta.width || 500;
    const ph = pMeta.height || 680;
    const spineW = isPaperMedium ? 0 : 22;
    const pad = 10;
    const bookW = pw + spineW + pad * 2;
    const bookH = ph + pad * 2;

    const bookFrameSvg = `
    <svg width="${bookW}" height="${bookH}" viewBox="0 0 ${bookW} ${bookH}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${bookW}" height="${bookH}" rx="12" fill="#F8F5EC" stroke="#D7D2C3" stroke-width="2" />
      ${
        spineW > 0
          ? `<rect x="0" y="0" width="${spineW}" height="${bookH}" rx="8" fill="#1B3B28" />
             <rect x="${spineW - 3}" y="0" width="3" height="${bookH}" fill="#11281B" />`
          : ''
      }
    </svg>`;

    const uprightBook = await sharp(Buffer.from(bookFrameSvg))
      .composite([{ input: resizedPage, top: pad, left: spineW + pad }])
      .png()
      .toBuffer();

    const tiltedBook = await sharp(uprightBook)
      .rotate(-2.4, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    const tMeta = await sharp(tiltedBook).metadata();
    const tw = tMeta.width || bookW + 24;
    const th = tMeta.height || bookH + 24;
    const bookLeft = Math.max(24, Math.round(335 - tw / 2));
    const bookTop = Math.round(396 + Math.max(0, (760 - th) / 2));

    const headFit = fitWrappedText(fonts.display, headline, [58, 50, 44, 38], 760, 2);
    const headPaths = headFit.lines
      .map((line, idx) =>
        renderVectorText(
          fonts.display,
          line,
          500,
          106 + idx * Math.round(headFit.fontSize * 1.12),
          headFit.fontSize,
          '#173323',
          'center'
        )
      )
      .join('\n');

    const pillY = headFit.lines.length > 1 ? 186 : 142;
    const pillPhrase = 'Plan  ·  Track  ·  Save  ·  Thrive';
    const pillFit = fitWrappedText(fonts.bold, pillPhrase, [22, 20], 620, 1);
    const pillTextPath = renderVectorText(
      fonts.bold,
      pillFit.lines[0] || pillPhrase,
      500,
      pillY + 31,
      pillFit.fontSize,
      '#1A3323',
      'center'
    );

    const subY = pillY + 76;
    const subFit = fitWrappedText(fonts.body, subtitle, [23, 21, 19], 740, 2);
    const subPaths = subFit.lines
      .map((line, idx) => renderVectorText(fonts.body, line, 500, subY + idx * 29, subFit.fontSize, '#223328', 'center'))
      .join('\n');

    // 4 stacked callout pills along right side
    const calloutStartY = 500;
    const calloutStep = 122;
    const calloutSvg = rawCallouts
      .map((text, idx) => {
        const y = calloutStartY + idx * calloutStep;
        const fit = fitWrappedText(fonts.bold, text, [20, 18, 16, 14.5], 222, 2);
        const startTextY = fit.lines.length > 1 ? y + 42 : y + 57;
        const textPaths = fit.lines
          .map((l, li) => renderVectorText(fonts.bold, l, 728, startTextY + li * 23, fit.fontSize, '#1A3323', 'left'))
          .join('\n');
        return `
          <rect x="648" y="${y + 5}" width="322" height="96" rx="22" fill="#172A1E" fill-opacity="0.14" />
          <rect x="644" y="${y}" width="322" height="96" rx="22" fill="#F8F5EC" fill-opacity="0.97" stroke="#D5DEC8" stroke-width="2" />
          <circle cx="690" cy="${y + 48}" r="25" fill="#E6EEDC" />
          ${buildFeatureIconSvg(text, 690, y + 48, '#1B432C', idx)}
          ${textPaths}
        `;
      })
      .join('\n');

    // Bottom-left brush badge
    const badgeLine1 = isPaperMedium ? 'Printable PDF' : 'Digital PDF';
    const badgeLine2 = '& Easy to Use!';
    const badgeText1 = renderVectorText(fonts.display, badgeLine1, 232, 1280, 31, '#FFFFFF', 'center');
    const badgeText2 = renderVectorText(fonts.display, badgeLine2, 232, 1322, 28, '#F6EFE0', 'center');

    // Bottom-right golden scalloped seal
    const sealTopText = pageCount > 1 ? String(pageCount) : 'PDF';
    const sealBottomText = pageCount > 1 ? 'Pages' : 'Ready';
    const sealTopSize = sealTopText.length > 2 ? 42 : 52;
    const sealTopPath = renderVectorText(fonts.display, sealTopText, 822, 1272, sealTopSize, '#1F2B1A', 'center');
    const sealSubPath = renderVectorText(fonts.display, sealBottomText, 822, 1314, 28, '#1F2B1A', 'center');
    const sealPoly = buildScallopedSealPoints(822, 1274, 118, 102, 18);

    // Bottom ribbon footer
    const ribbonPhrase = wordSafeClamp(`${formatLabel}  ·  Built For Everyday Clarity`, 56);
    const ribbonFit = fitWrappedText(fonts.display, ribbonPhrase, [26, 23, 20], 680, 1);
    const ribbonTextPath = renderVectorText(
      fonts.display,
      ribbonFit.lines[0] || ribbonPhrase,
      500,
      1471,
      ribbonFit.fontSize,
      '#FFFFFF',
      'center'
    );

    const overlaySvg = `
    <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="emeraldTopLight" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#FFFDF8" stop-opacity="0.94" />
          <stop offset="68%" stop-color="#FFFDF8" stop-opacity="0.72" />
          <stop offset="100%" stop-color="#FFFDF8" stop-opacity="0" />
        </linearGradient>
        <radialGradient id="goldSealGrad" cx="0.35" cy="0.35" r="0.7">
          <stop offset="0%" stop-color="#FBE69A" />
          <stop offset="55%" stop-color="#E7BD56" />
          <stop offset="100%" stop-color="#C6912E" />
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="1000" height="390" fill="url(#emeraldTopLight)" />
      <!-- Golden burst accent strokes around top headline -->
      <path d="M190 76 L220 90 M176 102 L212 104 M192 128 L220 116" stroke="#DCA636" stroke-width="4.5" stroke-linecap="round" />
      <path d="M810 76 L780 90 M824 102 L788 104 M808 128 L780 116" stroke="#DCA636" stroke-width="4.5" stroke-linecap="round" />
      ${headPaths}
      <rect x="175" y="${pillY}" width="650" height="44" rx="22" fill="#ECECD7" fill-opacity="0.95" stroke="#D3D3B7" stroke-width="1.5" />
      ${pillTextPath}
      ${subPaths}
      <!-- Soft shadow behind angled planner -->
      <g transform="translate(${bookLeft + 16}, ${bookTop + 20}) rotate(-2.4)">
        <rect x="10" y="10" width="${bookW}" height="${bookH}" rx="14" fill="#1A120B" fill-opacity="0.30" />
      </g>
      ${calloutSvg}
      <!-- Bottom-left dark emerald brush badge -->
      <path d="M42 1244 Q232 1226 426 1238 L442 1272 L428 1344 Q232 1358 34 1340 L48 1295 Z" fill="#173B28" opacity="0.96" />
      ${badgeText1}
      ${badgeText2}
      <!-- Bottom-right scalloped gold seal -->
      <polygon points="${sealPoly}" fill="#1E1409" opacity="0.22" transform="translate(4, 8)" />
      <polygon points="${sealPoly}" fill="url(#goldSealGrad)" stroke="#B57E22" stroke-width="2.5" />
      <circle cx="822" cy="1274" r="92" fill="none" stroke="#9F6B17" stroke-width="1.8" stroke-opacity="0.55" />
      ${sealTopPath}
      ${sealSubPath}
      <path d="M788 1330 L791 1336 L798 1337 L793 1341 L794 1348 L788 1344 L782 1348 L783 1341 L778 1337 L785 1336 Z" fill="#2A1D0B" />
      <path d="M822 1327 L826 1335 L834 1336 L828 1341 L829 1349 L822 1345 L815 1349 L816 1341 L810 1336 L818 1335 Z" fill="#2A1D0B" />
      <path d="M856 1330 L859 1336 L866 1337 L861 1341 L862 1348 L856 1344 L850 1348 L851 1341 L846 1337 L853 1336 Z" fill="#2A1D0B" />
      <!-- Bottom full-width emerald ribbon -->
      <rect x="0" y="1426" width="1000" height="74" fill="#173B28" />
      <line x1="48" y1="1463" x2="146" y2="1463" stroke="#E0B64D" stroke-width="3" stroke-linecap="round" />
      <line x1="854" y1="1463" x2="952" y2="1463" stroke="#E0B64D" stroke-width="3" stroke-linecap="round" />
      ${ribbonTextPath}
    </svg>`;

    return sharp(baseBackdrop)
      .composite([
        { input: Buffer.from(overlaySvg), top: 0, left: 0 },
        { input: tiltedBook, top: bookTop, left: bookLeft },
      ])
      .png({ quality: 92 })
      .toBuffer();
  }

  // Variant 2 (Screenshot 3): Paper-cutout bold top headline + pink brush pill + yellow sticky note + curved arrow + right angled page + left pastel brush pills
  const resizedPage = await sharp(pageBuf)
    .resize(565, 770, { fit: 'inside', withoutEnlargement: false })
    .sharpen({ sigma: 0.6 })
    .png()
    .toBuffer();
  const pMeta = await sharp(resizedPage).metadata();
  const pw = pMeta.width || 540;
  const ph = pMeta.height || 740;
  const pad = 10;
  const sheetW = pw + pad * 2;
  const sheetH = ph + pad * 2;

  const sheetFrameSvg = `
  <svg width="${sheetW}" height="${sheetH}" viewBox="0 0 ${sheetW} ${sheetH}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="${sheetW}" height="${sheetH}" rx="12" fill="#FFFFFF" stroke="#E2D9E5" stroke-width="2" />
  </svg>`;
  const uprightSheet = await sharp(Buffer.from(sheetFrameSvg))
    .composite([{ input: resizedPage, top: pad, left: pad }])
    .png()
    .toBuffer();
  const tiltedSheet = await sharp(uprightSheet)
    .rotate(2.0, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  const tsMeta = await sharp(tiltedSheet).metadata();
  const tw = tsMeta.width || sheetW + 24;
  const th = tsMeta.height || sheetH + 24;
  const sheetLeft = Math.min(970 - tw, Math.max(326, Math.round(645 - tw / 2)));
  const sheetTop = Math.round(332 + Math.max(0, (820 - th) / 2));

  const headFit = fitWrappedText(fonts.display, headline, [54, 46, 40, 34], 660, 2);
  const headPaths = headFit.lines
    .map((line, idx) =>
      renderVectorText(
        fonts.display,
        line,
        405,
        96 + idx * Math.round(headFit.fontSize * 1.12),
        headFit.fontSize,
        '#1D2C4D',
        'center'
      )
    )
    .join('\n');

  const brushY = headFit.lines.length > 1 ? 186 : 150;
  const brushPhrase = 'Plan  ·  Focus  ·  Stay Organized';
  const brushFit = fitWrappedText(fonts.bold, brushPhrase, [22, 20], 490, 1);
  const brushTextPath = renderVectorText(
    fonts.bold,
    brushFit.lines[0] || brushPhrase,
    405,
    brushY + 34,
    brushFit.fontSize,
    '#23243B',
    'center'
  );

  // Sticky note in top-right corner
  const stickyTextRaw =
    (pageTagLabel && !/^page\s*\d+/i.test(pageTagLabel) ? pageTagLabel : '') ||
    (isPaperMedium ? 'Printable Inside Page' : 'Inside Planner Page');
  const stickyFit = fitWrappedText(fonts.bold, wordSafeClamp(stickyTextRaw, 26), [22, 19, 17], 162, 3);
  const stickyStartY = stickyFit.lines.length === 3 ? 112 : stickyFit.lines.length === 2 ? 126 : 142;
  const stickyTextPaths = stickyFit.lines
    .map((l, li) => renderVectorText(fonts.bold, l, 855, stickyStartY + li * 27, stickyFit.fontSize, '#221E18', 'center'))
    .join('\n');

  // 4 colorful pastel brush callout pills along left margin
  const pastelPalette = [
    { fill: '#FBD3DC', stroke: '#EEB0BE', iconColor: '#2B222A' },
    { fill: '#D5F2DC', stroke: '#A8DCB6', iconColor: '#1E3325' },
    { fill: '#E3D7FA', stroke: '#C4AFE9', iconColor: '#29223B' },
    { fill: '#FBE99D', stroke: '#E8CC64', iconColor: '#312714' },
  ];
  const leftPillsSvg = rawCallouts
    .map((text, idx) => {
      const y = 430 + idx * 145;
      const pal = pastelPalette[idx % pastelPalette.length];
      const fit = fitWrappedText(fonts.bold, text, [19.5, 17.5, 15.5, 14], 195, 2);
      const textStartY = fit.lines.length > 1 ? y + 43 : y + 58;
      const textPaths = fit.lines
        .map((l, li) => renderVectorText(fonts.bold, l, 94, textStartY + li * 22, fit.fontSize, pal.iconColor, 'left'))
        .join('\n');
      return `
        <rect x="24" y="${y + 5}" width="286" height="98" rx="24" fill="#1A1624" fill-opacity="0.16" />
        <rect x="20" y="${y}" width="286" height="98" rx="24" fill="${pal.fill}" fill-opacity="0.97" stroke="${pal.stroke}" stroke-width="2" />
        ${buildFeatureIconSvg(text, 58, y + 49, pal.iconColor, idx)}
        ${textPaths}
      `;
    })
    .join('\n');

  // Bottom-left navy brush badge & bottom-right blush pill
  const leftBadgeTop = renderVectorText(fonts.display, formatLabel, 244, 1304, 28, '#FFFFFF', 'center');
  const leftBadgeBot = renderVectorText(
    fonts.bold,
    isPaperMedium ? 'US Letter & A4 Ready' : 'Clean Hyperlinked Flow',
    244,
    1348,
    20,
    '#F9E3A6',
    'center'
  );

  const rightHookFit = fitWrappedText(
    fonts.bold,
    wordSafeClamp(subtitle || 'Designed For Calm Daily Clarity', 38),
    [22, 19, 17],
    270,
    2
  );
  const rightHookPaths = rightHookFit.lines
    .map((l, li) => renderVectorText(fonts.bold, l, 795, 1344 + li * 26, rightHookFit.fontSize, '#271E32', 'center'))
    .join('\n');

  const overlaySvg = `
  <svg width="1000" height="1500" viewBox="0 0 1000 1500" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="pastelTopWash" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#FFFDFB" stop-opacity="0.72" />
        <stop offset="100%" stop-color="#FFFDFB" stop-opacity="0" />
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="1000" height="295" fill="url(#pastelTopWash)" />
    <!-- White paper-cutout backing behind top headline -->
    <rect x="52" y="30" width="706" height="148" rx="46" fill="#1A1624" fill-opacity="0.14" transform="translate(0, 6)" />
    <rect x="52" y="30" width="706" height="148" rx="46" fill="#FFFFFF" stroke="#F1E6EC" stroke-width="2" />
    <!-- Pink starburst accents flanking headline -->
    <path d="M90 66 L116 80 M78 90 L110 92 M92 114 L116 104" stroke="#F492B4" stroke-width="4.5" stroke-linecap="round" />
    <path d="M720 66 L694 80 M732 90 L700 92 M718 114 L694 104" stroke="#F492B4" stroke-width="4.5" stroke-linecap="round" />
    ${headPaths}
    <!-- Pastel pink brush tagline banner -->
    <g transform="rotate(-1.2 405 ${brushY + 26})">
      <rect x="135" y="${brushY}" width="540" height="52" rx="18" fill="#F9CFE0" stroke="#EEB1C9" stroke-width="1.5" />
    </g>
    ${brushTextPath}
    <!-- Tilted yellow sticky note + crisp black curved arrow -->
    <g transform="rotate(6 855 142)">
      <rect x="758" y="46" width="194" height="194" rx="8" fill="#2A2010" fill-opacity="0.22" transform="translate(5, 8)" />
      <rect x="758" y="46" width="194" height="194" rx="8" fill="#FBE87E" stroke="#E5CC55" stroke-width="2" />
      <rect x="758" y="46" width="194" height="24" rx="6" fill="#F2DB66" opacity="0.65" />
      ${stickyTextPaths}
    </g>
    <!-- Curved arrow from sticky note down toward the planner sheet -->
    <path d="M845 256 Q836 306 786 318" fill="none" stroke="#1E2028" stroke-width="5" stroke-linecap="round" />
    <path d="M800 302 L784 319 L805 327" fill="none" stroke="#1E2028" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
    <!-- Soft shadow behind angled planner sheet -->
    <g transform="translate(${sheetLeft + 14}, ${sheetTop + 18}) rotate(2.0)">
      <rect x="10" y="10" width="${sheetW}" height="${sheetH}" rx="12" fill="#18120B" fill-opacity="0.28" />
    </g>
    ${leftPillsSvg}
    <!-- Bottom-left dark navy brushstroke badge -->
    <path d="M36 1254 Q245 1236 456 1252 L472 1316 L450 1384 Q244 1398 28 1378 L42 1314 Z" fill="#1E324B" opacity="0.96" />
    ${leftBadgeTop}
    ${leftBadgeBot}
    <!-- Bottom-right soft blush pill -->
    <g transform="rotate(-1.8 795 1352)">
      <rect x="626" y="1294" width="338" height="116" rx="26" fill="#1E1420" fill-opacity="0.16" transform="translate(0, 6)" />
      <rect x="626" y="1294" width="338" height="116" rx="26" fill="#FAD6E4" fill-opacity="0.97" stroke="#ECAEBF" stroke-width="2" />
    </g>
    ${rightHookPaths}
  </svg>`;

  return sharp(baseBackdrop)
    .composite([
      { input: Buffer.from(overlaySvg), top: 0, left: 0 },
      { input: tiltedSheet, top: sheetTop, left: sheetLeft },
    ])
    .png({ quality: 92 })
    .toBuffer();
}
