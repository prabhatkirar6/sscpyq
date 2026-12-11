import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

interface OfflineIndicatorProps {
  offlineReadyCount?: number;
}

export function OfflineIndicator({ offlineReadyCount = 0 }: OfflineIndicatorProps) {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 right-4 sm:right-auto z-50 glass-panel rounded-2xl px-4 py-2.5 flex items-center gap-2.5 text-xs font-bold text-[var(--text-primary)] shadow-lg animate-panel-reveal"
    >
      <WifiOff className="w-4 h-4 text-[var(--accent-amber)] shrink-0" />
      <span>
        Offline Mode — Saved progress, Practice, Concepts{offlineReadyCount > 0 ? ` & ${offlineReadyCount} cached PYQs` : ''} available
      </span>
    </div>
  );
}
