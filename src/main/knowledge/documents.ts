import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Parser, Language, type Node } from 'web-tree-sitter';

export interface Block { section: string; locator: string; text: string }
export interface Chunk extends Block { id: string; parent: string; context: string }
const loadModule = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);

const defining = /^(?:class|abstract_class|function|generator_function|method|constructor|interface|enum|struct|namespace|module|type|trait|impl|record)_(?:declaration|definition|item)$/;
const languages: Record<string, string> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', java: 'java', cs: 'c_sharp', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', go: 'go', rs: 'rust',
};
const documents = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx']);
export const indexable = (file: string) => {
  const kind = path.extname(file).slice(1).toLowerCase();
  return documents.has(kind) || kind in languages || /^(?:md|markdown|txt|csv|json|css|html|yaml|yml|sql|ps1|toml|xml)$/.test(kind);
};
export const secretName = (name: string) => /^(?:\.env(?:\.|$)|\.npmrc$|credentials|secrets?|id_rsa|id_ed25519)|\.(?:pem|pfx|key|kdbx)$/i.test(name);
let parserReady: Promise<void> | undefined;
const grammar = new Map<string, Promise<Language>>();

async function codeBlocks(text: string, language: string) {
  parserReady ??= Parser.init();
  await parserReady;
  if (!grammar.has(language)) grammar.set(language, Language.load(loadModule.resolve('tree-sitter-wasms/out/tree-sitter-' + language + '.wasm')));
  const parser = new Parser();
  let tree: ReturnType<Parser['parse']> = null;
  try {
    parser.setLanguage(await grammar.get(language)!);
    tree = parser.parse(text);
    if (!tree) throw new Error('代码解析返回空语法树。');
    const blocks: Block[] = [];
    const visit = (node: Node, parents: string[] = []) => {
      let location = parents;
      if (defining.test(node.type)) {
        const name = node.childForFieldName('name')?.text ?? node.childForFieldName('type')?.text ?? node.type;
        location = [...parents, name];
        blocks.push({ section: location.join(' / '), locator: 'L' + (node.startPosition.row + 1) + '–L' + (node.endPosition.row + 1), text: node.text });
        if (node.text.length < 1800) return;
      }
      for (const child of node.namedChildren) if (child) visit(child, location);
    };
    visit(tree.rootNode);
    return blocks;
  } finally { tree?.delete(); parser.delete(); }
}

function textBlocks(text: string, format: string): Block[] {
  if (format === 'csv') {
    const rows: string[][] = [];
    let cells: string[] = [], cell = '', quoted = false;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (char === '"') {
        if (quoted && text[index + 1] === '"') { cell += '"'; index++; }
        else if (quoted || !cell) quoted = !quoted;
        else cell += char;
      } else if (!quoted && char === ',') { cells.push(cell); cell = ''; }
      else if (!quoted && char === '\n') { rows.push([...cells, cell.replace(/\r$/, '')]); cells = []; cell = ''; }
      else cell += char;
    }
    if (quoted) throw new Error('CSV 存在未结束的引号。');
    if (cells.length || cell) rows.push([...cells, cell]);
    return rows.map((row, index) => ({ section: 'CSV', locator: 'Row ' + (index + 1), text: (index ? rows[0].join(' | ') + '\n' : '') + row.join(' | ') }));
  }
  const headings: string[] = [];
  const blocks: Block[] = [];
  let pending: string[] = [], first = 1, inCode = false;
  const lines = text.split(/\r?\n/);
  const flush = (end: number) => {
    if (pending.join('\n').trim()) blocks.push({ section: headings.filter(Boolean).join(' / '), locator: 'L' + first + '–L' + end, text: pending.join('\n') });
    pending = [];
  };
  lines.forEach((line, index) => {
    const head = !inCode && /^#{1,6}\s/.test(line);
    if (head || !line.trim() && !inCode) {
      flush(index);
      first = index + 1;
      if (!head) return;
      const level = line.split(' ')[0].length;
      headings.length = level;
      headings[level - 1] = line.replace(/^#+\s/, '');
    }
    if (!pending.length) first = index + 1;
    pending.push(line);
    if (/^\s*(?:```|~~~)/.test(line)) inCode = !inCode;
  });
  flush(lines.length);
  return blocks;
}

export async function parseSource(filename: string, bytes: Buffer, parserPort: number, signal: AbortSignal): Promise<Block[]> {
  const format = path.extname(filename).slice(1).toLowerCase();
  if (documents.has(format)) {
    const response = await fetch('http://127.0.0.1:' + parserPort + '/parse', {
      method: 'POST', body: new Uint8Array(bytes), headers: { 'X-Document-Format': format },
      signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]),
    });
    const result = await response.json();
    if (!response.ok || !Array.isArray(result)) throw new Error(String(result?.error ?? '无法读取文档解析结果。'));
    if (!result.every(item => typeof item.text === 'string' && typeof item.locator === 'string' && typeof item.section === 'string')) throw new Error('文档解析器返回了无效结构。');
    return result;
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw new Error('文件不是有效的 UTF-8 文本。');
  const code = languages[format] ? await codeBlocks(text, languages[format]) : [];
  return [...code, ...textBlocks(text, format)];
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const size = (text: string) => Math.ceil([...text].reduce((total, char) => total + (/\p{Script=Han}/u.test(char) ? 1 : .31), 0));
function fragments(text: string, maximum = 650): string[] {
  if (size(text) <= maximum) return [text.trim()];
  const result: string[] = [];
  let pending = '';
  for (const segment of text.match(/[^\n。！？!?]+[\n。！？!?]*|[\n。！？!?]+/g) ?? [text]) {
    if (size(pending + segment) > maximum && pending.trim()) {
      result.push(pending.trim());
      pending = [...pending].slice(-Math.min(65, maximum / 10)).join('');
    }
    if (size(segment) > maximum) {
      if (pending.trim()) { result.push(pending.trim()); pending = ''; }
      const points = [...segment];
      for (let start = 0; start < points.length; start += maximum - 65) result.push(points.slice(start, start + maximum).join('').trim());
    } else pending += segment;
  }
  if (pending.trim()) result.push(pending.trim());
  return result;
}

export function chunkSource(label: string, blocks: Block[]): Chunk[] {
  const results: Chunk[] = [];
  let offset = 0;
  while (offset < blocks.length) {
    const first = blocks[offset];
    const group: Block[] = [];
    let tokens = 0;
    while (offset < blocks.length && blocks[offset].section === first.section && tokens < 1850) {
      const block = blocks[offset++];
      group.push(block);
      tokens += size(block.text);
    }
    const parent = group.map(block => block.text).join('\n\n').slice(0, 7500);
    for (const block of group) {
      for (const text of fragments(block.text)) {
        if (!text) continue;
        results.push({ ...block, text, context: [label, block.section, block.locator].filter(Boolean).join(' / '),
          id: digest(JSON.stringify([block.locator, block.section, text])), parent });
      }
    }
  }
  return [...new Map(results.map(chunk => [chunk.id, chunk])).values()];
}

export function keywords(text: string) {
  const chinese = new Intl.Segmenter('zh', { granularity: 'word' });
  return [...chinese.segment(text.normalize('NFKC').toLowerCase())].flatMap(segment => {
    if (!segment.isWordLike) return [];
    const words = segment.segment.split(/[_-]+/).filter(Boolean);
    const result = [...words];
    for (const word of words) {
      const points = [...word];
      if (/^\p{Script=Han}+$/u.test(word)) for (let i = 0; i < points.length - 1; i++) result.push(points.slice(i, i + 2).join(''));
    }
    return result;
  }).map(token => token.slice(0, 100));
}

export async function loadIndexFile(filename: string) {
  const bytes = await readFile(filename);
  if (bytes.length > 64 * 1024 * 1024) throw new Error('文档超过 64 MiB。');
  return { bytes, checksum: createHash('sha256').update(bytes).digest('hex') };
}
