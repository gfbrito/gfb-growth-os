/** Parser de CSV (RFC 4180) sem dependência: aspas, "" escapado, quebras de linha dentro de aspas, CRLF e BOM. */

/** Detecta o separador (; ou ,) pela primeira linha, ignorando o que está entre aspas. Empate: vírgula. */
export function detectCsvDelimiter(text: string): ',' | ';' {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (c === '\n' || c === '\r') break;
      if (c === ',') commas++;
      else if (c === ';') semis++;
    }
  }
  return semis > commas ? ';' : ',';
}

/** Divide o texto em linhas de campos. Linhas totalmente vazias são descartadas. */
export function parseCsv(input: string, delimiter?: ',' | ';'): string[][] {
  const text = input.replace(/^﻿/, '');
  const sep = delimiter ?? detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false; // distingue "" (campo vazio entre aspas) de nada

  const endField = () => { row.push(field); field = ''; fieldStarted = false; };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0].trim() !== '') rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (c === sep) {
      endField();
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      field += c;
      fieldStarted = true;
    }
  }
  if (field !== '' || fieldStarted || row.length > 0) endRow();
  return rows;
}

/** Cabeçalho + linhas como objetos {coluna: valor}; valores aparados, ausentes viram ''. */
export function parseCsvObjects(input: string): Record<string, string>[] {
  const table = parseCsv(input);
  if (table.length < 2) return [];
  const headers = table[0].map((h) => h.trim());
  return table.slice(1).map((vals) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => { obj[h] = (vals[idx] ?? '').trim(); });
    return obj;
  });
}
