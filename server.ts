import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { createServer as createViteServer } from 'vite';
import {
  addHistoryEntry,
  db,
  getAutomationSettings,
  getDashboardSummary,
  getPinById,
  getProductById,
  getRotationQueue,
  listHistory,
  listPins,
  listProducts,
  PINS_DIR,
  updateAutomationSettings,
  UPLOADS_DIR,
} from './server/db.ts';
import { generatePinImage1000x1500 } from './server/gemini.ts';
import {
  createPinterestAuthUrl,
  disconnectPinterest,
  exchangePinterestCode,
  fetchPinterestBoards,
  getPinterestStatus,
  publishPinToPinterest,
  selectDefaultPinterestBoard,
} from './server/pinterest.ts';
import { runDailyAutomationCycle, runPinGenerationForProduct, startDailyScheduler } from './server/automation.ts';
import type { ImageSourceMode, PinStatus } from './src/types.ts';

function isValidHttpUrl(input: string): boolean {
  try {
    const parsed = new URL(input);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || 3000);

  app.set('trust proxy', true);
  app.use(express.json({ limit: '15mb' }));

  // Securely serve generated 1000x1500 pin images & uploaded product previews
  app.get('/media/pins/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const resolved = path.resolve(PINS_DIR, safeName);
    if (!resolved.startsWith(PINS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Pin image not found' });
      return;
    }
    res.sendFile(resolved);
  });

  app.get('/media/uploads/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const resolved = path.resolve(UPLOADS_DIR, safeName);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Uploaded image not found' });
      return;
    }
    res.sendFile(resolved);
  });

  // Upload a product image cleanly via base64 JSON payload
  app.post('/api/uploads', async (req, res) => {
    try {
      const { dataUrl } = req.body as { dataUrl?: string };
      if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
        res.status(400).json({ error: 'Invalid image payload.' });
        return;
      }
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) {
        res.status(400).json({ error: 'Malformed base64 image.' });
        return;
      }
      const rawBuf = Buffer.from(dataUrl.slice(commaIdx + 1), 'base64');
      if (rawBuf.byteLength > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'Image must be smaller than 10MB.' });
        return;
      }

      const filename = `prod_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.png`;
      const outputPath = path.resolve(UPLOADS_DIR, filename);
      if (!outputPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid file path.' });
        return;
      }

      await sharp(rawBuf).resize(1200, 1200, { fit: 'inside', withoutEnlargement: true }).png().toFile(outputPath);
      res.json({ url: `/media/uploads/${filename}` });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to process uploaded image.' });
    }
  });

  // Dashboard Summary
  app.get('/api/dashboard', (_req, res) => {
    res.json(getDashboardSummary());
  });

  // Etsy Product Library CRUD
  app.get('/api/products', (_req, res) => {
    res.json({ products: listProducts(), rotationQueue: getRotationQueue() });
  });

  app.post('/api/products', (req, res) => {
    const { name, etsyUrl, description, images, targetAudience, keywords, isActive } = req.body as {
      name?: string;
      etsyUrl?: string;
      description?: string;
      images?: string[];
      targetAudience?: string;
      keywords?: string[];
      isActive?: boolean;
    };

    if (!name?.trim() || !etsyUrl?.trim() || !description?.trim()) {
      res.status(400).json({ error: 'Product name, Etsy listing URL, and description are required.' });
      return;
    }

    if (!isValidHttpUrl(etsyUrl.trim())) {
      res.status(400).json({ error: 'Etsy listing URL must start with https:// or http://' });
      return;
    }

    const cleanImages = Array.isArray(images)
      ? images.filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img))).slice(0, 6)
      : [];
    const cleanKeywords = Array.isArray(keywords)
      ? keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 20)
      : [];

    const info = db
      .prepare(
        `INSERT INTO products (name, etsy_url, description, images_json, target_audience, keywords_json, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        name.trim(),
        etsyUrl.trim(),
        description.trim(),
        JSON.stringify(cleanImages),
        (targetAudience || 'Etsy digital planners & printable buyers').trim(),
        JSON.stringify(cleanKeywords),
        isActive === false ? 0 : 1
      );

    const product = getProductById(Number(info.lastInsertRowid));
    res.status(201).json({ product });
  });

  app.put('/api/products/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = getProductById(id);
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const { name, etsyUrl, description, images, targetAudience, keywords, isActive } = req.body as {
      name?: string;
      etsyUrl?: string;
      description?: string;
      images?: string[];
      targetAudience?: string;
      keywords?: string[];
      isActive?: boolean;
    };

    const nextUrl = etsyUrl !== undefined ? etsyUrl.trim() : existing.etsyUrl;
    if (!isValidHttpUrl(nextUrl)) {
      res.status(400).json({ error: 'Etsy listing URL must start with https:// or http://' });
      return;
    }

    const cleanImages =
      images !== undefined
        ? images.filter((img) => typeof img === 'string' && (img.startsWith('/media/uploads/') || isValidHttpUrl(img))).slice(0, 6)
        : existing.images;
    const cleanKeywords =
      keywords !== undefined ? keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 20) : existing.keywords;

    db.prepare(
      `UPDATE products
       SET name = ?,
           etsy_url = ?,
           description = ?,
           images_json = ?,
           target_audience = ?,
           keywords_json = ?,
           is_active = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      (name ?? existing.name).trim(),
      nextUrl,
      (description ?? existing.description).trim(),
      JSON.stringify(cleanImages),
      (targetAudience ?? existing.targetAudience).trim(),
      JSON.stringify(cleanKeywords),
      isActive === undefined ? (existing.isActive ? 1 : 0) : isActive ? 1 : 0,
      id
    );

    res.json({ product: getProductById(id) });
  });

  app.delete('/api/products/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = getProductById(id);
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    db.prepare(`DELETE FROM products WHERE id = ?`).run(id);
    res.json({ deleted: true });
  });

  // AI Pin Generator
  app.post('/api/pins/generate', async (req, res) => {
    try {
      const { productId, count, imageMode, useFairRotation } = req.body as {
        productId?: number;
        count?: 2 | 3;
        imageMode?: ImageSourceMode;
        useFairRotation?: boolean;
      };

      const targetProductId = useFairRotation ? null : productId ?? null;
      const result = await runPinGenerationForProduct({
        productId: targetProductId,
        count: count === 3 ? 3 : 2,
        imageMode: imageMode === 'editorial_composite' ? 'editorial_composite' : 'gemini_ai',
        autoPublishIfEnabled: false,
        triggerSource: 'manual',
      });

      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to generate pins.';
      res.status(500).json({ error: message });
    }
  });

  // Design Gallery & Pin Actions
  app.get('/api/pins', (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const productId = req.query.productId ? Number(req.query.productId) : undefined;
    res.json({ pins: listPins(status, productId) });
  });

  app.patch('/api/pins/:id', (req, res) => {
    const id = Number(req.params.id);
    const pin = getPinById(id);
    if (!pin) {
      res.status(404).json({ error: 'Pin not found.' });
      return;
    }

    const { seoTitle, seoDescription, hashtags, keywords, etsyUrl, boardId, boardName, status } = req.body as {
      seoTitle?: string;
      seoDescription?: string;
      hashtags?: string[];
      keywords?: string[];
      etsyUrl?: string;
      boardId?: string | null;
      boardName?: string | null;
      status?: PinStatus;
    };

    const nextUrl = etsyUrl !== undefined ? etsyUrl.trim() : pin.etsyUrl;
    if (!isValidHttpUrl(nextUrl)) {
      res.status(400).json({ error: 'Etsy URL must be valid http/https.' });
      return;
    }

    const allowedStatuses: PinStatus[] = ['pending_approval', 'approved', 'rejected'];
    const nextStatus = status && allowedStatuses.includes(status) ? status : pin.status;

    db.prepare(
      `UPDATE pins
       SET seo_title = ?,
           seo_description = ?,
           hashtags_json = ?,
           keywords_json = ?,
           etsy_url = ?,
           board_id = ?,
           board_name = ?,
           status = ?
       WHERE id = ?`
    ).run(
      (seoTitle ?? pin.seoTitle).trim().slice(0, 100),
      (seoDescription ?? pin.seoDescription).trim(),
      JSON.stringify(hashtags ?? pin.hashtags),
      JSON.stringify(keywords ?? pin.keywords),
      nextUrl,
      boardId !== undefined ? boardId : pin.boardId,
      boardName !== undefined ? boardName : pin.boardName,
      nextStatus,
      id
    );

    const updated = getPinById(id)!;
    if (status && status !== pin.status && (status === 'approved' || status === 'rejected')) {
      addHistoryEntry({
        pinId: updated.id,
        productId: updated.productId,
        productName: updated.productName,
        designConcept: updated.conceptName,
        seoTitle: updated.seoTitle,
        eventType: status,
        details: status === 'approved' ? 'Pin approved for publishing' : 'Pin rejected in gallery review',
      });
    }

    res.json({ pin: updated });
  });

  app.post('/api/pins/:id/regenerate-image', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const pin = getPinById(id);
      if (!pin) {
        res.status(404).json({ error: 'Pin not found.' });
        return;
      }
      const product = getProductById(pin.productId);
      if (!product) {
        res.status(404).json({ error: 'Associated product not found.' });
        return;
      }

      const { imageMode } = req.body as { imageMode?: ImageSourceMode };
      const mode: ImageSourceMode = imageMode === 'editorial_composite' ? 'editorial_composite' : 'gemini_ai';

      const newImagePath = await generatePinImage1000x1500({
        product,
        concept: {
          conceptName: pin.conceptName,
          conceptAngle: pin.conceptAngle,
          visualPrompt: pin.visualPrompt,
          headlineOverlay: pin.headlineOverlay,
          subheadlineOverlay: pin.subheadlineOverlay,
          seoTitle: pin.seoTitle,
          seoDescription: pin.seoDescription,
          keywords: pin.keywords,
          hashtags: pin.hashtags,
          accentHex: '#C84B78',
          bgTintHex: '#FAF3EE',
        },
        sellingPoints: pin.sellingPoints,
        mode,
      });

      db.prepare(`UPDATE pins SET image_path = ?, image_mode = ? WHERE id = ?`).run(newImagePath, mode, id);
      res.json({ pin: getPinById(id) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Image regeneration failed.' });
    }
  });

  app.post('/api/pins/:id/publish', async (req, res) => {
    const id = Number(req.params.id);
    const pin = getPinById(id);
    if (!pin) {
      res.status(404).json({ error: 'Pin not found.' });
      return;
    }

    if (pin.status !== 'approved' && pin.status !== 'failed') {
      res.status(400).json({ error: 'Pin must be approved before publishing to Pinterest.' });
      return;
    }

    const { boardId, boardName } = req.body as { boardId?: string; boardName?: string };
    const result = await publishPinToPinterest(pin, boardId, boardName);
    const updatedPin = getPinById(id);

    if (!result.success) {
      res.status(400).json({ error: result.error, pin: updatedPin });
      return;
    }

    res.json({
      success: true,
      pinterestPinId: result.pinterestPinId,
      pinterestUrl: result.pinterestUrl,
      pin: updatedPin,
    });
  });

  app.delete('/api/pins/:id', (req, res) => {
    const id = Number(req.params.id);
    db.prepare(`DELETE FROM pins WHERE id = ?`).run(id);
    res.json({ deleted: true });
  });

  // Pinterest OAuth & Boards
  app.get('/api/pinterest/status', async (req, res) => {
    const includeBoards = req.query.boards === 'true';
    const status = await getPinterestStatus(includeBoards);
    res.json(status);
  });

  app.get('/api/pinterest/auth-url', (_req, res) => {
    try {
      const url = createPinterestAuthUrl();
      res.json({ url });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to construct Pinterest OAuth URL.' });
    }
  });

  const pinterestCallbackHandler = async (req: express.Request, res: express.Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

    if (oauthError) {
      res.send(`<!doctype html><html><body style="font-family:sans-serif;padding:32px;background:#FAF6F2;color:#22181C;">
        <h2>Pinterest Authorization Cancelled</h2>
        <p>${escapeHtml(oauthError)}</p>
        <script>
          if (window.opener) {
            window.opener.postMessage({ type: 'PINTEREST_OAUTH_ERROR', error: ${JSON.stringify(oauthError)} }, '*');
            window.close();
          }
        </script>
      </body></html>`);
      return;
    }

    try {
      if (!code || !state) {
        throw new Error('Missing authorization code or state from Pinterest.');
      }
      const { username } = await exchangePinterestCode(code, state);
      res.send(`<!doctype html><html><body style="font-family:sans-serif;padding:32px;background:#FAF6F2;color:#22181C;">
        <h2>Pinterest Connected${username ? ` (@${escapeHtml(username)})` : ''}</h2>
        <p>Authorization successful. This window will close automatically.</p>
        <script>
          if (window.opener) {
            window.opener.postMessage({ type: 'PINTEREST_OAUTH_SUCCESS' }, '*');
            window.close();
          } else {
            window.location.href = '/';
          }
        </script>
      </body></html>`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Pinterest authorization failed.';
      res.status(400).send(`<!doctype html><html><body style="font-family:sans-serif;padding:32px;background:#FAF6F2;color:#22181C;">
        <h2>Pinterest Connection Error</h2>
        <p>${escapeHtml(msg)}</p>
        <script>
          if (window.opener) {
            window.opener.postMessage({ type: 'PINTEREST_OAUTH_ERROR', error: ${JSON.stringify(msg)} }, '*');
          }
        </script>
      </body></html>`);
    }
  };

  app.get(['/api/pinterest/callback', '/api/pinterest/callback/'], pinterestCallbackHandler);

  app.get('/api/pinterest/boards', async (_req, res) => {
    try {
      const boards = await fetchPinterestBoards();
      res.json({ boards });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch Pinterest boards.' });
    }
  });

  app.post('/api/pinterest/board', (req, res) => {
    const { boardId, boardName } = req.body as { boardId?: string; boardName?: string };
    if (!boardId || !boardName) {
      res.status(400).json({ error: 'Board ID and board name are required.' });
      return;
    }
    selectDefaultPinterestBoard(boardId, boardName);
    res.json({ selectedBoardId: boardId, selectedBoardName: boardName });
  });

  app.post('/api/pinterest/disconnect', (_req, res) => {
    disconnectPinterest();
    res.json({ disconnected: true });
  });

  // Daily Automation & Publishing Mode
  app.get('/api/automation', (_req, res) => {
    res.json({ settings: getAutomationSettings(), rotationQueue: getRotationQueue() });
  });

  app.put('/api/automation', (req, res) => {
    const body = req.body as Partial<{
      enabled: boolean;
      pinsPerDay: 2 | 3;
      runTimeUtc: string;
      timezoneLabel: string;
      publishingMode: 'manual' | 'auto';
      autoPublishConfirmed: boolean;
      preferredImageMode: ImageSourceMode;
    }>;

    if (body.publishingMode === 'auto' && !body.autoPublishConfirmed && !getAutomationSettings().autoPublishConfirmed) {
      res.status(400).json({
        error: 'You must explicitly confirm automatic publishing before enabling Automatic Publishing Mode.',
      });
      return;
    }

    const updated = updateAutomationSettings(body);
    res.json({ settings: updated });
  });

  app.post('/api/automation/run-now', async (_req, res) => {
    const outcome = await runDailyAutomationCycle('manual');
    if (!outcome.ran && !outcome.result) {
      res.status(400).json({ error: outcome.summary });
      return;
    }
    res.json({ ...outcome, settings: getAutomationSettings() });
  });

  // History Log
  app.get('/api/history', (req, res) => {
    const limit = req.query.limit ? Math.min(250, Number(req.query.limit)) : 100;
    res.json({ history: listHistory(limit) });
  });

  // Public Privacy Policy route required for Pinterest App Registration
  app.get(['/privacy', '/privacy/'], (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Privacy Policy — BloomCraft Etsy Studio</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FAF6F2; color: #22181C; margin: 0; padding: 40px 20px; line-height: 1.65; }
      main { max-width: 720px; margin: 0 auto; background: #FFFFFF; border: 1px solid #EAE0D8; border-radius: 16px; padding: 36px; }
      h1 { font-size: 28px; margin-top: 0; color: #22181C; }
      h2 { font-size: 18px; margin-top: 28px; color: #9D174D; }
      p, li { font-size: 15px; color: #47383D; }
      a { color: #C83E6B; }
    </style>
  </head>
  <body>
    <main>
      <h1>Privacy Policy — BloomCraft Etsy Studio</h1>
      <p><strong>Effective Date:</strong> December 8, 2026</p>
      <p>BloomCraft Etsy Studio ("the Application") helps Etsy digital PDF creators design, review, and publish pins for their own Etsy listings using the official Pinterest API v5.</p>
      <h2>1. Information We Access</h2>
      <ul>
        <li><strong>Pinterest Account &amp; Boards:</strong> When you authorize the Application via Pinterest OAuth 2.0, we access your Pinterest username, profile image, and board list so you can choose which board receives your pins.</li>
        <li><strong>Pin Publishing:</strong> With your explicit approval or opt-in automatic schedule, the Application publishes 1000×1500 PNG pin images, SEO titles, descriptions, and Etsy listing URLs to your selected Pinterest boards.</li>
        <li><strong>Product Library Data:</strong> Product titles, descriptions, keywords, and mockup images you enter are stored in the Application's private database to generate pin concepts.</li>
      </ul>
      <h2>2. Token Storage &amp; Security</h2>
      <p>OAuth access tokens and refresh tokens are stored exclusively on the backend server and are never exposed to client-side scripts or third parties. We do not sell, rent, or share your Pinterest account data or Etsy product data.</p>
      <h2>3. Data Retention &amp; Revocation</h2>
      <p>You may disconnect your Pinterest account at any time inside the Application's Pinterest Connection page (which deletes stored tokens immediately) or revoke access from your Pinterest account security settings.</p>
      <h2>4. Contact</h2>
      <p>For questions about this Privacy Policy, contact: <a href="mailto:blackhorse676767@gmail.com">blackhorse676767@gmail.com</a></p>
    </main>
  </body>
</html>`);
  });

  app.get('/logo.png', async (req, res) => {
    try {
      const candidates = [
        path.resolve(process.cwd(), 'src/assets/images/bloomcraft_app_logo_1796805695103.jpg'),
        path.resolve(process.cwd(), 'dist/src/assets/images/bloomcraft_app_logo_1796805695103.jpg'),
      ];
      const logoFile = candidates.find((p) => fs.existsSync(p));
      if (!logoFile) {
        res.status(404).json({ error: 'App logo not found.' });
        return;
      }
      const pngBuffer = await sharp(logoFile).resize(512, 512, { fit: 'cover' }).png().toBuffer();
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', 'attachment; filename="bloomcraft-app-logo.png"');
      }
      res.type('image/png').send(pngBuffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to serve app logo.' });
    }
  });

  // Mount Vite middleware in development or serve production build
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    Boolean(process.env.RAILWAY_ENVIRONMENT) ||
    Boolean(process.env.RENDER);

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Pinterest Etsy AI Manager running on http://0.0.0.0:${PORT}`);
    startDailyScheduler();
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
