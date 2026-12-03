import { useMemo, useState, type FormEvent } from 'react';
import { ArrowRight, Check, Eye, EyeOff, Loader2, LockKeyhole, ShieldCheck, UserRound } from 'lucide-react';
import { api } from '../api';
import { AgentMascot } from './AgentMascot';
import type { AuthUser } from '../types';

type AuthMode = 'login' | 'register';

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

function passwordScore(value: string): number {
  let score = 0;
  if (value.length >= 8) score += 1;
  if (value.length >= 12) score += 1;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
  if (/\d/.test(value) && /[^A-Za-z0-9]/.test(value)) score += 1;
  return Math.min(score, 4);
}

export default function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const score = useMemo(() => passwordScore(password), [password]);
  const strengthLabel = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'][score];

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError('');
    setVisible(false);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    const name = username.trim();
    if (name.length < 3) {
      setError('Username must be at least 3 characters.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }
    if (mode === 'register' && password.length < 8) {
      setError('Use at least 8 characters for your password.');
      return;
    }
    setBusy(true);
    try {
      const result = mode === 'login' ? await api.login(name, password) : await api.register(name, password);
      onAuthenticated(result.user);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Authentication failed. Try again.');
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-stage">
        <div className="auth-grain" aria-hidden="true" />
        <section className="auth-card">
          <div className="auth-card-head">
            <div className="auth-orb"><AgentMascot size={74} /></div>
            <span className="auth-kicker">Agent workspace</span>
            <h1>{mode === 'login' ? 'Sign in to continue.' : 'Create your space.'}</h1>
            <p>{mode === 'login' ? 'One private place for projects, files, and work in progress.' : 'A fresh workspace for your agent. The first account becomes admin.'}</p>
          </div>

          <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
            <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => switchMode('login')}>Sign in</button>
            <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => switchMode('register')}>Create account</button>
          </div>

          <form onSubmit={submit} noValidate>
            <label className="field">
              <span><UserRound size={13} /> Username</span>
              <input
                type="text"
                value={username}
                onChange={(event) => { setUsername(event.target.value); setError(''); }}
                autoComplete="username"
                placeholder="your-name"
                autoFocus
                disabled={busy}
              />
            </label>
            <label className="field">
              <span><LockKeyhole size={13} /> Password</span>
              <span className="auth-password-wrap">
                <input
                  type={visible ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => { setPassword(event.target.value); setError(''); }}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  placeholder={mode === 'register' ? 'At least 8 characters' : '••••••••'}
                  disabled={busy}
                />
                <button type="button" className="auth-reveal" onClick={() => setVisible((current) => !current)} aria-label={visible ? 'Hide password' : 'Show password'}>
                  {visible ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </span>
            </label>

            {mode === 'register' && (
              <div className="auth-strength" aria-live="polite">
                <div className="auth-strength-track">
                  {[0, 1, 2, 3].map((step) => <span key={step} className={step < score ? 'filled' : ''} />)}
                </div>
                <span className={`auth-strength-label strength-${score}`}>{strengthLabel}</span>
              </div>
            )}

            {error && <div className="auth-error" role="alert">{error}</div>}

            <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
              {busy ? <Loader2 size={15} className="spin" /> : <ArrowRight size={15} />}
              {mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          <div className="auth-footnotes">
            <p className="auth-footnote"><Check size={12} /> Local accounts · No email required</p>
            <p className="auth-footnote"><ShieldCheck size={12} /> Self-hosted · No telemetry · Your keys</p>
          </div>
        </section>
        <p className="auth-corner-note">Agent Workspace · v1</p>
      </div>
    </div>
  );
}
