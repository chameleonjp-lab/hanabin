import { createHanabinStartCapture } from "./start-capture.js";
import { t, getLocale } from '../i18n/index.js';
import { DEFAULT_RULES, mergeRules } from "../config/rules.js";
import { replayGame } from "../core/replay.js";
import { PointerController } from "../input/pointer-controller.js";
import { CanvasRenderer } from "../render/canvas-renderer.js";
import { SoundController } from "../audio/sound.js";
import { detectPresentationExperience } from "../presentation/experience.js";
import { createProfileStore, sanitizePlayerName } from "../storage/local-storage.js";
import { createRankingStore } from "../storage/local-ranking.js";
import {
  createRankingClient,
  createRequestId,
  RANKING_STATES,
} from "../ranking/client.js";
import { GameSession } from "./session.js";
import { PresentationEventTracker } from "./presentation-events.js";
import { updateHud, updatePlayMessage } from "../ui/hud.js";
import { buildHomeShareText, copyShareText, openXComposer, publicUrlFor, renderResult } from "../ui/result.js";
import { createResultImage, resultImageSnapshot } from "../ui/result-image.js";
import { renderRulesGuide } from "../ui/rules-guide.js";
import ScreenController from "../ui/screens.js";
import { TutorialController } from "../ui/tutorial.js";

const FRAME_MS = 1000 / 60;
const COUNTDOWN_SECONDS = 3;
const MAX_TICKS_PER_FRAME = 12;
const MAX_CLOCK_BACKLOG_MS = 1_000;
const QUALITY_LABELS = Object.freeze({ high: "高", medium: "中", low: "低" });
const SOUND_METHODS = Object.freeze({
  trace: "trace",
  select: "selection",
  detonate: "detonation",
  chain: "chain",
  milestone: "milestone",
  spawn: "spawn",
  expire: "expire",
  score: "score",
  cancel: "cancel",
});

export const isClockBacklogUnsafe = (value) =>
  !Number.isFinite(value) || value > MAX_CLOCK_BACKLOG_MS;

export const toScreenPhase = (phase) => {
  if (phase === "playing") return "play";
  if (phase === "fault") return "result";
  return phase;
};

const clone = (value) => JSON.parse(JSON.stringify(value));

const nowMs = () => typeof performance !== "undefined" && Number.isFinite(performance.now())
  ? performance.now()
  : 0;

/** A result is recordable only after the live state has passed replay checks. */
export const isRecordableResult = (state, replayCheck) =>
  Boolean(state && state.status === "finished" && !state.simulationFault && replayCheck?.ok === true);

/**
 * Connects DOM, Canvas, Pointer Events and the deterministic GameSession.
 * requestAnimationFrame is presentation scheduling only; game ticks are
 * consumed in a separate accumulator and never use render-frame count.
 */
export class GameController {
  constructor({
    root,
    canvas,
    rules = DEFAULT_RULES,
    seed = 1,
    rankingClient = null,
  } = {}) {
    if (!root || !canvas) throw new TypeError("GameController requires root and canvas");
    this.root = root;
    this.canvas = canvas;
    this.rules = mergeRules(rules);
    this.defaultSeed = Number(seed) >>> 0 || 1;
    this.nextSeed = this.defaultSeed;
    this.profileStore = createProfileStore();
    this.rankingStore = createRankingStore(undefined, undefined, {
      ruleVersion: this.rules.ruleVersion,
    });
    this.rankingClient = rankingClient ?? createRankingClient();
    this.profile = this.profileStore.load();
    if (this.profile.bestRuleVersion !== this.rules.ruleVersion) {
      this.profile = this.profileStore.update({
        bestScore: 0,
        bestChain: 0,
        bestRuleVersion: this.rules.ruleVersion,
      });
    }
    this.experience = detectPresentationExperience();
    this.orientation = this.isPortrait() ? "portrait" : "landscape";
    this.screens = new ScreenController(root);
    this.renderer = new CanvasRenderer(canvas, {
      boardWidth: this.rules.boardWidth,
      boardHeight: this.rules.boardHeight,
      quality: this.profile.quality,
      autoQuality: !this.profile.qualityManual,
      variant: this.experience.variant,
      reducedMotion: this.experience.reducedMotion,
      orientation: this.orientation,
    });
    this.sound = new SoundController({
      enabled: this.profile.soundEnabled,
      volume: this.profile.soundVolume,
      variant: this.experience.variant,
    });
    this.presentationEvents = new PresentationEventTracker();
    this.presentationUpdateCount = 0;
    this.presentationEventCounts = {};
    this.pointer = new PointerController(canvas, {
      boardWidth: this.rules.boardWidth,
      boardHeight: this.rules.boardHeight,
      orientation: this.orientation,
      onChange: (change) => this.handlePointerChange(change),
      onInterrupt: (reason) => this.handlePointerInterrupt(reason),
      isInputAllowed: () => this.inputAllowed(),
    });
    this.session = new GameSession({
      seed: this.nextSeed,
      rules: this.rules,
      pointer: this.pointer,
      onPhaseChange: (phase, previous) => this.handlePhaseChange(phase, previous),
      // Consume event deltas at every fixed-tick boundary so an intermediate
      // select/detonate action cannot be overwritten before its SE is seen.
      // Canvas/HUD rendering remains batched after frame()/advanceTicks().
      onUpdate: (session) => this.handleSessionUpdate(session),
    });
    this.hud = root.querySelector("#game-hud");
    this.status = root.querySelector("#app-status");
    this.playMessage = root.querySelector("#play-message");
    this.countdownValue = root.querySelector("#countdown-value");
    this.countdownMessage = root.querySelector("#countdown-message");
    this.resultScore = root.querySelector("#result-score");
    this.resultChain = root.querySelector("#result-chain");
    this.resultDetonations = root.querySelector("#result-detonations");
    this.resultDirect = root.querySelector("#result-direct");
    this.resultChainTargets = root.querySelector("#result-chain-targets");
    this.resultReplay = root.querySelector("#result-replay");
    this.playerNameInput = root.querySelector("#player-name");
    this.profileError = root.querySelector("#profile-error");
    this.homeBestScore = root.querySelector("#home-best-score");
    this.homeBestChain = root.querySelector("#home-best-chain");
    this.qualitySelect = root.querySelector("#quality-select");
    this.qualityActiveLabel = root.querySelector("#quality-active-label");
    this.soundToggle = root.querySelector("#sound-toggle");
    this.soundVolumeInput = root.querySelector("#sound-volume");
    this.resumeOverlay = root.querySelector("#resume-overlay");
    this.resumeValue = root.querySelector("#resume-value");
    this.pauseButton = root.querySelector("#pause-button");
    this.pauseMenu = root.querySelector("#pause-menu");
    this.pauseResumeButton = root.querySelector("#pause-resume-button");
    this.pauseRetireButton = root.querySelector("#pause-retire-button");
    this.pauseRulesButton = root.querySelector("#pause-rules-button");
    this.pauseRulesPanel = root.querySelector("#pause-rules-panel");
    this.shareButton = root.querySelector("#share-button");
    this.resultImage = createResultImage(root);
    this.shareStatus = root.querySelector("#share-status");
    this.resultStatus = root.querySelector("#result-status");
    this.resultRankingStatus = root.querySelector("#result-ranking-status");
    this.rankingRetryButton = root.querySelector("#ranking-retry-button");
    this.startButton = root.querySelector("#start-button");
    this.practiceButton = root.querySelector("#practice-button");
    this.practiceHomeButton = root.querySelector("#practice-home");
    this.retryButton = root.querySelector("#retry-button");
    this.homeButton = root.querySelector("#home-button");
    this.pendingStartSeed = null;
    this.resumeStartedMs = null;
    this.resumeDurationMs = 3_000;
    this.lastPersistedResultKey = "";
    this.lastBestScore = false;
    this.practiceReturnsHome = false;
    this.userPaused = false;
    this.pauseRulesOpen = false;
    this.pointerHintText = "";
    this.pointerHintUntilMs = 0;
    this.rankingPlay = null;
    this.rankingStartRequest = null;
    this.rankingStartPromise = null;
    this.rankingStartState = RANKING_STATES.idle;
    this.rankingStatus = RANKING_STATES.idle;
    this.rankingEntries = [];
    this.rankingEntriesResultKey = "";
    this.rankingSyncKey = "";
    this.rankingSyncPromise = null;
    this.rankingResumePromise = null;
    this.rankingSubmission = null;
    this.rankingSubmissionSubmitted = false;
    this.currentResultKey = "";
    this.lifecycleToken = 0;
    this.tutorial = new TutorialController(root.querySelector("#practice-screen"), {
      rules: this.rules,
      sound: this.sound,
      orientation: this.orientation,
      isInteractionAllowed: () => true,
      onComplete: () => this.finishPractice(false),
      onSkip: () => this.finishPractice(true),
    });
    this.rafId = null;
    this.running = false;
    this.clockPaused = false;
    this.resumePendingFrame = false;
    this.interruptPending = false;
    this.accumulatorMs = 0;
    this.lastFrameMs = null;
    this.countdownStartedMs = null;
    this.countdownPausedAtMs = null;
    this.finalizeOnFrame = false;
    this.resultOnFrame = false;
    this.deterministicTestMode = false;
    this.sharedStartCapture = createHanabinStartCapture({ preserveLegacy: true });
    this.destroyed = false;
    this.renderCount = 0;
    this.rankingResumePromise = this.resumePendingRankingSubmission();
    this.boundVisibility = () => this.handleVisibilityChange();
    // A previous pointer interrupt may still be pending until the first tick.
    // The countdown must observe each page departure independently of that marker.
    this.countdownAway = false;
    this.boundPageHide = () => {
      if (this.phase !== "countdown") return;
      this.countdownAway = true;
      if (!this.clockPaused) this.pauseClock();
    };
    this.boundPageShow = () => this.handlePageShow();
    this.boundResize = () => {
      this.refreshPresentationExperience();
      this.renderer.resize();
      if (this.screens.phase === "practice") this.tutorial.resizeCanvas();
      this.render();
    };
    this.transitions = this.screens.history();

    const saveHomeName = (event) => {
      if (this.validateNameField() && !event.isComposing) {
        this.profile = this.profileStore.update({ name: sanitizePlayerName(this.playerNameInput.value) });
      }
    };
    this.playerNameInput?.addEventListener("input", saveHomeName);
    this.playerNameInput?.addEventListener("compositionend", saveHomeName);
    this.qualitySelect?.addEventListener("change", () => this.setQualityPreference(this.qualitySelect.value));
    this.soundToggle?.addEventListener("change", () => {
      this.setSoundEnabled(this.soundToggle.checked);
      if (this.soundToggle.checked) void this.sound.unlock();
    });
    this.soundVolumeInput?.addEventListener("input", () => {
      this.profile = this.profileStore.update({ soundVolume: this.sound.setVolume(this.soundVolumeInput.value) });
      if (this.profile.soundVolume > 0 && this.profile.soundEnabled) void this.sound.unlock();
    });
    this.startButton?.addEventListener("click", () => {
      void this.sound.unlock();
      this.requestStart();
    });
    this.practiceButton?.addEventListener("click", () => {
      void this.sound.unlock();
      this.requestPractice();
    });
    this.practiceHomeButton?.addEventListener("click", () => this.goHome());
    this.retryButton?.addEventListener("click", () => {
      void this.sound.unlock();
      this.requestStart();
    });
    this.rankingRetryButton?.addEventListener("click", () => {
      void this.retryRanking();
    });
    this.homeButton?.addEventListener("click", () => this.goHome());
    this.shareButton?.addEventListener("click", () => this.shareResult());
    root.querySelector('#home-share-button')?.addEventListener('click', async () => {
      const text=buildHomeShareText();
      if (!openXComposer(text) && !(await copyShareText(text))) window.prompt(t("共有文をコピー"), text);
    });
    this.pauseButton?.addEventListener("click", () => this.pauseGame());
    this.pauseResumeButton?.addEventListener("click", () => this.resumeGame());
    this.pauseRetireButton?.addEventListener("click", () => this.retireGame());
    this.pauseRulesButton?.addEventListener("click", () => this.togglePauseRules());
    // The pointer adapter owns the marker; this listener only resumes the
    // wall-clock accumulator and intentionally never catches up hidden time.
    document.addEventListener("visibilitychange", this.boundVisibility, { passive: true });
    window.addEventListener("pagehide", this.boundPageHide, { passive: true });
    window.addEventListener("pageshow", this.boundPageShow, { passive: true });
    window.addEventListener("resize", this.boundResize, { passive: true });
    // The static HTML keeps the pause controls available to assistive
    // technology, but they must not appear before a playable session exists.
    this.setPauseMenu(false);
    renderRulesGuide(this.root, this.rules);
    this.applyProfileToControls();
    this.applyExperienceToRoot();
    this.render();
  }

  applyProfileToControls() {
    if (this.playerNameInput) this.playerNameInput.value = this.profile.name;
    if (this.qualitySelect) {
      this.qualitySelect.value = this.profile.qualityManual ? this.profile.quality : "auto";
    }
    if (this.soundToggle) this.soundToggle.checked = this.profile.soundEnabled;
    if (this.soundVolumeInput) this.soundVolumeInput.value = String(this.profile.soundVolume);
    this.updateHomeBest();
    this.root.dataset.soundEnabled = this.profile.soundEnabled ? "true" : "false";
    this.root.dataset.practiceComplete = this.profile.practiceCompleted || this.profile.practiceSkipped
      ? "true"
      : "false";
    this.updateQualityLabel();
  }

  applyExperienceToRoot() {
    this.root.dataset.presentationVariant = this.experience.variant;
    this.root.dataset.reducedMotion = this.experience.reducedMotion ? "true" : "false";
    this.updateQualityLabel();
  }

  refreshPresentationExperience() {
    const next = detectPresentationExperience();
    const changed = next.variant !== this.experience.variant ||
      next.reducedMotion !== this.experience.reducedMotion;
    this.experience = next;
    if (changed) {
      this.renderer.setExperience(next);
      this.sound.setVariant(next.variant);
    }
    this.applyExperienceToRoot();
    return changed;
  }

  updateQualityLabel() {
    const snapshot = this.renderer?.qualityController?.snapshot?.();
    if (!snapshot) return;
    const mode = snapshot.auto ? t("自動調整") : t("固定");
    if (this.qualityActiveLabel) {
      this.qualityActiveLabel.textContent = `${mode}：${t(QUALITY_LABELS[snapshot.level] ?? snapshot.level)}`;
    }
  }

  updateHomeBest() {
    if (this.homeBestScore) this.homeBestScore.textContent = Math.max(0, Math.trunc(this.profile.bestScore ?? 0)).toLocaleString(getLocale());
    if (this.homeBestChain) this.homeBestChain.textContent = String(Math.max(0, Math.trunc(this.profile.bestChain ?? 0)));
  }

  validateNameField() {
    const raw = this.playerNameInput?.value ?? "";
    const valid = raw.trim() === "" || sanitizePlayerName(raw) !== "";
    if (this.profileError) this.profileError.hidden = valid;
    return valid;
  }

  persistProfileControls() {
    if (!this.validateNameField()) return false;
    const name = sanitizePlayerName(this.playerNameInput?.value ?? this.profile.name);
    this.profile = this.profileStore.update({
      name,
      soundEnabled: this.soundToggle?.checked ?? this.profile.soundEnabled,
    });
    this.sound.setEnabled(this.profile.soundEnabled);
    this.updateHomeBest();
    this.applyProfileToControls();
    return true;
  }

  setPlayerName(value) {
    const normalized = sanitizePlayerName(String(value ?? ""));
    if (String(value ?? "").trim() && !normalized) {
      if (this.profileError) this.profileError.hidden = false;
      return false;
    }
    if (this.playerNameInput) this.playerNameInput.value = normalized;
    this.profile = this.profileStore.update({ name: normalized });
    if (this.profileError) this.profileError.hidden = true;
    return true;
  }

  setQuality(level) {
    const snapshot = this.renderer.setQuality(level);
    this.renderer.setAutoQuality(false);
    this.profile = this.profileStore.update({ quality: snapshot.level, qualityManual: true });
    if (this.qualitySelect) this.qualitySelect.value = snapshot.level;
    this.updateQualityLabel();
    return snapshot;
  }

  setQualityPreference(value) {
    if (value === "auto") {
      this.renderer.setAutoQuality(true);
      const snapshot = this.renderer.qualityController.snapshot();
      this.profile = this.profileStore.update({
        quality: snapshot.level,
        qualityManual: false,
      });
      if (this.qualitySelect) this.qualitySelect.value = "auto";
      this.updateQualityLabel();
      return snapshot;
    }
    return this.setQuality(value);
  }

  setSoundEnabled(enabled) {
    const value = this.sound.setEnabled(enabled);
    this.profile = this.profileStore.update({ soundEnabled: value });
    if (this.soundToggle) this.soundToggle.checked = value;
    this.root.dataset.soundEnabled = value ? "true" : "false";
    return value;
  }

  handlePointerChange(change = {}) {
    if (["pointerdown", "pointerdown-queued-after-boundary"].includes(change.type)) {
      void this.sound.unlock();
      this.sound.tap(change);
    }
    if (change.type === "secondary-pointer-ignored") {
      this.pointerHintText = t("操作は1本指のみです。最初の指をそのまま使ってください");
      this.pointerHintUntilMs = nowMs() + 1_200;
    } else if (change.type === "pointerdown-ignored-pending-boundary") {
      this.pointerHintText = t("短い連続タップでは選択しません。外輪が一周するまで押してください");
      this.pointerHintUntilMs = nowMs() + 1_200;
    }
    // Production pointer events only update the sampler and immediate SE.
    // The active rAF loop paints the latest point once; rendering every
    // pointermove would add a second paint path on 120 Hz Safari devices.
    if (this.deterministicTestMode) this.render();
    else this.ensureLoop();
  }

  playPresentationEvents(state) {
    for (const event of this.presentationEvents.consume(state)) {
      this.presentationEventCounts[event.type] =
        (this.presentationEventCounts[event.type] ?? 0) + 1;
      const method = SOUND_METHODS[event.type];
      if (method && typeof this.sound[method] === "function") this.sound[method](event);
    }
  }

  handleSessionUpdate(session) {
    this.presentationUpdateCount += 1;
    this.playPresentationEvents(session?.state);
  }

  openPractice({ returnHome = false, seed = null } = {}) {
    if (this.destroyed) return null;
    this.practiceReturnsHome = returnHome === true;
    this.pendingStartSeed = this.practiceReturnsHome ? null : seed;
    this.tutorial.show();
    this.screens.show("practice", this.screens.phase);
    this.tutorial.resizeCanvas();
    this.tutorial.render();
    if (this.status) this.status.textContent = t("何度でも操作を練習できます");
    this.render();
    return this.tutorial.snapshot();
  }

  requestStart(seed = null) {
    if (!this.persistProfileControls()) {
      if (this.status) this.status.textContent = t("名前は空欄にするか、12文字以内で入力してください");
      this.playerNameInput?.focus?.();
      return null;
    }
    if (!this.profile.practiceCompleted && !this.profile.practiceSkipped) {
      this.openPractice({ returnHome: false, seed });
      if (this.status) this.status.textContent = t("最初の操作を練習しましょう");
      return null;
    }
    return this.start(seed);
  }

  requestPractice() {
    if (!this.persistProfileControls()) {
      if (this.status) this.status.textContent = t("名前は空欄にするか、12文字以内で入力してください");
      this.playerNameInput?.focus?.();
      return null;
    }
    return this.openPractice({ returnHome: false });
  }

  finishPractice(skipped = false) {
    if (!this.practiceReturnsHome || skipped !== true) {
      this.profile = this.profileStore.update({
        practiceCompleted: skipped !== true,
        practiceSkipped: skipped === true,
      });
    }
    this.applyProfileToControls();
    if (this.practiceReturnsHome) {
      this.practiceReturnsHome = false;
      this.pendingStartSeed = null;
      this.goHome();
      return this.session.state;
    }
    if (!this.persistProfileControls()) {
      if (this.status) this.status.textContent = t("名前は空欄にするか、12文字以内で入力してください");
      this.playerNameInput?.focus?.();
      return this.session.state;
    }
    const seed = this.pendingStartSeed;
    this.pendingStartSeed = null;
    return this.start(seed);
  }

  rankingNoteFor(hasRemoteRanking = false) {
    if (hasRemoteRanking) return t("カメレオンJPの実験場と共有している現在のランキングです。");
    if (this.deterministicTestMode) return t("テスト用のため、端末内ランキングを表示しています。");
    if (this.rankingStatus === RANKING_STATES.submitting) return this.rankingPlay?.guest
      ? t("カメレオンJPの実験場からランキングを取得しています。")
      : t("結果をカメレオンJPの実験場へ送信しています。");
    if (this.rankingPlay?.listFailure || [RANKING_STATES.retryableFailed, RANKING_STATES.permanentFailed].includes(this.rankingStatus)) {
      return t("オンラインランキングを取得できないため、この端末の記録を表示しています。");
    }
    return t("カメレオンJPの実験場からランキングを取得しています。");
  }

  updateRankingUi() {
    const hasRemoteRanking = this.rankingEntriesResultKey === this.currentResultKey &&
      Array.isArray(this.rankingEntries);
    if (this.resultRankingStatus) {
      const retired = this.session?.state?.status === "retired";
      const messages = {
        [RANKING_STATES.idle]: t("ランキングを読み込んでいます…"),
        [RANKING_STATES.starting]: t("プレイ開始を記録しています…"),
        [RANKING_STATES.submitting]: this.rankingPlay?.guest ? t("ランキングを読み込んでいます…") : t("プレイ回数とスコアを連携しています…"),
        [RANKING_STATES.submitted]: retired && !this.rankingPlay?.guest
          ? t("プレイ回数を記録しました。リタイアはランキング対象外です。")
          : t("カメレオンJP公式ランキングを表示しています。"),
        [RANKING_STATES.retryableFailed]: t("ランキング連携に失敗しました。結果は保持されています。"),
        [RANKING_STATES.permanentFailed]: t("この結果はランキングへ登録できませんでした。"),
      };
      this.resultRankingStatus.textContent = this.rankingStorageFailed ? t("端末に記録を保存できません。結果を失わないため、再読み込みせず保存できる状態で再送してください。") : messages[this.rankingStatus] ?? messages[RANKING_STATES.idle];
      if (this.rankingPlay?.listFailure && !retired) {
        this.resultRankingStatus.textContent = this.rankingPlay.listFailure === RANKING_STATES.submitting
          ? t("ランキングを読み込んでいます…") : this.rankingNoteFor(false);
      }
      this.resultRankingStatus.dataset.state = this.rankingStatus;
    }
    if (this.rankingRetryButton) {
      const retryable = this.rankingStatus === RANKING_STATES.retryableFailed ||
        this.rankingPlay?.listFailure === RANKING_STATES.retryableFailed;
      this.rankingRetryButton.hidden = !retryable;
      this.rankingRetryButton.disabled = Boolean(this.rankingSyncPromise);
    }
    return hasRemoteRanking;
  }

  renderCurrentResult(state = this.session?.state) {
    if (!state) return null;
    const remote = this.rankingEntriesResultKey === this.currentResultKey &&
      Array.isArray(this.rankingEntries);
    const localRanking = this.rankingStore?.list?.() ?? [];
    const legacyRanking = this.rankingStore?.legacyList?.() ?? [];
    const rendered = renderResult(this.root, state, {
      profile: { ...this.profile, name: this.rankingPlay?.displayName ?? this.profile.name },
      publicUrl: publicUrlFor(),
      isBestScore: this.lastBestScore,
      isRetired: state.status === "retired",
      ranking: remote ? this.rankingEntries : localRanking,
      legacyRanking,
      rankingMode: remote ? "remote" : "local",
      rankingNote: this.rankingNoteFor(remote),
      isReplayValid: this.session.replayCheck?.ok === true,
    });
    this.updateRankingUi();
    if (this.resultStatus) this.resultStatus.dataset.retired = state.status === "retired" ? "true" : "false";
    if (this.resultReplay) {
      const invalid = Boolean(state.simulationFault) ||
        (state.status === "finished" && this.session.replayCheck?.ok !== true);
      this.resultReplay.dataset.fault = invalid ? "true" : "false";
      this.resultReplay.textContent = invalid
        ? t("このプレイは無効です")
        : state.status === "retired"
          ? t("リタイアしました")
        : this.session.replayCheck?.ok ? t("プレイ結果を確認しました") : t("プレイ結果を確認できませんでした");
    }
    if (rendered && this.resultImage) {
      const card = resultImageSnapshot(this.root);
      const text = [card.status, rendered.shareText].filter(Boolean).join("\n");
      if (this.shareButton) this.shareButton.dataset.shareText = text;
      this.resultImage.prepare(this.currentResultKey, card, text, publicUrlFor());
    }
    return rendered;
  }

  persistRankingSubmission(record) {
    const saved=this.rankingClient.savePendingSubmission?.(record);
    if(saved?.persisted===false){const error=new Error('Result storage unavailable');error.code='result_storage_unavailable';error.retryable=true;throw error;}
    return saved;
  }

  async syncRankingResult(state, resultKey) {
    const play = this.rankingPlay;
    if (!play || !this.rankingClient) return null;
    if (play.guest) {
      const isCurrent = () => this.rankingPlay === play && this.currentResultKey === resultKey;
      try {
        const entries = await this.rankingClient.fetchTopRanking(30);
        if (isCurrent()) {
          this.rankingEntries = entries;
          this.rankingEntriesResultKey = resultKey;
          this.rankingStatus = RANKING_STATES.submitted;
        }
      } catch {
        if (isCurrent()) this.rankingStatus = RANKING_STATES.retryableFailed;
      }
      if (isCurrent()) this.populateResult();
      return isCurrent() ? this.rankingStatus : null;
    }
    const recordable = isRecordableResult(state, this.session?.replayCheck);
    const score = Math.max(0, Math.trunc(state.finalScore ?? state.score ?? 0));
    const reachedWave = Math.max(1, Math.trunc(Number(state.stats?.wavesSpawned) || 1));
    const resultType = recordable ? "game_over" : "retire";
    const isCurrentRun = () => this.rankingPlay === play && this.currentResultKey === resultKey;
    let failure = null;
    // A list-only retry must not re-save or re-submit an acknowledged result.
    if (!play.recorded) try {
      // Snapshot the finalized result before any await. A later home name,
      // new play, or language change cannot change the queued request.
      if (!play.submission) {
        play.submission = {
          submissionId: createRequestId(), startId: play.startId,
          playId: play.playId, displayName: play.displayName,
          score: recordable ? score : 0, resultType, reachedWave,
        };
      }
      this.persistRankingSubmission(play.submission);
      if (isCurrentRun()) this.rankingSubmission = play.submission;
      if (!await this.startRankingPlay(play)) throw play.startError ?? new Error("Ranking start unavailable");
      if (!play.submission.playId) {
        play.submission = { ...play.submission, playId: play.playId };
        this.persistRankingSubmission(play.submission);
      }
      if (!play.finished) {
        await this.rankingClient.finishPlay({ playId: play.playId, displayName: play.displayName,
          resultType, reachedWave, score: recordable ? score : 0 });
        play.finished = true;
      }
      if (recordable && !play.submitted) {
        await this.rankingClient.submitScore({ playId: play.playId,
          submissionId: play.submission.submissionId, displayName: play.displayName, score });
        play.submitted = true;
      }
      this.rankingClient.clearPendingSubmission?.(play.submission.submissionId);
      play.recorded = true;
      if (isCurrentRun()) this.rankingSubmissionSubmitted = play.submitted === true;
    } catch (error) {
      failure = error;
    }
    // Reading the leaderboard is independent of participation and submission.
    try {
      const entries = await this.rankingClient.fetchTopRanking(30);
      if (isCurrentRun()) { play.listFailure = null; this.rankingEntries = entries; this.rankingEntriesResultKey = resultKey; }
    } catch (error) {
      if (isCurrentRun() && play.recorded) {
        play.listFailure = error?.retryable === false ? RANKING_STATES.permanentFailed : RANKING_STATES.retryableFailed;
      }
    }
    if (isCurrentRun()) {
      this.rankingStorageFailed=failure?.code==='result_storage_unavailable';
      this.rankingStatus = !failure ? RANKING_STATES.submitted : failure.retryable === false
        ? RANKING_STATES.permanentFailed : RANKING_STATES.retryableFailed;
      this.populateResult();
    }
    return isCurrentRun() ? this.rankingStatus : null;
  }

  startRankingPlay(play) {
    if (play.playId) return Promise.resolve(play);
    if (play.startPromise) return play.startPromise;
    if (!play.startId || play.startError?.retryable === false) return Promise.resolve(null);
    const operation = Promise.resolve().then(async () => {
      try {
        const started = await this.rankingClient.startPlay({ startId: play.startId, displayName: play.displayName });
        play.playId = started.playId;
        play.startError = null;
        return play;
      } catch (error) {
        play.startError = error;
        return null;
      }
    }).finally(() => { if (play.startPromise === operation) play.startPromise = null; });
    play.startPromise = operation;
    return operation;
  }

  async resumePendingRankingSubmission() {
    const pending = this.rankingClient?.listPendingSubmissions?.() ??
      [this.rankingClient?.loadPendingSubmission?.()].filter(Boolean);
    for (const saved of pending) {
      if(this.rankingClient.validatePendingSubmission && !this.rankingClient.validatePendingSubmission(saved))continue;
      const resultType = ["clear", "game_over", "retire"].includes(saved.resultType) ? saved.resultType : "game_over";
      const score = Math.max(0, Math.trunc(Number(saved.score) || 0));
      const reachedWave = Math.max(1, Math.trunc(Number(saved.reachedWave) || 1));
      let record = { ...saved };
      try {
        this.persistRankingSubmission(record);
        if (!record.playId) {
          const started = await this.rankingClient.startPlay({ startId: record.startId, displayName: record.displayName });
          record = { ...record, playId: started.playId };
          this.persistRankingSubmission(record);
        }
        await this.rankingClient.finishPlay({ playId: record.playId, displayName: record.displayName,
          resultType, reachedWave, score });
        if (resultType !== "retire") await this.rankingClient.submitScore({ playId: record.playId,
          submissionId: record.submissionId, displayName: record.displayName, score });
        this.rankingClient.clearPendingSubmission?.(record.submissionId);
      } catch {
        // Keep the original IDs and result for another reload or explicit retry.
        // A failed old request never blocks another play.
      }
    }
    return !this.rankingClient?.loadPendingSubmission?.();
  }

  beginRankingSync(state, resultKey, { force = false } = {}) {
    if (this.deterministicTestMode || !this.rankingClient || !this.rankingPlay) return null;
    if (this.rankingSyncPromise && !force) return this.rankingSyncPromise;
    this.rankingSyncKey = resultKey;
    const play = this.rankingPlay;
    if (play.recorded) play.listFailure = RANKING_STATES.submitting;
    else this.rankingStatus = RANKING_STATES.submitting;
    this.updateRankingUi();
    const promise = this.syncRankingResult(state, resultKey);
    const tracked = promise?.finally(() => {
      if (this.rankingSyncPromise === tracked) this.rankingSyncPromise = null;
      if (this.rankingPlay === play && this.currentResultKey === resultKey) this.updateRankingUi();
    }) ?? null;
    this.rankingSyncPromise = tracked;
    return this.rankingSyncPromise;
  }

  retryRanking() {
    if (!this.currentResultKey || !this.session?.state) return null;
    if (this.rankingSyncPromise) return this.rankingSyncPromise;
    return this.beginRankingSync(this.session.state, this.currentResultKey, { force: true });
  }

  updateResumePresentation(remainingSeconds = null) {
    if (!this.resumeOverlay) return;
    const active = remainingSeconds !== null && remainingSeconds > 0;
    this.resumeOverlay.hidden = !active;
    if (active && this.resumeValue) this.resumeValue.textContent = String(Math.max(1, Math.ceil(remainingSeconds)));
  }

  isResumeGateActive() {
    return !this.deterministicTestMode && this.resumeStartedMs !== null;
  }

  shareResult() {
    return this.resultImage ? this.resultImage.activate(() => this.shareResultText()) : this.shareResultText();
  }

  async shareResultText() {
    const text = this.shareButton?.dataset.shareText ?? "";
    if (openXComposer(text)) { if (this.shareStatus) this.shareStatus.textContent = t("Xの投稿画面を開きました"); return true; }
    const copied = await copyShareText(text);
    if (!copied) window.prompt(t("共有文をコピー"), text);
    if (this.shareStatus) this.shareStatus.textContent = copied ? t("共有文を準備しました") : t("共有文を準備できませんでした");
    return copied;
  }

  setPauseMenu(open) {
    const isOpen = open === true;
    if (this.pauseMenu) this.pauseMenu.hidden = !isOpen;
    if (this.pauseButton) this.pauseButton.hidden = isOpen || this.phase !== "playing";
    if (!isOpen) this.setPauseRules(false);
  }

  setPauseRules(open) {
    this.pauseRulesOpen = open === true;
    if (this.pauseRulesPanel) this.pauseRulesPanel.hidden = !this.pauseRulesOpen;
    if (this.pauseRulesButton) {
      this.pauseRulesButton.setAttribute("aria-expanded", this.pauseRulesOpen ? "true" : "false");
    }
  }

  togglePauseRules() {
    if (!this.userPaused) return false;
    this.setPauseRules(!this.pauseRulesOpen);
    return this.pauseRulesOpen;
  }

  pauseGame() {
    if (this.phase !== "playing" || this.userPaused) return false;
    this.userPaused = true;
    this.pointer.interrupt("user-pause");
    this.pauseClock("user-pause");
    this.setPauseMenu(true);
    if (this.status) this.status.textContent = t("一時停止中");
    this.render();
    this.pauseResumeButton?.focus?.();
    return true;
  }

  resumeGame() {
    if (!this.userPaused) return false;
    this.userPaused = false;
    this.setPauseMenu(false);
    this.resumeClock();
    if (this.status) this.status.textContent = t("プレイ中 — 60秒");
    this.render();
    return true;
  }

  retireGame() {
    if (this.phase !== "playing" || !this.userPaused) return false;
    this.userPaused = false;
    this.clockPaused = false;
    this.resumePendingFrame = false;
    this.resumeStartedMs = null;
    this.interruptPending = false;
    this.updateResumePresentation(null);
    this.setPauseMenu(false);
    this.stopLoop();
    this.pointer.clear();
    this.session.retire();
    this.render();
    return true;
  }

  get phase() {
    return this.session.phase;
  }

  handlePhaseChange(phase, previous) {
    const screenPhase = toScreenPhase(phase);
    this.screens.show(screenPhase, toScreenPhase(previous));
    // Keep the pause button synchronized on every phase transition. In
    // particular, start() runs before the countdown/play transitions and must
    // not leave the button hidden after the play screen becomes visible.
    this.setPauseMenu(false);
    // The play canvas is hidden during home, practice, and countdown. Resize
    // it after the play screen becomes visible so the first rendered frame
    // uses the real CSS geometry instead of the 1600x900 fallback.
    if (screenPhase === "play") this.renderer.resize();
    this.root.dataset.phase = phase;
    this.transitions = this.screens.history();
    if (phase === "home") {
      if (this.status) this.status.textContent = t("準備できました");
    } else if (phase === "countdown") {
      if (this.status) this.status.textContent = t("開始準備中…");
    } else if (phase === "playing") {
      // The canvas is hidden during the countdown.  A mobile browser can
      // still deliver a lifecycle/orientation boundary while that hidden
      // surface is being revealed, leaving one stale interrupt marker in the
      // sampler.  Starting the first playable tick with that marker makes a
      // normal tap look cancelled.  No real player gesture can exist before
      // the play canvas becomes visible, so reset that boundary here.
      if (previous === "countdown") {
        this.pointer.clear();
        this.interruptPending = false;
      }
      if (this.status) this.status.textContent = t("プレイ中 — 60秒");
    } else if (phase === "finalizing") {
      if (this.status) this.status.textContent = t("連鎖を確定中…");
      this.finalizeOnFrame = true;
    } else if (phase === "result") {
      if (this.status) this.status.textContent = t("プレイ結果");
      this.populateResult();
    } else if (phase === "fault") {
      if (this.status) this.status.textContent = t("判定エラー");
      this.populateResult();
    }
    this.render();
  }

  handlePointerInterrupt(reason) {
    // No state is mutated here. The sampler's cancelled/interrupted marker is
    // consumed by exactly one next fixed tick in GameSession.nextFrame().
    this.interruptPending = true;
    // Losing capture ends only the active gesture; it is not a page lifecycle
    // boundary and must not stop the fixed-tick clock indefinitely.
    if (["visibilitychange", "pagehide", "orientationchange"].includes(reason)) {
      this.pauseClock(reason);
    }
    if (reason === "input-disabled" && this.phase === "finalizing" && !this.clockPaused) {
      // A held pointer is released after the fixed tick boundary. The
      // terminal presentation can now advance, but must remain visible until
      // that release has happened so the boundary is observable.
      this.ensureLoop();
    }
  }

  isPortrait() {
    return typeof window !== "undefined" && typeof window.matchMedia === "function" &&
      window.matchMedia("(orientation: portrait)").matches;
  }

  inputAllowed() {
    return this.phase === "playing" && !this.clockPaused && !this.userPaused &&
      !this.isResumeGateActive() &&
      (typeof document === "undefined" || document.visibilityState === "visible");
  }

  handleOrientation({ portrait, previousPortrait = null } = {}) {
    const nextOrientation = portrait === true || this.isPortrait() ? "portrait" : "landscape";
    const changed = this.orientation !== nextOrientation ||
      (previousPortrait !== null && previousPortrait !== (nextOrientation === "portrait"));
    // The orientation guide calls this method for both kinds of physical
    // rotation: one that changes the portrait media query and one that keeps
    // it unchanged (landscape-primary <-> landscape-secondary). The pointer
    // adapter pauses on the browser notification in both cases, so the
    // controller must also complete the resume boundary in both cases.
    const orientationNotification = previousPortrait !== null;
    this.orientation = nextOrientation;
    this.renderer.setOrientation(nextOrientation);
    this.pointer.setOrientation(nextOrientation);
    this.tutorial?.setOrientation(nextOrientation);
    this.renderer.resize();
    if (this.screens.phase === "practice") this.tutorial?.resizeCanvas();
    this.tutorial?.render();
    if ((changed || orientationNotification) && ["countdown", "playing", "finalizing"].includes(this.phase)) {
      // Rotation invalidates the in-flight pointer geometry. The pointer
      // adapter may already have placed this marker from orientationchange;
      // repeating it is idempotent and keeps direct test calls safe.
      this.pointer.interrupt("orientationchange");
      if (!this.userPaused) {
        this.pauseClock("orientationchange");
        if (typeof document === "undefined" || document.visibilityState === "visible") {
          this.resumeClock();
        }
      }
    }
    this.render();
  }

  pauseClock() {
    this.sound?.stopAllVoices?.();
    if (this.phase === "countdown" && this.countdownPausedAtMs === null) {
      this.countdownPausedAtMs = nowMs();
    }
    this.clockPaused = true;
    this.resumePendingFrame = true;
    this.resumeStartedMs = null;
    this.updateResumePresentation(null);
    this.lastFrameMs = null;
    this.accumulatorMs = 0;
    this.renderer.resetFrameObservation();
    this.stopLoop();
  }

  resumeClock() {
    if (this.countdownAway && this.phase === "countdown") return;
    if (this.userPaused || (document.visibilityState !== "visible" && !this.deterministicTestMode)) return;
    if (this.phase === "countdown") {
      if (this.countdownPausedAtMs !== null && this.countdownStartedMs !== null) {
        this.countdownStartedMs += nowMs() - this.countdownPausedAtMs;
      }
      this.countdownPausedAtMs = null;
      this.clockPaused = false;
      this.lastFrameMs = null;
      this.accumulatorMs = 0;
      this.renderer.resetFrameObservation();
      this.resumeStartedMs = null;
      this.updateResumePresentation(null);
      this.ensureLoop();
      return;
    }
    // Page visibility can change while the two-frame terminal presentation is
    // in progress. Resume that presentation without sampling another input
    // frame or adding hidden time to the play clock.
    if (this.phase === "finalizing") {
      this.clockPaused = false;
      this.lastFrameMs = null;
      this.accumulatorMs = 0;
      this.renderer.resetFrameObservation();
      this.resumePendingFrame = false;
      this.resumeStartedMs = null;
      this.updateResumePresentation(null);
      this.ensureLoop();
      return;
    }
    if (this.phase !== "playing") return;
    this.clockPaused = false;
    this.lastFrameMs = null;
    this.accumulatorMs = 0;
    this.renderer.resetFrameObservation();
    this.resumePendingFrame = true;
    this.resumeStartedMs = this.deterministicTestMode ? null : nowMs();
    if (this.resumeStartedMs !== null) this.updateResumePresentation(3);
    if (!this.deterministicTestMode) this.ensureLoop();
  }

  handleVisibilityChange() {
    if (document.visibilityState !== "visible") {
      this.pauseClock("visibilitychange");
      this.pointer.interrupt("visibilitychange");
      return;
    }
    if (!this.clockPaused || this.userPaused) return;
    // Start a new wall-clock interval. No elapsed hidden duration is added to
    // the accumulator and no catch-up burst is generated.
    this.resumeClock();
  }

  handlePageShow() {
    this.countdownAway = false;
    if (document.visibilityState === "visible" && !this.userPaused) this.resumeClock();
  }

  start(seed = null) {
    if (this.destroyed) return null;
    const displayName = String(this.profile?.name ?? "").trim();
    if (!displayName) {
      this.rankingPlay = Object.freeze({ guest: true, displayName: "" });
    } else if (this.deterministicTestMode || !this.rankingClient?.startPlay) {
      this.rankingPlay = null;
    } else {
      const play = { displayName, startId: null, playId: null, startPromise: null, startError: null };
      try { play.startId = createRequestId(); }
      catch (error) { play.startError = error; }
      this.rankingPlay = play;
    }
    this.rankingStartRequest = null;
    return this.startGameplay(seed);
  }

  startGameplay(seed = null) {
    if (this.destroyed) return null;
    this.resultImage?.clear();
    if (seed !== null && Number.isFinite(Number(seed))) {
      this.nextSeed = Math.trunc(Number(seed)) >>> 0 || 1;
    }
    const runSeed = this.nextSeed;
    this.nextSeed = (runSeed + 1) >>> 0 || 1;
    this.pointer.clear();
    this.clockPaused = false;
    this.userPaused = false;
    this.resumePendingFrame = false;
    this.resumeStartedMs = null;
    this.updateResumePresentation(null);
    this.interruptPending = false;
    this.accumulatorMs = 0;
    this.lastFrameMs = null;
    this.renderer.resetFrameObservation();
    this.finalizeOnFrame = false;
    this.resultOnFrame = false;
    this.presentationEvents.reset();
    this.presentationUpdateCount = 0;
    this.presentationEventCounts = {};
    this.pointerHintText = "";
    this.pointerHintUntilMs = 0;
    this.lastPersistedResultKey = "";
    this.lastBestScore = false;
    this.currentResultKey = "";
    this.rankingEntries = [];
    this.rankingEntriesResultKey = "";
    this.rankingSyncKey = "";
    this.rankingSyncPromise = null;
    this.rankingStatus = RANKING_STATES.idle;
    this.rankingSubmission = null;
    this.rankingSubmissionSubmitted = false;
    this.rankingStorageFailed = false;
    this.shareStatus && (this.shareStatus.textContent = "");
    this.setPauseRules(false);
    this.setPauseMenu(false);
    this.countdownStartedMs = nowMs();
    this.countdownPausedAtMs = null;
    this.session.prepare(runSeed);
    if (!this.deterministicTestMode) this.ensureLoop();
    return this.session.state;
  }

  goHome() {
    if (this.destroyed) return;
    this.resultImage?.clear();
    this.lifecycleToken += 1;
    this.currentResultKey = "";
    this.pointer.clear();
    this.clockPaused = false;
    this.userPaused = false;
    this.resumePendingFrame = false;
    this.resumeStartedMs = null;
    this.updateResumePresentation(null);
    this.interruptPending = false;
    this.accumulatorMs = 0;
    this.lastFrameMs = null;
    this.renderer.resetFrameObservation();
    this.countdownStartedMs = null;
    this.countdownPausedAtMs = null;
    this.finalizeOnFrame = false;
    this.resultOnFrame = false;
    this.pendingStartSeed = null;
    this.practiceReturnsHome = false;
    this.setPauseRules(false);
    this.setPauseMenu(false);
    this.presentationEvents.reset();
    this.presentationUpdateCount = 0;
    this.presentationEventCounts = {};
    this.pointerHintText = "";
    this.pointerHintUntilMs = 0;
    this.tutorial.show();
    this.session.goHome();
    if (this.screens.phase !== "home") {
      this.screens.show("home", this.screens.phase);
      this.root.dataset.phase = "home";
      this.transitions = this.screens.history();
      if (this.status) this.status.textContent = t("準備できました");
      this.render();
    }
    this.stopLoop();
  }

  ensureLoop() {
    if (this.destroyed || this.rafId !== null) return;
    this.running = true;
    const frameId = requestAnimationFrame((time) => {
      if (this.rafId === frameId) this.frame(time);
    });
    this.rafId = frameId;
  }

  stopLoop() {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.running = false;
  }

  frame(timestamp) {
    this.rafId = null;
    if (this.destroyed) return;
    const timestampMs = Number.isFinite(timestamp) ? timestamp : nowMs();
    this.renderer.observeAnimationFrame(timestampMs);
    if (this.phase === "countdown") {
      // Visibility can change before its event is delivered.
      if (!this.clockPaused && !this.deterministicTestMode &&
          typeof document !== "undefined" && document.visibilityState === "hidden") {
        this.pauseClock();
      }
      if (this.clockPaused) {
        this.render();
        return;
      }
      const started = this.countdownStartedMs ?? timestampMs;
      const remaining = Math.max(0, COUNTDOWN_SECONDS - (timestampMs - started) / 1000);
      this.updateCountdownPresentation(remaining);
      this.session.updateCountdown(remaining);
      if (this.phase === "playing") {
        this.lastFrameMs = timestampMs;
        this.accumulatorMs = 0;
        const play = this.rankingPlay;
        if (!this.deterministicTestMode && this.sharedStartCapture?.enabled) {
          this.sharedStartCapture.recordStart();

        }

        if (!this.deterministicTestMode && play?.startId && !play.guest) {
          // Record real GO without making the network a gate for gameplay.
          void this.startRankingPlay(play);
        }
      }
      this.render();
    } else if (this.phase === "playing") {
      let resumeGateActive = false;
      if (this.resumeStartedMs !== null) {
        const remaining = Math.max(0, (this.resumeDurationMs - (timestampMs - this.resumeStartedMs)) / 1000);
        if (remaining > 0) {
          resumeGateActive = true;
          this.updateResumePresentation(remaining);
        } else {
          this.resumeStartedMs = null;
          this.updateResumePresentation(null);
        }
      }
      if (resumeGateActive) {
        this.render();
      } else if (this.clockPaused) {
        this.render();
      } else if (this.resumePendingFrame) {
        // One marked interrupt frame is the first tick after resume. It is
        // sampled once; no wall-clock catch-up occurs.
        this.session.nextFrame();
        this.interruptPending = false;
        this.resumePendingFrame = false;
        this.lastFrameMs = timestampMs;
        this.accumulatorMs = 0;
      } else {
        if (this.lastFrameMs === null) this.lastFrameMs = timestampMs;
        const elapsed = Math.max(0, timestampMs - this.lastFrameMs);
        this.lastFrameMs = timestampMs;
        this.accumulatorMs += elapsed;
        if (isClockBacklogUnsafe(this.accumulatorMs)) {
          // A long visible main-thread stall provides no usable input samples.
          // Record one explicit interruption and start a fresh clock interval
          // instead of silently dropping ticks or entering a catch-up spiral.
          this.pointer.interrupt("frame-backlog");
          this.session.nextFrame();
          this.interruptPending = false;
          this.accumulatorMs = 0;
        } else {
          // Bound work per paint so a late visible frame cannot monopolize the
          // browser. Safe backlog is retained and consumed by later paints.
          let ticksThisFrame = 0;
          while (this.accumulatorMs >= FRAME_MS && this.phase === "playing" &&
              ticksThisFrame < MAX_TICKS_PER_FRAME) {
            this.session.nextFrame();
            this.accumulatorMs -= FRAME_MS;
            ticksThisFrame += 1;
          }
        }
      }
      this.render();
    } else if (this.phase === "finalizing") {
      if (this.finalizeOnFrame) {
        this.finalizeOnFrame = false;
        this.session.finalize();
        this.resultOnFrame = true;
      } else if (this.resultOnFrame) {
        this.resultOnFrame = false;
        this.session.showResult();
      }
      this.render();
    } else if (this.phase === "result" || this.phase === "fault" || this.phase === "home") {
      this.render();
    }

    if (["countdown", "finalizing"].includes(this.phase) ||
        (this.phase === "playing" && !this.clockPaused)) this.ensureLoop();
    else this.running = false;
  }

  updateCountdownPresentation(remaining) {
    if (!this.countdownValue || !this.countdownMessage) return;
    const display = Math.max(1, Math.ceil(remaining));
    this.countdownValue.textContent = remaining <= 0 ? t("GO") : String(display);
    this.countdownMessage.textContent = remaining <= 0
      ? t("花火を選びましょう")
      : display === 1 ? t("あと少し…") : t("最初の花火を探しましょう");
  }

  populateResult() {
    const state = this.session.state;
    if (!state) return;
    const stats = state.stats ?? {};
    const score = Math.max(0, Math.trunc(state.finalScore ?? state.score ?? 0));
    const maxChain = Math.max(0, Math.trunc(stats.maxChain ?? 0));
    const check = this.session.replayCheck;
    const replayKey = check?.ok === true ? "valid" : check?.reason ?? "unverified";
    const resultKey = `${state.seed}:${state.actionCount}:${score}:${maxChain}:${state.status}:${state.simulationFault?.code ?? "ok"}:${replayKey}`;
    if (resultKey !== this.lastPersistedResultKey) {
      const recordable = isRecordableResult(state, check);
      if (recordable) {
        const latestProfile = this.profileStore.load();
        const previousBest = latestProfile.bestRuleVersion === this.rules.ruleVersion
          ? latestProfile.bestScore
          : 0;
        this.profile = this.profileStore.updateBest({
          score,
          maxChain,
          ruleVersion: this.rules.ruleVersion,
        });
        this.lastBestScore = score > previousBest && this.profile.bestScore === score;
        this.updateHomeBest();
        this.rankingStore.record({
          name: this.rankingPlay?.displayName ?? this.profile.name,
          score,
          maxChain,
          ruleVersion: this.rules.ruleVersion,
        });
      }
      this.lastPersistedResultKey = resultKey;
    }
    this.currentResultKey = resultKey;
    this.renderCurrentResult(state);
    const shouldSync = this.rankingSyncKey !== resultKey &&
      !this.deterministicTestMode &&
      Boolean(this.rankingPlay) &&
      typeof this.rankingClient?.finishPlay === "function";
    if (shouldSync) this.beginRankingSync(state, resultKey);
  }

  render() {
    this.renderCount += 1;
    this.canvas.dataset.renderCount = String(this.renderCount);
    const state = this.session.state;
    const phase = this.phase;
    if (state && ["countdown", "playing", "finalizing"].includes(phase)) {
      this.playPresentationEvents(state);
    }
    if (phase === "playing" || phase === "finalizing") {
      this.renderer.render(state, { pointer: this.pointer.position, phase, rules: this.rules });
      updateHud(this.hud, state, {
        phase,
        rules: this.session.rules,
        remainingSeconds: this.session.getRemainingSeconds(),
        orientation: this.orientation,
      });
      updatePlayMessage(this.playMessage, state, phase, this.rules);
      if (this.playMessage && this.pointerHintText && nowMs() < this.pointerHintUntilMs) {
        this.playMessage.textContent = this.pointerHintText;
      }
    } else if (state) {
      this.renderer.render(state, { pointer: this.pointer.position, phase, rules: this.rules });
    } else {
      this.renderer.render(null, { pointer: this.pointer.position, phase });
    }
    if (phase === "result" || phase === "fault") this.populateResult();
    this.updateQualityLabel();
  }

  /** Testable fixed-tick API; it does not expose target mutation methods. */
  advanceTicks(count = 1) {
    if (this.deterministicTestMode) this.stopLoop();
    if (this.deterministicTestMode && this.clockPaused && !this.userPaused) this.resumeClock();
    if (this.userPaused || this.clockPaused) return this.snapshot();
    // The real practice requires a pointer gesture. Test callers must use the
    // explicit skip path instead of silently completing it through ticks.
    if (this.screens.phase === "practice") return this.snapshot();
    if (this.phase === "home" || this.phase === "countdown") this.session.beginPlay();
    let remaining = Math.max(0, Math.trunc(Number(count) || 0));
    // A user pause still owns the same one-boundary input contract as a page
    // resume. Consume the marked frame before deterministic test ticks so a
    // held pointer cannot survive a pause merely because rAF is bypassed.
    if (this.deterministicTestMode && this.resumePendingFrame) {
      this.session.nextFrame();
      this.interruptPending = false;
      this.resumePendingFrame = false;
      remaining = Math.max(0, remaining - 1);
    }
    const state = this.session.advanceTicks(remaining);
    if (this.deterministicTestMode) {
      this.resumePendingFrame = false;
      this.interruptPending = false;
    }
    this.render();
    return this.snapshot();
  }

  settleTerminal() {
    if (this.deterministicTestMode) this.stopLoop();
    if (this.userPaused || this.clockPaused) return this.snapshot();
    const state = this.session.finishNow();
    this.finalizeOnFrame = false;
    this.resultOnFrame = false;
    this.populateResult();
    this.render();
    return this.snapshot();
  }

  snapshot() {
    return this.session.snapshot();
  }

  renderModel() {
    return {
      phase: this.phase,
      clock: {
        paused: this.clockPaused,
        userPaused: this.userPaused,
        running: this.running,
        resumeRemainingSeconds: this.resumeStartedMs === null
          ? 0
          : Math.max(0, (this.resumeDurationMs - (nowMs() - this.resumeStartedMs)) / 1000),
      },
      profile: { ...this.profile },
      experience: { ...this.experience },
      presentation: {
        updateCount: this.presentationUpdateCount,
        eventCounts: { ...this.presentationEventCounts },
      },
      practice: this.tutorial.snapshot(),
      state: this.session.snapshot(),
      pointer: { ...this.pointer.position },
      canvas: {
        width: this.renderer.width,
        height: this.renderer.height,
        dataset: {
          ...this.canvas.dataset,
        },
      },
    };
  }

  recordedReplay() {
    return clone(this.session.replay);
  }

  testApi() {
    this.deterministicTestMode = true;
    this.stopLoop();
    // Browser tests explicitly choose a decoration profile. Keep the
    // production auto-quality controller out of those comparisons so a fast
    // test runner cannot raise a manually selected low profile mid-run.
    this.renderer.qualityController.auto = false;
    return {
      snapshot: () => this.snapshot(),
      advanceTicks: (count) => this.advanceTicks(count),
      settleTerminal: () => this.settleTerminal(),
      recordedReplay: () => this.recordedReplay(),
      replay: (replay) => clone(replayGame(replay, { rules: this.session.rules })),
      transitions: () => this.screens.history(),
      renderModel: () => this.renderModel(),
      setQuality: (level) => this.renderer.setQuality(level),
      setQualityPreference: (value) => this.setQualityPreference(value),
      setPlayerName: (name) => this.setPlayerName(name),
      setSoundEnabled: (enabled) => this.setSoundEnabled(enabled),
      pause: () => this.pauseGame(),
      resume: () => this.resumeGame(),
      retire: () => this.retireGame(),
      togglePauseRules: () => this.togglePauseRules(),
      skipPractice: () => this.tutorial.skip(),
      shareText: () => this.shareButton?.dataset.shareText ?? "",
      profile: () => ({ ...this.profile }),
      start: (seed) => {
        this.start(seed);
        return this.snapshot();
      },
    };
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resultImage?.clear();
    this.stopLoop();
    this.sharedStartCapture?.dispose();
    document.removeEventListener("visibilitychange", this.boundVisibility);
    window.removeEventListener("pagehide", this.boundPageHide);
    window.removeEventListener("pageshow", this.boundPageShow);
    window.removeEventListener("resize", this.boundResize);
    this.pointer.destroy();
    this.tutorial.destroy();
    this.sound.destroy();
    this.renderer.destroy();
  }
}

export default GameController;
