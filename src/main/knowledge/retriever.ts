import type { Pool } from 'pg';
import type { Passage, Retriever } from '../../../packages/knowledge-core/src/index';
import { keywords } from './documents';

export const lookupDimensions = 1024;
export const vector = (values: number[]) => {
  if (!Array.isArray(values) || values.length !== lookupDimensions || values.some(value => !Number.isFinite(value))) {
    throw new Error('向量模型必须返回 1024 维有限数值。');
  }
  return '[' + values.join(',') + ']';
};

export function bridgeTokens(text: string) {
  const symbols = text.match(/[a-zA-Z][\w.]*(?:[-:/][\w.]+)*/g) ?? [];
  return [...new Set([...symbols.map(token => token.replace(/[.]+$/, '').toLowerCase()), ...keywords(text)])]
    .filter(token => /^[\p{L}\p{N}][\p{L}\p{N}_.:/-]{1,79}$/u.test(token))
    .filter(token => !/^(?:return|undefined|null|type|const|function|interface|import|export|this|from|then|with|that|true|false|for|and|the|async|await)$/i.test(token));
}
// Keep indivisible code identifiers in the same representation for indexing and querying.
export const exactLexeme = (token: string) => /[_.:/-]/.test(token) ? 'symx' + Buffer.from(token).toString('hex') : token;
export const lexicalTokens = (text: string) => [...new Set([...bridgeTokens(text), ...keywords(text)])];
export const queryText = (text: string) => lexicalTokens(text).map(exactLexeme)
  .map(token => "'" + token.replaceAll("'", "''") + "'").slice(0, 32).join(' | ');

type Library = { id: string; signature?: string | null };
const fields = 'c.id,c.library_id AS "libraryId",c.source_id AS "sourceId",s.label,c.locator,left(c.text,2400) AS text';

export class PgRetriever implements Retriever {
  private readonly ids: string[];

  constructor(private readonly pool: Pool, private readonly libraries: Library[],
    private readonly embeddings: (id: string, query: string[], signal: AbortSignal) => Promise<number[][]>) {
    this.ids = libraries.map(library => library.id);
  }

  async recall({ queries, hyde, mode, signal }: Parameters<Retriever['recall']>[0]) {
    const lists: Passage[][] = [];
    for (const library of this.libraries) {
      signal.throwIfAborted();
      const embedded = mode !== 'lexical' && mode !== 'bm25' && library.signature
        ? await this.embeddings(library.id, [...queries, ...(hyde ? [hyde] : [])], signal) : [];
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN READ ONLY');
        await client.query('SET LOCAL hnsw.ef_search = 100');
        await client.query('SET LOCAL hnsw.iterative_scan = strict_order');
        for (const query of mode === 'vector' ? [] : queries) {
          signal.throwIfAborted();
          const terms = queryText(query);
          if (!terms) continue;
          if (mode === 'bm25') {
            const tokens = lexicalTokens(query).slice(0,32).map(exactLexeme);
            lists.push((await client.query<Passage>(`
              WITH corpus AS MATERIALIZED (
                SELECT count(*)::float8 AS n, COALESCE(avg(coalesce(term_length,length(lexemes))),1)::float8 AS average
                FROM da_chunk WHERE library_id=$1
              ), matched AS MATERIALIZED (
                SELECT id,lexemes,coalesce(term_length,length(lexemes)) AS len
                FROM da_chunk WHERE library_id=$1 AND lexemes @@ to_tsquery('simple',$2)
              ), posting AS (
                SELECT m.id,m.len,term.lexeme,cardinality(term.positions)::float8 AS tf
                FROM matched m CROSS JOIN LATERAL unnest(m.lexemes) AS term
                WHERE term.lexeme=ANY($3::text[])
              ), weights AS (
                SELECT lexeme,count(*)::float8 AS df FROM posting GROUP BY lexeme
              ), ranked AS (
                SELECT p.id,sum(ln(1+(corpus.n-w.df+.5)/(w.df+.5))*(p.tf*2.2)/
                  (p.tf+1.2*(.25+.75*p.len/greatest(corpus.average,1)))) AS rank
                FROM posting p JOIN weights w USING(lexeme) CROSS JOIN corpus GROUP BY p.id
              )
              SELECT ${fields} FROM ranked r JOIN da_chunk c ON c.id=r.id JOIN da_source s ON s.id=c.source_id
              ORDER BY r.rank DESC,c.id LIMIT 24
            `, [library.id, terms, tokens])).rows);
          } else {
            lists.push((await client.query<Passage>(`SELECT ${fields} FROM da_chunk c JOIN da_source s ON s.id=c.source_id
              WHERE c.library_id=$1 AND c.lexemes @@ to_tsquery('simple',$2)
              ORDER BY ts_rank_cd(c.lexemes,to_tsquery('simple',$2)) DESC,c.id LIMIT 24`, [library.id,terms])).rows);
          }
        }
        for (const values of embedded) {
          signal.throwIfAborted();
          lists.push((await client.query<Passage>(`SELECT ${fields} FROM da_chunk c JOIN da_source s ON s.id=c.source_id
            WHERE c.library_id=$1 AND c.embedding IS NOT NULL ORDER BY c.embedding <=> $2::vector LIMIT 24`,
          [library.id, vector(values)])).rows);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    }
    return lists;
  }

  async frequencies(terms: string[], signal: AbortSignal) {
    const result = await this.bounded(async query => query<{ term: string; df: number; total: number }>(`
      WITH corpus AS (SELECT count(*)::int AS total FROM da_chunk WHERE library_id=ANY($1::uuid[]))
      SELECT token.term,hits.df,corpus.total FROM unnest($2::text[],$3::text[]) token(term,lexeme) CROSS JOIN corpus
      CROSS JOIN LATERAL (SELECT count(*)::int AS df FROM da_chunk c
        WHERE c.library_id=ANY($1::uuid[]) AND c.lexemes @@ to_tsquery('simple',quote_literal(token.lexeme))) hits
    `, [this.ids,terms,terms.map(exactLexeme)]),signal);
    return { count: result[0]?.total ?? 0, documents: new Map(result.map(row => [row.term,row.df])) };
  }

  async expand(terms: string[], visited: ReadonlySet<string>, signal: AbortSignal) {
    const result = await this.bounded(async query => query<Passage & { term: string }>(`
      SELECT token.term,hit.id,hit."libraryId",hit."sourceId",hit.label,hit.locator,hit.text FROM unnest($2::text[],$4::text[]) WITH ORDINALITY token(term,lexeme,idx)
      CROSS JOIN LATERAL (SELECT ${fields},ts_rank_cd(c.lexemes,to_tsquery('simple',quote_literal(token.lexeme))) AS rank FROM da_chunk c JOIN da_source s ON s.id=c.source_id
        WHERE c.library_id=ANY($1::uuid[]) AND NOT(c.id=ANY($3::uuid[]))
        AND c.lexemes @@ to_tsquery('simple', quote_literal(token.lexeme))
        ORDER BY rank DESC,c.id LIMIT 4) hit
      ORDER BY token.idx,hit.rank DESC,hit.id
    `, [this.ids,terms,[...visited],terms.map(exactLexeme)]),signal);
    const lists = new Map(terms.map(term => [term, [] as Passage[]]));
    for (const { term, ...row } of result) lists.get(term)?.push(row);
    return [...lists.values()];
  }

  private async bounded<T>(operation: (query: <R extends object>(sql: string, parameters: unknown[]) => Promise<R[]>) => Promise<T>, signal: AbortSignal) {
    signal.throwIfAborted();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout = '1400ms'");
      signal.throwIfAborted();
      const result = await operation(async <R extends object>(sql: string, parameters: unknown[]) => (await client.query<R>(sql,parameters)).rows);
      signal.throwIfAborted();
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '57014') throw new DOMException('关系检索超过数据库预算。', 'TimeoutError');
      throw error;
    } finally { client.release(); }
  }

  async parent(hit: Passage, signal: AbortSignal) {
    signal.throwIfAborted();
    const value = await this.pool.query<{ parent_text: string }>(
      'SELECT parent_text FROM da_chunk WHERE id=$1 AND library_id=$2 AND library_id=ANY($3::uuid[])',
      [hit.id,hit.libraryId,this.ids],
    );
    return value.rows[0]?.parent_text ?? '';
  }
}
