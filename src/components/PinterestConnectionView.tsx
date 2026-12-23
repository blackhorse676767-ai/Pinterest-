import { useEffect, useState } from 'react';
import { Check, CheckCircle2, Copy, ExternalLink, Link2, RefreshCw, Unlink } from 'lucide-react';
import { api } from '../api';
import type { PinterestStatus } from '../types';

interface PinterestConnectionViewProps {
  status: PinterestStatus | null;
  activeAccountName?: string;
  onRefresh: (includeBoards?: boolean) => Promise<void>;
  onOAuthSuccessAccount?: (accountId: string) => Promise<void>;
}

export function PinterestConnectionView({
  status,
  activeAccountName,
  onRefresh,
  onOAuthSuccessAccount,
}: PinterestConnectionViewProps) {
  const [connecting, setConnecting] = useState(false);
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [savingBoard, setSavingBoard] = useState(false);
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [showCreateBoard, setShowCreateBoard] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');
  const [newBoardDesc, setNewBoardDesc] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedAuthUrl, setCopiedAuthUrl] = useState(false);
  const [debugAuthUrl, setDebugAuthUrl] = useState<string | null>(null);
  const [showTroubleshoot, setShowTroubleshoot] = useState(false);
  const [selectedBoardId, setSelectedBoardId] = useState(status?.selectedBoardId ?? '');
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(null);

  useEffect(() => {
    if (status?.selectedBoardId) {
      setSelectedBoardId(status.selectedBoardId);
    }
  }, [status?.selectedBoardId]);

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      const origin = event.origin;
      if (origin !== window.location.origin && !origin.endsWith('.run.app') && !origin.includes('localhost')) {
        return;
      }
      if (event.data?.type === 'PINTEREST_OAUTH_SUCCESS') {
        setConnecting(false);
        const targetId = typeof event.data.accountId === 'string' ? event.data.accountId : '';
        setFeedback({ type: 'success', message: 'Pinterest account connected successfully.' });
        if (targetId && onOAuthSuccessAccount) {
          await onOAuthSuccessAccount(targetId);
        } else {
          await onRefresh(true);
        }
      } else if (event.data?.type === 'PINTEREST_OAUTH_ERROR') {
        setConnecting(false);
        setFeedback({ type: 'error', message: event.data.error || 'Pinterest authorization failed.' });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onRefresh, onOAuthSuccessAccount]);

  const handleConnect = async () => {
    setConnecting(true);
    setFeedback(null);
    try {
      const { url } = await api.getPinterestAuthUrl();
      setDebugAuthUrl(url);
      const popup = window.open(url, 'pinterest_oauth_popup', 'width=620,height=720');
      if (!popup) {
        // Mobile browsers often block async window.open; navigate in the same tab seamlessly
        window.location.assign(url);
      }
    } catch (err) {
      setConnecting(false);
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Unable to start Pinterest OAuth.' });
    }
  };

  const handleConnectSameTab = async () => {
    setConnecting(true);
    setFeedback(null);
    try {
      const { url } = await api.getPinterestAuthUrl();
      setDebugAuthUrl(url);
      window.location.assign(url);
    } catch (err) {
      setConnecting(false);
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Unable to start Pinterest OAuth.' });
    }
  };

  const handleGenerateDebugUrl = async () => {
    setFeedback(null);
    try {
      const { url } = await api.getPinterestAuthUrl();
      setDebugAuthUrl(url);
      setShowTroubleshoot(true);
    } catch (err) {
      setShowTroubleshoot(true);
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Unable to build Pinterest OAuth URL.' });
    }
  };

  const handleCopyDebugAuthUrl = async () => {
    if (!debugAuthUrl) return;
    await navigator.clipboard.writeText(debugAuthUrl);
    setCopiedAuthUrl(true);
    setTimeout(() => setCopiedAuthUrl(false), 2000);
  };

  const handleReloadBoards = async () => {
    setLoadingBoards(true);
    setFeedback(null);
    try {
      await onRefresh(true);
      setFeedback({ type: 'success', message: 'Boards refreshed from Pinterest API v5.' });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Could not fetch boards.' });
    } finally {
      setLoadingBoards(false);
    }
  };

  const handleSaveBoard = async () => {
    const board = status?.boards.find((b) => b.id === selectedBoardId);
    if (!board) return;
    setSavingBoard(true);
    setFeedback(null);
    try {
      await api.selectPinterestBoard(board.id, board.name);
      await onRefresh(true);
      setFeedback({ type: 'success', message: `Default board set to "${board.name}".` });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Could not save board.' });
    } finally {
      setSavingBoard(false);
    }
  };

  const handleDisconnect = async () => {
    await api.disconnectPinterest();
    setSelectedBoardId('');
    setFeedback({ type: 'success', message: 'Pinterest account disconnected.' });
    await onRefresh(false);
  };

  const handleCreateBoard = async () => {
    if (!newBoardName.trim()) return;
    setCreatingBoard(true);
    setFeedback(null);
    try {
      const { board } = await api.createPinterestBoard({
        name: newBoardName.trim(),
        description: newBoardDesc.trim(),
        privacy: 'PUBLIC',
      });
      setSelectedBoardId(board.id);
      setNewBoardName('');
      setNewBoardDesc('');
      setShowCreateBoard(false);
      await onRefresh(true);
      setFeedback({ type: 'success', message: `Created board "${board.name}" and selected it as default.` });
    } catch (err) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Could not create board.' });
    } finally {
      setCreatingBoard(false);
    }
  };

  const handleCopyCallback = async () => {
    if (!status?.callbackUrl) return;
    await navigator.clipboard.writeText(status.callbackUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Account & Board Controls */}
        <section className="lg:col-span-7 rounded-xl border border-[#EAE0D8] bg-white p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EFE6DF] pb-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-[#22181C]">Pinterest OAuth & Board Selection</h2>
              <p className="mt-1 text-sm text-[#6B5860]">
                {activeAccountName ? `Workspace: ${activeAccountName} — ` : ''}
                Authorize your Pinterest Business or Creator account to publish approved 1000×1500 image pins directly via Pinterest API v5.
              </p>
            </div>
          </div>

          {feedback && (
            <div
              className={`rounded-xl border px-4 py-3 text-xs font-medium ${
                feedback.type === 'error'
                  ? 'border-[#F5C2D1] bg-[#FDF2F5] text-[#9D174D]'
                  : 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
              }`}
            >
              {feedback.message}
            </div>
          )}

          {status?.configured && status.clientIdValid === false && (
            <div className="rounded-xl border border-[#F5C2D1] bg-[#FDF2F5] px-4 py-3 text-xs font-medium text-[#9D174D]">
              {status.clientIdHint}
            </div>
          )}

          {status?.lastError && (
            <div className="rounded-xl border border-[#F5C2D1] bg-[#FDF2F5] px-4 py-3 text-xs text-[#9D174D]">
              Last API notice: {status.lastError}
            </div>
          )}

          {/* Account Card */}
          <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                {status?.profileImage ? (
                  <img
                    src={status.profileImage}
                    alt={status.username || 'Pinterest profile'}
                    referrerPolicy="no-referrer"
                    className="h-12 w-12 rounded-full border border-[#EAE0D8] object-cover"
                  />
                ) : (
                  <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[#EAE0D8] bg-white text-[#C83E6B]">
                    <Link2 className="h-5 w-5" />
                  </div>
                )}

                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#22181C]">
                    {status?.connected ? (
                      <>
                        <CheckCircle2 className="h-4 w-4 text-[#15803D]" />
                        <span>Connected{status.username ? ` as @${status.username}` : ''}</span>
                      </>
                    ) : (
                      <span>Pinterest Not Connected</span>
                    )}
                  </div>
                  <p className="text-xs text-[#6B5860]">
                    {status?.connected
                      ? `API Endpoint: ${status.apiBase}`
                      : status?.configured
                      ? status.clientIdHint || 'OAuth credentials detected. Click Connect to authorize.'
                      : 'Add PINTEREST_CLIENT_ID and PINTEREST_CLIENT_SECRET in Railway Variables (or AI Studio Secrets).'}
                  </p>
                </div>
              </div>

              {status?.connected ? (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 text-xs font-semibold text-[#6B5860] hover:text-[#B91C1C]"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  Disconnect
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={connecting || !status?.configured || status?.clientIdValid === false}
                    onClick={handleConnect}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#C83E6B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    {connecting ? 'Waiting for Pinterest...' : 'Connect Pinterest'}
                  </button>
                  <button
                    type="button"
                    disabled={connecting || !status?.configured || status?.clientIdValid === false}
                    onClick={handleConnectSameTab}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 text-xs font-semibold text-[#22181C] hover:bg-[#F5EDE6] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    Open in Same Tab
                  </button>
                </div>
              )}
            </div>

            {!status?.connected && status?.configured && (
              <div className="border-t border-[#EAE0D8] pt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B5860]">
                  <span>
                    On phone? Use <strong>Open in Same Tab</strong> after signing in at <span className="font-mono">www.pinterest.com</span> in Chrome.
                  </span>
                  <button
                    type="button"
                    onClick={() => (showTroubleshoot ? setShowTroubleshoot(false) : handleGenerateDebugUrl())}
                    className="font-semibold text-[#C83E6B] hover:underline shrink-0"
                  >
                    {showTroubleshoot ? 'Hide OAuth Link Check' : 'Verify OAuth Link'}
                  </button>
                </div>

                {showTroubleshoot && (
                  <div className="rounded-lg border border-[#EAE0D8] bg-white p-3 space-y-2 text-[11px] text-[#47383D]">
                    <div>
                      <strong>App ID:</strong> {status.clientIdHint || 'Unknown'}
                    </div>
                    <div className="break-all">
                      <strong>Redirect URI:</strong> <span className="font-mono">{status.callbackUrl}</span>
                    </div>
                    <div>
                      <strong>API Base:</strong> <span className="font-mono">{status.apiBase}</span>
                    </div>
                    {debugAuthUrl && (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-center gap-2 rounded border border-[#EAE0D8] bg-[#FAF6F2] p-2">
                          <code className="flex-1 truncate font-mono text-[10px] text-[#22181C]">{debugAuthUrl}</code>
                          <button
                            type="button"
                            onClick={handleCopyDebugAuthUrl}
                            className="inline-flex items-center gap-1 rounded border border-[#DFD2C8] bg-white px-2 py-1 text-[10px] font-semibold text-[#22181C] hover:bg-[#F5EDE6] shrink-0"
                          >
                            {copiedAuthUrl ? <Check className="h-3 w-3 text-[#15803D]" /> : <Copy className="h-3 w-3" />}
                            {copiedAuthUrl ? 'Copied' : 'Copy URL'}
                          </button>
                        </div>
                        <a
                          href={debugAuthUrl}
                          className="inline-flex items-center gap-1 font-semibold text-[#C83E6B] hover:underline"
                        >
                          Direct Pinterest Authorization Link <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Board Picker */}
          {status?.connected && (
            <div className="space-y-4 border-t border-[#EFE6DF] pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="block text-xs font-semibold text-[#22181C]">Default Destination Pinterest Board</label>
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() => setShowCreateBoard((prev) => !prev)}
                    className="text-xs font-semibold text-[#C83E6B] hover:underline"
                  >
                    {showCreateBoard ? 'Cancel New Board' : '+ New Board'}
                  </button>
                  <button
                    type="button"
                    onClick={handleReloadBoards}
                    disabled={loadingBoards}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#C83E6B] hover:underline"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingBoards ? 'animate-spin' : ''}`} />
                    Refresh Boards
                  </button>
                </div>
              </div>

              {(showCreateBoard || status.boards.length === 0) && (
                <div className="rounded-xl border border-[#EAE0D8] bg-[#FAF6F2] p-4 space-y-3">
                  <div className="text-xs font-semibold text-[#22181C]">Create a Pinterest Board</div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <input
                      type="text"
                      value={newBoardName}
                      onChange={(e) => setNewBoardName(e.target.value)}
                      placeholder="Board name (e.g., Digital Planners)"
                      className="rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                    />
                    <input
                      type="text"
                      value={newBoardDesc}
                      onChange={(e) => setNewBoardDesc(e.target.value)}
                      placeholder="Short description (optional)"
                      className="rounded-lg border border-[#DFD2C8] bg-white px-3 py-2 text-xs text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={!newBoardName.trim() || creatingBoard}
                      onClick={handleCreateBoard}
                      className="rounded-lg bg-[#C83E6B] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50"
                    >
                      {creatingBoard ? 'Creating...' : 'Create Board'}
                    </button>
                  </div>
                </div>
              )}

              {status.boards.length === 0 ? (
                <div className="rounded-lg border border-[#EAE0D8] bg-[#FCF9F6] p-3.5 text-xs text-[#6B5860]">
                  No boards found yet. Create a board above or click Refresh Boards.
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <select
                    value={selectedBoardId}
                    onChange={(e) => setSelectedBoardId(e.target.value)}
                    className="flex-1 min-w-[220px] rounded-lg border border-[#DFD2C8] bg-white px-3.5 py-2 text-sm text-[#22181C] focus:border-[#C83E6B] focus:outline-none"
                  >
                    <option value="">Select a Pinterest board...</option>
                    {status.boards.map((board) => (
                      <option key={board.id} value={board.id}>
                        {board.name} ({board.privacy} · {board.pinCount} pins)
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!selectedBoardId || savingBoard}
                    onClick={handleSaveBoard}
                    className="rounded-lg bg-[#C83E6B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B0305B] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {savingBoard ? 'Saving...' : 'Set Default Board'}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Connection Setup Guide */}
        <aside className="lg:col-span-5 rounded-xl border border-[#EAE0D8] bg-white p-6 space-y-4">
          <h3 className="font-display text-lg font-semibold text-[#22181C]">Pinterest Developer App Setup</h3>
          <p className="text-xs leading-relaxed text-[#6B5860]">
            Tokens and secrets are stored exclusively on the server. To enable live Pinterest API publishing:
          </p>

          <ol className="space-y-3 text-xs text-[#47383D] list-decimal pl-4">
            <li>
              Create an app in the{' '}
              <a
                href="https://developers.pinterest.com/apps/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-[#C83E6B] hover:underline"
              >
                Pinterest Developer Portal <ExternalLink className="h-3 w-3" />
              </a>
              .
            </li>
            <li>
              Add this exact OAuth Redirect URI to your Pinterest app settings:
              <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-[#EAE0D8] bg-[#FAF6F2] p-2">
                <code className="flex-1 truncate font-mono text-[11px] text-[#22181C]">
                  {status?.callbackUrl || 'Loading callback URL...'}
                </code>
                <button
                  type="button"
                  onClick={handleCopyCallback}
                  className="inline-flex items-center gap-1 rounded border border-[#DFD2C8] bg-white px-2 py-1 text-[11px] font-semibold text-[#22181C] hover:bg-[#F5EDE6] shrink-0"
                >
                  {copied ? <Check className="h-3 w-3 text-[#15803D]" /> : <Copy className="h-3 w-3" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </li>
            <li>
              Enable OAuth scopes: <span className="font-mono text-[11px]">boards:read, boards:write, pins:read, pins:write, user_accounts:read</span>.
            </li>
            <li>
              Set <span className="font-mono text-[11px]">PINTEREST_CLIENT_ID</span> and{' '}
              <span className="font-mono text-[11px]">PINTEREST_CLIENT_SECRET</span> in AI Studio{' '}
              <strong>Settings &gt; Secrets</strong> (or Railway Variables).
            </li>
          </ol>

          <div className="border-t border-[#EFE6DF] pt-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <img
                src="/src/assets/images/bloomcraft_app_logo_1796805695103.jpg"
                alt="BloomCraft App Logo"
                referrerPolicy="no-referrer"
                className="h-10 w-10 rounded-lg border border-[#EAE0D8] object-cover shrink-0"
              />
              <div>
                <div className="text-xs font-semibold text-[#22181C]">App Logo (512×512 PNG)</div>
                <div className="text-[11px] text-[#6B5860]">Ready for Pinterest App setup</div>
              </div>
            </div>
            <a
              href="/logo.png?download=1"
              download="bloomcraft-app-logo.png"
              className="rounded-lg border border-[#DFD2C8] bg-[#FAF6F2] px-3 py-1.5 text-xs font-semibold text-[#22181C] hover:bg-[#F2EAE2] whitespace-nowrap shrink-0"
            >
              Download PNG
            </a>
          </div>
        </aside>
      </div>
    </div>
  );
}
