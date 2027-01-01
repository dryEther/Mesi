import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  FolderSync,
  HelpCircle,
  Lock,
  MessageSquare,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';

export type HelpQuickAction = 'vault-pin' | 'backups' | 'link-device';

interface HelpGuideModalProps {
  onClose: () => void;
  onQuickAction?: (action: HelpQuickAction) => void;
}

interface GuideArticle {
  id: string;
  category: string;
  title: string;
  summary: string;
  steps: string[];
  tip?: string;
  action?: { id: HelpQuickAction; label: string };
}

const GUIDE_ARTICLES: GuideArticle[] = [
  {
    id: 'getting-started',
    category: 'Getting Started',
    title: 'How MeshVault keeps your messages private',
    summary:
      'Every message, voice note, photo, and group chat is locked on your device before it leaves. Only you and the people you message can read them.',
    steps: [
      'Your account lives on your own device using a unique 12-word recovery phrase — no email or phone number is required.',
      'To add someone, tap the + button in Chats and share your QR code or private invite link.',
      'Want to check that nobody is listening in? Open a chat, tap the top menu, and compare your Security Code with your friend in person or over a call.',
    ],
    tip: 'Your account is private by default so strangers cannot find or spam you unless you turn on Username Search in Settings.',
  },
  {
    id: 'everyday-messaging',
    category: 'Messaging Tips',
    title: 'Voice notes, swipe to reply, polls, and secret tools',
    summary:
      'Use quick mobile gestures and privacy tools inside any 1-on-1 chat, private group, or your personal Saved Vault.',
    steps: [
      'Swipe right on any message bubble to reply right away, or double-tap a message to react with ❤️.',
      'Tap the microphone button to record a voice note with a live waveform. You can preview before sending and play back at 1x, 1.5x, or 2x speed.',
      'Tap the + icon next to the text box to send photos/files, create private Polls, send Silent Whispers (no sound), set View-Once secrets (press & hold to read, then erased), or schedule messages for later.',
      'Tap the timer icon in a chat header to turn on disappearing messages (30 seconds up to 7 days).',
      'Use formatting right in your text: **bold**, *italic*, ~~strikethrough~~, ||hidden spoilers||, code blocks, and interactive - [ ] checklists.',
    ],
    tip: 'Use Saved Vault at the top of your Chats list as your private encrypted notebook for passwords, lists, and files.',
  },
  {
    id: 'theft-protection',
    category: 'Security & Theft Protection',
    title: 'Protect your messages if your phone is lost or stolen',
    summary:
      'Setting a Vault PIN locks the encryption key that protects your locally stored messages so nobody can read them — even if they steal your phone or inspect device storage.',
    steps: [
      'Open Settings -> Vault PIN & Theft Protection and tap Set PIN.',
      'Choose a Vault PIN (4+ digits or a passphrase) and pick how fast MeshVault should auto-lock when idle or hidden.',
      'Once enabled, locking or closing MeshVault clears your decryption key from memory immediately. Everything stored on the device stays scrambled until you type your PIN.',
      'Optional Emergency Wipe PIN: Set a second decoy PIN. If anyone ever forces you to unlock MeshVault, entering the Emergency Wipe PIN silently erases all local chats and opens a clean, empty app.',
    ],
    tip: 'Always write down your 12-word recovery phrase before enabling an Emergency Wipe PIN so you can restore your account later on a safe device.',
    action: { id: 'vault-pin', label: 'Set Up Vault PIN' },
  },
  {
    id: 'folder-backups',
    category: 'Backups & Storage',
    title: 'Automatic encrypted backups to your own folder',
    summary:
      'Keep rolling encrypted backup files (.mvault) automatically saved in any folder on your computer or phone — including folders synced by Google Drive, iCloud Drive, OneDrive, or Syncthing.',
    steps: [
      'Open Settings -> Encrypted Backups and tap Choose Backup Folder.',
      'Select any folder you want MeshVault to save backups into and pick your schedule (Every 6 hours, Daily, or Weekly).',
      'MeshVault automatically encrypts your chats, contacts, and groups into timestamped .mvault files and keeps the latest copies while removing older ones automatically.',
      'By default, backups unlock automatically with your account’s 12-word recovery phrase so you never have to remember an extra password. You can also set a custom backup password if you prefer.',
      'Using iPhone / Safari? Mobile Safari does not let web apps write directly to folders yet — tap Save Backup File anytime and MeshVault will gently remind you when a backup is due.',
    ],
    action: { id: 'backups', label: 'Open Backup Settings' },
  },
  {
    id: 'multi-device',
    category: 'Multiple Devices',
    title: 'Reinstalling the app or signing in on another device',
    summary:
      'If you delete and reinstall MeshVault—or add a second phone or laptop—you can sign right back into your exact account using your 12-word recovery phrase, a .mvault backup file, or a QR code.',
    steps: [
      'Deleted & reinstalled on your only device (12-Word Phrase): Tap Sign In -> 12 Words, enter your @username and 12-word recovery phrase. Your keys re-derive locally, the relay verifies your public key matches @username, and your encrypted contact list restores automatically.',
      'Restore full chat history from a backup file: Tap Sign In -> Backup, pick your latest .mvault file, and enter its password (or 12 words) to restore your account, contacts, groups, and chat history in one step.',
      'Adding a second device (Scan QR): On your already signed-in device, open Settings -> Link Another Device, then scan the temporary QR code and enter the 6-digit code.',
      'How the relay knows your username is taken: The relay keeps a minimal public directory table mapping @username to your public keys and device mailbox IDs so nobody else can claim your handle. It never stores your 12-word phrase, private keys, or readable messages.',
    ],
    tip: 'Always save your 12-word recovery phrase (shown when you create your account and available in Settings) plus turn on automatic folder backups so reinstalling is always effortless.',
    action: { id: 'link-device', label: 'Link Another Device Now' },
  },
  {
    id: 'groups',
    category: 'Private Groups',
    title: 'Encrypted group chats & mentions',
    summary:
      'Create private group chats with friends, family, or coworkers — even if members use different private servers.',
    steps: [
      'Tap the Group button in the top bar, give your group a name, and pick contacts to include.',
      'Type @ inside a group chat to mention someone cleanly.',
      'Tap the group name at the top to rename the group, mute alerts, add new people, or remove members. Whenever membership changes, group encryption keys automatically refresh.',
    ],
  },
  {
    id: 'troubleshooting',
    category: 'Troubleshooting & FAQ',
    title: 'Common questions & quick fixes',
    summary: 'Quick answers if notifications, file downloads, or backups need attention.',
    steps: [
      'Not getting alerts when the app is closed? Install MeshVault to your Home Screen first, then turn on Push Notifications in Settings.',
      'Forgot your Vault PIN? Because your local data is truly locked with your PIN, nobody can bypass it. Wipe the app, sign back in with your 12-word recovery phrase, and import your latest .mvault backup.',
      'Backup folder asks for permission after restarting? Browsers sometimes require one tap after a reboot — just tap Allow Backup Folder in Settings to resume automatic saves.',
      'Want your own private family or team server? Open Settings -> Advanced -> Server & Self-Hosting to connect to a private server URL.',
    ],
  },
];

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  'Getting Started': <Sparkles className="w-4 h-4 text-[var(--mv-accent)]" />,
  'Messaging Tips': <MessageSquare className="w-4 h-4 text-[var(--mv-accent)]" />,
  'Security & Theft Protection': <Lock className="w-4 h-4 text-[var(--mv-success)]" />,
  'Backups & Storage': <FolderSync className="w-4 h-4 text-[var(--mv-accent)]" />,
  'Multiple Devices': <Smartphone className="w-4 h-4 text-[var(--mv-accent)]" />,
  'Private Groups': <ShieldCheck className="w-4 h-4 text-[var(--mv-accent)]" />,
  'Troubleshooting & FAQ': <HelpCircle className="w-4 h-4 text-[var(--mv-text-muted)]" />,
};

export const HelpGuideModal: React.FC<HelpGuideModalProps> = ({ onClose, onQuickAction }) => {
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>('getting-started');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return GUIDE_ARTICLES;
    return GUIDE_ARTICLES.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        a.summary.toLowerCase().includes(q) ||
        a.steps.some((s) => s.toLowerCase().includes(q)) ||
        (a.tip && a.tip.toLowerCase().includes(q))
    );
  }, [query]);

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--mv-scrim)] backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-2xl h-[92dvh] sm:h-auto sm:max-h-[86dvh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[var(--mv-surface)] border border-[var(--mv-border)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Handle + Header */}
        <div className="px-5 pt-3 pb-4 border-b border-[var(--mv-border)] space-y-3 shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-[var(--mv-border)] mx-auto sm:hidden" />
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[var(--mv-accent-soft)] flex items-center justify-center shrink-0">
                <BookOpen className="w-4 h-4 text-[var(--mv-accent)]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-[var(--mv-text)] truncate">
                  MeshVault User Guide
                </h2>
                <p className="text-xs text-[var(--mv-text-muted)] truncate">
                  Plain-English help for everyday privacy, backups &amp; devices
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close guide"
              className="min-h-[44px] min-w-[44px] rounded-xl hover:bg-[var(--mv-surface-2)] flex items-center justify-center text-[var(--mv-text-muted)] cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-[var(--mv-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search help topics (e.g. stolen phone, backup, QR, wipe)…"
              className="w-full min-h-[44px] pl-10 pr-9 rounded-xl bg-[var(--mv-bg)] border border-[var(--mv-border)] focus:border-[var(--mv-accent)] outline-none text-sm text-[var(--mv-text)] placeholder:text-[var(--mv-text-subtle)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--mv-text-muted)] hover:text-[var(--mv-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Chapters */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-2.5 pb-safe">
          {filtered.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm font-medium text-[var(--mv-text)]">No matching topics</p>
              <p className="text-xs text-[var(--mv-text-muted)]">
                Try searching for PIN, backup, QR code, group, or disappearing.
              </p>
            </div>
          ) : (
            filtered.map((article) => {
              const expanded = Boolean(query.trim()) || openId === article.id;
              return (
                <section
                  key={article.id}
                  className="rounded-2xl bg-[var(--mv-bg)] border border-[var(--mv-border)] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setOpenId(expanded && !query.trim() ? null : article.id)}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--mv-surface-2)]/60 transition-colors cursor-pointer"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="mt-0.5 shrink-0">
                        {CATEGORY_ICONS[article.category] || (
                          <BookOpen className="w-4 h-4 text-[var(--mv-accent)]" />
                        )}
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-[11px] font-medium text-[var(--mv-text-muted)]">
                          {article.category}
                        </div>
                        <div className="text-sm font-semibold text-[var(--mv-text)] leading-snug">
                          {article.title}
                        </div>
                      </div>
                    </div>
                    {expanded ? (
                      <ChevronUp className="w-4 h-4 text-[var(--mv-text-muted)] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[var(--mv-text-muted)] shrink-0" />
                    )}
                  </button>

                  {expanded && (
                    <div className="px-4 pb-4 pt-1 border-t border-[var(--mv-border)]/70 space-y-3 text-xs leading-relaxed">
                      <p className="text-[var(--mv-text-secondary)]">{article.summary}</p>

                      <ul className="space-y-2 text-[var(--mv-text)]">
                        {article.steps.map((step, idx) => (
                          <li key={idx} className="flex items-start gap-2.5">
                            <span className="w-5 h-5 rounded-full bg-[var(--mv-surface-2)] text-[var(--mv-accent)] font-mono text-[11px] font-semibold flex items-center justify-center shrink-0 mt-0.5">
                              {idx + 1}
                            </span>
                            <span className="flex-1 text-[var(--mv-text-secondary)]">{step}</span>
                          </li>
                        ))}
                      </ul>

                      {article.tip && (
                        <div className="p-3 rounded-xl bg-[var(--mv-surface)] border border-[var(--mv-border)] text-[11px] text-[var(--mv-text-muted)]">
                          <strong className="text-[var(--mv-text)]">Good to know: </strong>
                          {article.tip}
                        </div>
                      )}

                      {article.action && onQuickAction && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onQuickAction(article.action!.id);
                          }}
                          className="min-h-[42px] px-4 rounded-xl bg-[var(--mv-accent)] hover:bg-[var(--mv-accent-hover)] text-[var(--mv-accent-text)] font-semibold text-xs inline-flex items-center gap-2 transition active:scale-[0.98] cursor-pointer"
                        >
                          <span>{article.action.label}</span>
                        </button>
                      )}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
