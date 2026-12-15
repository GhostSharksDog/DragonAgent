import type { RoamDirection, RoamMotion } from './roam';

/** Seconds on the source clip. The intro and outro never enter the repeating gait. */
export interface GaitTiming {
  loopStart: number;
  loopEnd: number;
  stopEnd?: number;
  stride: number;
}

export interface Gait {
  walking?: GaitTiming;
  running?: GaitTiming;
}

export interface GaitLeg {
  direction: RoamDirection;
  distance: number;
  run: boolean;
}

export interface GaitPlayback {
  id: number;
  state: 'turn' | 'walk' | 'run' | 'brake' | 'stop';
  motion: RoamMotion;
  direction: RoamDirection;
  start: number;
  end: number;
  loop: boolean;
  rate: number;
}

let playbackSerial = 0;

export class PetMotionController {
  playback?: GaitPlayback;
  private leg?: GaitLeg;
  private route: GaitLeg[] = [];
  private manual = false;
  private requested?: GaitLeg;
  private previousTime?: number;
  private travelled = 0;
  private sent = 0;
  private speed = 0;
  private brakeSpeed = 0;

  constructor(private readonly gait: Gait, private readonly rate: number, private readonly scale: number) {}

  roam(legs: GaitLeg[]) {
    this.route = [...legs];
    this.nextLeg();
  }

  steer(direction: RoamDirection, run: boolean) {
    const requested = { direction, run, distance: Infinity };
    this.requested = requested;
    this.route = [];
    if (!this.playback) this.begin(requested, true);
    else if (this.manual && this.leg?.direction === direction) this.leg = requested;
    else this.brake();
  }

  release() {
    if (!this.requested && !this.manual) return;
    this.requested = undefined;
    if (this.manual) this.brake();
  }

  get isManual() { return this.manual || !!this.requested; }

  private nextLeg() {
    const leg = this.requested ?? this.route.shift();
    if (leg) this.begin(leg, !!this.requested);
    else {
      this.playback = undefined;
      this.leg = undefined;
      this.manual = false;
    }
  }

  private begin(leg: GaitLeg, manual: boolean) {
    this.manual = manual;
    this.leg = leg;
    this.travelled = 0;
    this.sent = 0;
    this.speed = 0;
    const motion = this.gait.walking ? 'walking' : 'running';
    const intro = this.gait[motion]?.loopStart ?? 0;
    this.play(intro > 0 ? 'turn' : motion === 'walking' ? 'walk' : 'run', motion);
  }

  private play(state: GaitPlayback['state'], motion: RoamMotion) {
    const timing = this.gait[motion]!;
    const start = state === 'turn' ? 0 : state === 'stop' ? timing.loopEnd : timing.loopStart;
    const end = state === 'turn' ? timing.loopStart : state === 'stop' ? timing.stopEnd! : timing.loopEnd;
    this.previousTime = undefined;
    this.playback = {
      id: ++playbackSerial, state, motion, direction: this.leg!.direction, start, end,
      loop: state !== 'turn' && state !== 'stop', rate: this.rate,
    };
  }

  private brake() {
    const current = this.playback;
    if (!current || current.state === 'brake' || current.state === 'stop') return;
    if (current.state === 'turn') { this.nextLeg(); return; }
    this.brakeSpeed = this.speed;
    this.play('brake', this.gait.walking ? 'walking' : current.motion);
  }

  atBoundary() {
    this.route = [];
    this.requested = undefined;
    if (this.leg) this.leg = { ...this.leg, distance: this.travelled };
    if (this.playback?.state !== 'stop') this.brake();
  }

  ended(id: number) {
    const current = this.playback;
    if (current?.id !== id) return;
    if (current.state === 'turn') this.play(current.motion === 'walking' ? 'walk' : 'run', current.motion);
    if (current.state === 'stop') this.nextLeg();
  }

  frame(id: number, time: number): number {
    const current = this.playback;
    if (current?.id !== id || !this.leg) return 0;
    const previous = this.previousTime;
    this.previousTime = time;
    if (previous === undefined || time <= previous || current.state === 'turn' || current.state === 'stop') return 0;
    const elapsed = Math.min(time - previous, .085);
    const walking = 48 * (this.gait.walking?.stride ?? 1) * this.scale;
    const running = 155 * (this.gait.running?.stride ?? 1) * this.scale;
    const remaining = this.leg.distance - this.travelled;
    const canRun = this.leg.run && !!this.gait.running && remaining > running * .8;
    const ramp = 170 * this.scale * elapsed;
    const slowing = current.state === 'brake';
    const target = slowing ? 0 : canRun ? running : walking;
    const maximum = Math.sqrt(Math.max(0, 2 * 220 * this.scale * remaining));
    const desired = Math.min(target, maximum);
    this.speed += Math.max(-ramp, Math.min(ramp, desired - this.speed));
    if (slowing && this.speed <= Math.max(3, this.brakeSpeed * .04) || remaining <= .05) {
      const walk = this.gait.walking;
      if (walk?.stopEnd && walk.stopEnd > walk.loopEnd) this.play('stop', 'walking');
      else this.nextLeg();
      return 0;
    }
    const budget = Math.min(remaining, this.speed * elapsed);
    this.travelled += budget;
    const rounded = Math.round(this.travelled);
    const pixels = rounded - this.sent;
    this.sent = rounded;
    if (!slowing) {
      if (current.state === 'walk' && canRun && this.speed >= walking * 1.35) this.play('run', 'running');
      else if (current.state === 'run' && this.gait.walking && !canRun && this.speed <= walking * 1.17) this.play('walk', 'walking');
    }
    return current.direction === 'left' ? -pixels : pixels;
  }
}
