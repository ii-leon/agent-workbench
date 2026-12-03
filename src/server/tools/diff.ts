import type { DiffLine } from '../types.js';

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText.replace(/\n$/, '').split('\n');
  const b = newText.replace(/\n$/, '').split('\n');

  if (a.length === 1 && a[0] === '' && oldText === '') a.length = 0;
  if (b.length === 1 && b[0] === '' && newText === '') b.length = 0;

  if (a.length * b.length > 400_000) {
    const lines: DiffLine[] = [];
    a.forEach((text, i) => lines.push({ type: 'remove', text, oldLine: i + 1 }));
    b.forEach((text, i) => lines.push({ type: 'add', text, newLine: i + 1 }));
    return lines;
  }

  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      lines.push({ type: 'context', text: a[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) {
      lines.push({ type: 'add', text: b[j], newLine: j + 1 });
      j++;
    } else {
      lines.push({ type: 'remove', text: a[i], oldLine: i + 1 });
      i++;
    }
  }
  return lines;
}

export function diffToText(lines: DiffLine[]): string {
  return lines
    .map((line) => {
      const sign = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
      return `${sign}${line.text}`;
    })
    .join('\n');
}
