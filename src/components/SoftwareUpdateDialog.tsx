import React, {useEffect, useState} from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  isTauriRuntime,
  nativeTauriApi,
  type AppUpdateInfo,
  type NativeTauriAppInfo,
} from '../utils/tauriBridge';

interface SoftwareUpdateDialogProps {
  open: boolean;
  onClose: () => void;
}

const DEFAULT_REPO = 'Mostafa-gh-phys/DocuTrack';

export const SoftwareUpdateDialog: React.FC<SoftwareUpdateDialogProps> = ({open, onClose}) => {
  const [appInfo, setAppInfo] = useState<NativeTauriAppInfo | null>(null);
  const [repo, setRepo] = useState(DEFAULT_REPO);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isDesktopNative = isTauriRuntime();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    if (isDesktopNative) {
      void nativeTauriApi
        .getAppInfo()
        .then((info) => {
          setAppInfo(info);
          if (info.githubRepo) setRepo(info.githubRepo);
        })
        .catch(() => {});
    }
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isDesktopNative, onClose]);

  const handleCheckUpdates = async () => {
    setChecking(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      if (isDesktopNative) {
        const res = await nativeTauriApi.checkAppUpdate(repo);
        setUpdateInfo(res);
        setStatusMessage(res.message || null);
      } else {
        const edition = appInfo?.edition || '1.0.0';
        const resp = await fetch(
          `/api/updates/check?repo=${encodeURIComponent(repo)}&edition=${encodeURIComponent(edition)}`,
        );
        const data = (await resp.json()) as AppUpdateInfo & {error?: string};
        if (!resp.ok) throw new Error(data.error || 'Failed to check GitHub Releases.');
        setUpdateInfo(data);
        setStatusMessage(data.message || null);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not check for updates.');
    } finally {
      setChecking(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateInfo?.downloadUrl || !isDesktopNative) return;
    setInstalling(true);
    setErrorMessage(null);
    try {
      const res = await nativeTauriApi.installAppUpdate(
        updateInfo.downloadUrl,
        updateInfo.expectedSha256,
      );
      setStatusMessage(res.message);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed installing AppImage update.');
    } finally {
      setInstalling(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="DocuTrack Edition and Software Updates"
        className="w-full max-w-lg rounded-xl border app-border app-surface shadow-2xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b app-border flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 accent-text" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold tracking-tight">
                Edition &amp; GitHub Releases Updater
              </h2>
              <p className="text-xs opacity-65">
                {isDesktopNative
                  ? `${appInfo?.runtime || 'Rust + Tauri 2.0'} · ${appInfo?.os || 'linux'} (${appInfo?.arch || 'x86_64'})`
                  : 'Web Preview Mode · AppImage self-updates activate in desktop builds'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close updates dialog"
            className="p-1.5 rounded-lg opacity-65 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3 rounded-lg border app-border app-surface-muted p-3.5">
            <div>
              <span className="opacity-60 block">Installed Edition</span>
              <span className="font-mono font-semibold text-sm tabular-nums">
                {appInfo?.edition || '1.0.0'}
              </span>
            </div>
            <div>
              <span className="opacity-60 block">Storage Engine</span>
              <span className="font-medium text-sm">
                {isDesktopNative
                  ? `SQLite${appInfo?.ftsEnabled ? ' FTS5' : ''}`
                  : 'IndexedDB Preview'}
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="updater-repo-input" className="block font-medium opacity-80">
              GitHub Releases Repository (owner/repo)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="updater-repo-input"
                type="text"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                placeholder="Mostafa-gh-phys/DocuTrack"
                className="flex-1 px-3 py-2 rounded-lg border app-border bg-transparent font-mono text-xs"
              />
              <button
                type="button"
                disabled={checking}
                onClick={() => void handleCheckUpdates()}
                className="px-3.5 py-2 rounded-lg accent-btn font-medium flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                {checking ? 'Checking...' : 'Check Updates'}
              </button>
            </div>
          </div>

          {errorMessage && (
            <div className="p-3 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-200">
              {errorMessage}
            </div>
          )}

          {updateInfo && (
            <div className="rounded-lg border app-border app-surface-muted p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 accent-text" aria-hidden="true" />
                  {updateInfo.updateAvailable
                    ? `Edition ${updateInfo.latestEdition} Available`
                    : statusMessage || 'Up to date'}
                </span>
                {updateInfo.releaseTag && (
                  <span className="font-mono opacity-65">{updateInfo.releaseTag}</span>
                )}
              </div>

              {updateInfo.releaseNotes && (
                <p className="opacity-80 leading-relaxed whitespace-pre-line line-clamp-4">
                  {updateInfo.releaseNotes}
                </p>
              )}

              {updateInfo.expectedSha256 && (
                <p className="font-mono text-[11px] opacity-60 truncate">
                  SHA-256: {updateInfo.expectedSha256}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {updateInfo.canAutoInstall && updateInfo.downloadUrl && (
                  <button
                    type="button"
                    disabled={installing}
                    onClick={() => void handleInstallUpdate()}
                    className="px-3.5 py-2 rounded-lg accent-btn font-medium flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    {installing ? 'Verifying & Updating...' : 'Update AppImage & Relaunch'}
                  </button>
                )}

                {updateInfo.downloadUrl && !updateInfo.canAutoInstall && (
                  <a
                    href={updateInfo.downloadUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3 py-1.5 rounded-lg accent-btn font-medium inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download Linux AppImage
                  </a>
                )}

                {updateInfo.releasePageUrl && (
                  <a
                    href={updateInfo.releasePageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3 py-1.5 rounded-lg border app-border hover:bg-black/5 dark:hover:bg-white/5 inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    View Release Notes
                  </a>
                )}
              </div>
            </div>
          )}

          {statusMessage && !updateInfo && (
            <p className="opacity-75">{statusMessage}</p>
          )}
        </div>
      </div>
    </div>
  );
};
