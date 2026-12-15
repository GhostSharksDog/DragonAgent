import { useEffect, useRef, useState } from 'react';
import type { AppSnapshot } from '../shared/types';
import { availableRoamMotions, effectiveAnimationKey } from '../shared/animation-state';
import { chooseStartDirection, planRoam, roamDelay, ROAM_CLEARANCE } from '../shared/roam';
import { PetMotionController, type Gait, type GaitPlayback } from '../shared/locomotion';
import { type PetBehavior, validPetBehavior } from '../../shared/pet-behavior';
import { resolveVideoKey } from '../shared/action-registry';
import { Egg } from './icons';
import { RigCanvas } from './RigCanvas';
import { FrameSprite } from './FrameSprite';
import { VideoSprite } from './VideoSprite';
import { PetClickController } from './pet-click-controller';

/** 完全静止多久开始打盹；测试窗口可通过 sleepAfter 参数缩短。 */
const sleepParam = Number(new URLSearchParams(location.search).get('sleepAfter'));
const SLEEP_AFTER_MS = Number.isFinite(sleepParam) && sleepParam >= 600 ? sleepParam : 180_000;

/** 测试窗口可通过 roamAfter / roamGap 缩短首次跑动与冷却时间。 */
const roamParam = Number(new URLSearchParams(location.search).get('roamAfter'));
const ROAM_FIRST_MS = Number.isFinite(roamParam) && roamParam >= 500 ? roamParam : null;
const roamGapParam = Number(new URLSearchParams(location.search).get('roamGap'));
const ROAM_GAP_MS = Number.isFinite(roamGapParam) && roamGapParam >= 1000 ? roamGapParam : null;
const firstRoamDelay = (behavior: PetBehavior) => ROAM_FIRST_MS ?? roamDelay(true, behavior);
const laterRoamDelay = (behavior: PetBehavior) => ROAM_GAP_MS ?? roamDelay(false, behavior);

export const activityLabels: Record<AppSnapshot['assistant']['activity'], string> = {
  idle: '在这里，随时叫我', walking: '慢走中', running: '跑动中', thinking: '正在想办法…', speaking: '正在回复你…', 'awaiting-input': '有件事想问你', 'awaiting-approval': '需要你的批准', success: '已经完成啦', error: '需要处理一下',
};

export function Pet({ snapshot }: { snapshot: AppSnapshot | null }) {
  const latest = useRef(snapshot); latest.current = snapshot;
  const gesture = useRef<PetClickController | null>(null);
  const delta = useRef({ x: 0, y: 0 });
  const moving = useRef(false);
  const rigStarted = useRef(Date.now());
  const [error, setError] = useState(false);
  const inputAt = useRef(0);
  const [failedFrame, setFailedFrame] = useState(false);
  const [sleep, setSleep] = useState<'awake' | 'start' | 'loop' | 'end'>('awake');
  const [finishedShot, setFinishedShot] = useState<string | null>(null);
  // 点击/拖动的即时反馈，优先级高于任务状态，播完或松手就撤。
  const [localAction, setLocalAction] = useState<'click' | 'drag' | null>(null);
  const controller = useRef<PetMotionController | null>(null);
  const [gaitPlayback, showGait] = useState<GaitPlayback>();
  const motionInFlight = useRef(false);
  const horizontalKey = useRef<'left' | 'right' | undefined>(undefined);
  const behavior = validPetBehavior(snapshot?.petBehavior);
  const behaviorRef = useRef(behavior); behaviorRef.current = behavior;
  const behaviorKey = JSON.stringify(behavior);
  const sleepRef = useRef(sleep); sleepRef.current = sleep;
  const nextRoamAt = useRef(Date.now() + firstRoamDelay(behavior));
  const [gaze, setGaze] = useState<'left' | 'right' | 'center'>('center');
  const dragging = useRef(false);
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const activity = snapshot?.assistant.activity ?? 'idle';
  const state = activity === 'idle' ? snapshot?.motion ?? 'idle' : activity;
  const skin = snapshot?.skin;
  const awakeName = gaitPlayback && activity === 'idle'
    ? `${gaitPlayback.motion}-${gaitPlayback.direction}`
    : effectiveAnimationKey(skin?.manifest, activity, snapshot?.motion ?? 'idle', snapshot?.direction ?? 'right');
  useEffect(() => window.pet.onGaze?.(setGaze), []);
  // 完全静止够久就趴下：先放起手式，再循环；被点醒时补一个收尾动作，有任务时立刻回到当前动作。
  const resting = activity === 'idle' && (snapshot?.motion ?? 'idle') === 'idle' && !gaitPlayback;
  const videos = skin?.manifest.videos;
  const sleepKey = sleep === 'start' ? 'sleep-start' : sleep === 'loop' ? 'sleep-loop' : sleep === 'end' ? 'sleep-end' : undefined;
  // 一次性动作（success / error / click）播一遍就回常态，否则会卡在末帧。
  const oneShotKey = !gaitPlayback && videos?.[awakeName]?.loop === false && !awakeName.startsWith('sleep-') ? awakeName : null;
  const localKey = localAction && videos?.[localAction] ? localAction : null;
  const requested = localKey ?? (resting && sleepKey && videos?.[sleepKey] ? sleepKey : oneShotKey ? (finishedShot === oneShotKey ? 'idle' : oneShotKey) : awakeName);
  const name = resolveVideoKey(videos, requested);
  const wakeUp = () => setSleep(phase => phase === 'loop' && videos?.['sleep-end'] ? 'end' : phase);
  const sleepEnded = () => setSleep(phase => phase === 'start' ? (videos?.['sleep-loop'] ? 'loop' : 'awake') : phase === 'end' ? 'awake' : phase);
  // 当前动作的名称变了，允许同一段一次性动画下次重新播放。
  useEffect(() => { setFinishedShot(null); }, [awakeName]);
  const handleEnded = () => {
    if (localAction === 'click') { setLocalAction(null); return; }
    if (sleepKey) { sleepEnded(); return; }
    if (oneShotKey) setFinishedShot(oneShotKey);
  };
  useEffect(() => {
    if (!videos?.['sleep-start']) { setSleep('awake'); return; }
    // 有任务就立刻醒，动画优先响应状态。
    if (!resting) { setSleep('awake'); return; }
    if (sleep !== 'awake') return;
    const timer = window.setTimeout(() => setSleep(phase => phase === 'awake' ? 'start' : phase), SLEEP_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [resting, videos, sleep]);
  const spriteScale = skin ? Math.min(viewport.width / skin.manifest.width, (viewport.height - 24) / skin.manifest.height) : 1;
  useEffect(() => { setFailedFrame(false); }, [skin?.baseUrl]);
  const activateReply = () => {
    const current = latest.current;
    const hide = current?.bubbleMode === 'quick' && (current?.quickView ?? 'chat') === 'chat';
    void (hide ? window.pet.setBubbleMode('hidden') : window.pet.showReply(inputAt.current)).catch(() => setError(true));
  };
  if (!gesture.current) gesture.current = new PetClickController({
    single: () => { setLocalAction('click'); activateReply(); },
    double: () => { void window.pet.openQuota(inputAt.current).catch(() => setError(true)); },
    drag: (dx, dy) => { if (!dragging.current) { dragging.current = true; setLocalAction('drag'); } delta.current.x += dx; delta.current.y += dy; queueDrag(); },
  });
  useEffect(() => () => gesture.current?.cancel(), []);

  const postponeRoam = () => { nextRoamAt.current = Date.now() + laterRoamDelay(behaviorRef.current); };
  const stopMotion = () => {
    if (controller.current) postponeRoam();
    controller.current = null;
    horizontalKey.current = undefined;
    showGait(undefined);
  };
  const publishMotion = (engine: PetMotionController) => {
    if (engine !== controller.current) return;
    if (!engine.playback) { stopMotion(); return; }
    showGait(engine.playback);
  };
  const makeController = (direction: 'left' | 'right') => {
    const manifest = latest.current?.skin?.manifest;
    const available = availableRoamMotions(manifest);
    const gait: Gait = {};
    for (const motion of ['walking', 'running'] as const) {
      if (!available[motion]) continue;
      const key = `${motion}-${direction}`;
      const video = manifest?.videos?.[key];
      const frames = manifest?.animations[key];
      if (video) gait[motion] = video.gait ?? { loopStart: 0, loopEnd: Infinity, stride: 1 };
      else if (frames) gait[motion] = { loopStart: 0, loopEnd: (frames.atlas?.indices.length ?? frames.frames.length) / frames.fps, stride: 1 };
    }
    if (!gait.walking && !gait.running) return;
    const size = Math.max(.25, Math.min(3, (window.innerHeight - 8) / 122));
    return new PetMotionController(gait, behaviorRef.current.speed, size);
  };
  const onMotionFrame = (id: number, time: number) => {
    const engine = controller.current;
    if (!engine || motionInFlight.current) return;
    const before = engine.playback;
    const pixels = engine.frame(id, time);
    if (engine.playback !== before) publishMotion(engine);
    if (!pixels) return;
    motionInFlight.current = true;
    void window.pet.drag(pixels, 0).then(result => {
      if (engine !== controller.current) return;
      if (result && typeof result === 'object' && 'dx' in result && result.dx !== pixels) {
        engine.atBoundary();
        publishMotion(engine);
      }
    }).catch(() => { setError(true); stopMotion(); }).finally(() => { motionInFlight.current = false; });
  };
  const onMotionEnd = (id: number) => {
    const engine = controller.current;
    if (!engine) return;
    engine.ended(id);
    publishMotion(engine);
  };
  const steer = (direction: 'left' | 'right', run: boolean) => {
    const current = latest.current;
    if (!current) return;
    const engine = controller.current ?? makeController(direction);
    if (!engine) return;
    controller.current = engine;
    engine.steer(direction, run);
    publishMotion(engine);
  };
  const releaseMotion = () => {
    horizontalKey.current = undefined;
    const engine = controller.current;
    if (!engine?.isManual) return;
    engine.release();
    publishMotion(engine);
  };
  useEffect(() => {
    if (activity !== 'idle' || (snapshot?.bubbleMode ?? 'hidden') !== 'hidden') stopMotion();
  }, [activity, snapshot?.bubbleMode]);
  useEffect(() => { stopMotion(); }, [skin?.baseUrl, behaviorKey, failedFrame]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const config = behaviorRef.current;
      const current = latest.current;
      if (!current || !config.enabled || controller.current || dragging.current || Date.now() < nextRoamAt.current) return;
      if (current.assistant.activity !== 'idle' || current.bubbleMode !== 'hidden' || document.visibilityState !== 'visible') return;
      if (sleepRef.current !== 'awake' && !config.wake) return;
      const clearance = Math.max(ROAM_CLEARANCE, config.distancePx + 80);
      const left = (window.screen as Screen & { availLeft?: number }).availLeft ?? 0;
      const direction = chooseStartDirection(window.screenX, window.outerWidth, left, window.screen.availWidth, Math.random, clearance);
      const engine = makeController(direction);
      if (!engine) { postponeRoam(); return; }
      const motions = availableRoamMotions(current.skin?.manifest);
      const legs = planRoam(motions, config, Math.random, direction);
      controller.current = engine;
      engine.roam(legs.map(leg => ({ direction: leg.direction, distance: leg.distance, run: leg.phases.some(phase => phase.motion === 'running') })));
      publishMotion(engine);
    }, 500);
    const visibility = () => {
      if (document.visibilityState === 'hidden') stopMotion();
      else nextRoamAt.current = Date.now() + firstRoamDelay(behaviorRef.current);
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  const dragFrame = useRef(0);
  function queueDrag() {
    if (dragFrame.current) return;
    dragFrame.current = requestAnimationFrame(() => { dragFrame.current = 0; void flushDrag(); });
  }

async function flushDrag() {
    if (moving.current) return;
    moving.current = true;
    try {
      while (delta.current.x || delta.current.y) {
        const current = delta.current;
        delta.current = { x: 0, y: 0 };
        await window.pet.drag(current.x, current.y);
      }
    } catch { setError(true); delta.current = { x: 0, y: 0 }; }
    finally { moving.current = false; }
  }

  return <main className={`pet-stage state-${state}`}>
    <button className="pet-button" aria-label="查看龙娘回复；双击查看Codex额度；拖动或按方向键移动桌宠，按住 Shift 加左右方向键跑动" aria-describedby="pet-status"
      onPointerDown={event => {
        if (event.button !== 0) { gesture.current?.cancel(); return; }
        event.preventDefault();
        stopMotion();
        postponeRoam();
        event.currentTarget.setPointerCapture(event.pointerId);
        wakeUp();
        gesture.current?.down({ x: event.screenX, y: event.screenY });
      }}
      onPointerMove={event => {
        gesture.current?.move({ x: event.screenX, y: event.screenY });
      }}
      onPointerUp={event => {
        if (event.button !== 0) return;
        inputAt.current = Date.now();
        gesture.current?.up({ x: event.screenX, y: event.screenY });
        if (dragging.current) { dragging.current = false; setLocalAction(null); }
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => gesture.current?.cancel()}
      onLostPointerCapture={() => { if (gesture.current?.pressed) gesture.current.cancel(); }}
      onContextMenu={event => { event.preventDefault(); stopMotion(); postponeRoam(); gesture.current?.cancel(); void window.pet.showContextMenu().catch(() => setError(true)); }}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); stopMotion(); postponeRoam(); gesture.current?.cancel(); inputAt.current = Date.now(); if (!event.repeat) activateReply(); return; }
        if (event.key === 'Shift' && horizontalKey.current) { steer(horizontalKey.current, true); return; }
        if (!event.key.startsWith('Arrow')) return;
        event.preventDefault(); postponeRoam(); gesture.current?.cancel();
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { stopMotion(); void window.pet.drag(0, event.key === 'ArrowUp' ? -12 : 12).catch(() => setError(true)); return; }
        const direction = event.key === 'ArrowLeft' ? 'left' : 'right';
        horizontalKey.current = direction;
        steer(direction, event.shiftKey);
      }}
      onKeyUp={event => {
        if (event.key === 'Shift' && horizontalKey.current) steer(horizontalKey.current, false);
        if ((event.key === 'ArrowLeft' && horizontalKey.current === 'left') || (event.key === 'ArrowRight' && horizontalKey.current === 'right')) releaseMotion();
      }}
      onBlur={releaseMotion}>
      <span id="pet-status" className="sr-only">{failedFrame ? '动画加载失败，请检查素材' : error ? '右键打开完整对话查看状态' : activityLabels[activity]}</span>
      {skin?.manifest.rig && !failedFrame ? <RigCanvas skin={skin} playback={snapshot?.rigPlayback ?? { control: { activity, motion: snapshot?.motion ?? "idle", direction: snapshot?.direction ?? "right" }, startedAt: snapshot?.animationStartedAt ?? rigStarted.current }} width={viewport.width} height={viewport.height} view={{ scale: spriteScale, x: viewport.width / 2 - skin.manifest.anchor.x * spriteScale, y: viewport.height - 8 - skin.manifest.anchor.y * spriteScale }} onError={() => setFailedFrame(true)} /> : skin && !failedFrame && skin.manifest.videos && Object.keys(skin.manifest.videos).length ? <VideoSprite skin={skin} animationKey={name} width={viewport.width} height={viewport.height} motion={requested === awakeName ? gaitPlayback : undefined} playbackRate={gaitPlayback?.rate ?? 1} onMotionFrame={onMotionFrame} onMotionEnd={onMotionEnd} mirror={gaze === 'left' && activity === 'idle' && !gaitPlayback} onEnded={handleEnded} onError={() => setFailedFrame(true)} /> : skin && !failedFrame ? <FrameSprite skin={skin} animationKey={name} startedAt={gaitPlayback ? undefined : snapshot?.animationStartedAt} motion={requested === awakeName ? gaitPlayback : undefined} onMotionFrame={onMotionFrame} width={viewport.width} height={viewport.height} onError={() => setFailedFrame(true)} /> : <Egg className="pet-egg" />}
      {(!skin || failedFrame) && <span className="pet-placeholder-label">{failedFrame ? '素材加载失败' : '临时形象'}</span>}
    </button>
  </main>;
}
