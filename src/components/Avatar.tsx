import React, { useEffect, useState } from 'react';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

interface AvatarProps {
  name: string;
  avatarDataUrl?: string;
  size?: AvatarSize;
  className?: string;
}

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: 'w-8 h-8 text-xs',
  sm: 'w-9 h-9 text-sm',
  md: 'w-10 h-10 text-sm',
  lg: 'w-11 h-11 text-sm',
  xl: 'w-14 h-14 text-lg',
  '2xl': 'w-28 h-28 text-4xl',
};

export const Avatar: React.FC<AvatarProps> = ({
  name,
  avatarDataUrl,
  size = 'md',
  className = '',
}) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [avatarDataUrl]);

  const initial = (name || '?').trim().slice(0, 1).toUpperCase() || '?';
  const showImage = Boolean(avatarDataUrl && !failed);

  return (
    <div
      className={`${SIZE_CLASSES[size]} rounded-full bg-[var(--mv-surface-2)] border border-[var(--mv-border)] overflow-hidden flex items-center justify-center font-bold text-[var(--mv-accent)] shrink-0 select-none ${className}`}
    >
      {showImage ? (
        <img
          src={avatarDataUrl}
          alt={`${name} profile photo`}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <span>{initial}</span>
      )}
    </div>
  );
};
