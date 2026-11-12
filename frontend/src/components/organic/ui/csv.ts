const nfCsv = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 6, useGrouping: false });

function cell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  let s: string;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    s = nfCsv.format(v);
  } else {
    s = v;
    // Neutralize spreadsheet formula injection.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  }
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** `;` separator, UTF-8 BOM, pt-BR decimal comma, `""` quoting. Null → empty cell. */
export function downloadCsv<T>(
  filename: string,
  rows: T[],
  columns: Array<{ header: string; value: (row: T) => string | number | null | undefined }>,
): void {
  const lines = [columns.map((c) => cell(c.header)).join(';')];
  for (const r of rows) lines.push(columns.map((c) => cell(c.value(r))).join(';'));
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.toLowerCase().endsWith('.csv') ? filename : `${filename}.csv`;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
