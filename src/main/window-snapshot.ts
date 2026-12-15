import type { Snapshot } from '../shared/contracts';
import { isBusy } from '../shared/contracts';

export type WindowKind = 'workbench' | 'pet' | 'bubble';

export function windowSnapshot(state: Snapshot, kind: WindowKind): Snapshot {
  if (kind === 'workbench') return state;
  const { selectedSessionId, petChat, petSpeech, petView, compactBubbleLayout, quota, balances,
    animationStartedAt, resolvedTheme, settings, revision, version, skin } = state;
  const sessions = kind === 'pet' ? state.sessions
    .filter(session => session.id === selectedSessionId || session.id === petChat?.sessionId || isBusy(session))
    .map(session => ({
      ...session, notes: undefined, messages: session.messages.length ? [{
        ...session.messages.at(-1)!, attachments: undefined, text: '',
      }] : [], draft: '', draftAttachments: [], pending: session.pending.map(pending => ({
        id: pending.id, kind: pending.kind, sessionId: pending.sessionId, runId: pending.runId,
        title: pending.title, details: '',
      })), tools: [], tasks: undefined, versions: undefined, attempts: undefined, artifacts: undefined,
      knowledgeSearches: undefined, knowledgeCitations: undefined, plans: undefined, collaborationHistory: undefined,
      collaborationState: undefined, handoff: undefined, error: undefined,
    })) : [];
  return {
    revision, version, resolvedTheme, animationStartedAt, skin, petView, compactBubbleLayout, selectedSessionId,
    petSpeech: kind === 'pet' ? petSpeech : undefined,
    petChat: petChat && (kind === 'pet' ? { sessionId: petChat.sessionId } : { draft: petChat.draft }),
    settings: {
      ...settings, profiles: kind === 'bubble' ? settings.profiles : [], mcp: [], codexPath: '',
      knowledge: undefined, assistant: undefined, wallpaper: undefined,
    },
    sessions, memory: [], mcp: [], backends: state.backends, quota, account: state.account, balances,
    codexCatalog: { status: 'idle', models: [] },
  };
}
