'use strict';
// Headless verification of src/renderer/cat.js and its jointed gait.
// Stubs just enough DOM (canvas, Image, matchMedia, rAF, performance) to drive
// the real file under Node with a manual clock, then asserts the motion-model
// invariants: rest → start → run → stop → rest, phase continuity, cadence
// limits, and graceful landing on the resting pose.
//
// Run: node tools/verify-cat.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CAT_JS = path.join(__dirname, '..', 'src', 'renderer', 'cat.js');
const CELL_W = 192;
const CELL_H = 136;
const FRAME_MS = 1000 / 60;

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
// Harness

function makeWorld({ reduceMotion = false, failImages = [] } = {}) {
  const clock = { now: 0 }; // ms
  const drawn = [];         // { src, index, t, paws, limbs, bodyY }
  let rafQueue = [];
  let pathStart;
  let pathEnd;

  const ctx = {
    clearRect() { drawn.push({ t: clock.now, paws: [], limbs: [], paintOrder: [], bodyY: 0 }); },
    drawImage(image, sx, sy) {
      drawn.at(-1).paintOrder.push('body');
      Object.assign(drawn.at(-1), {
        src: image.__src, index: (sy / CELL_H) * 8 + sx / CELL_W,
      });
    },
    save() {}, restore() {}, scale() {},
    beginPath() { pathStart = null; pathEnd = null; },
    moveTo(x, y) { pathStart = { x, y }; },
    lineTo(x, y) { pathEnd = { x, y }; },
    quadraticCurveTo() {}, bezierCurveTo() {}, closePath() {}, clip() {}, fill() {},
    stroke() {
      drawn.at(-1).limbs.push({ rootWidth: Math.hypot(pathEnd.x - pathStart.x, pathEnd.y - pathStart.y) });
      drawn.at(-1).paintOrder.push('leg');
    },
    translate(_x, y) { drawn.at(-1).bodyY = y; },
    ellipse(x, y, radiusX, radiusY) { drawn.at(-1).paws.push({ x, y, radiusX, radiusY }); },
  };
  // offsetParent is null whenever an ancestor is display:none (hidden cat).
  const canvas = { width: 76, height: 54, offsetParent: {}, getContext: () => ctx };

  class FakeImage {
    set src(value) {
      this.__src = value;
      queueMicrotask(() => {
        if (failImages.some((f) => value.includes(f))) {
          if (this.onerror) this.onerror();
          return;
        }
        if (this.onload) this.onload();
      });
    }
  }

  const media = { matches: reduceMotion, addEventListener() {} };
  const windowObj = {
    matchMedia: () => media,
    __kitten: undefined,
  };

  const context = vm.createContext({
    window: windowObj,
    document: { getElementById: (id) => (id === 'cat' ? canvas : null) },
    Image: FakeImage,
    performance: { now: () => clock.now },
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    queueMicrotask,
    Promise,
    Math,
    console,
  });

  const step = (ms = FRAME_MS) => {
    clock.now += ms;
    const queue = rafQueue;
    rafQueue = [];
    for (const cb of queue) cb();
  };
  const advance = (ms) => {
    const until = clock.now + ms;
    while (clock.now < until) step(Math.min(FRAME_MS, until - clock.now));
  };
  const setRate = (rate) => windowObj.__kitten && windowObj.__kitten.setRate(rate);
  const framesSince = (mark) => drawn.slice(mark);
  const takeMark = () => drawn.length;
  const pendingRaf = () => rafQueue.length > 0;
  const setHidden = (hidden) => { canvas.offsetParent = hidden ? null : {}; };

  return { context, clock, drawn, step, advance, setRate, framesSince, takeMark,
    pendingRaf, setHidden, media, canvas, windowObj };
}

async function loadCat(world) {
  vm.runInContext(fs.readFileSync(CAT_JS, 'utf8'), world.context, { filename: 'cat.js' });
  await new Promise((resolve) => setImmediate(resolve)); // flush image onload microtasks
  await new Promise((resolve) => setImmediate(resolve)); // and the Promise.all continuation
}

const isRest = (f) => f.src.includes('KittenRest') && f.paws.length === 4
  && f.paws.every((paw, index) => paw.x === [140, 62, 99, 32][index] && paw.y === 120);
const isMoving = (f) => !isRest(f);

// Count the near front paw's landings in a steady window.
function cadenceInWindow(frames, windowMs) {
  if (frames.length < 2) return 0;
  const tEnd = frames[frames.length - 1].t;
  const windowed = frames.filter((f) => f.t >= tEnd - windowMs);
  const contacts = [];
  for (let i = 1; i < windowed.length; i += 1) {
    if (windowed[i - 1].paws[3].y < 119.99 && windowed[i].paws[3].y >= 119.99) contacts.push(windowed[i].t);
  }
  const span = (contacts.at(-1) - contacts[0]) / 1000;
  return span > 0 ? (contacts.length - 1) / span : 0;
}

// ---------------------------------------------------------------------------
// Scenario

async function main() {
  console.log('== baseline: idle ==');
  {
    const w = makeWorld();
    await loadCat(w);
    check('draws the resting pose once after load', w.drawn.length === 1 && isRest(w.drawn[0]));
    w.setRate(0);
    w.advance(500);
    check('rate 0 keeps the cat resting (no rAF loop)',
      !w.pendingRaf() && w.drawn.every(isRest));
  }

  console.log('== consistent leg proportions through a complete start / stop cycle ==');
  for (const rate of [3, 75, 400]) {
    const w = makeWorld();
    await loadCat(w);
    const idle = w.drawn[0];
    w.setRate(rate);
    w.advance(2000);
    w.setRate(0);
    w.advance(3000);
    check(`${rate} T/s keeps the same leg and paw widths at rest and in motion`,
      w.drawn.every((f) => f.limbs.length === 4 && f.paws.length === 4
        && f.limbs.every((limb, index) => Math.abs(limb.rootWidth - idle.limbs[index].rootWidth) < 1e-9)
        && f.paws.every((paw, index) => paw.radiusX === idle.paws[index].radiusX
          && paw.radiusY === idle.paws[index].radiusY)));
    check(`${rate} T/s keeps the near thighs visible above the torso`,
      w.drawn.every((f) => f.paintOrder.join(',') === 'leg,leg,body,leg,leg'));
    check(`${rate} T/s lands on the identical resting leg geometry`,
      isRest(w.drawn.at(-1)) && JSON.stringify(w.drawn.at(-1).paws) === JSON.stringify(idle.paws)
        && JSON.stringify(w.drawn.at(-1).limbs) === JSON.stringify(idle.limbs));
    if (rate === 3) {
      check('near thighs retain the intended 20 / 30 px widths',
        Math.abs(idle.limbs[3].rootWidth - 20) < 1e-9
          && Math.abs(idle.limbs[2].rootWidth - 30) < 1e-9);
      check('near paws retain their full size when resting', idle.paws[3].radiusX === 7 && idle.paws[3].radiusY === 4.2);
    }
  }

  console.log('== start → run at 75 T/s ==');
  let world;
  {
    world = makeWorld();
    const w = world;
    await loadCat(w);
    w.setRate(75);
    const mark = w.takeMark();
    w.advance(3000); // bridge ≈ 0.88/1.77 ≈ 0.50s, then running
    const frames = w.framesSince(mark);
    const runFrames = frames.filter(isMoving);
    check('start bridge begins close to the original resting paws',
      runFrames[0].paws.length === 4 && Math.abs(runFrames[0].paws[3].x - 32) < 1);
    check('four independently drawn paws throughout motion', runFrames.every((f) => f.paws.length === 4));
    check('run loop follows the start bridge',
      runFrames.some((f) => f.t > 1000 && f.paws[3].y < 115));
    const expected = 0.94 + Math.log1p(75 / 16) * 0.48; // ≈ 1.77 cycles/s
    const observed = cadenceInWindow(runFrames, 2000);
    check('steady cadence ≈ ' + expected.toFixed(2) + ' cycles/s',
      Math.abs(observed - expected) < 0.3,
      `observed ${observed.toFixed(2)}`);
  }

  console.log('== speed-up mid-run keeps phase continuous ==');
  {
    const w = world;
    w.setRate(400); // cadence target → capped 2.45
    const mark = w.takeMark();
    w.advance(3000);
    const runFrames = w.framesSince(mark).filter(isMoving);
    let maxJump = 0;
    for (let i = 1; i < runFrames.length; i += 1) {
      for (let paw = 0; paw < 4; paw += 1) {
        const before = runFrames[i - 1].paws[paw];
        const after = runFrames[i].paws[paw];
        maxJump = Math.max(maxJump, Math.hypot(after.x - before.x, after.y - before.y));
      }
    }
    check('paws stay continuous while accelerating and crossing cycle boundaries', maxJump < 7, `maxJump ${maxJump}`);
    const observed = cadenceInWindow(runFrames, 2000);
    check('cadence converges near the 2.45 cap', Math.abs(observed - 2.45) < 0.25,
      `observed ${observed.toFixed(2)}`);
  }

  console.log('== walk / run foot mechanics ==');
  {
    const samples = [];
    for (const rate of [3, 400]) {
      const w = makeWorld();
      await loadCat(w);
      w.setRate(rate);
      w.advance(2000);
      const mark = w.takeMark();
      w.advance(3000);
      const frames = w.framesSince(mark);
      samples.push(frames);
      check(`${rate} T/s keeps four finite paws inside the canvas`,
        frames.every((f) => f.paws.length === 4 && f.paws.every((paw) =>
          Number.isFinite(paw.x) && Number.isFinite(paw.y)
          && paw.x >= 0 && paw.x < CELL_W && paw.y > 90 && paw.y <= 120)));
      const contacts = frames.filter((f) => f.paws[3].y === 120);
      check(`${rate} T/s has a planted stance and a lifted recovery`,
        contacts.length > frames.length * 0.35 && frames.some((f) => f.paws[3].y < 112));
      let plantedPairs = 0;
      let backslides = 0;
      for (let i = 1; i < frames.length; i += 1) {
        const before = frames[i - 1].paws[3];
        const after = frames[i].paws[3];
        if (before.y === 120 && after.y === 120) {
          plantedPairs += 1;
          if (after.x < before.x) backslides += 1;
        }
      }
      check(`${rate} T/s planted paws travel steadily backward relative to the cat`,
        plantedPairs > 20 && backslides === 0);
    }
    const [walk, run] = samples;
    check('running lifts the paws higher than walking',
      Math.min(...run.map((f) => f.paws[3].y)) < Math.min(...walk.map((f) => f.paws[3].y)) - 8);
    check('walking staggers the four footfalls',
      walk.some((f) => Math.abs(f.paws[0].y - f.paws[3].y) > 5));
    check('running coordinates diagonal pairs',
      run.every((f) => Math.abs(f.paws[0].y - f.paws[3].y) < 0.001
        && Math.abs(f.paws[1].y - f.paws[2].y) < 0.001));
  }

  console.log('== rate → 0: finishes stride, plays stop, lands on rest ==');
  {
    const w = world;
    w.setRate(0);
    const mark = w.takeMark();
    w.advance(3000);
    const frames = w.framesSince(mark);
    const moving = frames.filter(isMoving);
    check('finishes the stride before settling', moving.length > 5);
    check('stop bridge brings all paws close to their resting positions',
      moving.at(-1).paws.every((paw, index) => Math.abs(paw.x - [140, 62, 99, 32][index]) < 1
        && Math.abs(paw.y - 120) < 1));
    check('ends on the resting frame', isRest(frames[frames.length - 1]));
    w.advance(500);
    check('rAF loop stops once resting (idle CPU)', !w.pendingRaf());
    check('nothing drawn after rest', w.framesSince(mark).filter((f) => !isRest(f)).length
      === frames.length - 1);
  }

  console.log('== restart while stopping ==');
  {
    const w = makeWorld();
    await loadCat(w);
    w.setRate(75);
    w.advance(1200);
    w.setRate(0);
    w.advance(400);          // now inside the stop bridge
    w.setRate(120);          // interrupt the stop
    const mark = w.takeMark();
    w.advance(1500);
    const frames = w.framesSince(mark);
    check('cat resumes running after an interrupted stop', frames.some(isMoving));
  }

  console.log('== start interrupted by rate → 0 ==');
  {
    const w = makeWorld();
    await loadCat(w);
    w.setRate(75);
    w.advance(150);          // mid start-bridge
    w.setRate(0);
    const mark = w.takeMark();
    w.advance(2500);
    const frames = w.framesSince(mark);
    check('interrupted start continues its landing transition', frames.some(isMoving));
    check('settles back on the resting frame', isRest(frames[frames.length - 1]));
  }

  console.log('== reduced motion ==');
  {
    const w = makeWorld({ reduceMotion: true });
    await loadCat(w);
    w.setRate(300);
    w.advance(2000);
    check('prefers-reduced-motion keeps the resting frame',
      w.drawn.every(isRest) && !w.pendingRaf());
  }

  console.log('== reduced motion switched on mid-run ==');
  {
    const w = makeWorld();
    await loadCat(w);
    w.setRate(200);
    w.advance(1500);                       // running
    w.media.matches = true;                // user enables reduced motion
    w.advance(500);
    const tail = w.drawn.slice(-1);
    check('mid-run reduced motion settles on rest and stops the loop',
      tail.length === 1 && isRest(tail[0]) && !w.pendingRaf());
    w.media.matches = false;               // and back off again
    w.setRate(200);
    w.advance(500);
    check('motion resumes after reduced motion is lifted', w.drawn.some(isMoving));
  }

  console.log('== hidden canvas pauses the loop ==');
  {
    const w = makeWorld();
    await loadCat(w);
    w.setRate(200);
    w.advance(1500);
    w.setHidden(true);                     // cat hidden (showsCat off / expanded)
    const mark = w.takeMark();
    w.advance(1000);
    check('no draws or rAF while the canvas is hidden',
      w.framesSince(mark).length === 0 && !w.pendingRaf());
    w.setHidden(false);
    w.setRate(200);
    const resumeMark = w.takeMark();
    w.advance(300);
    check('animation resumes seamlessly when shown again',
      w.framesSince(resumeMark).some(isMoving));
  }

  console.log('== missing asset robustness ==');
  {
    const w = makeWorld({ failImages: ['KittenRest'] });
    await loadCat(w);
    check('missing KittenRest falls back to a start frame',
      w.windowObj.__kitten !== undefined && w.drawn.length > 0);
    w.setRate(150);
    w.advance(1200);
    check('animation still runs without the rest image', w.drawn.some((f) => f.src.includes('KittenRun')));
  }
  {
    const w = makeWorld({ failImages: ['KittenRun60'] });
    await loadCat(w);
    w.setRate(150);
    w.advance(1500);
    check('missing run atlas degrades to the start atlas', w.drawn.some((f) => !isRest(f)));
  }
  {
    const w = makeWorld({ failImages: ['KittenRest', 'KittenRun60', 'KittenStart60'] });
    await loadCat(w);
    w.setRate(150);
    w.advance(500);
    check('all assets missing → blank but no crash',
      w.windowObj.__kitten !== undefined && w.drawn.length === 0);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
