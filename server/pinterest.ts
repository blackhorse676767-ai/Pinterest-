import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GeneratedPin, PinterestBoard, PinterestStatus } from '../src/types.ts';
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

function buildPinterestSafeTitle(pin: GeneratedPin): string {
  const cleanCandidate = (val: string | null | undefined): string => {
    const cleaned = String(val || '')
      .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, ' ')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\u2022|\u00B7/g, '|')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || /^(?:null|undefined|none|n\/a)$/i.test(cleaned)) {
      return '';
    }
    return stripPinNumberingSuffix(cleaned) || cleaned;
  };

  const rawTitle =
    cleanCandidate(pin.seoTitle) ||
    cleanCandidate(pin.headlineOverlay) ||
    cleanCandidate(pin.productName) ||
    'Instant Digital PDF Printable';

  if (rawTitle.length <= 95) {
    return rawTitle;
  }
  const wordSafe = rawTitle
    .slice(0, 95)
    .replace(/\s+\S*$/, '')
    .replace(/[-—–·|,:;]+$/, '')
    .trim();
  return wordSafe.length >= 12 ? wordSafe : rawTitle.slice(0, 95).trim();
}

export async function publishPinToPinterest(
  pin: GeneratedPin,
  overrideBoardId?: string | null,
  overrideBoardName?: string | null
): Promise<{ success: boolean; pinterestPinId?: string; pinterestUrl?: string; publishedTitle?: string; error?: string }> {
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
    const base64Data = pngBuffer.toString('base64');

    const token = await getValidAccessToken();
    const apiBase = getPinterestApiBase();

    const fullDescription = pin.seoDescription
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/(?:^|\s)#[\w-]+/g, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s+([.,!?;:])/g, '$1')
      .trim()
      .slice(0, 800);

    const cleanTitle = buildPinterestSafeTitle(pin);

    const payload = {
      board_id: targetBoardId,
      title: cleanTitle,
      description: fullDescription,
      link: pin.etsyUrl,
      alt_text: `${pin.productName} - ${pin.headlineOverlay || cleanTitle}`.slice(0, 500),
      media_source: {
        source_type: 'image_base64',
        content_type: 'image/png',
        data: base64Data,
      },
    };

    const res = await fetch(`${apiBase}/v5/pins`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || !data.id) {
      const apiErr = String(data.message || data.error || `Pinterest API rejected publish (HTTP ${res.status})`);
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

    const pinterestPinId = String(data.id);
    const pinterestUrl = `https://www.pinterest.com/pin/${pinterestPinId}/`;
    let confirmedTitle = typeof data.title === 'string' ? data.title.trim() : '';

    // Verify Pinterest actually saved the Pin title; wait briefly for indexing, check GET, and enforce via PATCH /v5/pins/{id} with retry
    if (!confirmedTitle) {
      await new Promise((r) => setTimeout(r, 1200));
      try {
        const getRes = await fetch(`${apiBase}/v5/pins/${encodeURIComponent(pinterestPinId)}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
        });
        const getData = (await getRes.json().catch(() => ({}))) as Record<string, unknown>;
        if (getRes.ok && typeof getData.title === 'string' && getData.title.trim()) {
          confirmedTitle = getData.title.trim();
        }
      } catch {
        // Proceed to PATCH attempt below
      }
    }

    if (!confirmedTitle) {
      for (let patchAttempt = 0; patchAttempt < 2 && !confirmedTitle; patchAttempt++) {
        if (patchAttempt > 0) {
          await new Promise((r) => setTimeout(r, 1500));
        }
        try {
          const patchRes = await fetch(`${apiBase}/v5/pins/${encodeURIComponent(pinterestPinId)}`, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ title: cleanTitle }),
          });
          const patchData = (await patchRes.json().catch(() => ({}))) as Record<string, unknown>;
          if (patchRes.ok && typeof patchData.title === 'string' && patchData.title.trim()) {
            confirmedTitle = patchData.title.trim();
          } else {
            console.warn(
              `[pinterest] PATCH /v5/pins/${pinterestPinId} attempt=${patchAttempt + 1} status=${patchRes.status} title=${String(patchData.title ?? '')} msg=${String(patchData.message ?? '')}`
            );
          }
        } catch (patchErr) {
          console.warn(
            `[pinterest] Follow-up PATCH title check failed for pin ${pinterestPinId} (attempt ${patchAttempt + 1}):`,
            patchErr instanceof Error ? patchErr.message : patchErr
          );
        }
      }
    }

    const effectiveSavedTitle = confirmedTitle || cleanTitle;
    const shouldBackfillTitle = !String(pin.seoTitle || '').trim();

    db.prepare(
      `UPDATE pins
       SET status = 'published',
           seo_title = ?,
           board_id = ?,
           board_name = ?,
           pinterest_pin_id = ?,
           pinterest_url = ?,
           publish_error = NULL,
           published_at = datetime('now')
       WHERE id = ?`
    ).run(
      shouldBackfillTitle ? cleanTitle : pin.seoTitle,
      targetBoardId,
      targetBoardName,
      pinterestPinId,
      pinterestUrl,
      pin.id
    );

    addHistoryEntry({
      pinId: pin.id,
      productId: pin.productId,
      productName: pin.productName,
      designConcept: pin.conceptName,
      seoTitle: effectiveSavedTitle,
      eventType: 'published',
      details: `Published to board "${targetBoardName}" with title "${effectiveSavedTitle}" via Pinterest API v5`,
      pinterestUrl,
    });

    return { success: true, pinterestPinId, pinterestUrl, publishedTitle: effectiveSavedTitle };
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
