import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, ChevronDown, ChevronLeft, ChevronRight, Eye, FileArchive, FileCode2, FileDown, Folder, FolderOpen,
  FolderPlus, FolderUp, Image as ImageIcon, Pencil, RefreshCw, Search, Trash2, Upload, X,
} from 'lucide-react';
import { api } from '../api';
import { imageName, isImagePath } from '../images';
import type { ToastTone, TreeEntry } from '../types';
import ImageViewer from './ImageViewer';

interface FilesDrawerProps {
  open: boolean;
  onClose: () => void;
  onRefresh?: () => void;
  onToast?: (message: string, tone?: ToastTone) => void;
  refreshKey?: number;
}

interface NamePrompt {
  title: string;
  label: string;
  value: string;
  placeholder?: string;
  confirmLabel: string;
  onConfirm: (value: string) => Promise<void> | void;
}

function base64FromBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

function filterEntries(entries: TreeEntry[], query: string): TreeEntry[] {
  if (!query.trim()) return entries;
  const needle = query.trim().toLowerCase();
  return entries.flatMap((entry) => {
    const children = entry.children ? filterEntries(entry.children, needle) : [];
    const matches = entry.name.toLowerCase().includes(needle) || entry.path.toLowerCase().includes(needle);
    if (matches || children.length) return [{ ...entry, children }];
    return [];
  });
}

interface TreeNodeProps {
  entry: TreeEntry;
  depth: number;
  selected: string;
  onOpen: (path: string) => void;
  onSelect: (path: string) => void;
  onCompress: (path: string) => void;
  onExtract: (path: string) => void;
  onDownload: (path: string) => void;
  onView: (path: string) => void;
  onRename: (entry: TreeEntry) => void;
  onDelete: (entry: TreeEntry) => void;
  searchActive: boolean;
}

function TreeNode({ entry, depth, selected, onOpen, onSelect, onCompress, onExtract, onDownload, onView, onRename, onDelete, searchActive }: TreeNodeProps) {
  const [expanded, setExpanded] = useState(depth < 1);
  useEffect(() => {
    if (searchActive) setExpanded(true);
  }, [searchActive]);
  const isDir = entry.type === 'dir';
  const isArchive = /\.(zip|tar|gz|tgz)$/i.test(entry.name);
  const isImage = !isDir && isImagePath(entry.name);
  return (
    <>
      <div className={`tree-row ${selected === entry.path ? 'selected' : ''}`} dir="auto" style={{ paddingLeft: `${6 + depth * 14}px` }}>
        <button
          type="button"
          className={`tree-node ${isDir ? 'is-dir' : ''}`}
          onClick={() => {
            onSelect(entry.path);
            if (isDir) setExpanded((value) => !value);
            else onOpen(entry.path);
          }}
          title={entry.path}
        >
          {isDir ? (
            <>
              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {expanded ? <FolderOpen size={15} /> : <Folder size={15} />}
            </>
          ) : (
            <><span className="tree-spacer" />{isImage ? <img className="tree-thumb" src={api.workspaceImageUrl(entry.path)} alt="" loading="lazy" /> : <FileCode2 size={15} />}</>
          )}
          <span className="tree-name">{entry.name}</span>
        </button>
        <div className="tree-actions">
          {isImage && (
            <button type="button" className="tree-action" onClick={() => onView(entry.path)} title="View image" aria-label={`View ${entry.name}`}><Eye size={13} /></button>
          )}
          <button type="button" className="tree-action" onClick={() => onDownload(entry.path)} title="Download" aria-label={`Download ${entry.name}`}><FileDown size={13} /></button>
          <button type="button" className="tree-action" onClick={() => onCompress(entry.path)} title="Compress" aria-label={`Compress ${entry.name}`}><Archive size={13} /></button>
          {isArchive && (
            <button type="button" className="tree-action" onClick={() => onExtract(entry.path)} title="Extract here" aria-label={`Extract ${entry.name}`}><FileArchive size={13} /></button>
          )}
          <button type="button" className="tree-action" onClick={() => onRename(entry)} title="Rename" aria-label={`Rename ${entry.name}`}><Pencil size={13} /></button>
          <button type="button" className="tree-action danger" onClick={() => onDelete(entry)} title="Delete" aria-label={`Delete ${entry.name}`}><Trash2 size={13} /></button>
        </div>
      </div>
      {isDir && expanded && entry.children?.map((child) => (
        <TreeNode
          key={child.path}
          entry={child}
          depth={depth + 1}
          selected={selected}
          onOpen={onOpen}
          onSelect={onSelect}
          onCompress={onCompress}
          onExtract={onExtract}
          onDownload={onDownload}
          onView={onView}
          onRename={onRename}
          onDelete={onDelete}
          searchActive={searchActive}
        />
      ))}
    </>
  );
}

export default function FilesDrawer({ open, onClose, onRefresh, onToast, refreshKey }: FilesDrawerProps) {
  const [entries, setEntries] = useState<TreeEntry[]>([]);
  const [root, setRoot] = useState('');
  const [treeLoading, setTreeLoading] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filePath, setFilePath] = useState('');
  const [fileContent, setFileContent] = useState('');
  const [selected, setSelected] = useState('.');
  const [query, setQuery] = useState('');
  const [prompt, setPrompt] = useState<NamePrompt | null>(null);
  const [viewer, setViewer] = useState<{ path: string; name: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const treeRequest = useRef(0);
  const fileRequest = useRef(0);
  const onRefreshRef = useRef(onRefresh);

  useEffect(() => {
    folderInput.current?.setAttribute('webkitdirectory', '');
    folderInput.current?.setAttribute('directory', '');
  }, []);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const load = useCallback(async () => {
    const requestId = ++treeRequest.current;
    setTreeLoading(true);
    setError('');
    try {
      const result = await api.workspaceTree('.');
      if (requestId !== treeRequest.current) return;
      setEntries(result.entries);
      setRoot(result.root);
      onRefreshRef.current?.();
    } catch (err) {
      if (requestId === treeRequest.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestId === treeRequest.current) setTreeLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load, refreshKey]);

  const loading = treeLoading || fileLoading;
  const notify = (message: string, tone: ToastTone = 'info') => onToast?.(message, tone);

  const run = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await work();
      await load();
      notify(message, 'success');
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      setError(text);
      notify(text, 'error');
    } finally {
      setBusy(false);
    }
  };

  const openFile = async (target: string) => {
    setSelected(target);
    setError('');
    if (isImagePath(target)) {
      setViewer({ path: target, name: imageName(target) });
      return;
    }
    const requestId = ++fileRequest.current;
    setFileLoading(true);
    try {
      const result = await api.workspaceFile(target);
      if (requestId !== fileRequest.current) return;
      setFilePath(result.path);
      setFileContent(result.content);
    } catch (err) {
      if (requestId !== fileRequest.current) return;
      const text = err instanceof Error ? err.message : String(err);
      setError(text);
      notify(text, 'error');
    } finally {
      if (requestId === fileRequest.current) setFileLoading(false);
    }
  };

  const download = (target: string) => {
    const anchor = document.createElement('a');
    anchor.href = api.workspaceDownloadUrl(target);
    anchor.download = '';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const ask = (next: NamePrompt) => setPrompt(next);

  const openRename = (entry: TreeEntry) => {
    const parent = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
    ask({
      title: `Rename ${entry.name}`,
      label: 'New name or path',
      value: entry.path,
      placeholder: parent ? `${parent}/new-name` : 'new-name',
      confirmLabel: 'Rename',
      onConfirm: (value) => run(async () => {
        await api.workspaceRename(entry.path, value);
        if (filePath === entry.path) setFilePath('');
        if (viewer?.path === entry.path) setViewer(null);
      }, `Renamed ${entry.name}.`),
    });
  };

  const openDelete = (entry: TreeEntry) => {
    if (!window.confirm(`Delete "${entry.name}"? This cannot be undone.`)) return;
    void run(async () => {
      await api.workspaceDelete(entry.path, entry.type === 'dir');
      if (filePath === entry.path || filePath.startsWith(`${entry.path}/`)) {
        setFilePath('');
        setFileContent('');
      }
      if (viewer?.path === entry.path || viewer?.path.startsWith(`${entry.path}/`)) setViewer(null);
    }, `Deleted ${entry.name}.`);
  };

  const upload = async (list: FileList | null, folder: boolean) => {
    if (!list?.length) return;
    const files = Array.from(list);
    await run(async () => {
      const payload = await Promise.all(files.map(async (file) => ({
        path: folder && file.webkitRelativePath ? file.webkitRelativePath : file.name,
        base64: base64FromBuffer(await file.arrayBuffer()),
      })));
      const result = await api.workspaceUpload(payload, selected === '.' ? '.' : selected);
      return result;
    }, 'Workspace updated.');
  };

  const visibleEntries = useMemo(() => filterEntries(entries, query), [entries, query]);
  const current = selected === '.' ? '.' : selected;

  return (
    <>
      {open && <div className="scrim drawer-scrim" onClick={onClose} />}
      <aside className={`files-drawer files-shell ${open ? 'open' : ''}`} aria-label="Workspace files">
        <div className="drawer-head files-head">
          <div className="files-head-main">
            <span className="files-head-mark"><ImageIcon size={15} /></span>
            <div className="files-head-copy">
              <span className="files-eyebrow">Workspace</span>
              <div className="drawer-title">
                {filePath && (
                  <button type="button" className="icon-btn" onClick={() => setFilePath('')} aria-label="Back to files"><ChevronLeft size={18} /></button>
                )}
                <span>{filePath ? 'File preview' : 'Files'}</span>
              </div>
            </div>
          </div>
          <div className="drawer-actions">
            <button type="button" className="icon-btn" onClick={() => void load()} aria-label="Refresh" title="Refresh"><RefreshCw size={16} className={loading ? 'spin' : ''} /></button>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close files"><X size={18} /></button>
          </div>
        </div>

        <div className="files-status-row">
          <span className="files-status-dot" />
          <span>{filePath ? 'Viewing file' : `${visibleEntries.length} ${visibleEntries.length === 1 ? 'item' : 'items'}`}</span>
          <span className="files-status-path" dir="auto">{filePath ? 'Preview' : root || 'Loading…'}</span>
        </div>

        <div className="drawer-toolbar files-toolbar" aria-label="File actions">
          <button type="button" className="toolbar-btn files-toolbar-btn" disabled={busy} onClick={() => ask({
            title: 'New folder',
            label: 'Folder name',
            value: '',
            placeholder: 'assets/images',
            confirmLabel: 'Create',
            onConfirm: (value) => run(() => api.workspaceMkdir(value), `Created ${value}.`),
          })} title="New folder" aria-label="New folder"><FolderPlus size={15} /></button>
          <button type="button" className="toolbar-btn files-toolbar-btn is-primary" disabled={busy} onClick={() => fileInput.current?.click()} title="Upload files" aria-label="Upload files"><Upload size={15} /><span>Upload</span></button>
          <button type="button" className="toolbar-btn files-toolbar-btn" disabled={busy} onClick={() => folderInput.current?.click()} title="Upload folder" aria-label="Upload folder"><FolderUp size={15} /></button>
          <button type="button" className="toolbar-btn files-toolbar-btn" disabled={busy} onClick={() => void run(() => api.workspaceArchive(current), 'Archive created.')} title="Compress selected" aria-label="Compress selected"><Archive size={15} /></button>
          <button type="button" className="toolbar-btn files-toolbar-btn" disabled={busy} onClick={() => ask({
            title: 'Extract archive',
            label: 'Destination folder',
            value: current === '.' ? '.' : current,
            placeholder: '.',
            confirmLabel: 'Extract',
            onConfirm: (value) => run(() => api.workspaceExtract(current, value || '.'), 'Archive extracted.'),
          })} title="Extract archive" aria-label="Extract archive"><FileArchive size={15} /></button>
          <button type="button" className="toolbar-btn files-toolbar-btn" disabled={busy} onClick={() => download(current)} title="Download selected" aria-label="Download selected"><FileDown size={15} /></button>
        </div>

        <input ref={fileInput} type="file" multiple hidden onChange={(event) => { void upload(event.target.files, false); event.target.value = ''; }} />
        <input ref={folderInput} type="file" multiple hidden onChange={(event) => { void upload(event.target.files, true); event.target.value = ''; }} />

        {error && <div className="drawer-error" role="alert">{error}</div>}
        {busy && <div className="drawer-busy" role="status">Working…</div>}

        {filePath ? (
          <div className="file-preview files-preview">
            <div className="file-preview-bar files-preview-bar">
              <span className="files-preview-kind">{isImagePath(filePath) ? 'Image preview' : 'Text preview'}</span>
              <div className="files-preview-actions">
                {isImagePath(filePath) && (
                  <button type="button" className="btn btn-tiny" onClick={() => setViewer({ path: filePath, name: imageName(filePath) })}><Eye size={13} /> View</button>
                )}
                <button type="button" className="btn btn-tiny" onClick={() => download(filePath)}><FileDown size={13} /> Download</button>
                <button type="button" className="btn btn-tiny" disabled={busy} onClick={() => void run(() => api.workspaceArchive(filePath), 'Archive created.')}><Archive size={13} /> Compress</button>
              </div>
            </div>
            <pre dir="auto">{fileContent.split('\n').map((line, index) => (
              <div key={index}><span className="line-no">{index + 1}</span><span>{line}</span></div>
            ))}</pre>
          </div>
        ) : (
          <div className="tree-wrap files-tree">
            <div className="tree-search files-search">
              <Search size={14} />
              <input dir="auto" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search files…" aria-label="Search files" />
              {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear file search"><X size={13} /></button>}
            </div>
            <div className="tree-root files-tree-root" dir="auto"><FolderOpen size={14} /> {root || '…'}</div>
            {loading && <div className="tree-loading files-loading" role="status">Loading workspace…</div>}
            {entries.length === 0 && !loading && <div className="tree-empty files-empty">Workspace is empty. Upload files or ask the agent to create them.</div>}
            {entries.length > 0 && visibleEntries.length === 0 && <div className="tree-empty files-empty">No files match “{query}”.</div>}
            {visibleEntries.map((entry) => (
              <TreeNode
                key={entry.path}
                entry={entry}
                depth={0}
                selected={selected}
                onOpen={(target) => void openFile(target)}
                onSelect={setSelected}
                onCompress={(target) => void run(() => api.workspaceArchive(target), 'Archive created.')}
                onExtract={(target) => void run(() => api.workspaceExtract(target, '.'), 'Archive extracted.')}
                onDownload={download}
                onView={(target) => setViewer({ path: target, name: imageName(target) })}
                onRename={openRename}
                onDelete={openDelete}
                searchActive={Boolean(query.trim())}
              />
            ))}
          </div>
        )}

        {prompt && (
          <div className="prompt-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) setPrompt(null); }}>
            <div className="prompt-card files-prompt-card" role="dialog" aria-modal="true" aria-label={prompt.title}>
              <div className="prompt-title">{prompt.title}</div>
              <label className="prompt-label" htmlFor="prompt-input">{prompt.label}</label>
              <input
                id="prompt-input"
                autoFocus
                dir="auto"
                value={prompt.value}
                placeholder={prompt.placeholder}
                onChange={(event) => setPrompt({ ...prompt, value: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setPrompt(null);
                  if (event.key === 'Enter') {
                    const value = prompt.value.trim();
                    setPrompt(null);
                    if (value) void prompt.onConfirm(value);
                  }
                }}
              />
              <div className="prompt-actions">
                <button type="button" className="btn btn-ghost btn-tiny" onClick={() => setPrompt(null)}>Cancel</button>
                <button type="button" className="btn btn-primary btn-tiny" onClick={() => {
                  const value = prompt.value.trim();
                  setPrompt(null);
                  if (value) void prompt.onConfirm(value);
                }}>{prompt.confirmLabel}</button>
              </div>
            </div>
          </div>
        )}
      </aside>
      {viewer && <ImageViewer src={api.workspaceImageUrl(viewer.path)} name={viewer.name} onClose={() => setViewer(null)} />}
    </>
  );
}
