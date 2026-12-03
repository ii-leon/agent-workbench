import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ZipArchive } from 'archiver';
import yauzl from 'yauzl';
import { IGNORED_DIRS, lexicalRoot, relativeDisplay, resolveSafe } from './workspace.js';

const MAX_FILES = 400;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 120 * 1024 * 1024;
const MAX_ARCHIVE_FILES = 6000;
const MAX_ARCHIVE_BYTES = 350 * 1024 * 1024;

interface UploadItem {
  path: string;
  base64: string;
}

interface ArchiveFile {
  path: string;
  name: string;
}

function normalizePath(input: unknown, label = 'Path'): string {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error(`${label} is required.`);
  if (raw.startsWith('/') || raw.startsWith('~') || raw.includes('\0')) throw new Error(`${label} must be inside the workspace.`);
  const normalized = raw.replace(/\\/g, '/');
  const parts: string[] = [];
  for (const part of normalized.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') throw new Error(`${label} escapes the workspace.`);
    parts.push(part.slice(0, 180).replace(/[<>:"|?*]/g, '_'));
  }
  return parts.join('/');
}

function normalizeDir(input: unknown): string {
  const raw = String(input ?? '.').trim();
  if (!raw || raw === '.') return '';
  return normalizePath(raw, 'Directory');
}

function joinRelative(directory: string, name: string): string {
  return [directory, name].filter(Boolean).join('/');
}

function ensureWritableTarget(target: string): void {
  if (target === lexicalRoot()) throw new Error('The workspace root cannot be changed directly.');
}

export function uploadWorkspaceFiles(items: unknown, destination: unknown): Array<{ path: string; size: number }> {
  if (!Array.isArray(items)) throw new Error('No files were provided.');
  if (items.length > MAX_FILES) throw new Error(`Too many files. Upload at most ${MAX_FILES} at once.`);
  const directory = normalizeDir(destination);
  const uploaded: Array<{ path: string; size: number }> = [];
  let total = 0;
  for (const raw of items as UploadItem[]) {
    const name = normalizePath(raw?.path, 'File name');
    const target = resolveSafe(joinRelative(directory, name));
    ensureWritableTarget(target);
    if (typeof raw?.base64 !== 'string') throw new Error(`Missing content for ${name}.`);
    const buffer = Buffer.from(raw.base64, 'base64');
    if (buffer.length > MAX_FILE_BYTES) throw new Error(`${name} is larger than ${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB.`);
    total += buffer.length;
    if (total > MAX_TOTAL_BYTES) throw new Error('The total upload is too large.');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buffer);
    uploaded.push({ path: relativeDisplay(target), size: buffer.length });
  }
  return uploaded;
}

export function createWorkspaceDirectory(input: unknown): string {
  const target = resolveSafe(normalizePath(input, 'Directory'));
  ensureWritableTarget(target);
  if (fs.existsSync(target)) {
    if (fs.statSync(target).isDirectory()) return relativeDisplay(target);
    throw new Error('A file with that name already exists.');
  }
  fs.mkdirSync(target, { recursive: true });
  return relativeDisplay(target);
}

export function renameWorkspacePath(from: unknown, to: unknown): { from: string; to: string } {
  const source = resolveSafe(normalizePath(from, 'Source'));
  const destination = resolveSafe(normalizePath(to, 'Destination'));
  ensureWritableTarget(source);
  ensureWritableTarget(destination);
  if (!fs.existsSync(source)) throw new Error('The file or folder no longer exists.');
  if (fs.existsSync(destination)) throw new Error('The destination already exists.');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.renameSync(source, destination);
  return { from: relativeDisplay(source), to: relativeDisplay(destination) };
}

export function deleteWorkspacePath(input: unknown, recursive = false): string {
  const target = resolveSafe(normalizePath(input, 'Path'));
  ensureWritableTarget(target);
  const stat = fs.lstatSync(target);
  if (stat.isDirectory() && !recursive) throw new Error('Use recursive delete for folders.');
  fs.rmSync(target, { recursive: stat.isDirectory(), force: false });
  return relativeDisplay(target);
}

function collectArchiveFiles(source: string, output: string): ArchiveFile[] {
  const files: ArchiveFile[] = [];
  const root = lexicalRoot();
  const rootName = source === root ? '' : path.basename(source);
  let total = 0;
  const walk = (directory: string, relative: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(directory, entry.name);
      const nextRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (full === output) continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(full, nextRelative);
        continue;
      }
      if (!entry.isFile()) continue;
      const stat = fs.statSync(full);
      total += stat.size;
      files.push({
        path: full,
        name: rootName ? `${rootName}/${nextRelative}` : nextRelative,
      });
      if (files.length > MAX_ARCHIVE_FILES) throw new Error(`Too many files to compress (limit ${MAX_ARCHIVE_FILES}).`);
      if (total > MAX_ARCHIVE_BYTES) throw new Error('The folder is too large to compress.');
    }
  };
  const stat = fs.statSync(source);
  if (stat.isFile()) {
    return [{ path: source, name: rootName || path.basename(source) }];
  }
  walk(source, '');
  return files;
}

export async function createWorkspaceArchive(sourceInput: unknown, outputInput?: unknown): Promise<{ path: string; files: number; size: number }> {
  const source = String(sourceInput ?? '.').trim() === '.' || !sourceInput
    ? lexicalRoot()
    : resolveSafe(normalizePath(sourceInput, 'Source'));
  const stat = fs.statSync(source);
  let output: string;
  if (outputInput && String(outputInput).trim()) {
    let name = normalizePath(outputInput, 'Archive name');
    if (!name.toLowerCase().endsWith('.zip')) name += '.zip';
    output = resolveSafe(name);
  } else {
    const directory = stat.isDirectory() ? source : path.dirname(source);
    const base = source === lexicalRoot() ? 'workspace' : path.basename(source);
    output = path.join(directory, `${base}.zip`);
  }
  ensureWritableTarget(output);
  if (output === source) throw new Error('The archive cannot replace its source.');
  const files = collectArchiveFiles(source, output);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const stream = fs.createWriteStream(output);
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const finished = new Promise<void>((resolve, reject) => {
    stream.on('close', () => resolve());
    stream.on('error', reject);
    archive.on('error', reject);
    archive.on('warning', (error: Error & { code?: string }) => {
      if (error.code !== 'ENOENT') reject(error);
    });
  });
  archive.pipe(stream);
  for (const file of files) archive.file(file.path, { name: file.name });
  await archive.finalize();
  await finished;
  return { path: relativeDisplay(output), files: files.length, size: fs.statSync(output).size };
}

function validateZipEntryName(name: string): void {
  if (!name || name.includes('\0') || name.includes('\\')) throw new Error('The archive contains an unsafe file name.');
  if (path.posix.isAbsolute(name) || /^[a-zA-Z]:/.test(name)) throw new Error('The archive contains an absolute path.');
  for (const part of name.split('/')) {
    if (part === '..') throw new Error('The archive contains a path traversal entry.');
  }
}

function isSymlinkEntry(entry: yauzl.Entry): boolean {
  const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
  return mode === 0o120000;
}

export async function extractWorkspaceArchive(archiveInput: unknown, destinationInput: unknown): Promise<{ path: string; files: number; size: number }> {
  const archivePath = resolveSafe(normalizePath(archiveInput, 'Archive'));
  const stat = fs.statSync(archivePath);
  if (!stat.isFile()) throw new Error('The archive must be a file.');
  const relativeDestination = normalizeDir(destinationInput);
  const destination = relativeDestination ? resolveSafe(relativeDestination) : lexicalRoot();
  fs.mkdirSync(destination, { recursive: true });
  const realDestination = fs.realpathSync(destination);
  const realRoot = fs.realpathSync(lexicalRoot());
  if (realDestination !== realRoot && !realDestination.startsWith(realRoot + path.sep)) {
    throw new Error('The destination resolves outside the workspace.');
  }
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true, autoClose: true }, (openError, zip) => {
      if (openError || !zip) {
        reject(openError || new Error('Unable to open the archive.'));
        return;
      }
      let settled = false;
      let files = 0;
      let size = 0;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(error);
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        zip.close();
        resolve({ path: relativeDisplay(destination), files, size });
      };
      zip.on('error', fail);
      zip.on('end', finish);
      zip.on('entry', (entry) => {
        if (settled) return;
        try {
          validateZipEntryName(entry.fileName);
          if (isSymlinkEntry(entry)) throw new Error('The archive contains symlinks, which are not allowed.');
          const target = resolveSafe(joinRelative(relativeDestination, entry.fileName));
          if (target !== realDestination && !target.startsWith(realDestination + path.sep)) {
            throw new Error('An archive entry escapes the destination folder.');
          }
          size += entry.uncompressedSize;
          files += 1;
          if (files > MAX_ARCHIVE_FILES) throw new Error(`Too many files in archive (limit ${MAX_ARCHIVE_FILES}).`);
          if (size > MAX_ARCHIVE_BYTES) throw new Error('The extracted archive is too large.');
          if (entry.fileName.endsWith('/')) {
            fs.mkdirSync(target, { recursive: true });
            zip.readEntry();
            return;
          }
          fs.mkdirSync(path.dirname(target), { recursive: true });
          zip.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              fail(streamError || new Error('Unable to read an archive entry.'));
              return;
            }
            pipeline(stream, fs.createWriteStream(target)).then(() => zip.readEntry()).catch(fail);
          });
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      });
      zip.readEntry();
    });
  });
}
