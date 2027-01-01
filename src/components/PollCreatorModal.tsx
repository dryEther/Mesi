import React, { useState } from 'react';
import { BarChart3, Plus, Trash2, X } from 'lucide-react';

interface PollCreatorModalProps {
  onCreatePoll: (params: {
    question: string;
    options: string[];
    multiSelect: boolean;
    anonymous: boolean;
  }) => Promise<void>;
  onClose: () => void;
}

export const PollCreatorModal: React.FC<PollCreatorModalProps> = ({
  onCreatePoll,
  onClose,
}) => {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [multiSelect, setMultiSelect] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAddOption = () => {
    if (options.length >= 8) return;
    setOptions((prev) => [...prev, '']);
  };

  const handleRemoveOption = (idx: number) => {
    if (options.length <= 2) return;
    setOptions((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    const validOpts = options.map((o) => o.trim()).filter(Boolean);
    if (!q) {
      setError('Enter a poll question.');
      return;
    }
    if (validOpts.length < 2) {
      setError('Provide at least two answer options.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onCreatePoll({ question: q, options: validOpts, multiSelect, anonymous });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create poll.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#11151B] border border-[#232A35] p-5 space-y-4 max-h-[88dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-[#E2A43B]" />
            <h2 className="text-base font-semibold text-[#F3F5F8]">New Encrypted Poll</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#171C24] flex items-center justify-center text-[#8C96A6] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#8C96A6]">Question</label>
            <input
              type="text"
              autoFocus
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Where should we meet tonight?"
              maxLength={180}
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-sm text-[#F3F5F8] placeholder:text-[#5B6575]"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-[#8C96A6]">Options</label>
              {options.length < 8 && (
                <button
                  type="button"
                  onClick={handleAddOption}
                  className="text-xs text-[#E2A43B] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add option</span>
                </button>
              )}
            </div>

            {options.map((opt, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  type="text"
                  value={opt}
                  onChange={(e) =>
                    setOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                  }
                  placeholder={`Option ${idx + 1}`}
                  maxLength={100}
                  className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#090B0E] border border-[#232A35] focus:border-[#E2A43B] outline-none text-sm text-[#F3F5F8] placeholder:text-[#5B6575]"
                />
                {options.length > 2 && (
                  <button
                    type="button"
                    onClick={() => handleRemoveOption(idx)}
                    className="min-h-[42px] min-w-[42px] rounded-xl hover:bg-[#171C24] text-[#8C96A6] hover:text-[#E85D5D] flex items-center justify-center cursor-pointer"
                    aria-label={`Remove option ${idx + 1}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={() => setMultiSelect((v) => !v)}
              className={`min-h-[42px] px-3 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                multiSelect
                  ? 'bg-[#171C24] border-[#E2A43B]/60 text-[#E2A43B]'
                  : 'bg-[#090B0E] border-[#232A35] text-[#8C96A6]'
              }`}
            >
              Multiple answers: {multiSelect ? 'On' : 'Off'}
            </button>
            <button
              type="button"
              onClick={() => setAnonymous((v) => !v)}
              className={`min-h-[42px] px-3 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                anonymous
                  ? 'bg-[#171C24] border-[#E2A43B]/60 text-[#E2A43B]'
                  : 'bg-[#090B0E] border-[#232A35] text-[#8C96A6]'
              }`}
            >
              Anonymous: {anonymous ? 'On' : 'Off'}
            </button>
          </div>

          {error && <div className="text-xs text-[#F8A5A5]">{error}</div>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[48px] rounded-xl bg-[#E2A43B] hover:bg-[#EDA93E] text-[#090B0E] text-sm font-semibold cursor-pointer disabled:opacity-50"
          >
            {submitting ? 'Encrypting Poll...' : 'Send Encrypted Poll'}
          </button>
        </form>
      </div>
    </div>
  );
};
