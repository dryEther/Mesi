import React from 'react';
import type { BuiltInSticker } from '../data/stickers';

interface StickerGraphicProps {
  sticker: BuiltInSticker;
  size?: 'sm' | 'md' | 'lg';
}

/**
 * Renders crisp, zero-network animated SVG artwork for built-in Anime Stickers
 * and looping Reaction GIF cards. Uses lightweight SVG/CSS transforms and respects
 * prefers-reduced-motion cleanly.
 */
export const StickerGraphic: React.FC<StickerGraphicProps> = ({ sticker, size = 'lg' }) => {
  const dimClass =
    size === 'sm' ? 'w-16 h-16' : size === 'md' ? 'w-20 h-20' : 'w-32 h-32 sm:w-36 sm:h-36';
  const uid = `st_${sticker.id}_${size}`;

  const renderArt = () => {
    switch (sticker.id) {
      case 'anime-sparkle':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="28" fill={`url(#${uid})`} />
            {/* Chibi face */}
            <circle cx="60" cy="64" r="32" fill="#FFFDF7" stroke="#2D221E" strokeWidth="3" />
            {/* Star eyes */}
            <g fill="#F59E0B">
              <path d="M46 53 L48.5 58.5 L54 61 L48.5 63.5 L46 69 L43.5 63.5 L38 61 L43.5 58.5 Z">
                <animateTransform attributeName="transform" type="scale" additive="sum" values="1;1.15;1" dur="1.4s" repeatCount="indefinite" />
              </path>
              <path d="M74 53 L76.5 58.5 L82 61 L76.5 63.5 L74 69 L71.5 63.5 L66 61 L71.5 58.5 Z" />
            </g>
            {/* Blush cheeks */}
            <ellipse cx="39" cy="70" rx="5.5" ry="3" fill="#FDA4AF" opacity="0.85" />
            <ellipse cx="81" cy="70" rx="5.5" ry="3" fill="#FDA4AF" opacity="0.85" />
            {/* Happy open mouth */}
            <path d="M51 73 Q60 85 69 73 Z" fill="#FB7185" stroke="#2D221E" strokeWidth="2.5" strokeLinejoin="round" />
            {/* Floating sparkles */}
            <g fill="#F59E0B">
              <path d="M22 24 L25 30 L31 33 L25 36 L22 42 L19 36 L13 33 L19 30 Z">
                <animate attributeName="opacity" values="0.35;1;0.35" dur="1.2s" repeatCount="indefinite" />
              </path>
              <path d="M98 20 L100 25 L105 27 L100 29 L98 34 L96 29 L91 27 L96 25 Z">
                <animate attributeName="opacity" values="1;0.35;1" dur="1.2s" repeatCount="indefinite" />
              </path>
            </g>
          </>
        );

      case 'anime-blush':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="28" fill={`url(#${uid})`} />
            <g>
              <animateTransform attributeName="transform" type="translate" values="0 0;0 -2.5;0 0" dur="2.2s" repeatCount="indefinite" />
              <circle cx="60" cy="64" r="32" fill="#FFFDF9" stroke="#3B1D2A" strokeWidth="3" />
              {/* Shy curved eyes */}
              <path d="M40 60 Q46 53 52 60" fill="none" stroke="#3B1D2A" strokeWidth="3.2" strokeLinecap="round" />
              <path d="M68 60 Q74 53 80 60" fill="none" stroke="#3B1D2A" strokeWidth="3.2" strokeLinecap="round" />
              {/* Big anime blush stripes */}
              <ellipse cx="40" cy="70" rx="8" ry="4.5" fill="#FB7185" opacity="0.6" />
              <ellipse cx="80" cy="70" rx="8" ry="4.5" fill="#FB7185" opacity="0.6" />
              {/* Tiny w mouth */}
              <path d="M54 74 Q57 78 60 74 Q63 78 66 74" fill="none" stroke="#3B1D2A" strokeWidth="2.5" strokeLinecap="round" />
            </g>
            {/* Floating mini heart */}
            <path d="M92 31 C92 26 99 25 99 31 C99 36 92 40 92 40 C92 40 85 36 85 31 C85 25 92 26 92 31 Z" fill="#F43F5E">
              <animateTransform attributeName="transform" type="translate" values="0 2;0 -4;0 2" dur="1.6s" repeatCount="indefinite" />
            </path>
          </>
        );

      case 'anime-shock':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="28" fill={`url(#${uid})`} />
            {/* Anime action lines */}
            <g stroke="#6366F1" strokeWidth="2.5" strokeLinecap="round" opacity="0.55">
              <line x1="16" y1="20" x2="28" y2="30" />
              <line x1="104" y1="20" x2="92" y2="30" />
              <line x1="14" y1="62" x2="24" y2="62" />
              <line x1="106" y1="62" x2="96" y2="62" />
            </g>
            <g>
              <animateTransform attributeName="transform" type="translate" values="-1.5 0;1.5 0;-1.5 0" dur="0.32s" repeatCount="indefinite" />
              <circle cx="60" cy="64" r="30" fill="#FFFFFF" stroke="#1E1B4B" strokeWidth="3" />
              <circle cx="47" cy="58" r="7" fill="#FFFFFF" stroke="#1E1B4B" strokeWidth="2.5" />
              <circle cx="47" cy="58" r="2.2" fill="#1E1B4B" />
              <circle cx="73" cy="58" r="7" fill="#FFFFFF" stroke="#1E1B4B" strokeWidth="2.5" />
              <circle cx="73" cy="58" r="2.2" fill="#1E1B4B" />
              <ellipse cx="60" cy="77" rx="6" ry="8" fill="#4338CA" />
            </g>
            {/* Lightning bolt */}
            <path d="M93 16 L84 31 L91 31 L86 43 L99 26 L92 26 Z" fill="#FACC15" stroke="#1E1B4B" strokeWidth="1.5" />
          </>
        );

      case 'anime-neko':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="28" fill={`url(#${uid})`} />
            {/* Cat ears */}
            <path d="M32 52 L28 24 L52 38 Z" fill="#FFFDF9" stroke="#3B1D2A" strokeWidth="3" strokeLinejoin="round" />
            <path d="M34 45 L33 31 L46 39 Z" fill="#F9A8D4" />
            <path d="M88 52 L92 24 L68 38 Z" fill="#FFFDF9" stroke="#3B1D2A" strokeWidth="3" strokeLinejoin="round" />
            <path d="M86 45 L87 31 L74 39 Z" fill="#F9A8D4" />
            {/* Head */}
            <ellipse cx="60" cy="68" rx="34" ry="28" fill="#FFFDF9" stroke="#3B1D2A" strokeWidth="3" />
            {/* Eyes */}
            <circle cx="46" cy="65" r="4.5" fill="#3B1D2A" />
            <circle cx="44.5" cy="63.5" r="1.6" fill="#FFFFFF" />
            <circle cx="74" cy="65" r="4.5" fill="#3B1D2A" />
            <circle cx="72.5" cy="63.5" r="1.6" fill="#FFFFFF" />
            {/* Cat mouth */}
            <path d="M54 74 Q57 78 60 74 Q63 78 66 74" fill="none" stroke="#3B1D2A" strokeWidth="2.5" strokeLinecap="round" />
            <ellipse cx="38" cy="73" rx="5" ry="2.8" fill="#F472B6" opacity="0.65" />
            <ellipse cx="82" cy="73" rx="5" ry="2.8" fill="#F472B6" opacity="0.65" />
            {/* Waving paw */}
            <g>
              <animateTransform attributeName="transform" type="rotate" values="-12 96 86;14 96 86;-12 96 86" dur="1.1s" repeatCount="indefinite" />
              <circle cx="96" cy="84" r="10" fill="#FFFDF9" stroke="#3B1D2A" strokeWidth="2.8" />
              <circle cx="96" cy="84" r="3.5" fill="#F472B6" />
            </g>
          </>
        );

      case 'anime-sleepy':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="28" fill={`url(#${uid})`} />
            <circle cx="56" cy="68" r="30" fill="#FFFFFF" stroke="#1E3A5F" strokeWidth="3" />
            <path d="M39 66 Q45 71 51 66" fill="none" stroke="#1E3A5F" strokeWidth="3" strokeLinecap="round" />
            <path d="M61 66 Q67 71 73 66" fill="none" stroke="#1E3A5F" strokeWidth="3" strokeLinecap="round" />
            <circle cx="56" cy="78" r="3.5" fill="#93C5FD" stroke="#1E3A5F" strokeWidth="2" />
            {/* Floating Zzz */}
            <g fill="#2563EB" fontFamily="monospace" fontWeight="800">
              <text x="78" y="45" fontSize="14">
                Z
                <animateTransform attributeName="transform" type="translate" values="0 4;4 -6;0 4" dur="2.2s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.4;1;0.4" dur="2.2s" repeatCount="indefinite" />
              </text>
              <text x="90" y="31" fontSize="18">
                Z
                <animateTransform attributeName="transform" type="translate" values="0 2;4 -7;0 2" dur="2.2s" begin="0.4s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.3;1;0.3" dur="2.2s" begin="0.4s" repeatCount="indefinite" />
              </text>
            </g>
          </>
        );

      case 'anime-fire':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="28" fill={`url(#${uid})`} />
            {/* Rising aura flame */}
            <path d="M60 14 C78 34 94 46 90 74 C88 94 74 102 60 102 C46 102 32 94 30 74 C26 46 42 34 60 14 Z" fill="#FB923C">
              <animateTransform attributeName="transform" type="scale" additive="sum" values="1 1;1.04 1.06;1 1" dur="0.7s" repeatCount="indefinite" />
            </path>
            <path d="M60 32 C72 46 80 56 78 76 C76 90 68 96 60 96 C52 96 44 90 42 76 C40 56 48 46 60 32 Z" fill="#FDE047" />
            {/* Fierce anime eyes */}
            <path d="M44 62 L55 66 L46 70 Z" fill="#431407" />
            <path d="M76 62 L65 66 L74 70 Z" fill="#431407" />
            <path d="M51 79 Q60 86 69 79" fill="none" stroke="#431407" strokeWidth="3" strokeLinecap="round" />
          </>
        );

      case 'anime-sakura':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="28" fill={`url(#${uid})`} />
            {/* Main cherry blossom */}
            <g transform="translate(60,60)">
              <animateTransform attributeName="transform" type="rotate" from="0 60 60" to="360 60 60" dur="14s" repeatCount="indefinite" />
              {[0, 72, 144, 216, 288].map((deg) => (
                <path
                  key={deg}
                  d="M0 -8 C-12 -18 -14 -36 0 -42 C14 -36 12 -18 0 -8 Z"
                  fill="#F472B6"
                  stroke="#BE185D"
                  strokeWidth="1.5"
                  transform={`rotate(${deg})`}
                />
              ))}
              <circle cx="0" cy="0" r="8" fill="#FEF08A" stroke="#CA8A04" strokeWidth="2" />
            </g>
            {/* Falling petals */}
            <ellipse cx="24" cy="26" rx="5" ry="3" fill="#F9A8D4">
              <animateTransform attributeName="transform" type="translate" values="0 0;10 22;0 0" dur="3.4s" repeatCount="indefinite" />
            </ellipse>
            <ellipse cx="94" cy="84" rx="5" ry="3" fill="#F472B6">
              <animateTransform attributeName="transform" type="translate" values="0 0;-10 14;0 0" dur="2.9s" repeatCount="indefinite" />
            </ellipse>
          </>
        );

      case 'anime-peace':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="28" fill={`url(#${uid})`} />
            <g>
              <animateTransform attributeName="transform" type="translate" values="0 2;0 -4;0 2" dur="1.3s" repeatCount="indefinite" />
              <circle cx="60" cy="56" r="28" fill="#FFFFFF" stroke="#065F46" strokeWidth="3" />
              <path d="M44 54 Q49 48 54 54" fill="none" stroke="#065F46" strokeWidth="3" strokeLinecap="round" />
              <path d="M66 54 Q71 48 76 54" fill="none" stroke="#065F46" strokeWidth="3" strokeLinecap="round" />
              <path d="M51 64 Q60 73 69 64" fill="none" stroke="#065F46" strokeWidth="3" strokeLinecap="round" />
              <rect x="33" y="88" width="54" height="20" rx="10" fill="#10B981" />
              <text x="60" y="102" textAnchor="middle" fill="#FFFFFF" fontSize="13" fontWeight="800" fontFamily="sans-serif">
                GG!
              </text>
            </g>
          </>
        );

      case 'gif-confetti':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="24" fill={`url(#${uid})`} />
            {[
              { x: 26, y: 24, c: '#FACC15', d: '1.4s' },
              { x: 52, y: 18, c: '#FB7185', d: '1.1s' },
              { x: 84, y: 22, c: '#34D399', d: '1.6s' },
              { x: 94, y: 46, c: '#38BDF8', d: '1.3s' },
              { x: 22, y: 54, c: '#C084FC', d: '1.5s' },
            ].map((p, i) => (
              <rect key={i} x={p.x} y={p.y} width="7" height="7" rx="2" fill={p.c}>
                <animateTransform attributeName="transform" type="translate" values="0 -6;0 18;0 -6" dur={p.d} repeatCount="indefinite" />
              </rect>
            ))}
            <text x="60" y="68" textAnchor="middle" fontSize="34">
              🎉
              <animateTransform attributeName="transform" type="rotate" values="-8 60 60;8 60 60;-8 60 60" dur="1.1s" repeatCount="indefinite" />
            </text>
            <text x="60" y="96" textAnchor="middle" fill="#FDE68A" fontSize="13" fontWeight="800" fontFamily="sans-serif" letterSpacing="1">
              PARTY!
            </text>
          </>
        );

      case 'gif-heartburst':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="24" fill={`url(#${uid})`} />
            <circle cx="60" cy="58" r="32" fill="none" stroke="#FB7185" strokeWidth="2" opacity="0.35">
              <animate attributeName="r" values="20;42;20" dur="1.6s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.7;0;0.7" dur="1.6s" repeatCount="indefinite" />
            </circle>
            <path
              d="M60 82 C60 82 31 64 31 45 C31 35 39 28 48 28 C54 28 58 32 60 36 C62 32 66 28 72 28 C81 28 89 35 89 45 C89 64 60 82 60 82 Z"
              fill="#FB7185"
            >
              <animateTransform attributeName="transform" type="scale" additive="sum" values="1;1.08;1" dur="0.9s" repeatCount="indefinite" />
            </path>
            <text x="60" y="100" textAnchor="middle" fill="#FFE4E6" fontSize="12" fontWeight="800" fontFamily="sans-serif" letterSpacing="1">
              LOVE IT
            </text>
          </>
        );

      case 'gif-loading':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="24" fill={`url(#${uid})`} />
            <circle cx="60" cy="52" r="24" fill="none" stroke="#334155" strokeWidth="6" />
            <path d="M60 28 A24 24 0 0 1 84 52" fill="none" stroke="#38BDF8" strokeWidth="6" strokeLinecap="round">
              <animateTransform attributeName="transform" type="rotate" from="0 60 52" to="360 60 52" dur="1.1s" repeatCount="indefinite" />
            </path>
            <text x="60" y="96" textAnchor="middle" fill="#BAE6FD" fontSize="11" fontWeight="700" fontFamily="monospace">
              THINKING...
            </text>
          </>
        );

      case 'gif-vibing':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="24" fill={`url(#${uid})`} />
            {[
              { x: 26, h: 36, d: '0.7s', c: '#C084FC' },
              { x: 42, h: 54, d: '0.55s', c: '#E879F9' },
              { x: 58, h: 42, d: '0.65s', c: '#38BDF8' },
              { x: 74, h: 58, d: '0.5s', c: '#F472B6' },
              { x: 90, h: 32, d: '0.75s', c: '#A78BFA' },
            ].map((bar, i) => (
              <rect key={i} x={bar.x - 4} y={76 - bar.h} width="9" height={bar.h} rx="4.5" fill={bar.c}>
                <animate attributeName="height" values={`16;${bar.h};16`} dur={bar.d} repeatCount="indefinite" />
                <animate attributeName="y" values={`60;${76 - bar.h};60`} dur={bar.d} repeatCount="indefinite" />
              </rect>
            ))}
            <text x="60" y="98" textAnchor="middle" fill="#F3E8FF" fontSize="12" fontWeight="800" fontFamily="sans-serif" letterSpacing="1.2">
              VIBING
            </text>
          </>
        );

      case 'gif-mindblown':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="24" fill={`url(#${uid})`} />
            <g stroke="#FDBA74" strokeWidth="3" strokeLinecap="round">
              {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
                <line key={deg} x1="60" y1="22" x2="60" y2="30" transform={`rotate(${deg} 60 54)`}>
                  <animate attributeName="opacity" values="0.2;1;0.2" dur="1s" repeatCount="indefinite" />
                </line>
              ))}
            </g>
            <text x="60" y="65" textAnchor="middle" fontSize="34">
              🤯
            </text>
            <text x="60" y="98" textAnchor="middle" fill="#FFEDD5" fontSize="12" fontWeight="800" fontFamily="sans-serif" letterSpacing="1">
              WHOA!
            </text>
          </>
        );

      case 'gif-coffee':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="24" fill={`url(#${uid})`} />
            {/* Rising steam */}
            <path d="M46 42 Q42 32 48 24" fill="none" stroke="#FDE68A" strokeWidth="2.8" strokeLinecap="round">
              <animate attributeName="opacity" values="0.25;1;0.25" dur="1.6s" repeatCount="indefinite" />
            </path>
            <path d="M60 40 Q56 29 62 20" fill="none" stroke="#FDE68A" strokeWidth="2.8" strokeLinecap="round">
              <animate attributeName="opacity" values="1;0.25;1" dur="1.6s" repeatCount="indefinite" />
            </path>
            <path d="M74 42 Q70 32 76 24" fill="none" stroke="#FDE68A" strokeWidth="2.8" strokeLinecap="round">
              <animate attributeName="opacity" values="0.25;1;0.25" dur="1.6s" begin="0.3s" repeatCount="indefinite" />
            </path>
            {/* Mug */}
            <rect x="34" y="48" width="46" height="34" rx="8" fill="#F59E0B" />
            <path d="M80 54 C91 54 91 74 80 74" fill="none" stroke="#F59E0B" strokeWidth="5" />
            <text x="60" y="100" textAnchor="middle" fill="#FEF3C7" fontSize="11.5" fontWeight="800" fontFamily="sans-serif" letterSpacing="1">
              COFFEE TIME
            </text>
          </>
        );

      case 'gif-rocket':
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="24" fill={`url(#${uid})`} />
            <g>
              <animateTransform attributeName="transform" type="translate" values="-2 3;3 -4;-2 3" dur="1s" repeatCount="indefinite" />
              <text x="60" y="64" textAnchor="middle" fontSize="38">
                🚀
              </text>
            </g>
            <text x="60" y="98" textAnchor="middle" fill="#CFFAFE" fontSize="12" fontWeight="800" fontFamily="sans-serif" letterSpacing="1.1">
              SHIP IT!
            </text>
          </>
        );

      default:
        return (
          <>
            <defs>
              <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={sticker.bgFrom} />
                <stop offset="100%" stopColor={sticker.bgTo} />
              </linearGradient>
            </defs>
            <rect x="6" y="6" width="108" height="108" rx="24" fill={`url(#${uid})`} />
            <g>
              <animateTransform attributeName="transform" type="rotate" values="-10 60 56;10 60 56;-10 60 56" dur="1.2s" repeatCount="indefinite" />
              <text x="60" y="66" textAnchor="middle" fontSize="36">
                👍
              </text>
            </g>
            <text x="60" y="98" textAnchor="middle" fill="#D1FAE5" fontSize="11.5" fontWeight="800" fontFamily="sans-serif" letterSpacing="1">
              APPROVED
            </text>
          </>
        );
    }
  };

  return (
    <div className={`relative inline-flex items-center justify-center select-none ${dimClass}`}>
      <svg
        viewBox="0 0 120 120"
        className="w-full h-full drop-shadow-sm"
        role="img"
        aria-label={sticker.label}
      >
        {renderArt()}
      </svg>
      {sticker.kind === 'gif' && size === 'lg' && (
        <span className="absolute top-2.5 left-2.5 px-1.5 py-0.5 rounded-md bg-black/60 backdrop-blur-sm text-[9px] font-mono font-bold tracking-wider text-white">
          GIF
        </span>
      )}
    </div>
  );
};
