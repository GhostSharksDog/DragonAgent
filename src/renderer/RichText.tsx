import { WebLink } from './WebLink';
import {remarkEmphasis,copyProse} from './remark-emphasis';
import {remarkCjkLink} from './remark-cjk-link';
import React, { isValidElement, memo, useLayoutEffect, useRef, useState } from 'react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import type { Action, FileArtifact } from '../shared/contracts';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import './rich-text.css';
import { Icon } from './Icons';
import { ImageCard } from './ImageCard';

export function CopyButton({ text, label = '复制', iconOnly=false, prose=false }: { text: string | (() => string); label?: string; iconOnly?:boolean; prose?:boolean }) {
  const [status, setStatus] = useState('');
  return <button className={`plain copy-button ${iconOnly?'icon-copy':''}`} aria-label={status||label} title={status||label} onClick={async () => {
    try { const value=typeof text==='function'?text():text;await navigator.clipboard.writeText(prose?copyProse(value):value); setStatus('已复制'); }
    catch { setStatus('复制失败'); }
  }}>{iconOnly?<><Icon name={status==='已复制'?'check':'copy'} size={16}/><span className="sr-only" role="status">{status}</span></>:status || label}</button>;
}
function CodeBlock({ children }: { children?: React.ReactNode }) {
  const code = useRef<HTMLPreElement>(null);
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const language = isValidElement<{className?:string}>(children)
    ? children.props.className?.match(/\blanguage-([\w+-]+)/)?.[1] : undefined;
  useLayoutEffect(() => {
    const text = code.current?.textContent ?? '';
    setLong(text.length > 2500 || text.split('\n').length > 22);
  },[children]);
  return <div className="code-card">
    <div className="code-toolbar"><span><Icon name="code" size={15}/> {language || '代码'}</span><CopyButton label="复制代码" text={() => code.current?.textContent ?? ''}/></div>
    <pre ref={code} data-collapsed={long && !expanded}>{children}</pre>
    {long && <button className="plain code-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起代码' : '展开代码'} <Icon name="chevron" size={14}/></button>}
  </div>;
}
/** 快照会克隆 artifacts；只比较链接相关字段，避免同一批文件让历史 Markdown 反复解析。 */
function sameFiles(a?: FileArtifact[], b?: FileArtifact[]) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((file, index) => {
    const other = b[index];
    return file.id === other.id && file.path === other.path && file.name === other.name && file.size === other.size && file.modifiedAt === other.modifiedAt;
  });
}
function RichTextView({ text, files=[], sessionId, act }: { text: string; files?:FileArtifact[]; sessionId?:string; act?:(a:Action)=>Promise<unknown> }) {
  const match=(href:string)=>{try{const normalized=decodeURIComponent(href).replace(/^file:\/\/\/?/i,'').replace(/^\/([a-z]:)/i,'$1').replace(/:\d+(?::\d+)?$/,'').replace(/\\/g,'/').toLowerCase();return files.find(f=>f.path.replace(/\\/g,'/').toLowerCase()===normalized);}catch{return undefined;}};
  // 图片不直接铺开：先给一行可收纳的卡片，展开才取图，双击再看大图。
  const picture=(alt:string|undefined,src:string|undefined)=>{
    const file=typeof src==='string'?match(src):undefined;
    if(file&&act&&sessionId)return <ImageCard name={file.name} size={file.size} load={async()=>{const result=await act({type:'artifact.preview',sessionId,artifactId:file.id}) as {url?:string}|undefined;return result?.url;}}/>;
    if(typeof src==='string'&&/^(https?:|data:|artifact:)/i.test(src))return <ImageCard name={alt||'图片'} src={src}/>;
    return <span className="hint">{alt?`图片：${alt}`:'图片'}</span>;
  };
  return <div className="rich-text"><Markdown remarkPlugins={[remarkGfm,remarkCjkLink,remarkEmphasis]} rehypePlugins={[rehypeHighlight]} urlTransform={url=>match(url)?url:defaultUrlTransform(url)} components={{
    pre: CodeBlock,
    a: ({ href, children }) => {const file=match(href??'');return file&&sessionId?<button className="plain file-link" onClick={()=>void window.dragon.action({type:'artifact.preview',sessionId,artifactId:file.id})}>{children}</button>:/^https?:\/\//i.test(href ?? '') ? <WebLink href={href!}>{children}</WebLink> : <span title={href}>{children}</span>;},
    img: ({ alt, src }) => picture(alt, typeof src==='string'?src:undefined),
    table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
  }}>{text}</Markdown></div>;
}
/**
 * 流式输出时只有正在增长的那条消息文本会变；历史消息的 text 与文件列表
 * 不变时直接复用已解析的 Markdown，避免每个 token 重排整段历史。
 */
export const RichText = memo(RichTextView, (previous, next) => previous.text === next.text && previous.sessionId === next.sessionId && previous.act === next.act && sameFiles(previous.files, next.files));
