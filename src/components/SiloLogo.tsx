import React from 'react';

interface SiloLogoProps {
  className?: string;
}

/**
 * Geometric Silo brand emblem: an architectural dome-topped chamber
 * whose sealed inner vault dynamically inherits the user's chosen accent color.
 */
export const SiloLogo: React.FC<SiloLogoProps> = ({ className = 'w-7 h-7' }) => {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Outer architectural silo shell */}
      <path
        d="M14 26 A18 18 0 0 1 50 26 V50 A6 6 0 0 1 44 56 H20 A6 6 0 0 1 14 50 Z"
        stroke="currentColor"
        strokeWidth="4.2"
        strokeLinejoin="round"
      />
      {/* Sealed inner vault arch in active accent color */}
      <path
        d="M22.5 29 A9.5 9.5 0 0 1 41.5 29 V45.5 A2.5 2.5 0 0 1 39 48 H25 A2.5 2.5 0 0 1 22.5 45.5 Z"
        fill="var(--mv-accent)"
      />
      {/* Center vault aperture */}
      <circle cx="32" cy="31" r="3.6" fill="var(--mv-surface)" />
      <rect x="29.7" y="33" width="4.6" height="9.5" rx="2.3" fill="var(--mv-surface)" />
    </svg>
  );
};
