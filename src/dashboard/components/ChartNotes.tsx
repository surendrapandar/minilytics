import { useState } from 'react';
import { Glyph, type GlyphName } from './Glyph';
import { iconForUrl, NOTE_ICONS } from '../../shared/noteIcons';
import { api, type ChartNote } from '../lib/api';
import { useDash } from '../lib/context';
import { dayInTz, fmtDateTime } from '../lib/format';
import { Favicon } from './Icons';
import { Modal } from './Modal';

// Line icons for the notes that have no favicon (the shared list keeps emoji for the AI connector).
const NOTE_GLYPHS: Record<string, GlyphName> = { note: 'pencil', launch: 'rocket', release: 'box', email: 'mail' };

export function NoteIcon({ icon, size = 16 }: { icon: string | null; size?: number }) {
  const key = icon && Object.hasOwn(NOTE_ICONS, icon) ? icon : 'note';
  const i = NOTE_ICONS[key];
  if (i.domain) return <Favicon domain={i.domain} size={size} />;
  return (
    <span className="inline-flex shrink-0 items-center justify-center text-zinc-600" style={{ width: size, height: size }}>
      <Glyph name={NOTE_GLYPHS[key] ?? 'pencil'} size={Math.round(size * 0.9)} />
    </span>
  );
}

/** Notes on one chart bucket (or a blank form from the "+ Note" button), with a form to add another. */
export function NotesModal({
  open,
  onClose,
  notes,
  defaultDate,
  withTime,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  notes: ChartNote[];
  defaultDate: string | null;
  withTime: boolean;
  onChanged: () => void;
}) {
  const { site, shared } = useDash();
  const [date, setDate] = useState(defaultDate ?? dayInTz(Date.now(), site.timezone));
  const [time, setTime] = useState('');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [icon, setIcon] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = icon ?? iconForUrl(url) ?? 'note';

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/sites/${site.id}/notes`, {
        method: 'POST',
        json: { date, time: withTime && time ? time : undefined, text, url: url.trim() || null, icon: shown === 'note' ? null : shown },
      });
      setText('');
      setUrl('');
      setIcon(null);
      onChanged();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirm('Delete this note?')) return;
    try {
      await api(`/api/sites/${site.id}/notes/${id}`, { method: 'DELETE' });
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={notes.length ? 'Notes' : 'Add a note'} width="max-w-md">
      {notes.length > 0 && (
        <ul className={`space-y-2 ${shared ? '' : 'mb-5'}`}>
          {notes.map((n) => (
            <li key={n.id} className="flex items-start gap-3 rounded-lg border border-zinc-100 p-3">
              <NoteIcon icon={n.icon} size={18} />
              <div className="min-w-0 flex-1">
                <div className="whitespace-pre-wrap break-words text-sm text-zinc-900">{n.text}</div>
                <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-zinc-500">
                  <span>{fmtDateTime(n.ts, site.timezone)}</span>
                  {n.url && (
                    <a className="truncate text-indigo-600 hover:underline" href={n.url} target="_blank" rel="noopener noreferrer">
                      {n.url.replace(/^https?:\/\/(www\.)?/, '')}
                    </a>
                  )}
                </div>
              </div>
              {!shared && (
                <button className="text-xs text-zinc-400 hover:text-red-500" onClick={() => remove(n.id)} aria-label="Delete note">
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!shared && <form onSubmit={add} className="space-y-3">
        <div className="flex gap-2">
          <label className="flex-1 text-xs font-medium text-zinc-600">
            Date
            <input type="date" required className="input mt-1" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          {withTime && (
            <label className="w-28 text-xs font-medium text-zinc-600">
              Time
              <input type="time" className="input mt-1" value={time} onChange={(e) => setTime(e.target.value)} />
            </label>
          )}
        </div>
        <label className="block text-xs font-medium text-zinc-600">
          Note
          <textarea
            required
            maxLength={280}
            rows={2}
            className="input mt-1 resize-none"
            placeholder="Launched on Product Hunt"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <label className="block text-xs font-medium text-zinc-600">
          Link <span className="font-normal text-zinc-400">(optional, e.g. your post)</span>
          <input type="url" className="input mt-1" placeholder="https://x.com/you/status/…" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <div>
          <div className="text-xs font-medium text-zinc-600">Icon</div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {Object.entries(NOTE_ICONS).map(([key, i]) => (
              <button
                type="button"
                key={key}
                title={i.label}
                aria-label={i.label}
                aria-pressed={shown === key}
                onClick={() => setIcon(key)}
                className={`flex h-8 w-8 items-center justify-center rounded-lg border transition ${
                  shown === key ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/10' : 'border-zinc-200 hover:bg-zinc-50'
                }`}
              >
                <NoteIcon icon={key} size={16} />
              </button>
            ))}
          </div>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-dark" disabled={busy || !text.trim()}>
            {busy ? 'Saving…' : 'Add note'}
          </button>
        </div>
      </form>}
    </Modal>
  );
}
