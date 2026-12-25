/* Runs a copy of the engine in the background, so the page never freezes. */
'use strict';

// The worker is built from createEngine's own source code, so the page also
// works when opened straight from a folder, without a web server.
function workerMain() {
  const engine = createEngine();
  let job = null;

  onmessage = ({ data }) => {
    job = data;
    if (job.type === 'stop') return;
    engine.setFen(job.start);
    for (const m of job.moves) engine.play(m);
    const report = info => postMessage({ id: data.id, info });
    if (job.type === 'think') {
      const info = job.tricky ? engine.thinkTricky({ timeMs: job.timeMs, ...job.tricky, onProgress: report })
        : engine.think({ timeMs: job.timeMs, maxDepth: job.maxDepth, onProgress: report });
      postMessage({ id: job.id, info, done: true });
    } else slice(job, 0, 0, false);
  };

  // "Study" a position for a long time, in short slices. Between slices the
  // worker can hear that something else (like your move) has come up.
  function slice(mine, spent, nodes, resume) {
    if (job !== mine) return;
    const info = engine.think({ timeMs: 250, resume });
    if (!info) return;
    nodes += info.nodes; spent += info.ms;
    postMessage({ id: mine.id, info: { ...info, nodes } });
    if (spent < mine.timeMs && info.depth < 50 && !info.mate) setTimeout(slice, 0, mine, spent, nodes, true);
    else postMessage({ id: mine.id, info: { ...info, nodes }, done: true });
  }
}

const workerUrl = URL.createObjectURL(new Blob([`const NETWORK = ${JSON.stringify(NETWORK)};\n${createEngine}\n(${workerMain})();`], { type: 'text/javascript' }));

class Thinker {
  constructor() { this.worker = null; this.id = 0; }

  /**
   * job: { type: 'think' (one answer) or 'study' (keeps going), start, moves, timeMs, maxDepth }
   *      and tricky: { allowance, floor, jokes } to look for tricks, see thinkTricky in engine.js
   * onInfo gets each update; onDone gets the final answer; onFail is called if the engine breaks.
   */
  run(job, { onInfo, onDone, onFail } = {}) {
    if (!this.worker) this.worker = new Worker(workerUrl);
    const id = ++this.id;
    this.worker.onmessage = ({ data }) => {
      if (data.id !== this.id) return;  // an answer to an older question
      if (data.info) onInfo?.(data.info);
      if (data.done) onDone?.(data.info);
    };
    this.worker.onerror = e => { this.kill(); console.error(e.message); onFail?.(); };
    this.worker.postMessage({ ...job, id });
  }

  /** Stop studying, but keep what was learned. */
  pause() { this.id++; this.worker?.postMessage({ type: 'stop' }); }

  /** Stop right now, whatever it is doing. */
  kill() { this.id++; this.worker?.terminate(); this.worker = null; }
}
