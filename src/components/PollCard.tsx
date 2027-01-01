import React from 'react';
import { BarChart3, Check, Lock } from 'lucide-react';
import type { PollState } from '../types/protocol';

interface PollCardProps {
  poll: PollState;
  currentUserId: string;
  onVote: (optionIds: string[]) => void;
  onClosePoll?: () => void;
}

export const PollCard: React.FC<PollCardProps> = ({
  poll,
  currentUserId,
  onVote,
  onClosePoll,
}) => {
  const myChoices = new Set(poll.votes[currentUserId] || []);

  const counts = new Map<string, number>();
  let totalVoters = 0;
  for (const [, picks] of Object.entries(poll.votes)) {
    if (picks.length > 0) totalVoters += 1;
    for (const id of picks) {
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }

  const handleToggleOption = (optId: string) => {
    if (poll.closed) return;
    if (poll.multiSelect) {
      const next = new Set(myChoices);
      if (next.has(optId)) next.delete(optId);
      else next.add(optId);
      onVote(Array.from(next));
    } else {
      if (myChoices.has(optId)) onVote([]);
      else onVote([optId]);
    }
  };

  return (
    <div className="min-w-[235px] sm:min-w-[290px] space-y-2.5">
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--mv-text-muted)]">
          <BarChart3 className="w-3.5 h-3.5 text-[var(--mv-accent)]" />
          <span>
            {poll.closed ? 'Poll closed' : poll.multiSelect ? 'Multi-choice poll' : 'Poll'}
            {poll.anonymous ? ' · Anonymous' : ''}
          </span>
        </div>
        <div className="text-[15px] font-semibold text-[var(--mv-text)] leading-snug">
          {poll.question}
        </div>
      </div>

      <div className="space-y-1.5">
        {poll.options.map((opt) => {
          const optVotes = counts.get(opt.id) || 0;
          const pct = totalVoters > 0 ? Math.round((optVotes / totalVoters) * 100) : 0;
          const selected = myChoices.has(opt.id);
          return (
            <button
              key={opt.id}
              type="button"
              disabled={poll.closed}
              onClick={(e) => {
                e.stopPropagation();
                handleToggleOption(opt.id);
              }}
              className={`relative w-full min-h-[44px] px-3 py-2 rounded-xl border text-left overflow-hidden transition-colors ${
                selected
                  ? 'border-[var(--mv-accent)]/60 bg-[var(--mv-bg)]/90'
                  : 'border-[var(--mv-border)] bg-[var(--mv-bg)]/60 hover:border-[var(--mv-accent)]/40'
              } ${poll.closed ? 'cursor-default' : 'cursor-pointer'}`}
            >
              <div
                className={`absolute inset-y-0 left-0 transition-all duration-200 ${
                  selected ? 'bg-[var(--mv-accent-soft)]' : 'bg-[var(--mv-surface-2)]/70'
                }`}
                style={{ width: `${pct}%` }}
              />
              <div className="relative flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                      selected
                        ? 'border-[var(--mv-accent)] bg-[var(--mv-accent)] text-[var(--mv-accent-text)]'
                        : 'border-[var(--mv-text-subtle)]'
                    }`}
                  >
                    {selected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                  <span className="text-[var(--mv-text)] font-medium truncate">{opt.text}</span>
                </span>
                <span className="font-mono tabular-nums text-[11px] text-[var(--mv-text-muted)] shrink-0">
                  {pct}% · {optVotes}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-[var(--mv-text-muted)]">
        <span className="font-mono tabular-nums">
          {totalVoters} {totalVoters === 1 ? 'vote' : 'votes'}
        </span>
        {!poll.closed && poll.createdByUserId === currentUserId && onClosePoll && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClosePoll();
            }}
            className="text-[var(--mv-accent)] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <Lock className="w-3 h-3" />
            <span>Close poll</span>
          </button>
        )}
      </div>
    </div>
  );
};
