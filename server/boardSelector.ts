import { GoogleGenAI, Type } from '@google/genai';
import type { BoardSelectionMode, EtsyProduct, PinterestBoard } from '../src/types.ts';
import { generateGeminiWithFallback } from './geminiRetry.ts';

export interface ResolvedBoardChoice {
  boardId: string | null;
  boardName: string | null;
  strategy: 'product_board' | 'smart_match' | 'default_board' | 'unassigned';
  reason: string;
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'your',
  'this',
  'that',
  'from',
  'pdf',
  'digital',
  'download',
  'printable',
  'printables',
  'template',
  'templates',
  'etsy',
  'shop',
  'file',
  'files',
  'page',
  'pages',
  'bundle',
  'kit',
  'set',
  'instant',
  'all',
  'best',
  'ideas',
  'inspiration',
  'boards',
  'board',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .map((w) => (w.endsWith('s') && w.length > 4 ? w.slice(0, -1) : w));
}

export function scoreBoardRelevance(product: EtsyProduct, board: PinterestBoard): number {
  const boardNameTokens = new Set(tokenize(board.name));
  const boardDescTokens = new Set(tokenize(board.description || ''));
  if (boardNameTokens.size === 0 && boardDescTokens.size === 0) {
    return 0;
  }

  const weightedInputs: { text: string; weight: number }[] = [
    { text: product.name, weight: 4 },
    { text: product.keywords.join(' '), weight: 3 },
    { text: product.targetAudience, weight: 2 },
    { text: product.description, weight: 1 },
  ];

  let score = 0;
  const matchedTokens = new Set<string>();

  for (const input of weightedInputs) {
    for (const token of tokenize(input.text)) {
      if (boardNameTokens.has(token)) {
        score += input.weight * 3;
        matchedTokens.add(token);
      } else if (boardDescTokens.has(token)) {
        score += input.weight;
        matchedTokens.add(token);
      }
    }
  }

  // Exact substring phrase boost for board name inside product name/keywords
  const cleanBoardName = board.name.toLowerCase().trim();
  const productSearchText = `${product.name} ${product.keywords.join(' ')}`.toLowerCase();
  if (cleanBoardName.length >= 4 && productSearchText.includes(cleanBoardName)) {
    score += 18;
  }

  return matchedTokens.size > 0 || score >= 18 ? score : 0;
}

async function pickBoardWithGemini(
  product: EtsyProduct,
  publicBoards: PinterestBoard[]
): Promise<{ boardId: string; reason: string } | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY' || publicBoards.length === 0) {
    return null;
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const boardCatalog = publicBoards
      .slice(0, 40)
      .map((b, i) => `${i + 1}. id="${b.id}" | name="${b.name}"${b.description ? ` | description="${b.description.slice(0, 120)}"` : ''}`)
      .join('\n');

    const prompt = `Pick the SINGLE best-matching Pinterest board for this digital PDF product, or return "NONE" if none of the boards are a genuinely good fit.

Product:
- Name: ${product.name}
- Target Audience: ${product.targetAudience}
- Keywords: ${product.keywords.join(', ')}
- Description: ${product.description.slice(0, 400)}

Available Public Pinterest Boards:
${boardCatalog}

Rules:
- Choose a board only if its topic fits the product well.
- If no board matches well, return boardId="NONE".
- Keep reason under 80 characters.`;

    const response = await generateGeminiWithFallback(ai, {
      contents: [{ text: prompt }],
      config: {
        systemInstruction: 'Return strictly valid JSON matching the schema.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            boardId: { type: Type.STRING },
            reason: { type: Type.STRING },
          },
          required: ['boardId', 'reason'],
        },
      },
    });

    const parsed = JSON.parse(response.text || '{}') as { boardId?: string; reason?: string };
    const candidateId = String(parsed.boardId || '').trim();
    if (!candidateId || candidateId.toUpperCase() === 'NONE') {
      return null;
    }

    const matched = publicBoards.find((b) => b.id === candidateId);
    if (!matched) {
      return null;
    }
    return {
      boardId: matched.id,
      reason: String(parsed.reason || `Matched board "${matched.name}"`).slice(0, 100),
    };
  } catch {
    return null;
  }
}

export async function resolveBoardForAutomation(options: {
  product: EtsyProduct;
  mode: BoardSelectionMode;
  defaultBoardId: string | null;
  defaultBoardName: string | null;
  boards: PinterestBoard[];
  allowAiMatch?: boolean;
}): Promise<ResolvedBoardChoice> {
  const { product, mode, defaultBoardId, defaultBoardName, boards, allowAiMatch = true } = options;

  const findBoardName = (id: string | null, fallbackName: string | null): string | null => {
    if (!id) return fallbackName;
    const found = boards.find((b) => b.id === id);
    return found ? found.name : fallbackName;
  };

  // 1. Fixed default mode skips product overrides and smart matching
  if (mode === 'default_only') {
    if (defaultBoardId) {
      return {
        boardId: defaultBoardId,
        boardName: findBoardName(defaultBoardId, defaultBoardName),
        strategy: 'default_board',
        reason: 'Using single default Pinterest board',
      };
    }
    return {
      boardId: null,
      boardName: null,
      strategy: 'unassigned',
      reason: 'No default Pinterest board selected',
    };
  }

  // 2. Per-product assigned board (used in both 'smart' and 'product_then_default')
  if (product.boardId) {
    const stillExists = boards.length === 0 || boards.some((b) => b.id === product.boardId);
    if (stillExists) {
      const resolvedName = findBoardName(product.boardId, product.boardName);
      return {
        boardId: product.boardId,
        boardName: resolvedName,
        strategy: 'product_board',
        reason: `Using product's assigned board "${resolvedName || product.boardId}"`,
      };
    }
  }

  // 3. Smart topic matching across public boards (only in 'smart' mode)
  if (mode === 'smart' && boards.length > 0) {
    const publicBoards = boards.filter((b) => (b.privacy || 'PUBLIC').toUpperCase() !== 'SECRET');
    if (publicBoards.length > 0) {
      const ranked = publicBoards
        .map((board) => ({ board, score: scoreBoardRelevance(product, board) }))
        .sort((a, b) => b.score - a.score);

      if (allowAiMatch) {
        const aiPick = await pickBoardWithGemini(product, publicBoards);
        if (aiPick) {
          const pickedBoard = publicBoards.find((b) => b.id === aiPick.boardId);
          if (pickedBoard) {
            return {
              boardId: pickedBoard.id,
              boardName: pickedBoard.name,
              strategy: 'smart_match',
              reason: `Smart match → "${pickedBoard.name}" (${aiPick.reason})`,
            };
          }
        }
      }

      if (ranked[0] && ranked[0].score >= 8) {
        return {
          boardId: ranked[0].board.id,
          boardName: ranked[0].board.name,
          strategy: 'smart_match',
          reason: `Keyword match → "${ranked[0].board.name}"`,
        };
      }
    }
  }

  // 4. Fallback to default Pinterest board
  if (defaultBoardId) {
    const resolvedDefaultName = findBoardName(defaultBoardId, defaultBoardName);
    return {
      boardId: defaultBoardId,
      boardName: resolvedDefaultName,
      strategy: 'default_board',
      reason: `Fallback to default board "${resolvedDefaultName || defaultBoardId}"`,
    };
  }

  return {
    boardId: null,
    boardName: null,
    strategy: 'unassigned',
    reason: 'No Pinterest board selected yet',
  };
}
