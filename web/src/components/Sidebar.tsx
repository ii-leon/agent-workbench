import { useEffect, useRef, useState } from 'react';
import { ChevronDown, LogOut, MessageSquare, Plus, Search, Settings2, Trash2, UserRound, X } from 'lucide-react';
import { AgentMascot } from './AgentMascot';
import type { AuthUser, Project, Session } from '../types';

function relativeTime(value: number): string {
  const diff = Math.max(0, Date.now() - value);
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(value).toLocaleDateString();
}

interface SidebarProps {
  sessions: Session[];
  activeId: string | null;
  projects: Project[];
  activeProjectId: string;
  providerName: string;
  running: boolean;
  user: AuthUser | null;
  open: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onSwitchProject: (id: string) => void;
  onCreateProject: () => void;
  onDeleteProject: (id: string) => void;
  onSettings: () => void;
  onLogout: () => void;
}

export default function Sidebar({
  sessions,
  activeId,
  projects,
  activeProjectId,
  providerName,
  running,
  user,
  open,
  onClose,
  onSelect,
  onNew,
  onDelete,
  onSwitchProject,
  onCreateProject,
  onDeleteProject,
  onSettings,
  onLogout,
}: SidebarProps) {
  const [query, setQuery] = useState('');
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  const search = query.trim().toLowerCase();
  const visibleSessions = sessions.filter((session) =>
    session.title.toLowerCase().includes(search) || (session.code || '').toLowerCase().includes(search),
  );
  const roleLabel = user?.role === 'admin' ? 'Administrator' : 'Member';

  useEffect(() => {
    if (!open) setAccountOpen(false);
  }, [open]);

  useEffect(() => {
    if (!accountOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (accountRef.current && !accountRef.current.contains(event.target as Node)) setAccountOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [accountOpen]);

  return (
    <>
      {open && <div className="scrim sidebar-scrim" onClick={onClose} />}
      <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
        <div className="sidebar-head">
          <div className="brand">
            <div className="brand-mark"><AgentMascot size={22} /></div>
            <div className="brand-copy">
              <span className="brand-name">Agent</span>
              <span className="brand-tag">Workspace OS</span>
            </div>
          </div>
          <button type="button" className="icon-btn mobile-only sidebar-close" onClick={onClose} aria-label="Close menu"><X size={18} /></button>
        </div>

        <button type="button" className="new-chat" onClick={onNew}>
          <Plus size={16} />
          <span>New mission</span>
          <kbd>N</kbd>
        </button>

        <div className="workspace-block">
          <span className="sidebar-label">Workspace</span>
          <div className="workspace-select">
            <select
              value={activeProjectId}
              onChange={(event) => onSwitchProject(event.target.value)}
              disabled={running || !projects.length}
              aria-label="Active project"
            >
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            <button type="button" onClick={onCreateProject} disabled={running} aria-label="New project" title="New project"><Plus size={13} /></button>
            <button type="button" onClick={() => onDeleteProject(activeProjectId)} disabled={running || projects.length <= 1} aria-label="Delete project" title="Delete project"><Trash2 size={12} /></button>
          </div>
        </div>

        <div className="session-search">
          <Search size={14} />
          <input dir="auto" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a mission" aria-label="Find a conversation" />
          {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear conversation search"><X size={13} /></button>}
        </div>

        <div className="sidebar-label session-label">
          <span>Recent missions</span>
          <span className="sidebar-count">{visibleSessions.length}</span>
        </div>
        <div className="session-list">
          {visibleSessions.length === 0 && (
            <div className="session-empty"><Search size={16} />{query ? 'No matching missions' : 'No missions yet'}</div>
          )}
          {visibleSessions.map((session) => (
            <div
              key={session.id}
              className={`session-item session-card ${session.id === activeId ? 'active' : ''}`}
              onClick={() => onSelect(session.id)}
              role="button"
              tabIndex={0}
              aria-current={session.id === activeId ? 'true' : undefined}
              aria-label={`Open conversation: ${session.title}`}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') onSelect(session.id);
              }}
            >
              <div className="session-avatar"><MessageSquare size={13} /></div>
              <div className="session-body">
                <div className="session-title-row">
                  <span className="session-title" dir="auto">{session.title}</span>
                  <button
                    type="button"
                    className="session-delete"
                    aria-label="Delete conversation"
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(session.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                <div className="session-meta"><span>{relativeTime(session.updatedAt)}</span></div>
              </div>
            </div>
          ))}
        </div>

        <div className="sidebar-foot">
          <div className="account-wrap" ref={accountRef}>
            {accountOpen && (
              <div className="account-menu">
                <div className="account-menu-head">
                  <span className="account-menu-avatar"><UserRound size={16} /></span>
                  <span className="account-menu-copy">
                    <strong dir="auto">{user?.username || 'Guest'}</strong>
                    <small>{roleLabel}</small>
                  </span>
                </div>
                <div className="account-menu-divider" />
                <button type="button" onClick={() => { setAccountOpen(false); onSettings(); }}><Settings2 size={15} /> Settings</button>
                <button type="button" className="account-signout" onClick={() => { setAccountOpen(false); onLogout(); }}>
                  <LogOut size={15} /> {user ? 'Sign out' : 'Sign in'}
                </button>
              </div>
            )}
            <button
              type="button"
              className={`account-trigger ${accountOpen ? 'active' : ''}`}
              onClick={() => setAccountOpen((value) => !value)}
              aria-expanded={accountOpen}
              aria-haspopup="menu"
              title="Account and settings"
            >
              <span className="account-avatar"><UserRound size={16} /></span>
              <span className="account-copy">
                <strong dir="auto">{user?.username || 'Guest'}</strong>
                <small>{roleLabel}</small>
              </span>
              <ChevronDown size={14} className="account-chevron" />
            </button>
          </div>
          <div className="foot-provider"><span className="pulse-dot" />{providerName} connected</div>
        </div>
      </aside>
    </>
  );
}
