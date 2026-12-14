import test from "node:test";
import assert from "node:assert/strict";
import { GameController } from "../../src/game/controller.js";
import { RANKING_STATES } from "../../src/ranking/client.js";

function controller(client) {
  return Object.assign(Object.create(GameController.prototype), {
    rankingClient: client, rankingRetryButton: {}, resultRankingStatus: { dataset: {} },
    session: { state: { status: "finished", finalScore: 120 }, replayCheck: { ok: true }, prepare() {} },
    pointer: { clear() {} }, renderer: { resetFrameObservation() {} },
    presentationEvents: { reset() {} }, ensureLoop() {},
    populateResult() { this.updateRankingUi(); },
    profile: { name: "Fixed" }, nextSeed: 1,
  });
}

test("a lost score reply leaves an actionable retry for the same IDs, not a second start or finish", async () => {
  const scores = [];
  let starts = 0, finishes = 0;
  const c = controller({
    async startPlay() { starts++; return { playId: "same-play" }; },
    async finishPlay() { finishes++; },
    async submitScore(p) {
      scores.push(p);
      if (scores.length === 1) throw new Error("lost reply");
    },
    async fetchTopRanking() { return []; },
  });
  c.start();
  c.currentResultKey = "first";
  await c.startRankingPlay(c.rankingPlay);
  assert.equal(await c.beginRankingSync(c.session.state, "first"), RANKING_STATES.retryableFailed);
  assert.equal(c.rankingRetryButton.hidden, false);
  assert.equal(c.rankingRetryButton.disabled, false);
  const second = c.retryRanking();
  assert.equal(c.retryRanking(), second);
  assert.equal(await second, RANKING_STATES.submitted);
  assert.equal(c.rankingRetryButton.hidden, true);
  assert.deepEqual([starts, finishes, scores.length], [1, 1, 2]);
  assert.deepEqual(scores[1], scores[0]);
  assert.ok(scores[0].submissionId);
});

for (const retryable of [false, true]) test("accepted score stays accepted when only the list fails: " + retryable, async () => {
  const calls = [];
  let reads = 0;
  const c = controller({
    async startPlay() { calls.push("start"); return { playId: "a" }; },
    savePendingSubmission() { calls.push("save"); return { persisted: true }; },
    async finishPlay() { calls.push("finish"); },
    async submitScore() { calls.push("submit"); },
    clearPendingSubmission() { calls.push("clear"); },
    async fetchTopRanking() {
      if (!reads++) throw Object.assign(new Error("read"), { retryable });
      return [];
    },
  });
  c.start();
  c.currentResultKey = "a";
  await c.startRankingPlay(c.rankingPlay);
  assert.equal(await c.beginRankingSync(c.session.state, "a"), RANKING_STATES.submitted);
  assert.equal(c.rankingSubmissionSubmitted, true);
  assert.equal(c.resultRankingStatus.textContent, c.rankingNoteFor(false));
  assert.equal(c.rankingRetryButton.hidden, !retryable);
  assert.deepEqual(calls, ["start", "save", "finish", "submit", "clear"]);
  if (retryable) {
    const read = c.retryRanking();
    assert.equal(c.rankingStatus, RANKING_STATES.submitted);
    assert.equal(c.retryRanking(), read);
    await read;
    assert.equal(reads, 2);
    assert.deepEqual(calls, ["start", "save", "finish", "submit", "clear"]);
    assert.equal(c.rankingRetryButton.hidden, true);
    assert.equal(c.rankingEntriesResultKey, "a");
  }
});

test("write refusal remains a refusal even if the list is available", async () => {
  let saved;
  const c = controller({
    async startPlay() { return { playId: "a" }; },
    savePendingSubmission(p) { saved = p; return { persisted: true }; },
    async finishPlay() {},
    async submitScore() { throw Object.assign(new Error("write"), { retryable: false }); },
    clearPendingSubmission() { saved = null; },
    async fetchTopRanking() { return []; },
  });
  c.start();
  c.currentResultKey = "a";
  assert.equal(await c.beginRankingSync(c.session.state, "a"), RANKING_STATES.permanentFailed);
  assert.equal(c.rankingSubmissionSubmitted, false);
  assert.equal(saved.submissionId, c.rankingSubmission.submissionId);
  assert.notEqual(c.resultRankingStatus.textContent, c.rankingNoteFor(false));
});

test("old named list failure cannot replace a newer same-name result", async () => {
  let fail, ready;
  const requested = new Promise(resolve => { ready = resolve; });
  const c = controller({
    async startPlay({ startId }) { return { playId: startId }; },
    async finishPlay() {}, async submitScore() {},
    async fetchTopRanking() {
      if (fail) return [{ name: "New" }];
      return new Promise((_, reject) => { fail = reject; ready(); });
    },
  });
  c.start();
  c.currentResultKey = "a";
  const old = c.beginRankingSync(c.session.state, "a");
  await requested;
  c.start();
  c.currentResultKey = "b";
  await c.beginRankingSync(c.session.state, "b");
  const text = c.resultRankingStatus.textContent;
  fail(new Error("late"));
  await old;
  assert.equal(c.rankingEntriesResultKey, "b");
  assert.deepEqual(c.rankingEntries, [{ name: "New" }]);
  assert.equal(c.resultRankingStatus.textContent, text);
  assert.equal(c.rankingRetryButton.hidden, true);
  assert.equal(c.rankingStatus, RANKING_STATES.submitted);
});

test("new guest result never inherits the previous unsaved result warning", async () => {
  const c = controller({
    savePendingSubmission() { return { persisted: false }; },
    async startPlay() { return { playId: "old" }; },
    async fetchTopRanking() { return []; },
  });
  c.start();
  c.currentResultKey = "old";
  await c.beginRankingSync(c.session.state, "old");
  assert.equal(c.rankingStorageFailed, true);
  const warning = c.resultRankingStatus.textContent;
  c.profile.name = "";
  c.start();
  c.currentResultKey = "new";
  assert.equal(await c.beginRankingSync(c.session.state, "new"), RANKING_STATES.submitted);
  assert.notEqual(c.resultRankingStatus.textContent, warning);
});

test("a late guest failure cannot release another sync; only its own failure enables retry", async () => {
  const responses = [];
  const c = controller({
    fetchTopRanking: () => new Promise((_, reject) => responses.push(reject)),
  });
  c.profile.name = "";
  c.start();
  c.currentResultKey = "first";
  const first = c.beginRankingSync(c.session.state, "first");
  c.start();
  c.currentResultKey = "second";
  const second = c.beginRankingSync(c.session.state, "second");
  responses[0](new Error("old request"));
  await first;
  assert.equal(c.rankingSyncPromise, second);
  assert.equal(c.rankingRetryButton.hidden, true);
  responses[1](new Error("current request"));
  await second;
  assert.equal(c.rankingRetryButton.hidden, false);
  assert.equal(c.rankingRetryButton.disabled, false);
});

test("pagehide freezes GO even when the pointer already has an interrupt marker", async t => {
  // Real controller, pointer and session. Synthetic lifecycle, frame clock and render adapter.
  const { TutorialController } = await import("../../src/ui/tutorial.js");
  t.mock.method(TutorialController.prototype, "render", () => {});
  let time = 100, seq = 0;
  const requests = new Map(), starts = [], ranks = [];
  for (const [key, value] of Object.entries({
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    window: new EventTarget(), performance: { now: () => time },
    requestAnimationFrame(fn) { requests.set(++seq, fn); return seq; },
    cancelAnimationFrame(id) { requests.delete(id); },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  function frame(at) {
    time = at;
    for (const [id, fn] of [...requests]) if (requests.delete(id)) fn(time);
  }
  function visibility(state) {
    document.visibilityState = state;
    document.dispatchEvent(new Event("visibilitychange"));
  }
  const surface = () => Object.assign(new EventTarget(), {
    dataset: {}, style: {}, getContext: () => ({ setTransform() {} }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 450 }),
  });
  const practice = surface(), elements = {};
  const root = { dataset: {}, querySelector(sel) {
    if (sel === "#practice-canvas") return practice;
    if (!sel.startsWith("[data-screen=") && sel !== "#practice-screen") return null;
    return elements[sel] ??= { dataset: {}, querySelector: root.querySelector };
  } };
  class Game extends GameController {
    render() { this.renderedPhase = this.phase; }
  }
  const c = new Game({ root, canvas: surface(), rankingClient: {
    async startPlay(r) { ranks.push(r); return { playId: "receipted" }; },
  } });
  c.profile = { name: "Sim" };
  c.sharedStartCapture = { enabled: true, dispose() {}, recordStart() {
    starts.push([time, c.renderedPhase, c.inputAllowed(), c.session.state.fireworks.length > 0]);
  } };
  try {
    c.start();
    const id = c.rankingPlay.startId;
    assert.ok(id);
    frame(1100);
    visibility("hidden");
    time = 2100;
    visibility("visible");
    assert.equal(c.pointer.sampler.marker, "interrupted");
    time = 2200;
    const stale = [...requests.values()][0];
    window.dispatchEvent(new Event("pagehide"));
    time = 2400;
    window.dispatchEvent(new Event("pagehide"));
    visibility("visible"); // visible before pageshow must not restart the clock
    time = 6200;
    stale(time);
    assert.deepEqual([starts.length, ranks.length], [0, 0]);
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("pageshow"));
    frame(8099);
    assert.equal(c.phase, "countdown");
    assert.deepEqual([starts.length, ranks.length], [0, 0]);
    frame(8100);
    await c.rankingPlay.startPromise;
    assert.deepEqual(starts, [[8100, "playing", true, true]]);
    assert.deepEqual(ranks.map(r => r.startId), [id]);
    assert.equal(c.rankingPlay.playId, "receipted");
    c.goHome();
    c.profile = { name: "" };
    c.start();
    frame(9100);
    window.dispatchEvent(new Event("pagehide"));
    visibility("hidden");
    time = 10100;
    window.dispatchEvent(new Event("pageshow")); // still hidden
    frame(13000);
    visibility("visible");
    frame(14999);
    assert.equal(starts.length, 1);
    frame(15000);
    assert.deepEqual(starts[1], [15000, "playing", true, true]);
    assert.deepEqual([starts.length, ranks.length], [2, 1]);
  } finally {
    c.destroy();
  }
});

