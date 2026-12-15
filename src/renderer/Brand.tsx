import type { ModelProfile } from '../shared/contracts';
import { Icon } from './Icons';

export type BrandState = 'idle' | 'thinking' | 'searching' | 'working' | 'waiting' | 'success' | 'error';

export function DragonMark({ size = 36, state = 'idle' }: { size?: number; state?: BrandState }) {
  return <svg className="dragon-mark" data-state={state} width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path className="dragon-track" d="M15 39a20 20 0 1 0-8-23" strokeWidth="1.2" strokeLinecap="round"/>
    <path className="dragon-body" d="M12 34V15L7 7l9 3 4-6 3 7c10 0 18 7 18 16 0 9-7 15-17 15h-6c-6 0-9-3-9-7 0-5 6-8 12-7 4 1 7 4 6 7-1 2-4 2-6 1" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="m21 17 3 1" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"/>
    <circle className="dragon-status" cx="39" cy="9" r="4"/>
  </svg>;
}

export function ModelMark({ profile, codex, size = 16 }: { profile?: ModelProfile; codex?: boolean; size?: number }) {
  let host = '';
  try { host = new URL(profile?.baseUrl ?? '').hostname; } catch { /* A custom profile can be incomplete. */ }
  if (codex || host === 'api.openai.com') return <span className="provider-mark provider-openai"><Icon name="model" size={size}/></span>;
  if (host === 'api.deepseek.com') return <span className="provider-mark provider-deepseek"><Icon name="waves" size={size}/></span>;
  if (host === 'api.anthropic.com') return <span className="provider-mark provider-anthropic"><Icon name="sun" size={size}/></span>;
  if (host === 'dashscope.aliyuncs.com' || host.endsWith('.dashscope.aliyuncs.com')) return <span className="provider-mark provider-qwen"><Icon name="gem" size={size}/></span>;
  return <DragonMark size={size}/>;
}

export function FileMark({ name, size = 20 }: { name: string; size?: number }) {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  const type = /^(?:docx?|rtf)$/.test(extension) ? 'document' : /^(?:xlsx?|csv)$/.test(extension) ? 'sheet'
    : /^(?:pptx?)$/.test(extension) ? 'slides' : /^(?:png|jpe?g|webp|gif|svg)$/.test(extension) ? 'image'
    : /^(?:zip|7z|gz|tar)$/.test(extension) ? 'archive' : /^(?:ts|tsx|js|jsx|py|rs|cs|go|java|cpp|html|css|json|sql)$/.test(extension) ? 'code'
    : extension === 'pdf' ? 'pdf' : /^(?:md|txt)$/.test(extension) ? 'document' : 'file';
  return <span className="file-mark" data-type={type}><Icon name={type} size={size}/></span>;
}
