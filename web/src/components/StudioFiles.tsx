import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Download,
  FileArchive,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  Search,
} from 'lucide-react';
import { api } from '../api';
import { imageName, isImagePath } from '../images';
import type { TreeEntry } from '../types';

interface StudioFilesProps {
  selectedFile: string;
  onSelectFile: (path: string) => void;
  onToast?: (message: string) => void;
}

type Detail = { path: string; content?: string; error?: string; loading?: boolean; image?: boolean; directory?: boolean };
type Row = { entry: TreeEntry; depth: number };

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.json', '.html', '.css', '.scss', '.py', '.rb', '.go', '.rs', '.java', '.c', '.cpp', '.h', '.sh', '.sql', '.md', '.yml', '.yaml', '.toml', '.env', '.php', '.swift', '.kt']);
const ARCHIVE_EXTENSIONS = new Set(['.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar']);

function extension(path: string): string {
  const clean = path.split(/[?#]/, 1)[0];
  return clean.slice(clean.lastIndexOf('.')).toLowerCase();
}

function formatSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function kindLabel(entry: TreeEntry): string {
  if (entry.type === 'dir') return 'File folder';
  const ext = extension(entry.name);
  if (isImagePath(entry.name)) return `${ext.slice(1).toUpperCase()} image`;
  if (ARCHIVE_EXTENSIONS.has(ext)) return 'Compressed folder';
  if (CODE_EXTENSIONS.has(ext)) return `${ext.slice(1).toUpperCase()} file`;
  if (!ext) return 'File';
  return `${ext.slice(1).toUpperCase()} file`;
}

function FileGlyph({ entry, expanded }: { entry: TreeEntry; expanded: boolean }) {
  if (entry.type === 'dir') return expanded ? <FolderOpen size={14} /> : <Folder size={14} />;
  if (isImagePath(entry.name)) return <ImageIcon size={14} />;
  if (ARCHIVE_EXTENSIONS.has(extension(entry.name))) return <FileArchive size={14} />;
  if (CODE_EXTENSIONS.has(extension(entry.name))) return <FileCode2 size={14} />;
  return <FileText size={14} />;
}

function matches(entry: TreeEntry, query: string): boolean {
  if (!query) return true;
  if (entry.name.toLowerCase().includes(query) || entry.path.toLowerCase().includes(query)) return true;
  return entry.children?.some((child) => matches(child, query)) ?? false;
}

function collectRows(entries: TreeEntry[], depth: number, expanded: Record<string, boolean>, query: string): Row[] {
  const rows: Row[] = [];
  for (const entry of entries) {
    if (!matches(entry, query)) continue;
    rows.push({ entry, depth });
    if (entry.type === 'dir') {
      const open = query ? true : expanded[entry.path] ?? true;
      if (open && entry.children?.length) rows.push(...collectRows(entry.children, depth + 1, expanded, query));
    }
  }
  return rows;
}

function findEntry(entries: TreeEntry[], path: string): TreeEntry | undefined {
  for (const entry of entries) {
    if (entry.path === path) return entry;
    if (entry.children?.length) {
      const found = findEntry(entry.children, path);
      if (found) return found;
    }
  }
  return undefined;
}

function countTree(entries: TreeEntry[]): { files: number; folders: number } {
  let files = 0;
  let folders = 0;
  for (const entry of entries) {
    if (entry.type === 'dir') {
      folders += 1;
      const nested = countTree(entry.children || []);
      files += nested.files;
      folders += nested.folders;
    } else {
      files += 1;
    }
  }
  return { files, folders };
}

export default function StudioFiles({ selectedFile, onSelectFile, onToast }: StudioFilesProps) {
  const [entries, setEntries] = useState<TreeEntry[]>([]);
  const [root, setRoot] = useState('.');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api.workspaceTree('.', 12);
      setEntries(result.entries);
      setRoot(result.root);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    const path = selectedFile.trim();
    if (!path) {
      setDetail(null);
      return;
    }
    const entry = findEntry(entries, path);
    if (entry?.type === 'dir') {
      setDetail({ path, directory: true, content: `${entry.children?.length || 0} items` });
      return;
    }
    if (isImagePath(path)) {
      setDetail({ path, image: true });
      return;
    }
    let cancelled = false;
    setDetail({ path, loading: true });
    api.workspaceFile(path)
      .then((result) => {
        if (!cancelled) setDetail({ path: result.path, content: result.content });
      })
      .catch((caught) => {
        if (!cancelled) setDetail({ path, error: caught instanceof Error ? caught.message : String(caught) });
      });
    return () => { cancelled = true; };
  }, [selectedFile, entries, refreshKey]);

  const rows = useMemo(() => collectRows(entries, 0, expanded, query.trim().toLowerCase()), [entries, expanded, query]);
  const counts = useMemo(() => countTree(entries), [entries]);
  const selectedEntry = selectedFile ? findEntry(entries, selectedFile) : undefined;
  const quickPaths = useMemo(() => entries.filter((entry) => entry.type === 'dir').slice(0, 8), [entries]);

  const copyPath = async () => {
    if (!selectedFile) return;
    try {
      await navigator.clipboard.writeText(selectedFile);
      onToast?.('Path copied.');
    } catch {
      onToast?.('Could not copy the path.');
    }
  };

  return (
    <div className="studio-files">
      <div className="studio-files-toolbar">
        <div className="studio-files-crumbs">
          <HardDrive size={13} />
          <button type="button" onClick={() => onSelectFile('')}>{root || 'Workspace'}</button>
          {selectedFile ? <><ChevronRight size={12} /><span>{selectedFile}</span></> : null}
        </div>
        <div className="studio-files-search">
          <Search size={13} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search files" aria-label="Search files" />
        </div>
        <button type="button" onClick={() => setRefreshKey((value) => value + 1)} title="Refresh" aria-label="Refresh files"><RefreshCw size={13} /></button>
      </div>

      <div className="studio-files-command">
        <button type="button" onClick={() => onSelectFile('')}><Folder size={13} /> Home</button>
        <button type="button" onClick={() => setExpanded({})}><ChevronDown size={13} /> Expand all</button>
        <button type="button" onClick={() => setExpanded(Object.fromEntries(entries.map((entry) => [entry.path, false])))}><ChevronRight size={13} /> Collapse all</button>
        <span />
        <button type="button" onClick={() => void copyPath()} disabled={!selectedFile}>Copy path</button>
        {selectedEntry?.type === 'file' ? (
          <a href={api.workspaceDownloadUrl(selectedFile)} download={imageName(selectedFile)}><Download size={13} /> Download</a>
        ) : null}
      </div>

      <div className="studio-files-main">
        <aside className="studio-files-nav">
          <p>Quick access</p>
          <button type="button" className={!selectedFile ? 'active' : ''} onClick={() => onSelectFile('')}><HardDrive size={14} /> Workspace</button>
          {quickPaths.map((entry) => (
            <button
              key={entry.path}
              type="button"
              className={selectedFile === entry.path ? 'active' : ''}
              onClick={() => { setExpanded((current) => ({ ...current, [entry.path]: true })); onSelectFile(entry.path); }}
            >
              <Folder size={14} /> {entry.name}
            </button>
          ))}
        </aside>

        <div className="studio-files-list-pane">
          <div className="studio-files-header-row">
            <span>Name</span><span>Date modified</span><span>Type</span><span>Size</span>
          </div>
          <div className="studio-files-list" role="tree" aria-label="Workspace files">
            {loading ? <p className="studio-files-empty">Loading workspace…</p> : null}
            {!loading && error ? <p className="studio-files-empty">{error}</p> : null}
            {!loading && !error && !rows.length ? <p className="studio-files-empty">No files match this view.</p> : null}
            {rows.map(({ entry, depth }) => {
              const isOpen = query ? true : expanded[entry.path] ?? true;
              return (
                <button
                  key={entry.path}
                  type="button"
                  role="treeitem"
                  aria-selected={selectedFile === entry.path}
                  aria-expanded={entry.type === 'dir' ? isOpen : undefined}
                  className={`studio-files-row${selectedFile === entry.path ? ' selected' : ''}`}
                  style={{ '--row-depth': depth } as CSSProperties}
                  onClick={() => {
                    if (entry.type === 'dir') setExpanded((current) => ({ ...current, [entry.path]: !isOpen }));
                    onSelectFile(entry.path);
                  }}
                >
                  <span className="studio-files-name">
                    <i className="studio-files-twisty">{entry.type === 'dir' ? (isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : null}</i>
                    <em className={entry.type === 'dir' ? 'folder' : ''}><FileGlyph entry={entry} expanded={isOpen} /></em>
                    <b>{entry.name}</b>
                  </span>
                  <span>—</span>
                  <span>{kindLabel(entry)}</span>
                  <span>{entry.type === 'file' ? formatSize(entry.size) : ''}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="studio-files-preview">
          {!detail ? <div className="studio-files-preview-empty"><FileText size={28} /><span>Select a file to inspect it.</span></div> : null}
          {detail?.directory ? <div className="studio-files-preview-empty"><FolderOpen size={28} /><span>{detail.path}</span><small>{detail.content}</small></div> : null}
          {detail?.image ? (
            <div className="studio-files-image">
              <img src={api.workspaceImageUrl(detail.path)} alt={imageName(detail.path)} />
              <span>{imageName(detail.path)}</span>
            </div>
          ) : null}
          {detail?.loading ? <div className="studio-files-preview-empty"><span>Reading file…</span></div> : null}
          {detail?.error ? <div className="studio-files-preview-empty"><span>{detail.error}</span></div> : null}
          {detail?.content !== undefined && !detail.image && !detail.loading && !detail.directory ? (
            <div className="studio-files-text">
              <div className="studio-files-preview-title"><FileCode2 size={13} /><span>{imageName(detail.path)}</span></div>
              <pre>{detail.content}</pre>
            </div>
          ) : null}
        </div>
      </div>

      <div className="studio-files-status">
        <span>{counts.folders} folders</span>
        <span>{counts.files} files</span>
        <span>{selectedFile || 'No selection'}</span>
      </div>
    </div>
  );
}
