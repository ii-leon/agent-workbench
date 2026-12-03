import { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, Loader2, PlugZap, Save, Shield, ShieldCheck, Trash2, Users, X } from 'lucide-react';
import { api } from '../api';
import type { AdminUser } from '../types';

interface Props {
  onClose: () => void;
}

interface GmailConfig {
  configured: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  updatedAt?: string;
}

interface GmailStatus {
  connected: boolean;
  email?: string;
}

const EMPTY_CONFIG: GmailConfig = { configured: false, clientId: '', clientSecret: '', redirectUri: '' };

export default function AdminPanel({ onClose }: Props) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [error, setError] = useState('');
  const [gmailConfig, setGmailConfig] = useState<GmailConfig>(EMPTY_CONFIG);
  const [gmailStatus, setGmailStatus] = useState<GmailStatus>({ connected: false });
  const [secretDraft, setSecretDraft] = useState('');
  const [revealSecret, setRevealSecret] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testingGmail, setTestingGmail] = useState(false);
  const [gmailError, setGmailError] = useState('');
  const [gmailInfo, setGmailInfo] = useState('');

  const load = async () => {
    try {
      const result = await api.adminUsers();
      setUsers(result.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const loadGmail = async () => {
    const [config, status] = await Promise.all([api.gmailOAuthConfig(), api.gmailConnection()]);
    setGmailConfig(config);
    setGmailStatus(status);
  };

  useEffect(() => {
    void load();
    void loadGmail().catch((err) => setGmailError(err instanceof Error ? err.message : String(err)));
  }, []);

  const remove = async (id: string) => {
    try {
      await api.adminDeleteUser(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const saveConfig = async () => {
    setGmailError('');
    setGmailInfo('');
    setSavingConfig(true);
    try {
      const config = await api.saveGmailOAuthConfig(gmailConfig.clientId, secretDraft);
      setGmailConfig(config);
      setSecretDraft('');
      setGmailInfo('Gmail OAuth settings saved.');
    } catch (err) {
      setGmailError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const clearConfig = async () => {
    setGmailError('');
    setGmailInfo('');
    try {
      await api.clearGmailOAuthConfig();
      setGmailConfig(EMPTY_CONFIG);
      setSecretDraft('');
      setRevealSecret(false);
      setGmailInfo('OAuth settings cleared.');
    } catch (err) {
      setGmailError(err instanceof Error ? err.message : String(err));
    }
  };

  const testGmail = async () => {
    setGmailError('');
    setGmailInfo('');
    setTestingGmail(true);
    try {
      const result = await api.testGmailConnection();
      setGmailStatus({ connected: true, email: result.email });
      setGmailInfo(result.email ? `Gmail works: ${result.email}` : 'Gmail works.');
    } catch (err) {
      setGmailError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingGmail(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal user-panel" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <div><h2><Users size={17} /> Account management</h2><p>Each user has a separate workspace, keys, and projects.</p></div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {error && <div className="auth-error" dir="auto">{error}</div>}

        <section className="oauth-panel admin-oauth">
          <div className="section-label"><ShieldCheck size={14} /> Gmail OAuth · admin only</div>
          <div className="oauth-status">
            {gmailStatus.connected ? (
              <><Check size={13} /> Connected as <b>{gmailStatus.email || 'Google account'}</b></>
            ) : (
              <>Not connected</>
            )}
          </div>
          <label className="field">
            <span>Redirect URI</span>
            <input value={gmailConfig.redirectUri} readOnly autoComplete="off" />
          </label>
          <label className="field">
            <span>Google Client ID</span>
            <input
              value={gmailConfig.clientId}
              onChange={(event) => setGmailConfig((prev) => ({ ...prev, clientId: event.target.value }))}
              placeholder="xxxx.apps.googleusercontent.com"
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span>Client Secret · hidden</span>
            <div className="input-with-action">
              <input
                type={revealSecret ? 'text' : 'password'}
                value={secretDraft || (revealSecret ? gmailConfig.clientSecret : '')}
                onChange={(event) => setSecretDraft(event.target.value)}
                placeholder={gmailConfig.clientSecret || 'Enter Client Secret'}
                autoComplete="off"
              />
              <button type="button" className="input-action" onClick={() => setRevealSecret((value) => !value)} aria-label={revealSecret ? 'Hide secret' : 'Reveal secret'}>
                {revealSecret ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </label>
          <small className="muted">Leave blank to keep the saved value. Never share the secret in chat.</small>
          {gmailError && <div className="test-result bad"><Shield size={13} /> {gmailError}</div>}
          {gmailInfo && <div className="test-result ok"><Check size={13} /> {gmailInfo}</div>}
          <div className="oauth-actions">
            <button type="button" className="btn btn-subtle btn-tiny" onClick={() => void saveConfig()} disabled={savingConfig}>
              {savingConfig ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save
            </button>
            {gmailConfig.configured && <button type="button" className="btn btn-ghost btn-tiny" onClick={() => void clearConfig()}>Clear</button>}
            <button type="button" className="btn btn-primary btn-tiny" onClick={() => void testGmail()} disabled={testingGmail || !gmailStatus.connected}>
              {testingGmail ? <Loader2 size={13} className="spin" /> : <PlugZap size={13} />} Test connection
            </button>
          </div>
        </section>

        <div className="admin-list">
          {users.map((user) => (
            <div className="admin-user" key={user.id}>
              <div className="admin-user-main">
                <strong>{user.username}</strong>
                {user.role === 'admin' && <span className="key-badge active"><Shield size={10} /> admin</span>}
              </div>
              <small>{user.usage.projects} projects · {user.usage.sessions} chats · {user.usage.memory} memories</small>
              <button type="button" className="input-action danger" onClick={() => void remove(user.id)} aria-label={`Delete ${user.username}`}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
