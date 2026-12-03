import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertCircle, Coins, DollarSign, Gauge, KeyRound, Loader2, LockKeyhole, Monitor,
  Moon, MoonStar, RefreshCw, ShieldCheck, Sun, UserRound,
} from 'lucide-react';
import { api } from '../api';
import { formatCost, formatTokenCount, type AuthUser, type PublicSettings, type Session, type ThemePreference } from '../types';

type Period = 'all' | '30d' | '7d';

interface AccountSnapshot {
  user: AuthUser;
  usage: { projects: number; sessions: number; memory: number };
  memory: unknown[];
}

interface AccountPanelProps {
  user: AuthUser;
  settings: PublicSettings;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  onOpenConnections: () => void;
}

const periods: { id: Period; label: string; days: number }[] = [
  { id: 'all', label: 'All time', days: 0 },
  { id: '30d', label: '30 days', days: 30 },
  { id: '7d', label: '7 days', days: 7 },
];

const themes: { id: ThemePreference; label: string; icon: typeof Monitor }[] = [
  { id: 'system', label: 'System', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'midnight', label: 'Midnight', icon: MoonStar },
];

function percent(value: number, max?: number | null): number | null {
  if (typeof max !== 'number' || max <= 0) return null;
  return Math.min(100, Math.round((value / max) * 100));
}

export default function AccountPanel({ user, settings, theme, onThemeChange, onOpenConnections }: AccountPanelProps) {
  const [account, setAccount] = useState<AccountSnapshot | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [runs, setRuns] = useState<string[]>([]);
  const [period, setPeriod] = useState<Period>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    const [accountResult, sessionsResult, runsResult] = await Promise.allSettled([
      api.getAccount(),
      api.listSessions(),
      api.activeRuns(),
    ]);
    if (accountResult.status === 'fulfilled') setAccount(accountResult.value as AccountSnapshot);
    if (sessionsResult.status === 'fulfilled') setSessions(sessionsResult.value.sessions);
    if (runsResult.status === 'fulfilled') setRuns(runsResult.value.active);
    const failures = [accountResult, sessionsResult, runsResult]
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => result.reason instanceof Error ? result.reason.message : 'Unknown request error');
    setError(failures.length ? `Some account data could not be loaded: ${failures.join(' ')}` : '');
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const filteredSessions = useMemo(() => {
    const days = periods.find((item) => item.id === period)?.days ?? 0;
    if (!days) return sessions;
    const cutoff = Date.now() - days * 86_400_000;
    return sessions.filter((session) => (session.updatedAt || session.createdAt) >= cutoff);
  }, [sessions, period]);

  const totals = useMemo(() => {
    let totalTokens = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    const modelMap = new Map<string, { name: string; tokens: number; cost: number }>();
    for (const session of filteredSessions) {
      const usage = session.usageSummary;
      if (!usage) continue;
      totalTokens += usage.totalTokens || 0;
      inputTokens += usage.inputTokens || 0;
      outputTokens += usage.outputTokens || 0;
      costUsd += usage.costUsd || 0;
      for (const model of usage.byModel || []) {
        const name = model.model || model.provider || 'Unknown model';
        const current = modelMap.get(name) || { name, tokens: 0, cost: 0 };
        current.tokens += model.totalTokens || 0;
        current.cost += model.costUsd || 0;
        modelMap.set(name, current);
      }
    }
    return {
      totalTokens,
      inputTokens,
      outputTokens,
      costUsd,
      models: [...modelMap.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 5),
    };
  }, [filteredSessions]);

  const quota = settings.modelPolicy.quotas[user.id];
  const usage = account?.usage || { projects: 0, sessions: 0, memory: 0 };
  const tokenWindows = useMemo(() => {
    const now = Date.now();
    const usedSince = (hours: number) => sessions.reduce((total, session) => {
      const timestamp = session.updatedAt || session.createdAt;
      if (timestamp < now - hours * 3_600_000) return total;
      return total + (session.usageSummary?.totalTokens || 0);
    }, 0);
    const windows = [
      { label: 'Tokens · hour', value: usedSince(1), max: quota?.maxTokensHour, tokens: true },
      { label: 'Tokens · 5 h', value: usedSince(5), max: quota?.maxTokens5h, tokens: true },
      { label: 'Tokens · day', value: usedSince(24), max: quota?.maxTokensDay, tokens: true },
      { label: 'Tokens · month', value: usedSince(30 * 24), max: quota?.maxTokensMonth, tokens: true },
    ];
    if (typeof quota?.maxTokensCustom === 'number' && typeof quota.customTokensHours === 'number') {
      windows.push({
        label: `Tokens · ${quota.customTokensHours} h`,
        value: usedSince(quota.customTokensHours),
        max: quota.maxTokensCustom,
        tokens: true,
      });
    }
    return windows;
  }, [quota, sessions]);
  const maxModelTokens = Math.max(1, ...totals.models.map((model) => model.tokens));
  const joined = user.createdAt ? new Date(user.createdAt).toLocaleDateString() : 'Local account';

  return (
    <div className="modal-body account-body" role="tabpanel" id="settings-panel-account" aria-labelledby="settings-tab-account">
      <div className="acct-hero">
        <span className="acct-avatar">{user.username.slice(0, 2).toUpperCase()}</span>
        <div className="acct-hero-copy">
          <div className="acct-hero-title">
            <strong>{account?.user.username || user.username}</strong>
            <span className={`acct-role ${user.role === 'admin' ? 'admin' : ''}`}>{user.role === 'admin' ? 'Admin' : 'Member'}</span>
          </div>
          <span>Joined {joined} · {runs.length} active {runs.length === 1 ? 'run' : 'runs'}</span>
        </div>
        <button type="button" className="btn btn-ghost acct-refresh" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} Refresh
        </button>
      </div>

      {error && (
        <div className="acct-error" role="alert">
          <AlertCircle size={14} /> <span>{error}</span>
          <button type="button" onClick={() => void load()}>Retry</button>
        </div>
      )}

      {loading && !account ? (
        <div className="acct-loading"><Loader2 size={18} className="spin" /> Loading account details…</div>
      ) : (
        <>
          <section className="acct-section">
            <div className="acct-section-head">
              <div>
                <span className="acct-eyebrow"><Activity size={13} /> Activity</span>
                <h3>Usage &amp; cost</h3>
                <p>Tokens and estimated spend from your chats.</p>
              </div>
              <div className="acct-periods" aria-label="Usage period">
                {periods.map((item) => (
                  <button key={item.id} type="button" className={period === item.id ? 'active' : ''} onClick={() => setPeriod(item.id)}>{item.label}</button>
                ))}
              </div>
            </div>
            <div className="acct-metrics">
              <div className="acct-metric primary"><span><Coins size={14} /> Tokens</span><strong>{formatTokenCount(totals.totalTokens)}</strong><small>{formatTokenCount(totals.inputTokens)} in · {formatTokenCount(totals.outputTokens)} out</small></div>
              <div className="acct-metric"><span><DollarSign size={14} /> Est. cost</span><strong>{formatCost(totals.costUsd)}</strong><small>Across {filteredSessions.length} chats</small></div>
              <div className="acct-metric"><span><Activity size={14} /> Chats</span><strong>{usage.sessions}</strong><small>{usage.projects} projects</small></div>
              <div className="acct-metric"><span><UserRound size={14} /> Memories</span><strong>{usage.memory}</strong><small>Saved context notes</small></div>
            </div>
            {totals.models.length > 0 && (
              <div className="acct-models">
                <div className="acct-subhead">Top models</div>
                {totals.models.map((model) => (
                  <div className="acct-model" key={model.name}>
                    <span className="acct-model-name" title={model.name}>{model.name}</span>
                    <span className="acct-model-bar"><span style={{ width: `${Math.max(3, Math.round((model.tokens / maxModelTokens) * 100))}%` }} /></span>
                    <strong>{formatTokenCount(model.tokens)}</strong>
                    <small>{formatCost(model.cost)}</small>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="acct-section">
            <div className="acct-section-head">
              <div>
                <span className="acct-eyebrow"><Gauge size={13} /> Limits</span>
                <h3>Limits &amp; quotas</h3>
                <p>Set by a server admin. Unset fields mean unlimited.</p>
              </div>
              {quota?.disabled && <span className="acct-disabled"><LockKeyhole size={12} /> Account disabled</span>}
            </div>
            <div className="acct-quotas">
              {([
                { label: 'Projects', value: usage.projects, max: quota?.maxProjects, tokens: false },
                { label: 'Chats', value: usage.sessions, max: quota?.maxSessions, tokens: false },
                ...tokenWindows,
              ]).map((row) => {
                const pct = percent(row.value, row.max);
                const displayValue = row.tokens ? formatTokenCount(row.value) : String(row.value);
                const displayMax = row.max == null ? '∞' : row.tokens ? formatTokenCount(row.max) : String(row.max);
                return (
                  <div className="acct-quota" key={row.label}>
                    <div className="acct-quota-top"><span>{row.label}</span><strong>{displayValue}{pct !== null ? ` / ${displayMax}` : ' / ∞'}</strong></div>
                    <div className="acct-quota-bar"><span className={pct !== null && pct >= 90 ? 'warn' : ''} style={{ width: `${pct ?? 8}%` }} /></div>
                    <small>{pct === null ? 'No limit configured' : `${pct}% used`}</small>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="acct-columns">
            <section className="acct-card">
              <div className="acct-card-head"><ShieldCheck size={15} /><h3>Security &amp; sessions</h3></div>
              <div className="acct-status-row"><span>Active agent runs</span><strong>{runs.length}</strong></div>
              <div className="acct-status-row"><span>Password</span><span className="acct-muted">Managed by admin</span></div>
              <div className="acct-status-row"><span>API keys</span><button type="button" className="acct-link" onClick={onOpenConnections}>Manage in Connections <KeyRound size={12} /></button></div>
              <div className="acct-status-row"><span>Two-factor auth</span><span className="acct-muted">Not configured</span></div>
              <p className="acct-note">This server uses local accounts. Ask an admin to reset a password if needed.</p>
            </section>
            <section className="acct-card">
              <div className="acct-card-head"><UserRound size={15} /><h3>Profile &amp; preferences</h3></div>
              <div className="acct-status-row"><span>Username</span><strong>{user.username}</strong></div>
              <div className="acct-status-row"><span>Role</span><strong>{user.role === 'admin' ? 'Administrator' : 'Member'}</strong></div>
              <div className="acct-status-row"><span>Account ID</span><code title={user.id}>{user.id.slice(0, 12)}…</code></div>
              <div className="acct-theme">
                <span>Theme</span>
                <div className="acct-theme-options">
                  {themes.map(({ id, label, icon: Icon }) => (
                    <button key={id} type="button" className={theme === id ? 'active' : ''} onClick={() => onThemeChange(id)} title={label}>
                      <Icon size={13} /> {label}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
