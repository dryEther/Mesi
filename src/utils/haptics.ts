/**
 * Tactile Web Vibration API haptics with graceful no-op fallback on unsupported devices
 * and automatic respect for `prefers-reduced-motion`.
 */

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function triggerPattern(pattern: number | number[]): boolean {
  if (prefersReducedMotion()) return false;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return false;
  }
  try {
    return navigator.vibrate(pattern);
  } catch {
    return false;
  }
}

/** Crisp light impact when opening a message action menu / bottom sheet */
export function hapticMenuOpen(): void {
  triggerPattern([12]);
}

/** Playful double-tap pop when reacting with an emoji */
export function hapticReaction(): void {
  triggerPattern([10, 26, 16]);
}

/** Confident double-lock thump when pinning an item, soft tap when unpinning */
export function hapticPin(pinning: boolean): void {
  triggerPattern(pinning ? [14, 32, 22] : [10]);
}

/** Tactile detent when a mobile swipe-to-reply crosses the trigger threshold */
export function hapticSwipeReply(): void {
  triggerPattern([14]);
}

/** Subtle light feedback for secondary selections (star, copy, jump) */
export function hapticSelection(): void {
  triggerPattern([8]);
}

/** General-purpose tactile feedback helper */
export function triggerHaptic(
  style: 'light' | 'medium' | 'heavy' | 'success' | 'warning' = 'light'
): void {
  if (style === 'success') {
    triggerPattern([10, 24, 16]);
  } else if (style === 'warning') {
    triggerPattern([18, 30, 18]);
  } else if (style === 'heavy') {
    triggerPattern([18, 28, 18]);
  } else if (style === 'medium') {
    triggerPattern([14]);
  } else {
    triggerPattern([8]);
  }
}
