import { useState } from 'react';
import { CheckCircle2, Download, HardDriveDownload, Loader2, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  offlineReadyCount?: number;
  syncingOffline?: boolean;
  onSyncOfflinePack?: () => Promise<void>;
}

export function PWAInstallButton({
  offlineReadyCount = 0,
  syncingOffline = false,
  onSyncOfflinePack,
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, isAndroidOrTablet, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  const handlePrimaryClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        setShowGuide(true);
      }
      return;
    }
    setShowGuide(true);
  };

  if (isInstalled && !onSyncOfflinePack) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handlePrimaryClick()}
        title={isInstalled ? 'Offline Study Pack' : 'Install App on Android, Tablet or Desktop'}
        className="clay-btn-soft min-h-[38px] px-2.5 sm:px-3 py-1.5 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
      >
        {isInstalled ? (
          <HardDriveDownload className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
        ) : (
          <Download className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
        )}
        <span className="hidden md:inline">
          {isInstalled ? 'Offline Pack' : isInstallable ? 'Install App' : 'Get App'}
        </span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-3 sm:p-4 animate-fade-in overflow-y-auto">
          <div className="clay-card w-full max-w-md my-auto max-h-[85vh] overflow-y-auto p-5 sm:p-6 space-y-4 animate-panel-reveal">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl clay-inset flex items-center justify-center text-[var(--accent-indigo)] shrink-0">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-[var(--text-primary)]">
                    Install &amp; Offline Study
                  </h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Android, Tablet &amp; Desktop App
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="clay-btn-soft p-2 rounded-xl"
                aria-label="Close install guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!isInstalled && (
              <div className="clay-inset p-4 space-y-2 text-xs text-[var(--text-primary)] leading-relaxed">
                {isInstallable ? (
                  <div className="space-y-2">
                    <p className="font-semibold">
                      Your device supports instant 1-tap app installation with full-screen mode and offline access.
                    </p>
                    <button
                      type="button"
                      onClick={() => void install()}
                      className="clay-btn-primary w-full py-2.5 px-4 text-xs font-bold flex items-center justify-center gap-2"
                    >
                      <Download className="w-4 h-4" />
                      <span>Install Now</span>
                    </button>
                  </div>
                ) : isIOS ? (
                  <ol className="list-decimal list-inside space-y-1.5 font-medium">
                    <li>
                      Tap the <strong>Share</strong> icon in Safari toolbar.
                    </li>
                    <li>
                      Scroll down and tap <strong>Add to Home Screen</strong>.
                    </li>
                    <li>
                      Open from your home screen for full-screen tablet/phone study.
                    </li>
                  </ol>
                ) : (
                  <ol className="list-decimal list-inside space-y-1.5 font-medium">
                    <li>
                      {isAndroidOrTablet
                        ? 'Open browser menu (⋮) in Chrome, Edge, or Samsung Internet.'
                        : 'Click the install icon in your browser address bar or menu (⋮).'}
                    </li>
                    <li>
                      Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                    </li>
                    <li>
                      Launch anytime directly from your Android / Tablet app drawer.
                    </li>
                  </ol>
                )}
              </div>
            )}

            {onSyncOfflinePack && (
              <div className="clay-inset p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-[var(--text-primary)]">Offline Question &amp; Notes Pack</span>
                  <span className="font-mono font-bold text-[var(--accent-teal)] tabular-nums">
                    {offlineReadyCount.toLocaleString()} PYQs Cached
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Download PYQs, Formulas, Rules &amp; Short Tricks to your device so Rapid 10, Practice, Mock Tests, Concepts, and Excel export work even without internet.
                </p>
                <button
                  type="button"
                  disabled={syncingOffline}
                  onClick={() => void onSyncOfflinePack()}
                  className="clay-btn-soft w-full min-h-[42px] px-4 py-2 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {syncingOffline ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-indigo)]" />
                      <span>Downloading Offline Pack...</span>
                    </>
                  ) : offlineReadyCount > 0 ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-[var(--accent-teal)]" />
                      <span>Update Offline Pack</span>
                    </>
                  ) : (
                    <>
                      <HardDriveDownload className="w-4 h-4 text-[var(--accent-indigo)]" />
                      <span>Download Offline Study Pack</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
