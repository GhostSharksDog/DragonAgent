import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Chunk } from './documents';
import { keywords } from './documents';
import { bridgeTokens, exactLexeme, vector } from './retriever';

type IndexedChunk = { id: string; chunk: Chunk; signature: string; ready: boolean };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export async function indexDocument(pool: Pool, input: {
  sourceId: string;
  libraryId: string;
  signature: string;
  file: string;
  label: string;
  root?: string;
  sourceDigest: string;
  chunks: Chunk[];
  embed(text: string[], signal: AbortSignal): Promise<number[][]>;
  enhance?: (parent: string, signal: AbortSignal) => Promise<string>;
  enhancerVersion?: string;
  signal: AbortSignal;
}) {
  const { sourceId, libraryId, signal, chunks } = input;
  const existing = (await pool.query<{ id: string; chunk_key: string | null; vector_key: string | null; ready: boolean }>(
    'SELECT id,chunk_key,vector_key,embedding IS NOT NULL AS ready FROM da_chunk WHERE library_id=$1 AND source_id=$2',
    [libraryId,sourceId],
  )).rows;
  const keys = new Map(existing.map(row => [row.chunk_key,row]));
  const indexed: IndexedChunk[] = chunks.map(chunk => {
    const signature = digest(JSON.stringify([input.signature,input.enhancerVersion,chunk.context,chunk.parent,chunk.text]));
    const previous = keys.get(chunk.id);
    return { id: previous?.id ?? randomUUID(), chunk, signature, ready: previous?.vector_key === signature && previous.ready };
  });
  await transaction(pool, async client => {
    signal.throwIfAborted();
    const library = await client.query('UPDATE da_library SET signature=$1 WHERE id=$2 AND (signature IS NULL OR signature=$1)', [input.signature,libraryId]);
    if (!library.rowCount) throw new Error('知识库或模型配置已改变，请重新导入。');
    await client.query(`
      INSERT INTO da_source(id,library_id,label,filename,digest,updated_at,root,vector_complete)
      VALUES($1,$2,$3,$4,$5,$6,$7,false)
      ON CONFLICT(id) DO UPDATE SET label=excluded.label,digest=excluded.digest,
        updated_at=excluded.updated_at,root=excluded.root,vector_complete=false
    `, [sourceId,libraryId,input.label,input.file,input.sourceDigest,Date.now(),input.root ?? null]);
    await client.query('DELETE FROM da_chunk WHERE library_id=$1 AND source_id=$2 AND NOT(id=ANY($3::uuid[]))',
      [libraryId,sourceId,indexed.map(item => item.id)]);
    for (const row of indexed) {
      signal.throwIfAborted();
      const { chunk } = row;
      const body = keywords(chunk.text);
      const terms = [...body, ...bridgeTokens(chunk.text), ...keywords(chunk.context), ...bridgeTokens(chunk.context)].map(exactLexeme);
      await client.query(`
        INSERT INTO da_chunk(id,library_id,source_id,locator,text,context,parent_text,lexemes,embedding,chunk_key,vector_key,term_length)
        VALUES($1,$2,$3,$4,$5,$6,$7,to_tsvector('simple',$8),NULL,$9,$10,$11)
        ON CONFLICT(id) DO UPDATE SET locator=excluded.locator,text=excluded.text,context=excluded.context,
          parent_text=excluded.parent_text,lexemes=excluded.lexemes,chunk_key=excluded.chunk_key,term_length=excluded.term_length,
          embedding=CASE WHEN da_chunk.vector_key=excluded.vector_key THEN da_chunk.embedding ELSE NULL END,
          vector_key=excluded.vector_key
      `, [row.id,libraryId,sourceId,chunk.locator,chunk.text,chunk.context,chunk.parent,terms.join(' '),
        chunk.id,row.signature,terms.length]);
    }
    signal.throwIfAborted();
  });
  const pending = indexed.filter(item => !item.ready);
  const enhancements = new Map<string,string>();
  if (input.enhance) for (const parent of new Set(pending.map(item => item.chunk.parent))) {
    signal.throwIfAborted();
    const enhanced = await input.enhance(parent,signal);
    enhancements.set(parent,enhanced.slice(0,280));
  }
  for (let offset = 0; offset < pending.length; offset += 8) {
    signal.throwIfAborted();
    const batch = pending.slice(offset, offset + 8);
    const values = await input.embed(batch.map(({ chunk }) => chunk.context + '\n' + (enhancements.get(chunk.parent) ?? '') + '\n' + chunk.text),signal);
    if (values.length !== batch.length) throw new Error('向量数量与片段数量不一致。');
    await transaction(pool, async client => {
      for (const [i,row] of batch.entries()) {
        signal.throwIfAborted();
        const saved = await client.query('UPDATE da_chunk SET embedding=$1::vector WHERE id=$2 AND library_id=$3 AND vector_key=$4',
          [vector(values[i]),row.id,libraryId,row.signature]);
        if (!saved.rowCount) throw new Error('片段已变化，请重新索引。');
      }
    });
  }
  signal.throwIfAborted();
  await pool.query('UPDATE da_source SET vector_complete=true WHERE id=$1 AND library_id=$2 AND digest=$3',
    [sourceId,libraryId,input.sourceDigest]);
  return { reused: indexed.length - pending.length, embedded: pending.length };
}

async function transaction(pool: Pool, operation: (client: import('pg').PoolClient) => Promise<void>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await operation(client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
