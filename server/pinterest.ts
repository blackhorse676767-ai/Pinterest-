import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { GeneratedPin, PinterestBoard, PinterestStatus, ScheduledPhotoPin } from '../src/types.ts';
import { signMediaUrl } from './auth.ts';
import { addHistoryEntry, db, PINS_DIR } from './db.ts';
import { stripPinNumberingSuffix } from './gemini.ts';

const PINTEREST_SCOPES = 'boards:read,boards:write,pins:read,pins:write,user_accounts:read';

function cleanEnvValue(value?: string): string {
  if (!value) return '';
  let trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function getPinterestApiBase(): string {
  const configured = cleanEnvValue(process.env.PINTEREST_API_BASE);
  if (configured && configured.startsWith('https://')) {
    return configured.replace(/\/+$/, '');
  }
  return 'https://api.pinterest.com';
}

export function getAppBaseUrl(): string {
  const envUrl = cleanEnvValue(process.env.APP_URL);
  if (
    envUrl &&
    envUrl !== 'MY_APP_URL' &&
    !/\s/.test(envUrl) &&
    (envUrl.startsWith('https://') || envUrl.startsWith('http://'))
  ) {
    try {
      const parsed = new URL(envUrl);
      if (parsed.hostname && !/\s/.test(parsed.hostname)) {
        return envUrl.replace(/\/+$/, '');
      }
    } catch {
      // Fall through to RAILWAY_PUBLIC_DOMAIN
    }
  }
  const railwayDomain = cleanEnvValue(process.env.RAILWAY_PUBLIC_DOMAIN).replace(/\s+/g, '');
  if (railwayDomain) {
    return `https://${railwayDomain.replace(/\/+$/, '')}`;
  }
  return 'http://localhost:3000';
}

export function getPinterestCallbackUrl(): string {
  return `${getAppBaseUrl()}/api/pinterest/callback`;
}

export function getClientIdDiagnostics(): {
  valid: boolean;
  hint: string;
} {
  const clientId = cleanEnvValue(process.env.PINTEREST_CLIENT_ID);
  if (!clientId) {
    return { valid: false, hint: 'PINTEREST_CLIENT_ID is missing.' };
  }
  if (/^\d+$/.test(clientId)) {
    const tail = clientId.length > 4 ? clientId.slice(-4) : clientId;
    return {
      valid: true,
      hint: `Numeric App ID detected (••••${tail}, ${clientId.length} digits)`,
    };
  }
  if (clientId.startsWith('http://') || clientId.startsWith('https://')) {
    return {
      valid: false,
      hint: 'Invalid format: PINTEREST_CLIENT_ID looks like a URL. Set it to your numeric Pinterest App ID.',
    };
  }
  if (clientId.startsWith('pina_')) {
    return {
      valid: false,
      hint: 'Invalid format: PINTEREST_CLIENT_ID looks like an access token. Set it to your numeric Pinterest App ID.',
    };
  }
  return {
    valid: false,
    hint: 'Invalid format: Pinterest App ID must contain digits only (check for spaces or App Secret pasted by mistake).',
  };
}

export function isPinterestConfigured(): boolean {
  const clientId = cleanEnvValue(process.env.PINTEREST_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.PINTEREST_CLIENT_SECRET);
  return Boolean(clientId && clientSecret);
}

interface PinterestAuthRow {
  access_token: string | null;
  refresh_token: string | null;
  expires_at: string | null;
  token_type: string | null;
  scope: string | null;
  username: string | null;
  account_type: string | null;
  profile_image: string | null;
  selected_board_id: string | null;
  selected_board_name: string | null;
  last_error: string | null;
  updated_at: string | null;
}

function getAuthRow(): PinterestAuthRow {
  return db.prepare(`SELECT * FROM pinterest_auth WHERE id = 1`).get() as PinterestAuthRow;
}

export function createPinterestAuthUrl(): string {
  const clientId = cleanEnvValue(process.env.PINTEREST_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.PINTEREST_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    throw new Error('PINTEREST_CLIENT_ID and PINTEREST_CLIENT_SECRET must be set in environment secrets before connecting.');
  }
  const diag = getClientIdDiagnostics();
  if (!diag.valid) {
    throw new Error(diag.hint);
  }

  const redirectUri = getPinterestCallbackUrl();
  const state = crypto.randomBytes(24).toString('hex');

  // Clean up expired OAuth states older than 15 minutes
  db.prepare(`DELETE FROM oauth_states WHERE datetime(created_at) < datetime('now', '-15 minutes')`).run();
  db.prepare(`INSERT INTO oauth_states (state, redirect_uri) VALUES (?, ?)`).run(state, redirectUri);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: PINTEREST_SCOPES,
    state,
  });

  return `https://www.pinterest.com/oauth/?${params.toString()}`;
}

export async function exchangePinterestCode(code: string, state: string): Promise<{ username: string | null }> {
  const stateRow = db
    .prepare(`SELECT state, redirect_uri FROM oauth_states WHERE state = ? AND datetime(created_at) >= datetime('now', '-15 minutes')`)
    .get(state) as { state: string; redirect_uri: string } | undefined;

  if (!stateRow) {
    throw new Error('Invalid or expired OAuth state parameter.');
  }

  db.prepare(`DELETE FROM oauth_states WHERE state = ?`).run(state);

  const clientId = cleanEnvValue(process.env.PINTEREST_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.PINTEREST_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    throw new Error('Pinterest OAuth credentials are not configured on the server.');
  }

  const apiBase = getPinterestApiBase();
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: stateRow.redirect_uri,
  });

  const tokenRes = await fetch(`${apiBase}/v5/oauth/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  const tokenData = (await tokenRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!tokenRes.ok || !tokenData.access_token) {
    const errMsg = String(tokenData.message || tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`);
    db.prepare(`UPDATE pinterest_auth SET last_error = ?, updated_at = datetime('now') WHERE id = 1`).run(errMsg);
    throw new Error(`Pinterest token exchange failed: ${errMsg}`);
  }

  const accessToken = String(tokenData.access_token);
  const refreshToken = tokenData.refresh_token ? String(tokenData.refresh_token) : null;
  const expiresIn = Number(tokenData.expires_in ?? 2592000);
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  const tokenType = tokenData.token_type ? String(tokenData.token_type) : 'bearer';
  const scope = tokenData.scope ? String(tokenData.scope) : PINTEREST_SCOPES;

  // Fetch Pinterest User Account Profile
  let username: string | null = null;
  let accountType: string | null = null;
  let profileImage: string | null = null;

  const userRes = await fetch(`${apiBase}/v5/user_account`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (userRes.ok) {
    const userJson = (await userRes.json()) as Record<string, unknown>;
    username = userJson.username ? String(userJson.username) : null;
    accountType = userJson.account_type ? String(userJson.account_type) : null;
    profileImage = userJson.profile_image ? String(userJson.profile_image) : null;
  }

  db.prepare(
    `UPDATE pinterest_auth
     SET access_token = ?,
         refresh_token = ?,
         expires_at = ?,
         token_type = ?,
         scope = ?,
         username = ?,
         account_type = ?,
         profile_image = ?,
         last_error = NULL,
         updated_at = datetime('now')
     WHERE id = 1`
  ).run(accessToken, refreshToken, expiresAt, tokenType, scope, username, accountType, profileImage);

  return { username };
}

async function getValidAccessToken(): Promise<string> {
  const row = getAuthRow();
  if (!row.access_token) {
    throw new Error('Pinterest account is not connected.');
  }

  const expiresAtMs = row.expires_at ? Date.parse(row.expires_at) : 0;
  const needsRefresh = expiresAtMs > 0 && expiresAtMs - Date.now() < 5 * 60 * 1000;

  if (!needsRefresh) {
    return row.access_token;
  }

  if (!row.refresh_token) {
    throw new Error('Pinterest access token expired and no refresh token is stored. Please reconnect Pinterest.');
  }

  const clientId = cleanEnvValue(process.env.PINTEREST_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.PINTEREST_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    throw new Error('Pinterest OAuth credentials are missing on the server.');
  }

  const apiBase = getPinterestApiBase();
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: row.refresh_token,
  });

  const refreshRes = await fetch(`${apiBase}/v5/oauth/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  const refreshData = (await refreshRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!refreshRes.ok || !refreshData.access_token) {
    const errMsg = String(refreshData.message || refreshData.error_description || `HTTP ${refreshRes.status}`);
    db.prepare(`UPDATE pinterest_auth SET last_error = ?, updated_at = datetime('now') WHERE id = 1`).run(errMsg);
    throw new Error(`Pinterest token refresh failed: ${errMsg}`);
  }

  const newAccessToken = String(refreshData.access_token);
  const newRefreshToken = refreshData.refresh_token ? String(refreshData.refresh_token) : row.refresh_token;
  const expiresIn = Number(refreshData.expires_in ?? 2592000);
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

  db.prepare(
    `UPDATE pinterest_auth
     SET access_token = ?,
         refresh_token = ?,
         expires_at = ?,
         last_error = NULL,
         updated_at = datetime('now')
     WHERE id = 1`
  ).run(newAccessToken, newRefreshToken, expiresAt);

  return newAccessToken;
}

export async function fetchPinterestBoards(): Promise<PinterestBoard[]> {
  const row = getAuthRow();
  if (!row.access_token) {
    return [];
  }

  const token = await getValidAccessToken();
  const apiBase = getPinterestApiBase();

  const allBoards: PinterestBoard[] = [];
  let bookmark: string | null = null;

  for (let page = 0; page < 5; page += 1) {
    const url = new URL(`${apiBase}/v5/boards`);
    url.searchParams.set('page_size', '50');
    if (bookmark) {
      url.searchParams.set('bookmark', bookmark);
    }

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const errMsg = String(data.message || `Failed to load Pinterest boards (HTTP ${res.status})`);
      db.prepare(`UPDATE pinterest_auth SET last_error = ?, updated_at = datetime('now') WHERE id = 1`).run(errMsg);
      throw new Error(errMsg);
    }

    const items = Array.isArray(data.items) ? (data.items as Record<string, unknown>[]) : [];
    for (const b of items) {
      allBoards.push({
        id: String(b.id),
        name: String(b.name || 'Untitled Board'),
        description: b.description ? String(b.description) : '',
        privacy: b.privacy ? String(b.privacy) : 'PUBLIC',
        pinCount: Number(b.pin_count ?? 0),
      });
    }

    bookmark = typeof data.bookmark === 'string' && data.bookmark ? data.bookmark : null;
    if (!bookmark) break;
  }

  return allBoards;
}

export async function createPinterestBoard(
  name: string,
  description = '',
  privacy: 'PUBLIC' | 'SECRET' = 'PUBLIC'
): Promise<PinterestBoard> {
  const token = await getValidAccessToken();
  const apiBase = getPinterestApiBase();

  const res = await fetch(`${apiBase}/v5/boards`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: name.trim().slice(0, 50),
      description: description.trim().slice(0, 500),
      privacy: privacy === 'SECRET' ? 'SECRET' : 'PUBLIC',
    }),
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || !data.id) {
    const errMsg = String(data.message || data.error || `Failed to create Pinterest board (HTTP ${res.status})`);
    db.prepare(`UPDATE pinterest_auth SET last_error = ?, updated_at = datetime('now') WHERE id = 1`).run(errMsg);
    throw new Error(errMsg);
  }

  const board: PinterestBoard = {
    id: String(data.id),
    name: String(data.name || name.trim()),
    description: data.description ? String(data.description) : description.trim(),
    privacy: data.privacy ? String(data.privacy) : privacy,
    pinCount: Number(data.pin_count ?? 0),
  };

  selectDefaultPinterestBoard(board.id, board.name);
  return board;
}

export async function getPinterestStatus(includeBoards = false): Promise<PinterestStatus> {
  const row = getAuthRow();
  const connected = Boolean(row.access_token);
  let boards: PinterestBoard[] = [];
  let lastError = row.last_error;

  if (connected && includeBoards) {
    try {
      boards = await fetchPinterestBoards();
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Unable to fetch Pinterest boards.';
    }
  }

  const clientDiag = getClientIdDiagnostics();

  return {
    configured: isPinterestConfigured(),
    connected,
    username: row.username,
    accountType: row.account_type,
    profileImage: row.profile_image,
    selectedBoardId: row.selected_board_id,
    selectedBoardName: row.selected_board_name,
    tokenExpiresAt: row.expires_at,
    apiBase: getPinterestApiBase(),
    callbackUrl: getPinterestCallbackUrl(),
    clientIdValid: clientDiag.valid,
    clientIdHint: clientDiag.hint,
    boards,
    lastError,
  };
}

export function selectDefaultPinterestBoard(boardId: string, boardName: string): void {
  db.prepare(
    `UPDATE pinterest_auth
     SET selected_board_id = ?, selected_board_name = ?, updated_at = datetime('now')
     WHERE id = 1`
  ).run(boardId, boardName);
}

export function disconnectPinterest(): void {
  db.prepare(
    `UPDATE pinterest_auth
     SET access_token = NULL,
         refresh_token = NULL,
         expires_at = NULL,
         token_type = NULL,
         scope = NULL,
         username = NULL,
         account_type = NULL,
         profile_image = NULL,
         selected_board_id = NULL,
         selected_board_name = NULL,
         last_error = NULL,
         updated_at = datetime('now')
     WHERE id = 1`
  ).run();
}

function normalizePinterestTitleText(input: string): string {
  return String(input || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/(?:^|\s)#[\w-]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\uFE0E\uFE0F\uFEFF]/g, ' ')
    .replace(/[\u2014\u2013\u2015]/g, '-')
    .replace(/[\u00B7\u2022\u2219]/g, '|')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/\s*\|\s*/g, ' | ')
    .replace(/\s+-\s+/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildPinterestSafeTitle(
  pin: Pick<GeneratedPin, 'seoTitle' | 'headlineOverlay' | 'productName'>
): string {
  const cleanCandidate = (val: string | null | undefined): string => {
    const normalized = normalizePinterestTitleText(val || '');
    if (!normalized || /^(?:null|undefined|none|n\/a)$/i.test(normalized)) {
      return '';
    }
    const stripped = stripPinNumberingSuffix(normalized);
    return normalizePinterestTitleText(stripped || normalized);
  };

  const rawTitle =
    cleanCandidate(pin.seoTitle) ||
    cleanCandidate(pin.headlineOverlay) ||
    cleanCandidate(pin.productName) ||
    'Instant Digital PDF Printable';

  if (rawTitle.length <= 95) {
    return rawTitle.replace(/[-|,:;]+$/, '').trim() || 'Instant Digital PDF Printable';
  }
  const wordSafe = rawTitle
    .slice(0, 95)
    .replace(/\s+\S*$/, '')
    .replace(/[-|,:;]+$/, '')
    .trim();
  return wordSafe.length >= 12 ? wordSafe : rawTitle.slice(0, 95).trim();
}

function isPublicHttpsBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '0.0.0.0';
  } catch {
    return false;
  }
}

function sanitizePinterestLink(rawUrl: string | null | undefined): string | undefined {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Ignore malformed link rather than breaking pin creation
  }
  return undefined;
}

async function prepareImageBase64Source(pngBuffer: Buffer): Promise<{
  source_type: 'image_base64';
  content_type: 'image/png' | 'image/jpeg';
  data: string;
}> {
  if (pngBuffer.length > 900 * 1024) {
    try {
      const jpegBuffer = await sharp(pngBuffer).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
      if (jpegBuffer.length < pngBuffer.length) {
        return {
          source_type: 'image_base64',
          content_type: 'image/jpeg',
          data: jpegBuffer.toString('base64'),
        };
      }
    } catch {
      // Fall back to original PNG buffer
    }
  }
  return {
    source_type: 'image_base64',
    content_type: 'image/png',
    data: pngBuffer.toString('base64'),
  };
}

async function fetchPinterestPinTitle(
  apiBase: string,
  token: string,
  pinterestPinId: string
): Promise<string> {
  try {
    const getRes = await fetch(`${apiBase}/v5/pins/${encodeURIComponent(pinterestPinId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    const getData = (await getRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (getRes.ok && typeof getData.title === 'string' && getData.title.trim()) {
      return getData.title.trim();
    }
  } catch (err) {
    console.warn(
      `[pinterest] GET /v5/pins/${pinterestPinId} title check failed:`,
      err instanceof Error ? err.message : err
    );
  }
  return '';
}

export interface PublishPinResult {
  success: boolean;
  pinterestPinId?: string;
  pinterestUrl?: string;
  publishedTitle?: string;
  titleConfirmed?: boolean;
  titleWarning?: string;
  error?: string;
}

export async function publishPinToPinterest(
  pin: GeneratedPin,
  overrideBoardId?: string | null,
  overrideBoardName?: string | null
): Promise<PublishPinResult> {
  const auth = getAuthRow();
  const targetBoardId = overrideBoardId || pin.boardId || auth.selected_board_id;
  const targetBoardName = overrideBoardName || pin.boardName || auth.selected_board_name || 'Selected Board';

  if (!auth.access_token) {
    const err = 'Pinterest is not connected. Connect your Pinterest account before publishing.';
    db.prepare(`UPDATE pins SET publish_error = ? WHERE id = ?`).run(err, pin.id);
    return { success: false, error: err };
  }

  if (!targetBoardId) {
    const err = 'No Pinterest board selected. Choose a destination board in Pinterest Settings or on the pin.';
    db.prepare(`UPDATE pins SET publish_error = ? WHERE id = ?`).run(err, pin.id);
    return { success: false, error: err };
  }

  try {
    const filename = path.basename(pin.imagePath.split('?')[0]);
    const resolvedPath = path.resolve(PINS_DIR, filename);
    if (!resolvedPath.startsWith(PINS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      throw new Error('Pin image file was not found on the server.');
    }

    const pngBuffer = fs.readFileSync(resolvedPath);
    const token = await getValidAccessToken();
    const apiBase = getPinterestApiBase();
    const appBaseUrl = getAppBaseUrl();

    const fullDescription = String(pin.seoDescription || '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/(?:^|\s)#[\w-]+/g, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s+([.,!?;:])/g, '$1')
      .trim()
      .slice(0, 800);

    const cleanTitle = buildPinterestSafeTitle(pin);
    const validLink = sanitizePinterestLink(pin.etsyUrl);
    const altText = normalizePinterestTitleText(`${pin.productName} - ${pin.headlineOverlay || cleanTitle}`).slice(
      0,
      500
    );

    const basePayload: Record<string, unknown> = {
      board_id: targetBoardId,
      title: cleanTitle,
      ...(fullDescription ? { description: fullDescription } : {}),
      ...(validLink ? { link: validLink } : {}),
      ...(altText ? { alt_text: altText } : {}),
    };

    let postRes: Response | null = null;
    let postData: Record<string, unknown> = {};
    let mediaSourceUsed: 'image_url' | 'image_base64' = 'image_base64';

    if (isPublicHttpsBaseUrl(appBaseUrl)) {
      const signedMediaPath = signMediaUrl(`/media/pins/${filename}`);
      const publicImageUrl = `${appBaseUrl}${signedMediaPath}`;
      mediaSourceUsed = 'image_url';
      postRes = await fetch(`${apiBase}/v5/pins`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          ...basePayload,
          media_source: {
            source_type: 'image_url',
            url: publicImageUrl,
          },
        }),
      });
      postData = (await postRes.json().catch(() => ({}))) as Record<string, unknown>;

      if (!postRes.ok || !postData.id) {
        const urlErr = String(postData.message || postData.error || `HTTP ${postRes.status}`);
        console.warn(
          `[pinterest] POST /v5/pins with image_url failed (${urlErr}); retrying with image_base64.`
        );
        postRes = null;
        postData = {};
      }
    }

    if (!postRes) {
      mediaSourceUsed = 'image_base64';
      const base64Media = await prepareImageBase64Source(pngBuffer);
      postRes = await fetch(`${apiBase}/v5/pins`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          ...basePayload,
          media_source: base64Media,
        }),
      });
      postData = (await postRes.json().catch(() => ({}))) as Record<string, unknown>;
    }

    if (!postRes.ok || !postData.id) {
      const apiErr = String(postData.message || postData.error || `Pinterest API rejected publish (HTTP ${postRes.status})`);
      db.prepare(
        `UPDATE pins SET status = 'failed', publish_error = ?, board_id = ?, board_name = ? WHERE id = ?`
      ).run(apiErr, targetBoardId, targetBoardName, pin.id);

      addHistoryEntry({
        pinId: pin.id,
        productId: pin.productId,
        productName: pin.productName,
        designConcept: pin.conceptName,
        seoTitle: cleanTitle,
        eventType: 'publish_failed',
        details: apiErr,
      });

      return { success: false, error: apiErr };
    }

    const pinterestPinId = String(postData.id);
    const pinterestUrl = `https://www.pinterest.com/pin/${pinterestPinId}/`;
    const postReturnedTitle = typeof postData.title === 'string' ? postData.title.trim() : '';
    let confirmedTitle = postReturnedTitle;

    console.info(
      `[pinterest] Created pin ${pinterestPinId} via ${mediaSourceUsed} (sentTitle=${JSON.stringify(
        cleanTitle
      )}, returnedTitle=${JSON.stringify(postReturnedTitle)})`
    );

    // Pause briefly for Pinterest's async media / Rich Pin processing, then verify via GET /v5/pins/{id}
    await new Promise((r) => setTimeout(r, 1500));
    const verifiedTitleAfterPost = await fetchPinterestPinTitle(apiBase, token, pinterestPinId);
    if (verifiedTitleAfterPost) {
      confirmedTitle = verifiedTitleAfterPost;
    } else if (postReturnedTitle && validLink && /etsy\.com/i.test(validLink)) {
      // Etsy Rich Pin link ingestion may have cleared the initially returned title
      confirmedTitle = '';
    }

    let lastPatchError = '';
    if (!confirmedTitle) {
      for (let patchAttempt = 0; patchAttempt < 2; patchAttempt++) {
        await new Promise((r) => setTimeout(r, patchAttempt === 0 ? 800 : 1600));
        try {
          const patchBody =
            patchAttempt === 0 ? { title: cleanTitle } : { title: cleanTitle, board_id: targetBoardId };
          const patchRes = await fetch(`${apiBase}/v5/pins/${encodeURIComponent(pinterestPinId)}`, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json; charset=utf-8',
              Accept: 'application/json',
            },
            body: JSON.stringify(patchBody),
          });
          const patchData = (await patchRes.json().catch(() => ({}))) as Record<string, unknown>;
          if (patchRes.ok && typeof patchData.title === 'string' && patchData.title.trim()) {
            confirmedTitle = patchData.title.trim();
            break;
          }
          if (patchRes.ok) {
            const postPatchVerified = await fetchPinterestPinTitle(apiBase, token, pinterestPinId);
            if (postPatchVerified) {
              confirmedTitle = postPatchVerified;
              break;
            }
          } else {
            const errDetail = String(patchData.message || patchData.error || '').trim();
            lastPatchError = `HTTP ${patchRes.status}${errDetail ? `: ${errDetail}` : ''}`;
          }
          console.warn(
            `[pinterest] PATCH /v5/pins/${pinterestPinId} title attempt ${patchAttempt + 1} status=${patchRes.status} returnedTitle=${JSON.stringify(
              patchData.title ?? ''
            )}`
          );
        } catch (patchErr) {
          lastPatchError = patchErr instanceof Error ? patchErr.message : String(patchErr);
          console.warn(
            `[pinterest] Follow-up PATCH title check failed for pin ${pinterestPinId}:`,
            lastPatchError
          );
        }
      }
    }

    const titleConfirmed = Boolean(confirmedTitle);
    const effectiveSavedTitle = confirmedTitle || cleanTitle;
    let titleWarning: string | undefined;

    if (!titleConfirmed) {
      if (lastPatchError && /\b(?:401|403)\b/.test(lastPatchError)) {
        titleWarning = `Pinterest created Pin #${pinterestPinId}, but returned an empty title and denied PATCH title update (${lastPatchError}). Confirm your Pinterest app has pins:write / pin_edit access.`;
      } else if (validLink && /etsy\.com/i.test(validLink)) {
        titleWarning = `Pinterest created Pin #${pinterestPinId}, but returned no confirmed title (Etsy Rich Pin link metadata or Sandbox API mode may be overriding or delaying the Pin title on Pinterest).`;
      } else {
        titleWarning = `Pinterest created Pin #${pinterestPinId}, but did not confirm saving the title on GET/PATCH${
          lastPatchError ? ` (${lastPatchError})` : ''
        }.`;
      }
      console.warn(`[pinterest] ${titleWarning}`);
    }

    const shouldBackfillTitle = !String(pin.seoTitle || '').trim();

    db.prepare(
      `UPDATE pins
       SET status = 'published',
           seo_title = ?,
           board_id = ?,
           board_name = ?,
           pinterest_pin_id = ?,
           pinterest_url = ?,
           publish_error = ?,
           published_at = datetime('now')
       WHERE id = ?`
    ).run(
      shouldBackfillTitle ? cleanTitle : pin.seoTitle,
      targetBoardId,
      targetBoardName,
      pinterestPinId,
      pinterestUrl,
      titleWarning ?? null,
      pin.id
    );

    addHistoryEntry({
      pinId: pin.id,
      productId: pin.productId,
      productName: pin.productName,
      designConcept: pin.conceptName,
      seoTitle: effectiveSavedTitle,
      eventType: 'published',
      details: titleConfirmed
        ? `Published to board "${targetBoardName}" — Pinterest confirmed title "${effectiveSavedTitle}" (${mediaSourceUsed})`
        : `Published to board "${targetBoardName}" (${mediaSourceUsed}) with title warning: ${titleWarning}`,
      pinterestUrl,
    });

    return {
      success: true,
      pinterestPinId,
      pinterestUrl,
      publishedTitle: effectiveSavedTitle,
      titleConfirmed,
      titleWarning,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unexpected Pinterest publishing error.';
    db.prepare(`UPDATE pins SET status = 'failed', publish_error = ? WHERE id = ?`).run(errMsg, pin.id);
    addHistoryEntry({
      pinId: pin.id,
      productId: pin.productId,
      productName: pin.productName,
      designConcept: pin.conceptName,
      seoTitle: pin.seoTitle || pin.productName,
      eventType: 'publish_failed',
      details: errMsg,
    });
    return { success: false, error: errMsg };
  }
}

export async function verifyAndRepairPublishedPinTitle(pin: GeneratedPin): Promise<{
  liveTitle: string;
  titleConfirmed: boolean;
  repaired: boolean;
  warning?: string;
}> {
  if (!pin.pinterestPinId) {
    throw new Error('This pin does not have a Pinterest Pin ID yet.');
  }
  const token = await getValidAccessToken();
  const apiBase = getPinterestApiBase();
  const cleanTitle = buildPinterestSafeTitle(pin);

  let liveTitle = await fetchPinterestPinTitle(apiBase, token, pin.pinterestPinId);
  if (liveTitle) {
    db.prepare(`UPDATE pins SET publish_error = NULL WHERE id = ?`).run(pin.id);
    return { liveTitle, titleConfirmed: true, repaired: false };
  }

  let patchError = '';
  const patchRes = await fetch(`${apiBase}/v5/pins/${encodeURIComponent(pin.pinterestPinId)}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
      Accept: 'application/json',
    },
    body: JSON.stringify({ title: cleanTitle }),
  });
  const patchData = (await patchRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (patchRes.ok && typeof patchData.title === 'string' && patchData.title.trim()) {
    liveTitle = patchData.title.trim();
  } else if (patchRes.ok) {
    liveTitle = await fetchPinterestPinTitle(apiBase, token, pin.pinterestPinId);
  } else {
    const detail = String(patchData.message || patchData.error || '').trim();
    patchError = `HTTP ${patchRes.status}${detail ? `: ${detail}` : ''}`;
  }

  if (liveTitle) {
    db.prepare(`UPDATE pins SET publish_error = NULL WHERE id = ?`).run(pin.id);
    return { liveTitle, titleConfirmed: true, repaired: true };
  }

  const warning = patchError
    ? `Pinterest reports an empty title on Pin #${pin.pinterestPinId} and rejected PATCH update (${patchError}).`
    : `Pinterest still reports an empty title on Pin #${pin.pinterestPinId} (Etsy Rich Pin link metadata or Pinterest Sandbox access may be blanking it).`;
  db.prepare(`UPDATE pins SET publish_error = ? WHERE id = ?`).run(warning, pin.id);
  return { liveTitle: '', titleConfirmed: false, repaired: false, warning };
}

export async function publishScheduledPhotoPinToPinterest(
  photoPin: ScheduledPhotoPin,
  overrideBoardId?: string | null,
  overrideBoardName?: string | null
): Promise<PublishPinResult> {
  const auth = getAuthRow();
  const targetBoardId = overrideBoardId || photoPin.boardId || auth.selected_board_id;
  let targetBoardName =
    overrideBoardName || photoPin.boardName || auth.selected_board_name || 'Selected Board';

  if (!auth.access_token) {
    const err = 'Pinterest is not connected. Connect your Pinterest account before publishing.';
    db.prepare(`UPDATE scheduled_photo_pins SET status = 'failed', publish_error = ? WHERE id = ?`).run(
      err,
      photoPin.id
    );
    return { success: false, error: err };
  }

  if (!targetBoardId) {
    const err = 'No Pinterest board assigned to this pin. Choose a destination board before publishing.';
    db.prepare(`UPDATE scheduled_photo_pins SET status = 'failed', publish_error = ? WHERE id = ?`).run(
      err,
      photoPin.id
    );
    return { success: false, error: err };
  }

  if (targetBoardId && (!overrideBoardName && (!photoPin.boardName || targetBoardId !== auth.selected_board_id))) {
    try {
      const boards = await fetchPinterestBoards();
      const matched = boards.find((b) => b.id === targetBoardId);
      if (matched) {
        targetBoardName = matched.name;
      }
    } catch {
      // Keep existing targetBoardName if board list fetch fails
    }
  }

  try {
    const filename = path.basename(photoPin.pinImagePath.split('?')[0]);
    const resolvedPath = path.resolve(PINS_DIR, filename);
    if (!resolvedPath.startsWith(PINS_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      throw new Error('Prepared pin image file was not found on the server.');
    }

    const pngBuffer = fs.readFileSync(resolvedPath);
    const token = await getValidAccessToken();
    const apiBase = getPinterestApiBase();
    const appBaseUrl = getAppBaseUrl();

    const fullDescription = String(photoPin.seoDescription || '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/(?:^|\s)#[\w-]+/g, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s+([.,!?;:])/g, '$1')
      .trim()
      .slice(0, 800);

    const cleanTitle = buildPinterestSafeTitle(photoPin);
    const validLink = sanitizePinterestLink(photoPin.etsyUrl);
    const altText = normalizePinterestTitleText(
      `${photoPin.productName} - ${photoPin.headlineOverlay || cleanTitle}`
    ).slice(0, 500);

    const basePayload: Record<string, unknown> = {
      board_id: targetBoardId,
      title: cleanTitle,
      ...(fullDescription ? { description: fullDescription } : {}),
      ...(validLink ? { link: validLink } : {}),
      ...(altText ? { alt_text: altText } : {}),
    };

    let postRes: Response | null = null;
    let postData: Record<string, unknown> = {};
    let mediaSourceUsed: 'image_url' | 'image_base64' = 'image_base64';

    if (isPublicHttpsBaseUrl(appBaseUrl)) {
      const signedMediaPath = signMediaUrl(`/media/pins/${filename}`);
      const publicImageUrl = `${appBaseUrl}${signedMediaPath}`;
      mediaSourceUsed = 'image_url';
      postRes = await fetch(`${apiBase}/v5/pins`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          ...basePayload,
          media_source: {
            source_type: 'image_url',
            url: publicImageUrl,
          },
        }),
      });
      postData = (await postRes.json().catch(() => ({}))) as Record<string, unknown>;

      if (!postRes.ok || !postData.id) {
        const urlErr = String(postData.message || postData.error || `HTTP ${postRes.status}`);
        console.warn(
          `[pinterest] Photo pin POST /v5/pins with image_url failed (${urlErr}); retrying with image_base64.`
        );
        postRes = null;
        postData = {};
      }
    }

    if (!postRes) {
      mediaSourceUsed = 'image_base64';
      const base64Media = await prepareImageBase64Source(pngBuffer);
      postRes = await fetch(`${apiBase}/v5/pins`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          ...basePayload,
          media_source: base64Media,
        }),
      });
      postData = (await postRes.json().catch(() => ({}))) as Record<string, unknown>;
    }

    if (!postRes.ok || !postData.id) {
      const apiErr = String(
        postData.message || postData.error || `Pinterest API rejected publish (HTTP ${postRes.status})`
      );
      db.prepare(
        `UPDATE scheduled_photo_pins SET status = 'failed', publish_error = ?, board_id = ?, board_name = ? WHERE id = ?`
      ).run(apiErr, targetBoardId, targetBoardName, photoPin.id);

      addHistoryEntry({
        productName: photoPin.productName,
        designConcept: 'Photo Pin Studio',
        seoTitle: cleanTitle,
        eventType: 'publish_failed',
        details: `Photo pin #${photoPin.id} failed to publish: ${apiErr}`,
      });

      return { success: false, error: apiErr };
    }

    const pinterestPinId = String(postData.id);
    const pinterestUrl = `https://www.pinterest.com/pin/${pinterestPinId}/`;
    const postReturnedTitle = typeof postData.title === 'string' ? postData.title.trim() : '';
    let confirmedTitle = postReturnedTitle;

    await new Promise((r) => setTimeout(r, 1500));
    const verifiedTitleAfterPost = await fetchPinterestPinTitle(apiBase, token, pinterestPinId);
    if (verifiedTitleAfterPost) {
      confirmedTitle = verifiedTitleAfterPost;
    } else if (postReturnedTitle && validLink && /etsy\.com/i.test(validLink)) {
      confirmedTitle = '';
    }

    let lastPatchError = '';
    if (!confirmedTitle) {
      for (let patchAttempt = 0; patchAttempt < 2; patchAttempt++) {
        await new Promise((r) => setTimeout(r, patchAttempt === 0 ? 800 : 1600));
        try {
          const patchBody =
            patchAttempt === 0 ? { title: cleanTitle } : { title: cleanTitle, board_id: targetBoardId };
          const patchRes = await fetch(`${apiBase}/v5/pins/${encodeURIComponent(pinterestPinId)}`, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json; charset=utf-8',
              Accept: 'application/json',
            },
            body: JSON.stringify(patchBody),
          });
          const patchData = (await patchRes.json().catch(() => ({}))) as Record<string, unknown>;
          if (patchRes.ok && typeof patchData.title === 'string' && patchData.title.trim()) {
            confirmedTitle = patchData.title.trim();
            break;
          }
          if (patchRes.ok) {
            const postPatchVerified = await fetchPinterestPinTitle(apiBase, token, pinterestPinId);
            if (postPatchVerified) {
              confirmedTitle = postPatchVerified;
              break;
            }
          } else {
            const errDetail = String(patchData.message || patchData.error || '').trim();
            lastPatchError = `HTTP ${patchRes.status}${errDetail ? `: ${errDetail}` : ''}`;
          }
        } catch (patchErr) {
          lastPatchError = patchErr instanceof Error ? patchErr.message : String(patchErr);
        }
      }
    }

    const titleConfirmed = Boolean(confirmedTitle);
    const effectiveSavedTitle = confirmedTitle || cleanTitle;
    let titleWarning: string | undefined;

    if (!titleConfirmed) {
      titleWarning =
        lastPatchError && /\b(?:401|403)\b/.test(lastPatchError)
          ? `Pinterest created Pin #${pinterestPinId}, but returned an empty title and denied PATCH title update (${lastPatchError}).`
          : `Pinterest created Pin #${pinterestPinId}, but did not confirm saving the title on GET/PATCH${
              lastPatchError ? ` (${lastPatchError})` : ''
            }.`;
    }

    const confirmedBoardId =
      typeof postData.board_id === 'string' && postData.board_id.trim()
        ? postData.board_id.trim()
        : targetBoardId;

    db.prepare(
      `UPDATE scheduled_photo_pins
       SET status = 'published',
           seo_title = ?,
           board_id = ?,
           board_name = ?,
           pinterest_pin_id = ?,
           pinterest_url = ?,
           publish_error = ?,
           published_at = datetime('now')
       WHERE id = ?`
    ).run(
      !String(photoPin.seoTitle || '').trim() ? cleanTitle : photoPin.seoTitle,
      confirmedBoardId,
      targetBoardName,
      pinterestPinId,
      pinterestUrl,
      titleWarning ?? null,
      photoPin.id
    );

    addHistoryEntry({
      productName: photoPin.productName,
      designConcept: `Photo Pin (${photoPin.scheduledDate})`,
      seoTitle: effectiveSavedTitle,
      eventType: 'published',
      details: titleConfirmed
        ? `Published photo pin to board "${targetBoardName}" — Pinterest confirmed title "${effectiveSavedTitle}" (${mediaSourceUsed})`
        : `Published photo pin to board "${targetBoardName}" (${mediaSourceUsed}) with title warning: ${titleWarning}`,
      pinterestUrl,
    });

    return {
      success: true,
      pinterestPinId,
      pinterestUrl,
      publishedTitle: effectiveSavedTitle,
      titleConfirmed,
      titleWarning,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unexpected Pinterest publishing error.';
    db.prepare(`UPDATE scheduled_photo_pins SET status = 'failed', publish_error = ? WHERE id = ?`).run(
      errMsg,
      photoPin.id
    );
    addHistoryEntry({
      productName: photoPin.productName,
      designConcept: 'Photo Pin Studio',
      seoTitle: photoPin.seoTitle || photoPin.productName,
      eventType: 'publish_failed',
      details: `Photo pin #${photoPin.id} failed: ${errMsg}`,
    });
    return { success: false, error: errMsg };
  }
}

