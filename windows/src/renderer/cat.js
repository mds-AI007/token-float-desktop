'use strict';
// Port of RunningCat.swift: sprite playback driven by the KittenPlayback
// motion model (rest → start → run → stop). The stop sequence is the start
// atlas reversed, matching the Swift implementation, so KittenStop60.png
// is not needed. Art supplies the body, with planted paws and jointed legs
// drawn separately. requestAnimationFrame only runs while animating.

(() => {
  const canvas = document.getElementById('cat');
  if (!canvas) return;
  const context = canvas.getContext('2d');
  const CELL_WIDTH = 192;
  const CELL_HEIGHT = 136;
  const BRIDGE_SECONDS = 0.88;

  const load = (src) => new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });

  const atlas = (image) => {
    const frames = [];
    for (let index = 0; index < 64; index += 1) {
      frames.push({
        image,
        sx: (index % 8) * CELL_WIDTH,
        sy: Math.floor(index / 8) * CELL_HEIGHT,
      });
    }
    return frames;
  };

  Promise.all([
    load('../../assets/KittenRest.png'),
    load('../../assets/KittenRun60.png'),
    load('../../assets/KittenStart60.png'),
  ]).then(([restImage, runImage, startImage]) => {
    // Graceful degradation: either atlas can stand in for the other, and the
    // resting pose falls back to the first start frame (as the Swift code does).
    const start = startImage ? atlas(startImage) : (runImage ? atlas(runImage) : []);
    const run = runImage ? atlas(runImage) : start;
    const stop = [...start].reverse();
    const rest = restImage ? { image: restImage, sx: 0, sy: 0 } : start[0] ?? null;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const restingGait = { phase: 0, cadence: 0, strength: 0 };

    // --- KittenPlayback state machine (ported from Swift) ---
    // resting | starting{start,end,cadence} | stopping{start,end,cadence}
    // running{start,phase,cadence,target,stopBridge}
    let motion = { type: 'resting' };
    let targetCadence = 0;

    const bridge = (at, cadence) => ({
      start: at, end: at + BRIDGE_SECONDS / cadence, cadence,
    });
    const bridgeProgress = (b, t) => Math.min(1, Math.max(0, (t - b.start) / (b.end - b.start)));

    const runSample = (state, t) => {
      const elapsed = Math.max(0, t - state.start);
      const response = 0.24;
      const decay = Math.exp(-elapsed / response);
      const change = state.cadence - state.target;
      return {
        phase: state.phase + state.target * elapsed + change * response * (1 - decay),
        cadence: state.target + change * decay,
      };
    };

    const currentMotion = (t) => {
      let current = motion;
      for (;;) {
        if (current.type === 'starting' && t >= current.end) {
          if (targetCadence > 0) {
            return {
              type: 'running', start: current.end, phase: 0,
              cadence: current.cadence, target: targetCadence, stopBridge: null,
            };
          }
          current = { type: 'stopping', ...bridge(current.end, current.cadence) };
        } else if (current.type === 'running') {
          if (current.stopBridge == null || t < current.stopBridge.start) return current;
          current = { type: 'stopping', ...current.stopBridge };
        } else if (current.type === 'stopping' && t >= current.end) {
          if (targetCadence <= 0) return { type: 'resting' };
          current = { type: 'starting', ...bridge(current.end, targetCadence) };
        } else {
          return current;
        }
      }
    };

    const retime = (rate, t) => {
      motion = currentMotion(t);
      targetCadence = rate > 0 ? Math.min(2.45, 0.94 + Math.log1p(rate / 16) * 0.48) : 0;
      if (motion.type === 'resting') {
        if (targetCadence > 0) motion = { type: 'starting', ...bridge(t, targetCadence) };
        return;
      }
      if (motion.type === 'running') {
        const sample = runSample(motion, t);
        const continuation = {
          type: 'running', start: t, phase: sample.phase, cadence: sample.cadence,
          target: targetCadence > 0 ? targetCadence : sample.cadence, stopBridge: null,
        };
        if (targetCadence === 0) {
          // Finish the current stride, then bridge back to the resting pose.
          const distance = Math.ceil(sample.phase) - sample.phase;
          const b = { start: t + distance / sample.cadence, cadence: sample.cadence };
          b.end = b.start + BRIDGE_SECONDS / b.cadence;
          continuation.stopBridge = b;
        }
        motion = continuation;
      }
    };

    const pose = (t) => {
      const m = currentMotion(t);
      if (m.type === 'starting') {
        const progress = bridgeProgress(m, t);
        return { frames: start, progress, wraps: false, gait: { phase: 0, cadence: m.cadence, strength: progress } };
      }
      if (m.type === 'running') {
        const sample = runSample(m, t);
        return { frames: run, progress: sample.phase % 1, wraps: true,
          gait: { phase: sample.phase, cadence: sample.cadence, strength: 1 } };
      }
      if (m.type === 'stopping') {
        const progress = bridgeProgress(m, t);
        return { frames: stop, progress, wraps: false, gait: { phase: 0, cadence: m.cadence, strength: 1 - progress } };
      }
      return { frames: [rest], progress: 0, wraps: false };
    };

    const select = ({ frames, progress: p, wraps }) => {
      if (frames.length === 0) return null;
      const intervals = wraps ? frames.length : frames.length - 1;
      return frames[Math.round(p * intervals) % frames.length];
    };

    const smoothstep = (value) => value * value * (3 - 2 * value);

    // Two-bone IK keeps the elbow / knee bent while the paw follows its own
    // contact path. Front elbows point back, hind knees point forward.
    const joint = (root, foot, upper, lower, bend) => {
      const dx = foot.x - root.x;
      const dy = foot.y - root.y;
      const distance = Math.min(upper + lower - 0.01, Math.max(0.01, Math.hypot(dx, dy)));
      const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
      const across = Math.sqrt(Math.max(0, upper * upper - along * along)) * bend;
      const angle = Math.atan2(dy, dx);
      return {
        x: root.x + Math.cos(angle) * along + Math.sin(angle) * across,
        y: root.y + Math.sin(angle) * along - Math.cos(angle) * across,
      };
    };

    const drawLeg = (rear, far, gait, run, bob) => {
      const strength = smoothstep(gait.strength);
      // Walk: four staggered contacts. Trot/run: diagonal pairs, with a
      // shorter stance and a higher recovery arc as speed increases.
      const walkOffset = rear ? (far ? 0.5 : 0) : (far ? 0.75 : 0.25);
      const runOffset = rear ? (far ? 0.25 : -0.25) : walkOffset;
      const phase = (gait.phase + walkOffset + (runOffset - walkOffset) * run + 1) % 1;
      const stance = 0.66 - 0.2 * run;
      const stride = 22 + 14 * run;
      const center = rear ? 113 : 54;
      let x;
      let lift = 0;
      if (phase < stance) {
        // The body faces left, so a planted foot travels right relative to it.
        x = center + stride * (phase / stance - 0.5);
      } else {
        const swing = (phase - stance) / (1 - stance);
        x = center + stride * (0.5 - smoothstep(swing));
        lift = (10 + 11 * run) * Math.pow(Math.sin(Math.PI * swing), 1.3);
      }
      const restX = rear ? (far ? 142 : 101) : (far ? 64 : 34);
      const paw = { x: restX + (x - restX) * strength, y: 120 - lift * strength };
      const root = { x: rear ? 119 : 60, y: (rear ? 76 : 77) + bob };
      const ankle = rear ? { x: paw.x + 9, y: paw.y - 12 } : paw;
      const knee = joint(root, ankle, 24, rear ? 24 : 30, rear ? -1 : 1);
      const points = rear ? [root, knee, ankle, paw] : [root, knee, paw];
      const widths = (rear ? [15, 10, 6, 5.5] : [10, 7, 5.5])
        .map((width) => width * (far ? 0.86 : 1));
      // Offset across the limb, including when a lifted shin is horizontal.
      const edges = points.map((point, index) => {
        const before = points[Math.max(0, index - 1)];
        const after = points[Math.min(points.length - 1, index + 1)];
        const length = Math.max(0.01, Math.hypot(after.x - before.x, after.y - before.y));
        const x = (after.y - before.y) / length * widths[index];
        const y = (before.x - after.x) / length * widths[index];
        return { left: { x: point.x + x, y: point.y + y }, right: { x: point.x - x, y: point.y - y } };
      });

      context.beginPath();
      context.moveTo(edges[0].left.x, edges[0].left.y);
      for (let index = 1; index < edges.length - 1; index += 1) {
        const point = edges[index].left;
        const next = edges[index + 1].left;
        context.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2);
      }
      const end = edges[edges.length - 1];
      context.lineTo(end.left.x, end.left.y);
      context.quadraticCurveTo(paw.x, paw.y + 5, end.right.x, end.right.y);
      for (let index = edges.length - 2; index > 0; index -= 1) {
        const point = edges[index].right;
        const next = edges[index - 1].right;
        context.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2);
      }
      context.lineTo(edges[0].right.x, edges[0].right.y);
      context.fillStyle = far ? '#d9c5b7' : '#f6e6db';
      context.fill();
      context.lineWidth = 1.4;
      context.strokeStyle = far ? '#b8a69a' : '#b39b8c';
      context.stroke();
      context.beginPath();
      context.ellipse(paw.x - 2, paw.y, far ? 6 : 7, 4.2, 0, 0, Math.PI * 2);
      context.fillStyle = far ? '#d9c5b7' : '#f6e6db';
      context.fill();
    };

    const draw = (frame, gait = restingGait) => {
      if (!frame) return;
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (!restImage) {
        context.drawImage(frame.image, frame.sx, frame.sy, CELL_WIDTH, CELL_HEIGHT,
          0, 0, canvas.width, canvas.height);
        return;
      }
      const run = smoothstep(Math.min(1, Math.max(0, (gait.cadence - 1.3) / 0.9)));
      const strength = smoothstep(gait.strength);
      const bob = -(0.8 + run * 1.2) * (1 - Math.cos(gait.phase * Math.PI * 4)) * strength;
      context.save();
      context.scale(canvas.width / CELL_WIDTH, canvas.height / CELL_HEIGHT);
      drawLeg(true, true, gait, run, bob);
      drawLeg(false, true, gait, run, bob);

      // Keep the original head, coat and tail. The contour follows the belly
      // and haunch so none of the atlas's old feet show behind the new legs.
      context.save();
      context.translate(0, bob);
      context.beginPath();
      context.moveTo(0, 0);
      context.lineTo(CELL_WIDTH, 0);
      context.lineTo(CELL_WIDTH, CELL_HEIGHT);
      context.lineTo(156, CELL_HEIGHT);
      context.lineTo(156, 90);
      context.lineTo(148, 88);
      context.bezierCurveTo(135, 85, 132, 87, 118, 91);
      context.bezierCurveTo(98, 99, 75, 99, 59, 88);
      context.lineTo(40, 90);
      context.lineTo(0, 90);
      context.closePath();
      context.clip();
      context.drawImage(restImage, 0, 0, CELL_WIDTH, CELL_HEIGHT, 0, 0, CELL_WIDTH, CELL_HEIGHT);
      context.restore();
      // Near legs overlap the torso at the shoulder / hip so their full
      // length remains visible in the same proportions at rest and in motion.
      drawLeg(true, false, gait, run, bob);
      drawLeg(false, false, gait, run, bob);
      context.restore();
    };

    let rafId = null;
    const tick = () => {
      rafId = null;
      if (reduceMotion.matches) {
        // Reduced motion switched on mid-run: settle on the resting pose.
        motion = { type: 'resting' };
        draw(rest);
        return;
      }
      if (canvas.offsetParent == null) return; // hidden: freeze until the next setRate
      const now = performance.now() / 1000;
      const currentPose = pose(now);
      draw(select(currentPose), currentPose.gait);
      if (currentMotion(now).type !== 'resting') rafId = requestAnimationFrame(tick);
    };

    draw(rest);

    window.__kitten = {
      setRate(rate) {
        if (reduceMotion.matches) {
          motion = { type: 'resting' };
          draw(rest);
          return;
        }
        const now = performance.now() / 1000;
        retime(rate ?? 0, now);
        if (rafId == null) {
          // Repaint when resting so a stale mid-stride frame left over from
          // hidden periods never lingers on the visible canvas.
          if (currentMotion(now).type === 'resting') draw(rest);
          else rafId = requestAnimationFrame(tick);
        }
      },
    };
  });
})();
