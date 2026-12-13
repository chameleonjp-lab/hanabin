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
