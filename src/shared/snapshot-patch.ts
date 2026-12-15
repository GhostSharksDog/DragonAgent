import type { AgentSession, Snapshot } from './contracts';

export type SnapshotPatch = {
  from: number;
  revision: number;
  fields: Partial<Omit<Snapshot, 'sessions' | 'revision'>>;
  order?: string[];
  sessions: {
    id: string;
    fields: Partial<AgentSession>;
    messages?: TailPatch<AgentSession['messages'][number]>;
    tools?: TailPatch<AgentSession['tools'][number]>;
  }[];
};

type TailPatch<Item> = { prefix: number; items: Item[] };
const equal = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

function tail<T>(before: T[], after: T[]): TailPatch<T> | undefined {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && equal(before[prefix],after[prefix])) prefix++;
  if (prefix === before.length && prefix === after.length) return undefined;
  return { prefix, items: after.slice(prefix) };
}

export function diffSnapshot(before: Snapshot, after: Snapshot): SnapshotPatch {
  const fields: SnapshotPatch['fields'] = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof typeof fields>) {
    if (key === ('sessions' as string) || key === ('revision' as string) || equal(before[key],after[key])) continue;
    Object.assign(fields,{ [key]: after[key] });
  }
  const previous = new Map(before.sessions.map(session => [session.id,session]));
  const sessions: SnapshotPatch['sessions'] = [];
  for (const next of after.sessions) {
    const old = previous.get(next.id);
    if (!old) { sessions.push({ id: next.id, fields: next }); continue; }
    const { messages: _messages, tools: _tools, ...meta } = next;
    const changes: Partial<AgentSession> = {};
    for (const key of new Set([...Object.keys(old), ...Object.keys(meta)]) as Set<keyof typeof meta>) {
      if (key === ('messages' as string) || key === ('tools' as string) || equal(old[key],meta[key])) continue;
      Object.assign(changes,{ [key]: meta[key] });
    }
    const messages = tail(old.messages,next.messages);
    const tools = tail(old.tools,next.tools);
    if (messages || tools || Object.keys(changes).length) sessions.push({ id: next.id, fields: changes, messages, tools });
  }
  const order = after.sessions.map(session => session.id);
  return { from: before.revision, revision: after.revision, fields, sessions,
    order: equal(order,before.sessions.map(session => session.id)) ? undefined : order };
}

export function applySnapshotPatch(before: Snapshot, patch: SnapshotPatch): Snapshot | undefined {
  if (before.revision !== patch.from || patch.revision <= patch.from) return undefined;
  const sessions = new Map(before.sessions.map(session => [session.id,session]));
  for (const item of patch.sessions) {
    const previous = sessions.get(item.id);
    const next = { ...previous, ...item.fields } as AgentSession;
    if (item.messages) next.messages = [...(previous?.messages.slice(0,item.messages.prefix) ?? []), ...item.messages.items];
    if (item.tools) next.tools = [...(previous?.tools.slice(0,item.tools.prefix) ?? []), ...item.tools.items];
    sessions.set(item.id,next);
  }
  const order = patch.order ?? before.sessions.map(session => session.id);
  const selected = order.map(id => sessions.get(id));
  if (selected.some(item => !item)) return undefined;
  return { ...before, ...patch.fields, revision: patch.revision, sessions: selected as AgentSession[] };
}
