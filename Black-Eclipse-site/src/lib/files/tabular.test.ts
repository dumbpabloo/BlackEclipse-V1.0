import { describe, expect, it } from 'vitest';
import { filePreviewKind } from './preview';
import { detectDelimiter, parseDelimitedTable } from './tabular';

describe('filePreviewKind', () => {
  it('classifies spreadsheets, tables, and office docs', () => {
    expect(filePreviewKind('model.xlsx')).toBe('spreadsheet');
    expect(filePreviewKind('macro.xlsm')).toBe('spreadsheet');
    expect(filePreviewKind('legacy.xls')).toBe('spreadsheet');
    expect(filePreviewKind('bars.parquet')).toBe('spreadsheet');
    expect(filePreviewKind('prices.csv')).toBe('table');
    expect(filePreviewKind('prices.tsv')).toBe('table');
    expect(filePreviewKind('memo.docx')).toBe('office');
    expect(filePreviewKind('deck.pptx')).toBe('office');
    expect(filePreviewKind('report.pdf')).toBe('pdf');
    expect(filePreviewKind('chart.png')).toBe('image');
    expect(filePreviewKind('notes.md')).toBe('text');
    expect(filePreviewKind('archive.zip')).toBe('binary');
  });
});

describe('parseDelimitedTable', () => {
  it('handles quoted commas, escaped quotes, embedded newlines and BOM', () => {
    const raw = '\uFEFFSymbol,Company,Note\nAAPL,"Apple, Inc.","Line 1\n""Line 2"""\nMSFT,Microsoft,OK\n';
    const table = parseDelimitedTable(raw, { format: 'csv' });
    expect(table.columns).toEqual(['Symbol', 'Company', 'Note']);
    expect(table.rows).toEqual([
      ['AAPL', 'Apple, Inc.', 'Line 1\n"Line 2"'],
      ['MSFT', 'Microsoft', 'OK'],
    ]);
    expect(table.totalRows).toBe(2);
    expect(table.truncated).toBe(false);
  });

  it('parses TSV and semicolon-delimited CSV', () => {
    expect(detectDelimiter('a;b;c\n1;2;3', 'csv')).toBe(';');
    const semi = parseDelimitedTable('a;b\n1;2\n', { format: 'csv' });
    expect(semi.columns).toEqual(['a', 'b']);
    expect(semi.rows).toEqual([['1', '2']]);

    const tsv = parseDelimitedTable('col1\tcol2\nv1\tv2\n', { format: 'tsv' });
    expect(tsv.columns).toEqual(['col1', 'col2']);
    expect(tsv.rows).toEqual([['v1', 'v2']]);
  });

  it('caps rows and sets truncated flag', () => {
    const raw = ['h1,h2', '1,a', '2,b', '3,c', '4,d'].join('\n');
    const table = parseDelimitedTable(raw, { format: 'csv', maxRows: 2 });
    expect(table.rows).toHaveLength(2);
    expect(table.truncated).toBe(true);
  });
});
