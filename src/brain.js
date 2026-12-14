// Behaviour + procedural animation for the creature. Positions are in world-root space
// (the anchored garden frame), metres. Nothing here is a canned loop: gaze, blinks, gait,
// breathing, gill springs and behaviour choices are driven by state, noise and the viewer.
import * as THREE from 'three';
import { clamp, lerp, damp, dampAngle, wrapAngle, seg, smooth, easeOut, easeInOut, noise1, rng } from './util.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const pulse = (t, a, b) => (t > a && t < b ? Math.sin(((t - a) / (b - a)) * Math.PI) : 0);

export class Brain {
  // env: { groundY(x,z), walkable(x,z), toWorld(v), lilies, box, motes(kind, posLocal), bedY, boxOpen() }
  constructor(creature, env, seed = 1) {
    this.c = creature; this.env = env; this.r = rng(seed * 31 + 5);
    this.pos = V(); this.look = V(0, 0.2, 0.5); this.gazeOff = V();
    this._q = new THREE.Quaternion(); this._e = new THREE.Euler(); this._m = new THREE.Matrix4();
    this._init();
  }

  _init() {
    this.pos.set(0, 0, 0); this.yaw = 0; this.spd = 0; this.gy = 0; this.sink = 0; this.hop = 0; this.spin = 0; this.squash = 0;
    this.state = 'hidden'; this.st = 0; this.sub = 0; this.data = {};
    this.gazeOff.set(0, 0, 0); this.saccadeT = 0;
    this.blinkT = 2; this.blinkP = -1; this.lidClosed = 0; this.squint = 0;
    this.headYaw = 0; this.headPitch = 0; this.headRoll = 0; this.hyVel = 0; this.hpVel = 0;
    this.pitch = 0; this.curl = 0; this.gait = 0; this.turnRate = 0; this.tilt = 0;
    this.now = 0; this.lastInteract = 0; this.lastLook = -99; this.lastSniff = -99; this.recent = [];
    this.prevD = null; this.idleDur = 2; this.path = []; this.release = null;
  }

  // a creature that has not come out yet (the garden is being placed again)
  reset() {
    const att = this.state === 'sniff' ? this.data.stem : null;
    this._init();
    if (att != null) this.env.lilies.attract(att, null, 0);
    this.hide();
  }

  get P() { return this.c.personality; }

  go(state, data = {}) {
    // a sniff cut short (a tap, a flower, the viewer) lets its stem spring back instead of staying bent
    if (this.state === 'sniff' && this.data.att > 0) this.release = { stem: this.data.stem, amt: this.data.att };
    this.state = state; this.st = 0; this.sub = 0; this.data = data;
    if (state !== 'idle') { this.recent.push(state); if (this.recent.length > 3) this.recent.shift(); }
    if (state === 'idle') this.idleDur = 1.8 + this.r() * 4 * (1.2 - this.P.energy * 0.5);
  }

  startEmerge() { this.go('emerge'); this.c.group.visible = true; }
  hide() { this.go('hidden'); this.c.group.visible = false; }

  onTap() {
    this.lastInteract = this.now;
    if (this.state === 'emerge' || this.state === 'hidden') return;
    if (this.state === 'sleep') return this.go('wake');
    this.go('happy', { spin: this.r() < 0.45 });
  }
  onFlower(i, posLocal) {
    this.lastInteract = this.now;
    if (['emerge', 'hidden', 'happy', 'wake'].includes(this.state)) return;
    if (this.state === 'sleep') return this.go('wake');
    this.go('notice', { at: posLocal.clone(), then: this.r() < 0.65 ? 'sniff' : 'idle', stem: i });
  }
  onPoint(p) {
    this.lastInteract = this.now;
    if (['emerge', 'hidden', 'happy', 'wake'].includes(this.state)) return;
    if (this.state === 'sleep') return this.go('wake');
    this.go('notice', { at: p.clone().setY(0.01), then: 'visit' });
  }

  // ---- movement helpers
  fwd() { return V(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  headLocal() { return this.pos.clone().addScaledVector(this.fwd(), 0.04 * this.c.P.scale).setY(this.gy + 0.022 + (this.pitch < 0 ? -this.pitch * 0.03 : 0)); }

  planPath(target) {
    // go around the central stems instead of through them
    const a = this.pos, b = target, ab = V().subVectors(b, a); ab.y = 0;
    const L2 = ab.lengthSq(); const t = L2 > 0 ? clamp(-(a.x * ab.x + a.z * ab.z) / L2) : 0;
    const cx = a.x + ab.x * t, cz = a.z + ab.z * t;
    this.path = [];
    if (this.env.boxOpen() && Math.hypot(cx, cz) < 0.06 && Math.hypot(a.x, a.z) > 0.05 && Math.hypot(b.x, b.z) > 0.05) {
      const ang = Math.atan2(cx || a.x, cz || a.z);
      this.path.push(V(Math.sin(ang) * 0.085, 0, Math.cos(ang) * 0.085));
    }
    this.path.push(target.clone());
  }

  // returns true on arrival at the last waypoint
  follow(dt, w, vmax) {
    if (!this.path.length) return true;
    const tgt = this.path[0];
    const dx = tgt.x - this.pos.x, dz = tgt.z - this.pos.z, d = Math.hypot(dx, dz);
    if (d < (this.path.length > 1 ? 0.012 : 0.005)) { this.path.shift(); return this.path.length === 0; }
    const err = wrapAngle(Math.atan2(dx, dz) - this.yaw);
    this.turnRate = clamp(err * 3.2, -2.4, 2.4);
    this.yaw += this.turnRate * dt;
    w.speed = Math.min(vmax, d * 1.6 + 0.012) * clamp(Math.cos(err) * 1.5, 0.12, 1);
    w.look = this.path[this.path.length - 1].clone().setY(0.012); w.lookAmt = 0.5;
    return false;
  }

  turnTo(p, dt, rate = 2.2) {
    const err = wrapAngle(Math.atan2(p.x - this.pos.x, p.z - this.pos.z) - this.yaw);
    this.turnRate = clamp(err * 3, -rate, rate); this.yaw += this.turnRate * dt;
    return Math.abs(err);
  }

  wanderTarget(camLocal) {
    const ca = Math.atan2(camLocal.x, camLocal.z);
    for (let i = 0; i < 10; i++) {
      const a = ca + (this.r() - 0.5) * 3.4, rr = 0.075 + this.r() * 0.15;
      const p = V(Math.sin(a) * rr, 0, Math.cos(a) * rr);
      if (this.env.walkable(p.x, p.z) && p.distanceTo(this.pos) > 0.04) return p;
    }
    return null;
  }

  decide(camLocal) {
    const P = this.P, t = this.now;
    const opts = [
      ['wander', 0.34 * (0.5 + P.energy)],
      ['look', (t - this.lastLook > 7 ? 0.42 : 0.05) * (0.5 + P.curiosity)],
      ['sniff', t - this.lastSniff > 12 ? 0.34 : 0.03],
      ['idle', 0.16],
      ['sleep', t - this.lastInteract > 55 ? 0.55 : 0],
    ];
    for (const o of opts) if (this.recent.includes(o[0])) o[1] *= 0.35;
    let sum = opts.reduce((s, o) => s + o[1], 0), x = this.r() * sum, pick = 'idle';
    for (const o of opts) { x -= o[1]; if (x <= 0) { pick = o[0]; break; } }
    if (pick === 'wander') { const p = this.wanderTarget(camLocal); if (!p) return this.go('look'); this.planPath(p); return this.go('walk'); }
    if (pick === 'sniff') { const i = Math.floor(this.r() * 3); return this.go('sniff', { stem: i }); }
    if (pick === 'sleep') {
      const a = Math.atan2(camLocal.x, camLocal.z) + (this.r() < 0.5 ? 1 : -1) * 0.9;
      this.planPath(V(Math.sin(a) * 0.075, 0, Math.cos(a) * 0.075));
      return this.go('sleep');
    }
    this.go(pick);
  }

  // ---- main update
  update(dt, time, camLocal, camWorld) {
    this.now = time;
    const c = this.c;
    if (this.state === 'hidden') { c.group.visible = false; return; }
    c.group.visible = true;
    this.st += dt;
    const P = this.P;
    const head = this.headLocal();
    const dCam = camLocal.distanceTo(head);
    const appr = this.prevD == null ? 0 : (this.prevD - dCam) / Math.max(dt, 1e-3);
    this.prevD = dCam;
    const w = { speed: 0, pitch: 0, look: camLocal, lookAmt: 0.35, tilt: 0, squint: 0, glow: 0.6, flare: 0, flat: 0, closed: 0, curl: 0, breath: 0.8 };
    if (this.release) {
      const r = this.release;
      r.amt *= Math.exp(-dt * 3);
      if (r.amt < 0.004) r.amt = 0;
      this.env.lilies.attract(r.stem, null, r.amt);
      if (!r.amt) this.release = null;
    }

    // reactions to the viewer that interrupt ordinary behaviours
    if (['idle', 'walk', 'look'].includes(this.state)) {
      if (dCam < 0.16 && appr > 0.35 && P.shyness > 0.15) this.go('startle');
      else if (dCam < 0.32 && this.state !== 'look' && time - this.lastLook > 4) this.go('look', { close: true });
    }
    if (this.state === 'sleep' && this.sub === 2 && dCam < 0.18 && appr > 0.25) this.go('wake');

    switch (this.state) {
      case 'emerge': this.emerge(dt, w, camLocal); break;
      case 'idle': {
        if (this.st > this.idleDur) { this.decide(camLocal); break; }
        this.saccadeLook(dt, w, camLocal, 0.5 * P.curiosity);
        // turn toward the viewer if they walk around behind us
        if (Math.abs(wrapAngle(Math.atan2(camLocal.x - this.pos.x, camLocal.z - this.pos.z) - this.yaw)) > 1.4) this.turnTo(camLocal, dt, 1.2);
        break;
      }
      case 'look': {
        this.lastLook = time;
        w.look = camLocal; w.lookAmt = 1;
        this.turnTo(camLocal, dt, 1.6);
        w.pitch = -0.2 - 0.24 * P.curiosity;
        w.tilt = 0.32 * Math.sin(Math.floor(this.st / 1.7) * 2.1 + 0.5);
        w.glow = 0.8; w.flare = 0.25;
        if (this.st > (this.data.close ? 5.5 : 3.6)) this.go('idle');
        break;
      }
      case 'walk': if (this.follow(dt, w, 0.042 * (0.8 + 0.4 * P.energy))) this.go('idle'); break;
      case 'notice': {
        w.look = this.data.at; w.lookAmt = 1; w.flare = 0.4; w.glow = 0.9;
        this.turnTo(this.data.at, dt, 2.5);
        if (this.st > 1.1) {
          if (this.data.then === 'sniff') this.go('sniff', { stem: this.data.stem });
          else if (this.data.then === 'visit' && this.env.walkable(this.data.at.x, this.data.at.z)) { this.planPath(this.data.at.clone().setY(0)); this.go('visit'); }
          else this.go('idle');
        }
        break;
      }
      case 'visit': {
        if (this.sub === 0 && this.follow(dt, w, 0.05)) { this.sub = 1; this.st = 0; }
        if (this.sub === 1) { w.look = this.pos.clone().addScaledVector(this.fwd(), 0.03).setY(0); w.lookAmt = 1; this.headPitch += Math.sin(this.st * 16) * 0.02; if (this.st > 1.4) this.go('look'); }
        break;
      }
      case 'sniff': this.sniff(dt, w, camLocal); break;
      case 'happy': {
        const t = this.st;
        this.squash = t < 0.14 ? 0.12 * seg(t, 0, 0.14) : t < 0.56 ? -0.06 * pulse(t, 0.14, 0.56) : 0.1 * pulse(t, 0.56, 0.72);
        this.hop = t > 0.14 && t < 0.56 ? 0.02 * Math.sin(seg(t, 0.14, 0.56) * Math.PI) : 0;
        this.spin = this.data.spin ? Math.PI * 2 * easeInOut(seg(t, 0.14, 0.56)) : 0;
        if (t > 0.5 && !this.data.burst) { this.data.burst = 1; this.env.motes(2, this.headLocal()); }
        w.look = camLocal; w.lookAmt = 1; w.squint = smooth(seg(t, 0.3, 0.6)) * (1 - seg(t, 1.6, 2.0));
        w.flare = 1; w.glow = 1.5; w.pitch = t > 0.7 ? -0.35 : 0;
        if (t > 2.1) { this.spin = 0; this.go(this.r() < 0.5 ? 'look' : 'idle'); }
        break;
      }
      case 'sleep': {
        if (this.sub === 0) { if (this.follow(dt, w, 0.03)) { this.sub = 1; this.st = 0; } w.glow = 0.45; }
        else if (this.sub === 1) { w.curl = smooth(seg(this.st, 0, 1.6)); w.closed = seg(this.st, 0.8, 1.6); if (this.st > 1.6) { this.sub = 2; this.st = 0; } }
        else { w.curl = 1; w.closed = 1; w.breath = 0.32; w.glow = 0.3 + 0.2 * Math.sin(time * 1.1); if (this.st > 3 && !this.data.mote) { this.data.mote = 1; } if ((this.st % 3.2) < dt) this.env.motes(5, this.headLocal()); }
        w.lookAmt = 0; w.pitch = 0.05;
        break;
      }
      case 'wake': {
        const t = this.st;
        w.curl = 1 - smooth(seg(t, 0, 0.9)); w.closed = 1 - seg(t, 0.5, 0.9);
        w.pitch = t > 0.9 && t < 1.8 ? -0.4 * pulse(t, 0.9, 1.8) : 0; // stretch up (a yawn)
        w.squint = pulse(t, 0.9, 1.8);
        this.headRoll = t > 1.8 && t < 2.3 ? 0.3 * Math.sin((t - 1.8) * 38) * (1 - seg(t, 1.8, 2.3)) : this.headRoll;
        w.look = camLocal; w.lookAmt = seg(t, 1.6, 2.2);
        if (t > 2.5) this.go('look');
        break;
      }
      case 'startle': {
        const t = this.st;
        if (t < 0.25) this.pos.addScaledVector(this.fwd(), -0.05 * dt);
        this.hop = 0.006 * pulse(t, 0, 0.25);
        w.flat = 1 - seg(t, 0.4, 1.0); w.look = camLocal; w.lookAmt = 1; w.glow = 1.1;
        if (t > 1.0) this.go('look', { close: true });
        break;
      }
    }
    this.animate(dt, time, w, camLocal, camWorld);
  }

  saccadeLook(dt, w, camLocal, pCam) {
    this.saccadeT -= dt;
    if (this.saccadeT <= 0) {
      this.saccadeT = 0.6 + this.r() * 2.2;
      if (this.r() < pCam) this.data.gaze = null;
      else {
        const a = this.yaw + (this.r() - 0.5) * 2.4;
        this.data.gaze = this.pos.clone().add(V(Math.sin(a) * 0.15, this.r() * 0.2, Math.cos(a) * 0.15));
      }
    }
    w.look = this.data.gaze || camLocal; w.lookAmt = 0.75;
  }

  emerge(dt, w, camLocal) {
    const e = this.st, env = this.env, E = env.emergePoint;
    if (this.sub === 0) {
      this.pos.copy(E); this.yaw = Math.atan2(camLocal.x - E.x, camLocal.z - E.z) - 0.75;
      this.sink = 0.036; this.sub = 1; this.data.fx = {};
    }
    const fx = this.data.fx, once = (k, f) => { if (!fx[k]) { fx[k] = 1; f(); } };
    const heave = pulse(e, 0.15, 0.6) + pulse(e, 0.75, 1.2) + 0.6 * (1 - seg(e, 1.2, 2.2)) * (e > 1.2 ? 1 : 0);
    env.box.uHeave.value.set(E.x, 0, E.z, 0.0038 * heave);
    if (e > 0.25) once('s1', () => env.motes(3, E.clone().setY(env.bedY + 0.006)));
    if (e > 0.85) once('s2', () => env.motes(3, E.clone().setY(env.bedY + 0.006)));
    this.sink = 0.036 * (1 - easeOut(seg(e, 1.2, 2.5)));
    w.closed = 1 - seg(e, 1.8, 2.0);
    w.flat = 1 - seg(e, 2.1, 2.5);
    if (e < 2.0) { this.headPitch = lerp(this.headPitch, -0.45, 0.1); w.lookAmt = 0; }
    if (e > 2.0 && e < 2.5) { this.headRoll = 0.32 * Math.sin((e - 2.0) * 40) * (1 - seg(e, 2.0, 2.5)); once('shake', () => env.motes(3, this.headLocal())); }
    if (e > 2.5 && e < 3.7) {
      w.lookAmt = 1;
      w.look = e < 2.95 ? E.clone().add(V(0.12, 0.04, 0.04)) : e < 3.35 ? E.clone().add(V(-0.12, 0.04, 0.06)) : camLocal;
      w.tilt = e > 3.35 ? 0.25 : 0;
    }
    if (e >= 3.7 && this.sub === 1) {
      this.sub = 2;
      this.path = [V(-0.045, 0, 0.004), V(-0.034, 0, 0.07), V(-0.012, 0, 0.108)];
    }
    if (this.sub === 2) { w.glow = 0.8; if (this.follow(dt, w, 0.045)) { this.sub = 3; this.st = 0; } }
    if (this.sub === 3) {
      const t = this.st;
      this.turnTo(camLocal, dt, 2);
      w.look = camLocal; w.lookAmt = 1; w.pitch = -0.4 * smooth(seg(t, 0.2, 0.7));
      w.squint = pulse(t, 0.7, 2.0); w.flare = smooth(seg(t, 0.5, 0.9)); w.glow = 1.5;
      if (t > 0.75) once('hello', () => env.motes(2, this.headLocal()));
      this.hop = 0.012 * pulse(t, 0.9, 1.25);
      if (t > 2.2) { this.lastLook = this.now; this.lastInteract = this.now; this.go('idle'); env.onLiving && env.onLiving(); }
    }
  }

  sniff(dt, w, camLocal) {
    const env = this.env, st = env.lilies.main[this.data.stem] || env.lilies.main[0];
    const base = st.base, hd = env.lilies.heads.find((h) => h.stem === st);
    if (this.sub === 0) {
      const a = Math.atan2(base.x + camLocal.x * 0.15, base.z + camLocal.z * 0.15);
      this.data.stand = V(Math.sin(a) * 0.058, 0, Math.cos(a) * 0.058);
      this.planPath(this.data.stand); this.sub = 1;
    }
    if (this.sub === 1) { if (this.follow(dt, w, 0.04)) { this.sub = 2; this.st = 0; } return; }
    const t = this.st;
    this.lastSniff = this.now;
    this.turnTo(base, dt, 2);
    w.pitch = -0.5 * smooth(seg(t, 0, 0.6)) * (1 - seg(t, 3.6, 4.2));
    w.look = hd ? hd.pos : base.clone().setY(0.2); w.lookAmt = 1;
    const att = smooth(seg(t, 0.4, 1.4)) * (1 - smooth(seg(t, 3.4, 4.4)));
    this.data.att = 0.5 * att;
    env.lilies.attract(this.data.stem, this.headLocal(), this.data.att);
    if (t > 1.0 && t < 2.2) this.headPitch += Math.sin(t * 38) * 0.012;
    if (t > 1.3 && !this.data.pollen) { this.data.pollen = 1; if (hd) env.motes(1, hd.pos); }
    if (!this.data.sneezeRoll) this.data.sneezeRoll = this.r() < 0.35 ? 1 : -1;
    if (this.data.sneezeRoll > 0 && t > 2.6 && t < 3.0) { this.headPitch += 0.05 * Math.sin(seg(t, 2.6, 3.0) * Math.PI); w.flare = 1; w.closed = pulse(t, 2.6, 3.0); if (!this.data.snz) { this.data.snz = 1; env.motes(2, this.headLocal()); } }
    w.glow = 0.9;
    if (t > 4.4) { env.lilies.attract(this.data.stem, null, 0); this.data.att = 0; this.go('idle'); }
  }

  // ---- pose → bones
  animate(dt, time, w, camLocal, camWorld) {
    const c = this.c, B = c.bones, S = c.P.scale;
    this.spd = damp(this.spd, w.speed, 7, dt);
    const fw = this.fwd();
    this.pos.addScaledVector(fw, this.spd * dt);
    const gy = this.env.groundY(this.pos.x, this.pos.z);
    this.gy = this.gy == null ? gy : damp(this.gy, gy, 14, dt);
    const mv = clamp(this.spd / 0.03);
    this.gait += (this.spd / (0.024 * S)) * Math.PI * dt;
    this.pitch = damp(this.pitch, w.pitch, 5, dt);
    this.curl = damp(this.curl, w.curl, 3, dt);
    this.tilt = damp(this.tilt, w.tilt, 4, dt);
    this.squint = damp(this.squint, w.squint, 8, dt);
    this.turnRate = damp(this.turnRate, 0, 6, dt);

    c.group.position.set(this.pos.x, this.gy + this.hop - this.sink, this.pos.z);
    c.group.rotation.set(0, this.yaw + this.spin, 0);
    const sq = this.squash || 0;
    c.group.scale.set(S * (1 + sq * 0.5), S * (1 - sq), S * (1 + sq * 0.5));
    if (!['happy', 'startle'].includes(this.state)) { this.hop = damp(this.hop, 0, 10, dt); this.squash = damp(sq, 0, 10, dt); }

    // body pitch about the hind feet
    const piv = V(0, 0.003, -0.012), rp = piv.clone().applyAxisAngle(V(1, 0, 0), this.pitch);
    B.root.position.copy(piv).sub(rp);
    B.root.rotation.x = this.pitch;

    // gaze target → head yaw/pitch (in creature space)
    const tw = this.env.toWorld(w.look.clone().add(this.gazeOff));
    const hw = V(); B.head.getWorldPosition(hw);
    const inv = this._m.copy(c.group.matrixWorld).invert();
    const lt = tw.clone().applyMatrix4(inv), lh = hw.clone().applyMatrix4(inv);
    const d = lt.sub(lh);
    const amt = w.lookAmt;
    const ty = clamp(Math.atan2(d.x, d.z), -1.15, 1.15) * amt;
    const tp = clamp(-Math.atan2(d.y, Math.hypot(d.x, d.z)) - this.pitch, -0.95, 0.95) * amt + (1 - amt) * 0.08 * Math.sin(time * 0.7);
    const py = this.headYaw, pp = this.headPitch;
    this.headYaw = damp(this.headYaw, ty + 0.06 * noise1(time * 0.8 + 3), 6, dt);
    this.headPitch = damp(this.headPitch, tp + 0.04 * noise1(time * 0.9 + 9), 6, dt);
    this.headRoll = damp(this.headRoll, this.tilt + 0.03 * noise1(time * 0.6), 5, dt);
    this.hyVel = (this.headYaw - py) / Math.max(dt, 1e-3); this.hpVel = (this.headPitch - pp) / Math.max(dt, 1e-3);

    const ph = this.gait, turn = clamp(this.turnRate * 0.1, -0.25, 0.25), cu = this.curl;
    B.pelvis.rotation.y = Math.sin(ph + 0.6) * 0.14 * mv - turn * 0.3 + 0.32 * cu;
    B.spine.rotation.y = Math.sin(ph) * 0.12 * mv + turn * 0.5 + 0.42 * cu;
    B.chest.rotation.y = -Math.sin(ph) * 0.1 * mv + turn * 0.6 + this.headYaw * 0.25 + 0.3 * cu;
    B.chest.rotation.x = this.headPitch * 0.2;
    B.head.rotation.set(this.headPitch * 0.8 + 0.4 * cu, this.headYaw * 0.75 + 0.5 * cu, this.headRoll);
    for (let k = 0; k < 4; k++) {
      const tb = B['tail' + (k + 1)];
      tb.rotation.y = Math.sin(ph - 0.9 * (k + 1)) * (0.16 + 0.06 * k) * mv + Math.sin(time * 0.9 - k * 0.7) * (0.07 + 0.03 * k) * (1 - mv) * (1 - cu) - turn * 0.25 * (k + 1) + 0.5 * cu;
      tb.rotation.x = k === 0 ? -this.pitch * 0.92 : 0;
    }
    // breathing
    const br = Math.sin(time * Math.PI * 2 * w.breath) * 0.022;
    B.chest.scale.set(1 + br * 0.7, 1 + br, 1 + br * 0.3);
    B.head.scale.set(1 / (1 + br * 0.7), 1 / (1 + br), 1 / (1 + br * 0.3));
    // legs: diagonal gait, sit-up arms, sleep tuck
    const sit = clamp(-this.pitch / 0.6);
    for (const [n, side, off] of [['FL', 1, 0], ['FR', -1, Math.PI], ['BL', 1, Math.PI], ['BR', -1, 0]]) {
      const p = ph + off, f = Math.sin(p) * 0.5 * mv, lift = Math.max(0, Math.cos(p)) * 0.45 * mv;
      const front = n[0] === 'F', U = B[n + 'u'], L = B[n + 'l'];
      U.rotation.set(0, -f * side - (front ? 0.6 * sit * side : 0), lift * side - (front ? 0.45 * sit * side : 0) - 0.3 * cu * side);
      L.rotation.set(0, front ? -0.8 * sit * side : 0, -lift * 0.6 * side);
    }

    // eyes: each eyeball looks at the target, clamped to a cone
    for (const e of c.eyes) {
      const lp = e.socket.worldToLocal(tw.clone()).normalize();
      if (amt < 0.05) lp.set(0, 0, 1);
      if (lp.z < 0.7) { const k = Math.sqrt((1 - 0.49) / Math.max(1e-6, lp.x * lp.x + lp.y * lp.y)); lp.set(lp.x * k, lp.y * k, 0.7); }
      e.eye.quaternion.setFromUnitVectors(V(0, 0, 1), lp.normalize());
    }
    this.saccadeT2 = (this.saccadeT2 || 0) - dt;
    if (this.saccadeT2 <= 0) { this.saccadeT2 = 0.25 + this.r() * 1.1; this.gazeOff.set((this.r() - 0.5) * 0.02, (this.r() - 0.5) * 0.015, 0); }

    // blinking (natural rhythm, double blinks, slow blinks while content)
    this.blinkT -= dt;
    if (this.blinkT <= 0 && this.blinkP < 0) { this.blinkP = 0; this.blinkT = this.r() < 0.15 ? 0.3 : 2 + this.r() * 4; this.blinkDur = this.squint > 0.3 ? 0.4 : 0.15; }
    let bl = 0;
    if (this.blinkP >= 0) { this.blinkP += dt / this.blinkDur; bl = Math.sin(clamp(this.blinkP) * Math.PI); if (this.blinkP >= 1) this.blinkP = -1; }
    this.lidClosed = damp(this.lidClosed, w.closed, 10, dt);
    c.setLids(Math.max(bl, this.lidClosed), this.squint);

    // glow + gills
    c.u.glow.value = damp(c.u.glow.value, w.glow, 3, dt);
    c.u.flare.value = damp(c.u.flare.value, w.flare, 5, dt);
    const fl = c.u.flare.value;
    for (const g of c.gills) {
      const txa = -0.28 * fl + 0.5 * w.flat + 0.08 * Math.sin(time * 1.6 + g.phase) + br * 1.5;
      const tza = g.side * (0.3 * fl - 0.25 * w.flat) + 0.06 * Math.sin(time * 2.3 + g.phase * 1.3);
      g.vx += (70 * (txa - g.ax) - 7 * g.vx - this.hpVel * 0.9 + mv * Math.cos(ph * 2) * 3) * dt;
      g.vz += (70 * (tza - g.az) - 7 * g.vz + this.hyVel * 0.7 * g.side) * dt;
      g.ax += g.vx * dt; g.az += g.vz * dt;
      g.g.quaternion.copy(g.rest).multiply(this._q.setFromEuler(this._e.set(g.ax, 0, g.az)));
    }
  }
}
