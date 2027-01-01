import React, { useState } from 'react';
import { Check, Copy, Square, CheckSquare } from 'lucide-react';

interface RichMessageTextProps {
  text: string;
  checklistState?: Record<number, boolean>;
  onToggleChecklist?: (itemIndex: number, checked: boolean) => void;
  highlightQuery?: string;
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
          ? 'bg-[#171C24] text-[#F3F5F8] border border-[#232A35]'
          : 'bg-[#232A35] text-transparent select-none hover:bg-[#2C3544]'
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
    <div className="my-1.5 rounded-xl bg-[#090B0E] border border-[#232A35] overflow-hidden">
      <div className="px-3 py-1.5 border-b border-[#232A35] flex items-center justify-between gap-2 text-[11px] text-[#8C96A6]">
        <span className="font-mono uppercase tracking-wider">{lang || 'code'}</span>
        <button
          type="button"
          onClick={(e) => void handleCopy(e)}
          className="inline-flex items-center gap-1 text-[#C8D0DC] hover:text-[#E2A43B] cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-[#34C77B]" />
              <span className="text-[#34C77B]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3 text-xs font-mono text-[#E6ECF5] overflow-x-auto leading-relaxed">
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
      <mark key={key++} className="bg-[#E2A43B]/35 text-[#F3F5F8] rounded px-0.5">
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
          className="px-1.5 py-0.5 rounded-md bg-[#090B0E]/90 border border-[#232A35] font-mono text-[13px] text-[#E2A43B]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      out.push(
        <strong key={`b_${k++}`} className="font-semibold text-[#F3F5F8]">
          {highlightText(token.slice(2, -2), highlightQuery)}
        </strong>
      );
    } else if (token.startsWith('~~') && token.endsWith('~~') && token.length > 4) {
      out.push(
        <del key={`s_${k++}`} className="line-through text-[#8C96A6]">
          {highlightText(token.slice(2, -2), highlightQuery)}
        </del>
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      out.push(
        <em key={`i_${k++}`} className="italic">
          {highlightText(token.slice(1, -1), highlightQuery)}
        </em>
      );
    } else if (token.startsWith('http://') || token.startsWith('https://') || token.startsWith('mailto:')) {
      out.push(
        <a
          key={`a_${k++}`}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="text-[#E2A43B] underline decoration-[#E2A43B]/50 hover:decoration-[#E2A43B] break-all"
        >
          {token}
        </a>
      );
    } else if (token.startsWith('@')) {
      out.push(
        <span key={`m_${k++}`} className="text-[#E2A43B] font-medium">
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
}) => {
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
      if (i < lines.length) i += 1; // Skip closing fence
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
            <CheckSquare className="w-4 h-4 text-[#E2A43B] shrink-0 mt-0.5" />
          ) : (
            <Square className="w-4 h-4 text-[#8C96A6] group-hover:text-[#F3F5F8] shrink-0 mt-0.5" />
          )}
          <span
            className={`text-[15px] leading-relaxed break-words ${
              isChecked ? 'line-through text-[#8C96A6]' : 'text-[#F3F5F8]'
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
          className="my-1 px-3 py-1.5 rounded-lg bg-[#090B0E]/60 border border-[#232A35] text-sm text-[#C8D0DC] italic space-y-0.5"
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

  return <div className="text-[15px] leading-[1.55] space-y-0.5">{blocks}</div>;
};
