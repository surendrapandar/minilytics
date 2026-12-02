import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { tf, useT } from '../lib/i18n';
import { Code, CopyField } from './Copy';
import { Modal } from './Modal';

interface Grant {
  id: string;
  type: 'token' | 'app';
  name: string;
  created_at: number;
  last_used_at: number | null;
}

const CLIENTS = ['Claude', 'ChatGPT', 'Claude Code', 'Cursor', 'Other'] as const;
type Client = (typeof CLIENTS)[number];

const EXAMPLE_KEYS = ['ai.ex1', 'ai.ex2', 'ai.ex3', 'ai.ex4'];

/** Render **bold** markers in a translated string as <strong>. Unbalanced markers stay literal. */
function rich(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
      <strong key={i}>{part.slice(2, -2)}</strong>
    ) : (
      part
    ),
  );
}

function ago(ts: number | null, t: (key: string) => string) {
  if (!ts) return t('ai.neverUsed');
  const m = Math.round((Date.now() - ts) / 60_000);
  if (m < 60) return m <= 1 ? t('ai.usedJustNow') : tf('ai.usedMinAgo', { m });
  const h = Math.round(m / 60);
  if (h < 48) return tf('ai.usedHoursAgo', { h });
  return tf('ai.usedDaysAgo', { d: Math.round(h / 24) });
}

/** Connect Claude, ChatGPT, Cursor… to this Minilytics over MCP, and manage what has access. */
export function ConnectAI({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const url = `${window.location.origin}/mcp`;
  const [client, setClient] = useState<Client>('Claude');
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api<Grant[]>('/api/tokens')
      .then(setGrants)
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    if (open) load();
    else setCreated(null);
  }, [open, load]);

  async function createToken(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const r = await api<{ name: string; token: string }>('/api/tokens', { method: 'POST', json: { name: name || client } });
      setCreated(r);
      setName('');
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function revoke(g: Grant) {
    if (!window.confirm(tf('ai.disconnectConfirm', { name: g.name }))) return;
    await api(`/api/tokens/${g.id}`, { method: 'DELETE' }).catch((e) => setError((e as Error).message));
    load();
  }

  const token = created?.token ?? '<your-token>';

  return (
    <Modal open={open} onClose={onClose} title={t('sites.connectAI')} width="max-w-2xl">
      <p className="text-sm text-stone-600">{rich(t('ai.intro'))}</p>

      <label className="label mt-5">{t('ai.mcpUrl')}</label>
      <CopyField value={url} />

      <div className="tabs mt-5 flex-wrap">
        {CLIENTS.map((c) => (
          <button key={c} className={`tab ${client === c ? 'tab-active' : ''}`} onClick={() => setClient(c)}>
            {c === 'Other' ? t('ai.other') : c}
          </button>
        ))}
      </div>

      <div className="mt-4 space-y-3 text-sm text-stone-600">
        {client === 'Claude' && (
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>{rich(t('ai.claudeStep1'))}</li>
            <li>{rich(t('ai.claudeStep2'))}</li>
            <li>{rich(t('ai.claudeStep3'))}</li>
            <li>{rich(t('ai.claudeStep4'))}</li>
          </ol>
        )}
        {client === 'ChatGPT' && (
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>{rich(t('ai.chatgptStep1'))}</li>
            <li>{rich(t('ai.chatgptStep2'))}</li>
            <li>{rich(t('ai.chatgptStep3'))}</li>
          </ol>
        )}
        {client === 'Claude Code' && (
          <>
            <p>
              {t('ai.ccStep1Pre')} <code className="rounded bg-stone-100 px-1">/mcp</code> {rich(t('ai.ccStep1Post'))}
            </p>
            <Code label="terminal">{`claude mcp add --transport http minilytics ${url}`}</Code>
            <p>{t('ai.ccOrToken')}</p>
            <Code label="terminal">{`claude mcp add --transport http minilytics ${url} --header "Authorization: Bearer ${token}"`}</Code>
          </>
        )}
        {client === 'Cursor' && (
          <>
            <p>
              {t('ai.cursorAddPre')} <code className="rounded bg-stone-100 px-1">~/.cursor/mcp.json</code> {t('ai.cursorAddMid')}{' '}
              <code className="rounded bg-stone-100 px-1">.cursor/mcp.json</code>
              {t('ai.cursorAddPost')}
            </p>
            <Code label="mcp.json">{JSON.stringify({ mcpServers: { minilytics: { url } } }, null, 2)}</Code>
            <p>{t('ai.cursorOrToken')}</p>
            <Code label="mcp.json">{JSON.stringify({ mcpServers: { minilytics: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)}</Code>
          </>
        )}
        {client === 'Other' && (
          <>
            <p>{rich(t('ai.otherIntro'))}</p>
            <Code label="header">{`Authorization: Bearer ${token}`}</Code>
            <p>{t('ai.otherBridge')}</p>
            <Code label="config">
              {JSON.stringify({ mcpServers: { minilytics: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', `Authorization: Bearer ${token}`] } } }, null, 2)}
            </Code>
          </>
        )}
      </div>

      <div className="mt-5 rounded-xl bg-stone-50 p-4 text-sm">
        <div className="font-medium">{t('ai.tryAsking')}</div>
        <ul className="mt-1.5 space-y-1 text-stone-600">
          {EXAMPLE_KEYS.map((k) => (
            <li key={k}>“{t(k)}”</li>
          ))}
        </ul>
      </div>

      <div className="mt-6 border-t border-stone-100 pt-5">
        <div className="font-semibold">{t('ai.personalTokens')}</div>
        <p className="mt-1 text-sm text-stone-500">{t('ai.tokensDesc')}</p>
        <form onSubmit={createToken} className="mt-3 flex gap-2">
          <input className="input" placeholder={t('ai.tokenNamePh')} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          <button className="btn-dark shrink-0">{t('ai.createToken')}</button>
        </form>
        {created && (
          <div className="mt-3 space-y-2">
            <p className="text-sm font-medium text-emerald-700">{tf('ai.tokenCreated', { name: created.name })}</p>
            <CopyField value={created.token} />
          </div>
        )}
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      </div>

      <div className="mt-6">
        <div className="font-semibold">{t('ai.whatHasAccess')}</div>
        {grants === null ? (
          <div className="mt-3 h-12 animate-pulse rounded-xl bg-stone-100" />
        ) : grants.length === 0 ? (
          <p className="mt-2 text-sm text-stone-500">{t('ai.nothingYet')}</p>
        ) : (
          <ul className="mt-2 divide-y divide-stone-100 rounded-xl border border-stone-200">
            {grants.map((g) => (
              <li key={g.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className={`rounded-md px-1.5 py-0.5 text-xs font-medium ${g.type === 'app' ? 'bg-sky-50 text-sky-700' : 'bg-stone-100 text-stone-600'}`}>
                  {g.type === 'app' ? t('ai.badgeApp') : t('ai.badgeToken')}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">{g.name}</span>
                <span className="hidden text-xs text-stone-500 sm:inline">{ago(g.last_used_at, t)}</span>
                <button className="rounded-lg px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50" onClick={() => revoke(g)}>
                  {g.type === 'app' ? t('ai.disconnect') : t('ai.revoke')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
