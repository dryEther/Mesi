import React, { useRef, useState } from 'react';
import { Archive, ArchiveRestore, Bell, BellOff, Pin, PinOff } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';

interface SwipeableChatRowProps {
  pinned?: boolean;
  muted?: boolean;
  archived?: boolean;
  onTogglePin: () => void;
  onToggleMute: () => void;
  onToggleArchive: () => void;
  children: React.ReactNode;
}

const ACTION_TRAY_WIDTH = 168; // 3 buttons x 56px

/**
 * Touch-friendly swipeable chat row:
 * - Swiping left on mobile smoothly reveals Pin, Mute, and Archive actions.
 * - Uses compositor-only transform so scrolling stays 60fps.
 */
export const SwipeableChatRow: React.FC<SwipeableChatRowProps> = ({
  pinned,
  muted,
  archived,
  onTogglePin,
  onToggleMute,
  onToggleArchive,
  children,
}) => {
  const [offsetX, setOffsetX] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);

  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const baseOffsetRef = useRef(0);
  const axisLockRef = useRef<'none' | 'x' | 'y'>('none');
  const hapticFiredRef = useRef(false);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    startXRef.current = e.touches[0].clientX;
    startYRef.current = e.touches[0].clientY;
    baseOffsetRef.current = isOpen ? -ACTION_TRAY_WIDTH : 0;
    axisLockRef.current = 'none';
    hapticFiredRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startXRef.current;
    const dy = e.touches[0].clientY - startYRef.current;

    if (axisLockRef.current === 'none') {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axisLockRef.current = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (axisLockRef.current === 'x') setDragging(true);
    }

    if (axisLockRef.current !== 'x') return;

    const rawNext = baseOffsetRef.current + dx;
    const clamped = Math.max(-ACTION_TRAY_WIDTH - 16, Math.min(0, rawNext));
    setOffsetX(clamped);

    if (!hapticFiredRef.current && clamped <= -ACTION_TRAY_WIDTH * 0.5 && !isOpen) {
      hapticFiredRef.current = true;
      triggerHaptic('light');
    }
  };

  const handleTouchEnd = () => {
    if (axisLockRef.current !== 'x') return;
    setDragging(false);
    axisLockRef.current = 'none';
    if (offsetX < -ACTION_TRAY_WIDTH * 0.38) {
      setOffsetX(-ACTION_TRAY_WIDTH);
      setIsOpen(true);
    } else {
      setOffsetX(0);
      setIsOpen(false);
    }
  };

  const closeAndRun = (fn: () => void) => {
    triggerHaptic('light');
    setOffsetX(0);
    setIsOpen(false);
    fn();
  };

  return (
    <div className="relative overflow-hidden rounded-2xl">
      {/* Revealed Right Action Tray (touch swipe) */}
      <div
        className="absolute inset-y-0 right-0 flex items-stretch"
        style={{ width: `${ACTION_TRAY_WIDTH}px` }}
        aria-hidden={!isOpen}
      >
        <button
          type="button"
          onClick={() => closeAndRun(onTogglePin)}
          aria-label={pinned ? 'Unpin chat' : 'Pin chat'}
          className="flex-1 flex flex-col items-center justify-center gap-1 bg-[var(--mv-accent)] text-[var(--mv-accent-text)] text-[10px] font-semibold cursor-pointer"
        >
          {pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
          <span>{pinned ? 'Unpin' : 'Pin'}</span>
        </button>
        <button
          type="button"
          onClick={() => closeAndRun(onToggleMute)}
          aria-label={muted ? 'Unmute chat' : 'Mute chat'}
          className="flex-1 flex flex-col items-center justify-center gap-1 bg-[var(--mv-surface-2)] text-[var(--mv-text)] text-[10px] font-semibold border-l border-[var(--mv-border)] cursor-pointer"
        >
          {muted ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
          <span>{muted ? 'Unmute' : 'Mute'}</span>
        </button>
        <button
          type="button"
          onClick={() => closeAndRun(onToggleArchive)}
          aria-label={archived ? 'Unarchive chat' : 'Archive chat'}
          className="flex-1 flex flex-col items-center justify-center gap-1 bg-[var(--mv-text-muted)] text-[var(--mv-bg)] text-[10px] font-semibold cursor-pointer"
        >
          {archived ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
          <span>{archived ? 'Restore' : 'Archive'}</span>
        </button>
      </div>

      {/* Foreground Sliding Row */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onClick={(e) => {
          if (isOpen) {
            e.preventDefault();
            e.stopPropagation();
            setOffsetX(0);
            setIsOpen(false);
          }
        }}
        className="relative bg-[var(--mv-surface)] group/chatrow"
        style={{
          transform: `translate3d(${offsetX}px, 0, 0)`,
          transition: dragging ? 'none' : 'transform 200ms cubic-bezier(0.16, 1, 0.3, 1)',
          touchAction: 'pan-y',
        }}
      >
        {children}

        {/* Subtle Desktop Quick-Action Strip on Hover (hidden on touch/mobile where swipe handles it) */}
        <div className="hidden lg:flex items-center gap-0.5 absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover/chatrow:opacity-100 focus-within:opacity-100 transition-opacity bg-[var(--mv-surface)]/95 backdrop-blur-sm border border-[var(--mv-border)] rounded-xl p-0.5 shadow-sm">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              closeAndRun(onTogglePin);
            }}
            title={pinned ? 'Unpin chat' : 'Pin chat'}
            aria-label={pinned ? 'Unpin chat' : 'Pin chat'}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--mv-text-muted)] hover:text-[var(--mv-accent)] hover:bg-[var(--mv-surface-hover)] cursor-pointer"
          >
            {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              closeAndRun(onToggleMute);
            }}
            title={muted ? 'Unmute notifications' : 'Mute notifications'}
            aria-label={muted ? 'Unmute notifications' : 'Mute notifications'}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] hover:bg-[var(--mv-surface-hover)] cursor-pointer"
          >
            {muted ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              closeAndRun(onToggleArchive);
            }}
            title={archived ? 'Unarchive chat' : 'Archive chat'}
            aria-label={archived ? 'Unarchive chat' : 'Archive chat'}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] hover:bg-[var(--mv-surface-hover)] cursor-pointer"
          >
            {archived ? (
              <ArchiveRestore className="w-3.5 h-3.5" />
            ) : (
              <Archive className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
