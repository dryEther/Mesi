import React, { useState } from 'react';
import { Check, Copy, Square, CheckSquare } from 'lucide-react';
import { isJumboEmojiOnly } from '../data/stickers';

interface RichMessageTextProps {
  text: string;
  checklistState?: Record<number, boolean>;
  onToggleChecklist?: (itemIndex: number, checked: boolean) => void;
  highlightQuery?: string;
  textSizeClass?: string;
}

const SpoilerSpan: React.FC<{ text: string }> = ({ text }) => {
  const [revealed, setRevealed] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setRevealed((r) => !r);
      }}
      title={revealed ? 'Tap to hide spoiler' : 'Tap to reveal spoiler'}
      className={`inline px-1.5 py-0.5 rounded-md transition-colors cursor-pointer align-baseline ${
        revealed
          ? 'bg-[var(--mv-surface-2)] text-[var(--mv-text)] border border-[var(--mv-border)]'
          : 'bg-[var(--mv-border)] text-transparent select-none hover:opacity-80'
      }`}
    >
      <span className={revealed ? '' : 'blur-[5px]'}>{text}</span>
    </button>
  );
};

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);
  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await navigator.clipboard.writeText(code).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="my-1.5 rounded-xl bg-[var(--mv-code-bg)] border border-[var(--mv-border)] overflow-hidden">
      <div className="px-3 py-1.5 border-b border-[var(--mv-border)] flex items-center justify-between gap-2 text-[11px] text-[var(--mv-text-muted)]">
        <span className="font-mono uppercase tracking-wider">{lang || 'code'}</span>
        <button
          type="button"
          onClick={(e) => void handleCopy(e)}
          className="inline-flex items-center gap-1 text-[var(--mv-text-secondary)] hover:text-[var(--mv-accent)] cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-[var(--mv-success)]" />
              <span className="text-[var(--mv-success)]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3 text-xs font-mono text-[var(--mv-text)] overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
};

function highlightText(text: string, query?: string): React.ReactNode {
  const q = query?.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let idx = lower.indexOf(qLower, cursor);
  let key = 0;
  while (idx !== -1) {
    if (idx > cursor) parts.push(text.slice(cursor, idx));
    parts.push(
      <mark key={key++} className="bg-[var(--mv-accent-soft)] text-[var(--mv-text)] rounded px-0.5">
        {text.slice(idx, idx + q.length)}
      </mark>
    );
    cursor = idx + q.length;
    idx = lower.indexOf(qLower, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.length > 0 ? parts : text;
}

/**
 * Pure React inline tokenizer (zero dangerouslySetInnerHTML).
 * Supports: ||spoiler||, `inline code`, **bold**, *italic*, ~~strike~~, @mentions, safe http/https/mailto links.
 */
function renderInlineTokens(line: string, highlightQuery?: string): React.ReactNode[] {
  const pattern =
    /(\|\|[^|]+\|\||`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*|https?:\/\/[^\s<]+|mailto:[^\s<]+|@[a-zA-Z0-9._-]{2,30})/g;
  const out: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let k = 0;

  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      out.push(
        <React.Fragment key={`t_${k++}`}>
          {highlightText(line.slice(lastIndex, match.index), highlightQuery)}
        </React.Fragment>
      );
    }

    const token = match[0];
    if (token.startsWith('||') && token.endsWith('||') && token.length > 4) {
      out.push(<SpoilerSpan key={`sp_${k++}`} text={token.slice(2, -2)} />);
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      out.push(
        <code
          key={`ic_${k++}`}
          className="px-1.5 py-0.5 rounded-md bg-[var(--mv-code-bg)] border border-[var(--mv-border)] font-mono text-[13px] text-[var(--mv-accent)]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      out.push(
        <strong key={`b_${k++}`} className="font-semibold text-[var(--mv-text)]">
          {highlightText(token.slice(2, -2), highlightQuery)}
        </strong>
      );
    } else if (token.startsWith('~~') && token.endsWith('~~') && token.length > 4) {
      out.push(
        <del key={`s_${k++}`} className="line-through text-[var(--mv-text-muted)]">
          {highlightText(token.slice(2, -2), highlightQuery)}
        </del>
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      out.push(
        <em key={`i_${k++}`} className="italic">
          {highlightText(token.slice(1, -1), highlightQuery)}
        </em>
      );
    } else if (
      token.startsWith('http://') ||
      token.startsWith('https://') ||
      token.startsWith('mailto:')
    ) {
      out.push(
        <a
          key={`a_${k++}`}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="text-[var(--mv-accent)] underline decoration-[var(--mv-accent)]/50 hover:decoration-[var(--mv-accent)] break-all"
        >
          {token}
        </a>
      );
    } else if (token.startsWith('@')) {
      out.push(
        <span key={`m_${k++}`} className="text-[var(--mv-accent)] font-medium">
          {token}
        </span>
      );
    } else {
      out.push(
        <React.Fragment key={`r_${k++}`}>
          {highlightText(token, highlightQuery)}
        </React.Fragment>
      );
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < line.length) {
    out.push(
      <React.Fragment key={`end_${k++}`}>
        {highlightText(line.slice(lastIndex), highlightQuery)}
      </React.Fragment>
    );
  }
  return out;
}

export const RichMessageText: React.FC<RichMessageTextProps> = ({
  text,
  checklistState,
  onToggleChecklist,
  highlightQuery,
  textSizeClass,
}) => {
  if (!highlightQuery && isJumboEmojiOnly(text)) {
    return (
      <div className="text-4xl leading-tight tracking-wide py-0.5 select-text mv-reaction-pop">
        {text.trim()}
      </div>
    );
  }

  const blocks: React.ReactNode[] = [];
  const lines = text.split('\n');
  let i = 0;
  let checklistIdx = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block: ```lang
    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(<CodeBlock key={`cb_${i}`} lang={lang} code={codeLines.join('\n')} />);
      continue;
    }

    // Interactive checklist item: - [ ] or - [x]
    const checkMatch = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (checkMatch) {
      const itemIndex = checklistIdx++;
      const defaultChecked = checkMatch[1].toLowerCase() === 'x';
      const isChecked =
        checklistState && typeof checklistState[itemIndex] === 'boolean'
          ? checklistState[itemIndex]
          : defaultChecked;
      const itemText = checkMatch[2];
      blocks.push(
        <button
          key={`chk_${i}_${itemIndex}`}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleChecklist?.(itemIndex, !isChecked);
          }}
          className="w-full flex items-start gap-2.5 py-1 text-left group cursor-pointer"
        >
          {isChecked ? (
            <CheckSquare className="w-4 h-4 text-[var(--mv-accent)] shrink-0 mt-0.5" />
          ) : (
            <Square className="w-4 h-4 text-[var(--mv-text-muted)] group-hover:text-[var(--mv-text)] shrink-0 mt-0.5" />
          )}
          <span
            className={`${textSizeClass || 'text-[15px] leading-relaxed'} break-words ${
              isChecked ? 'line-through text-[var(--mv-text-muted)]' : 'text-[var(--mv-text)]'
            }`}
          >
            {renderInlineTokens(itemText, highlightQuery)}
          </span>
        </button>
      );
      i += 1;
      continue;
    }

    // Block quote: > text
    if (line.trimStart().startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith('> ')) {
        quoteLines.push(lines[i].trimStart().slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`qt_${i}`}
          className="my-1 px-3 py-1.5 rounded-lg bg-[var(--mv-bg)]/70 border border-[var(--mv-border)] text-sm text-[var(--mv-text-secondary)] italic space-y-0.5"
        >
          {quoteLines.map((ql, idx) => (
            <div key={idx}>{renderInlineTokens(ql, highlightQuery)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    blocks.push(
      <div key={`ln_${i}`} className="min-h-[1.3em] break-words">
        {line.length > 0 ? renderInlineTokens(line, highlightQuery) : '\u00A0'}
      </div>
    );
    i += 1;
  }

  return <div className={`${textSizeClass || 'text-[15px] leading-[1.55]'} space-y-0.5`}>{blocks}</div>;
};
