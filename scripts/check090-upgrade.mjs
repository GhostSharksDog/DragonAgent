import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Store } from '../src/main/store.ts';

const input = process.argv[2];
assert.ok(input,'Provide the absolute workspace path to a backup of dragonagent.db.');
const scratch = mkdtempSync(path.resolve('.cache/check090-upgrade-'));
copyFileSync(input,path.join(scratch,'dragonagent.db'));
const old = new DatabaseSync(input,{readOnly:true});
const previous = old.prepare('SELECT version,json FROM app_state WHERE id=1').get();
assert.ok(previous);
const previousState = JSON.parse(previous.json);
const priorSessions = previous.version === 6 ? old.prepare('SELECT id, json FROM app_session ORDER BY ordinal').all().map(row => ({
  ...JSON.parse(row.json),
  ...Object.fromEntries(old.prepare('SELECT kind,json FROM app_session_content WHERE session_id=?').all(row.id).map(item => [item.kind,JSON.parse(item.json)])),
})) : previousState.sessions;
const secretRows = old.prepare('SELECT id,encrypted FROM secrets ORDER BY id').all();
old.close();
const upgraded = new Store(scratch);
try {
  const current = upgraded.load();
  assert.deepEqual(current.settings.profiles,previousState.settings.profiles);
  assert.deepEqual(current.settings.mcp,previousState.settings.mcp);
  assert.deepEqual(current.memory,previousState.memory);
  assert.deepEqual(current.sessions.map(session=>session.id),priorSessions.map(session=>session.id));
  for (const [index,session] of priorSessions.entries()) {
    const after = current.sessions[index];
    assert.equal(after.draft,session.draft);
    assert.deepEqual(after.messages.map(({ sequence, ...message })=>message),session.messages.map(({ sequence, ...message })=>message));
    assert.deepEqual(after.versions,session.versions);
    assert.deepEqual(after.draftAttachments,session.draftAttachments ?? []);
  }
  for (const { id,encrypted } of secretRows) assert.deepEqual(upgraded.secret(id),encrypted);
  assert.equal(upgraded.load().sessions.length,priorSessions.length);
  if (previous.version<6) assert.ok(readdirSync(scratch).some(name=>name.startsWith('dragonagent.db.v'+previous.version+'-')));
  console.log(JSON.stringify({ previousSchema:previous.version, currentSchema:6, sessions:current.sessions.length, encryptedRows:secretRows.length, preserved:true }));
} finally { upgraded.close(); }
