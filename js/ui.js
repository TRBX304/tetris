// ===========================================
// 画面まわり（ホーム・ゲーム画面・オーバーレイ・設定）
// ===========================================
import {
    APP_NAME, BOARD_WIDTH, BOARD_HEIGHT, MODE_LABELS, SPRINT_DURATION_MS,
    DAN_LEVELS, danInfo, DEFAULT_PLAYER_NAME
} from './config.js';
import { TetrisGame } from './game.js';
import { BattleManager, DIFFICULTY_LABELS } from './battle.js';
import { soundManager, bgmManager } from './audio.js';
import { settings, setSetting, isTouchDevice } from './settings.js';
import { getRecords, formatTime, formatValue, bestValue, beatsWeekBest, saveWeekBest, clearWeekBest, hasWeekBest } from './records.js';
import { fetchWorldRanking, clearRankingCache, fetchMe, saveName, fetchDanStats } from './ranking.js';
import { getMyPid, getUserId } from './auth.js';
import { initAccount, openAccount, notifyIfLost } from './account.js';
import { DanFlow } from './dan.js';
import { setupInput } from './input.js';
import { OnlineRoom, OnlineBattle } from './online.js';

const $ = (id) => document.getElementById(id);

let game = null;            // ソロプレイ中の TetrisGame
let battle = null;          // AI対戦中の BattleManager
let aiMode = false;         // AI観戦モード
let currentMode = 'normal';
let room = null;            // オンライン対戦の部屋
let online = null;          // オンライン対戦の試合
let dan = null;             // 段位認定の進行（DanFlow）

const rankState = { scope: 'world', mode: 'normal', period: 'all', filterOpen: false };

// 自分の名前・段位・パスワード登録済みか（サーバーから取ったものを localStorage にも控えておく）
const PROFILE_KEY = 'tetrisProfile';
let profile = (() => {
    try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null') || { name: DEFAULT_PLAYER_NAME, dan: null }; }
    catch { return { name: DEFAULT_PLAYER_NAME, dan: null }; }
})();

// 操作対象のゲーム（入力用）
function activeGame() {
    if (online) return online.isLive ? online.playerGame : null;
    if (battle && battle.isRunning) return battle.isPaused ? null : battle.playerGame;
    return game && !game.isGameOver ? game : null;
}

// ===========================================
// 盤面サイズ（画面に収まる一番大きいサイズ）
// ===========================================
function blockSizeFn() {
    const area = document.querySelector('.game-area');
    const mobile = window.innerWidth <= 768;
    const sideW = document.querySelector('.side-left').offsetWidth + document.querySelector('.side-right').offsetWidth;
    const compact = document.body.classList.contains('compact-opponent');
    const aiPanelW = (battle || online) && !compact ? 200 : 0;
    const gaps = mobile ? 12 + 24 + 8 : 24 + 24 + 10;
    // 横向きのタッチ端末: 盤面の左右にパッドが来るので、そのぶん空ける
    let padW = 0;
    if (document.body.classList.contains('layout-landscape') && !$('buttonControls').classList.contains('hidden')) {
        const d = document.querySelector('.dpad').offsetWidth;
        const a = document.querySelector('.ab').offsetWidth;
        padW = 2 * (Math.max(d, a) + 24);
    }
    const availW = window.innerWidth - sideW - aiPanelW - gaps - padW;
    const availH = area.clientHeight - 10;
    const bs = Math.floor(Math.min(availW / BOARD_WIDTH, availH / BOARD_HEIGHT));
    return Math.max(12, Math.min(mobile ? 36 : 40, bs));
}

// レイアウトの種類をbodyのクラスで切り替える
//  layout-landscape  … タッチ端末の横向き（パッドを盤面の左右に置く）
//  compact-opponent  … 対戦相手の盤面を横に出さず、影とゲージで見せる
function updateLayout() {
    const touch = isTouchDevice();
    const landscape = touch && window.innerWidth > window.innerHeight;
    document.body.classList.toggle('layout-landscape', landscape);
    document.body.classList.toggle('compact-opponent',
        window.innerWidth <= 768 || (landscape && settings.control === 'button'));
}
const isCompact = () => document.body.classList.contains('compact-opponent');

// ===========================================
// ゲーム → UI の通知
// ===========================================
const hooks = {
    onStats(g) {
        $('scoreDisplay').textContent = g.score.toLocaleString();
        $('levelDisplay').textContent = g.level;
        $('linesDisplay').textContent = g.linesCleared;
        if (g.targetLines && g.targetLines !== Infinity) {
            const left = Math.max(0, g.targetLines - g.linesCleared);
            $('remainDisplay').textContent = left;
            $('remainStat').classList.toggle('hot', left <= 3 && left > 0);
        }
    },
    onTime(g) {
        const el = $('timeDisplay');
        if (g.mode === 'normal') {
            el.textContent = formatTime(g.elapsedTime, false);
        } else if (g.mode === 'sprint1m') {
            // 1分間は残り時間を表示
            const left = Math.max(0, SPRINT_DURATION_MS - g.elapsedTime);
            el.textContent = formatTime(left);
            el.classList.toggle('hot', left <= 10000);
        } else {
            el.textContent = formatTime(g.elapsedTime);
        }
    },
    onFinish(kind, g) {
        setTimeout(() => showResult(kind, g), kind === 'gameover' ? 500 : 350);
    },
    onPause(paused) {
        $('pauseOverlay').classList.toggle('hidden', !paused);
    }
};

// ===========================================
// 画面切り替え
// ===========================================
function showGameScreen() {
    $('homeScreen').classList.add('hidden');
    $('gameScreen').classList.remove('hidden');
    closeAllOverlays();
}

function goHome() {
    teardown();
    leaveRoom();
    dan = null;
    bgmManager.stop();
    $('gameScreen').classList.add('hidden');
    $('homeScreen').classList.remove('hidden');
    closeAllOverlays();
    refreshHome();
    notifyIfLost();
    window.scrollTo(0, 0);
}

function teardown() {
    if (online) { online.cleanup(); online = null; }
    if (game) { game.cleanup(); game = null; }
    if (battle) { battle.cleanup(); battle = null; }
    inputCtl && inputCtl.releaseAll();
}

function closeAllOverlays() {
    document.querySelectorAll('.overlay').forEach(o => o.classList.add('hidden'));
}

// 操作パッドの表示（タッチ端末だけ。AIが操作するときは出さない）
function updateControlsVisibility(aiPlaying) {
    const touch = isTouchDevice();
    const showPad = touch && !aiPlaying && settings.control === 'button';
    const showSwipe = touch && !aiPlaying && settings.control === 'swipe';
    $('buttonControls').classList.toggle('hidden', !showPad);
    $('swipeBar').classList.toggle('hidden', !showSwipe);
}

function prepareAudio() {
    soundManager.init();
    soundManager.enabled = settings.sfx;
    bgmManager.init();
    bgmManager.stop();
    if (settings.bgm) bgmManager.play();
}

// ===========================================
// ソロプレイ開始
// ===========================================
function startGame(mode) {
    teardown();
    leaveRoom();
    updateLayout();
    currentMode = mode;
    if (mode !== 'practice') localStorage.setItem('lastMode', mode);
    prepareAudio();
    showGameScreen();

    $('aiGamePanel').classList.add('hidden');
    $('aiGaugePanel').classList.add('hidden');
    $('undoButton').classList.toggle('hidden', mode !== 'practice');
    $('scoreStat').classList.toggle('hidden', mode !== 'normal' && mode !== 'practice');
    $('levelStat').classList.toggle('hidden', mode !== 'normal' && mode !== 'practice');
    $('remainStat').classList.toggle('hidden', !mode.startsWith('time'));
    $('remainStat').classList.remove('hot');
    const t = $('timeDisplay');
    t.classList.remove('hot');
    t.textContent = mode === 'practice' ? '' : mode === 'sprint1m' ? '01:00.000' : mode === 'normal' ? '00:00' : '00:00.000';
    $('modeInfo').textContent = (aiMode ? 'AI ・ ' : '') + (MODE_LABELS[mode] || '');
    updateControlsVisibility(aiMode);

    game = new TetrisGame(mode, aiMode, {
        blockSizeFn,
        popupEl: $('boardPopup'),
        hooks
    });
}

// ===========================================
// AI対戦開始
// ===========================================
let lastBattle = null;

function startBattle(difficulty) {
    dan = null;
    lastBattle = { difficulty, aiVsAi: aiMode };
    const label = `${aiMode ? 'AI vs AI' : 'AI対戦'} ・ ${DIFFICULTY_LABELS[difficulty]}`;
    runBattle(difficulty, aiMode, label, (title, kind) => {
        setTimeout(() => showBattleResult(title, kind), 500);
    });
}

// 段位認定の1試合（普段のAI対戦と同じ。終わったら DanFlow に結果を渡す）
function startDanMatch(difficulty, label, onEnd) {
    runBattle(difficulty, false, label, (title, kind) => {
        setTimeout(() => onEnd(kind), 600);
    });
}

function runBattle(difficulty, aiVsAi, label, onEnd) {
    teardown();
    leaveRoom();
    updateLayout();
    setOpponentLabel('AI');
    prepareAudio();
    showGameScreen();

    $('aiGamePanel').classList.remove('hidden');
    $('aiGaugePanel').classList.remove('hidden');
    $('undoButton').classList.add('hidden');
    $('scoreStat').classList.remove('hidden');
    $('levelStat').classList.add('hidden');
    $('remainStat').classList.add('hidden');
    $('timeDisplay').textContent = '';
    $('modeInfo').textContent = label;
    updateControlsVisibility(aiVsAi);

    battle = new BattleManager(difficulty, aiVsAi, {
        blockSizeFn,
        compact: isCompact(),
        popupEl: $('boardPopup'),
        onPause: hooks.onPause,
        onStats(pg, ag) {
            $('scoreDisplay').textContent = pg.score.toLocaleString();
            $('linesDisplay').textContent = pg.linesCleared;
            $('aiScoreDisplay').textContent = ag.score.toLocaleString();
            $('aiLinesDisplay').textContent = ag.linesCleared;
        },
        onEnd
    });
    battle.start();
}

// ===========================================
// 結果画面
// ===========================================
function resetResultButtons() {
    $('retryButton').disabled = false;
    $('retryButton').textContent = 'もう一度';
    $('homeButton').textContent = 'ホーム';
}

function showResult(kind, g) {
    if (g !== game) return;
    resetResultButtons();
    const titles = { gameover: 'GAME OVER', sprint: 'TIME UP', timeattack: 'COMPLETE!' };
    const title = $('resultTitle');
    title.textContent = titles[kind];
    title.className = 'sheet-title' + (kind === 'gameover' ? ' lose' : ' win');
    $('resultMode').textContent = (g.isAIMode ? 'AI ・ ' : '') + MODE_LABELS[g.mode];

    const value = g.mode === 'normal' ? g.score : g.mode === 'sprint1m' ? g.linesCleared : g.elapsedTime;
    $('resultValue').textContent = formatValue(g.mode, value);

    const best = $('resultBest');
    best.className = 'result-best';
    best.textContent = '';
    if (!g.isAIMode) {
        const b = bestValue(g.mode);
        if (b !== null && b === value) {
            best.textContent = '自己ベスト更新！';
            best.classList.add('new');
        } else if (b !== null) {
            best.textContent = `自己ベスト ${formatValue(g.mode, b)}`;
        }
    }

    $('registerArea').classList.add('hidden');
    $('resultOverlay').classList.remove('hidden');

    // 世界ランキングへ自動で記録（今週の自己ベストを更新したときだけ）
    if (g.rs && g.rs.token && g.rs.ranked && (g.mode !== 'normal' || g.score > 0) && beatsWeekBest(g.mode, value)) {
        autoSubmit(g, value);
    }
}

let submitting = null;      // 送信中の記録（Promise）

async function autoSubmit(g, value) {
    const msg = $('registerMsg');
    $('resultName').textContent = profile.name;
    $('resultName').style.color = danInfo(profile.dan).color;
    msg.textContent = '世界ランキングに記録しています…';
    msg.className = 'register-msg';
    $('registerArea').classList.remove('hidden');

    const uid = getUserId();
    const sending = g.submitRanking();
    submitting = sending;           // 送信中にログインし直しても、送り終わるまで待てるように
    const r = await sending;
    if (submitting === sending) submitting = null;
    const sameAccount = getUserId() === uid;     // 送っている間に別のアカウントへ切り替わっていないか
    // 送信中にホームへ戻っても、記録できたことは覚えておく（画面の更新だけ省く）
    const stillHere = g === game;
    if (!sameAccount && !stillHere) return;
    if (r.ok) {
        if (sameAccount) saveWeekBest(g.mode, value);
        clearRankingCache();
        rankState.scope = 'world';
        rankState.mode = g.mode;
        if (!stillHere) {
            if (!$('homeScreen').classList.contains('hidden')) refreshHome();
        } else {
            msg.textContent = r.is_flagged ? '記録しました（確認のため、反映されないことがあります）' : '世界ランキングに記録しました';
        }
        // 初めての記録で名前を決めていなければ、ここで聞く（ホームに戻っていても聞く）
        if (profile.name === DEFAULT_PLAYER_NAME && !localStorage.getItem('tetrisNameAsked')
            && (stillHere || !$('homeScreen').classList.contains('hidden'))) {
            localStorage.setItem('tetrisNameAsked', '1');
            openNameModal('はじめての記録です！ランキングに出る名前を決めましょう（あとからでも変えられます）');
        }
    } else if (!stillHere) {
        return;
    } else {
        const errors = {
            verify_failed: '記録を確認できなかったため、ランキングには載りません',
            flush_failed: '通信できなかったため、ランキングに記録できませんでした',
            network: '通信できなかったため、ランキングに記録できませんでした',
            rate_limited: '記録が多すぎるため、しばらく記録できません',
            no_player: 'ログインできなかったため、ランキングに記録できませんでした'
        };
        msg.textContent = errors[r.error] || 'ランキングに記録できませんでした';
        msg.className = 'register-msg error';
    }
}

function showBattleResult(title, kind) {
    resetResultButtons();
    const t = $('resultTitle');
    t.textContent = title;
    t.className = 'sheet-title' + (kind === 'win' ? ' win' : kind === 'lose' ? ' lose' : '');
    $('resultMode').textContent = `AI対戦 ・ ${DIFFICULTY_LABELS[lastBattle.difficulty]}`;
    $('resultValue').textContent = battle ? `${battle.playerGame.linesCleared} ライン` : '';
    $('resultBest').textContent = '';
    $('registerArea').classList.add('hidden');
    $('resultOverlay').classList.remove('hidden');
}

// ===========================================
// ホーム
// ===========================================
function refreshHome() {
    // 一番上のパネル: 前回遊んだモードをワンタップでもう一度
    const last = localStorage.getItem('lastMode');
    const hero = document.querySelector('.hero');
    if (!last) {
        $('heroMode').textContent = 'はじめての方へ';
        $('heroBest').textContent = 'ノーマルで遊んでみる';
        $('heroSub').textContent = 'ゲームオーバーまでスコアを稼ぐモード';
        $('heroPlayLabel').textContent = '遊んでみる';
        hero.classList.add('first');
        $('heroPlay').onclick = () => startGame('normal');
    } else {
        const b = bestValue(last);
        $('heroMode').textContent = `前回のモード：${MODE_LABELS[last] || 'ノーマル'}`;
        $('heroBest').textContent = b === null ? '記録なし' : formatValue(last, b);
        $('heroSub').textContent = '自己ベスト';
        $('heroPlayLabel').textContent = 'つづけて遊ぶ';
        hero.classList.remove('first');
        $('heroPlay').onclick = () => startGame(last);
    }

    document.querySelectorAll('[data-best]').forEach(el => {
        const m = el.dataset.best;
        const v = bestValue(m);
        el.textContent = v === null ? '—' : (m === 'normal' || m === 'sprint1m' ? 'ベスト ' : '') + formatValue(m, v);
    });
    syncRankingTabs();
    renderRanking();
    renderProfile();
    renderDanChart();
}

const PERIOD_LABELS = { all: '全期間', week: '今週', month: '今月' };

function syncRankingTabs() {
    const world = rankState.scope === 'world';
    document.querySelectorAll('#scopeSeg button').forEach(b => b.classList.toggle('active', b.dataset.scope === rankState.scope));
    document.querySelectorAll('#rankModeChips .chip').forEach(b => b.classList.toggle('active', b.dataset.mode === rankState.mode));
    document.querySelectorAll('#periodChips .chip').forEach(b => b.classList.toggle('active', b.dataset.period === rankState.period));
    $('filterRow').classList.toggle('hidden', !world);
    $('filterPanel').classList.toggle('hidden', !world || !rankState.filterOpen);
    $('filterBtn').setAttribute('aria-expanded', String(rankState.filterOpen));
    $('filterBtn').classList.toggle('active', rankState.filterOpen || rankState.period !== 'all');
    $('filterCurrent').textContent = PERIOD_LABELS[rankState.period];
}

function rankRow(no, name, value, { color, me } = {}) {
    const li = document.createElement('li');
    li.className = 'rank-item' + (me ? ' me' : '');
    const n = document.createElement('span'); n.className = 'rank-no'; n.textContent = no;
    const nm = document.createElement('span'); nm.className = 'rank-name'; nm.textContent = name;   // textContent でXSS対策
    if (color) { nm.style.color = color; nm.classList.add('colored'); }
    const v = document.createElement('span'); v.className = 'rank-value num'; v.textContent = value;
    li.append(n, nm, v);
    return li;
}

function emptyRow(text) {
    const li = document.createElement('li');
    li.className = 'rank-empty';
    li.textContent = text;
    return li;
}

function flag(region) {
    if (!region || region.length !== 2 || region === 'XX') return '';
    return String.fromCodePoint(...[...region.toUpperCase()].map(c => 0x1F1E6 + c.charCodeAt(0) - 65)) + ' ';
}

async function renderRanking() {
    const list = $('rankingList');
    const { scope, mode, period } = rankState;
    list.replaceChildren();

    if (scope === 'mine') {
        const data = getRecords()[mode];
        if (!data || !data.length) { list.append(emptyRow('まだ記録がありません。遊んでみよう')); return; }
        data.forEach((r, i) => {
            const d = new Date(r.date);
            const value = mode === 'normal' ? r.score : mode === 'sprint1m' ? r.lines : r.time;
            list.append(rankRow(i + 1, `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`, formatValue(mode, value)));
        });
        return;
    }

    list.append(emptyRow('読み込み中…'));
    try {
        const [rows, myPid] = await Promise.all([fetchWorldRanking(mode, period), getMyPid().catch(() => null)]);
        if (rankState.scope !== scope || rankState.mode !== mode || rankState.period !== period) return;
        list.replaceChildren();
        if (!rows.length) {
            list.append(emptyRow(period === 'all' ? 'まだ記録がありません' : `${PERIOD_LABELS[period]}の記録はまだありません`));
            return;
        }
        rows.forEach((r, i) => {
            const value = mode === 'normal' ? r.score : mode === 'sprint1m' ? r.lines : r.time_ms;
            list.append(rankRow(i + 1, flag(r.region) + (r.name || '???'), formatValue(mode, value), {
                color: danInfo(r.dan).color,
                me: !!myPid && r.pid === myPid
            }));
        });
    } catch {
        if (rankState.scope !== scope) return;
        list.replaceChildren(emptyRow('取得できませんでした（オフライン？）「自分」タブなら自分の記録を見られます'));
    }
}

// ===========================================
// 名前と段位
// ===========================================
function setProfile(p) {
    if (!p || p.error) return;
    profile = { name: p.name || DEFAULT_PLAYER_NAME, dan: p.dan ?? null, registered: p.registered ?? !!profile.registered };
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch { /* ignore */ }
    renderProfile();
}

function renderProfile() {
    const info = danInfo(profile.dan);
    for (const id of ['myName', 'resultName']) {
        $(id).textContent = profile.name;
        $(id).style.color = info.color;
    }
    $('myDan').textContent = info.name;
    $('myDan').style.color = info.color;
    // 右上: 登録していれば自分の名前（段位の色）、していなければ「ログイン」
    $('accountLabel').textContent = profile.registered ? profile.name : 'ログイン';
    $('accountLabel').style.color = profile.registered ? info.color : '';
    $('accountBtn').classList.toggle('signed-in', !!profile.registered);
    $('accountBtn').setAttribute('aria-label', profile.registered ? `アカウント：${profile.name}（${info.name}）` : 'ログイン・新規登録');
}

// ログイン・ログアウトでアカウントが切り替わった
function switchAccount(p) {
    clearWeekBest();
    localStorage.removeItem('tetrisNameAsked');
    clearRankingCache();
    danStats = null;
    setProfile({ dan: null, registered: false, ...p });
    refreshHome();
}

async function loadProfile() {
    try { setProfile(await fetchMe()); } catch { /* オフライン: 控えを使う */ }
}

function openNameModal(note) {
    $('nameInput').value = profile.name === DEFAULT_PLAYER_NAME ? '' : profile.name;
    $('nameMsg').textContent = note || (profile.registered ? 'ログインに使う名前も、新しい名前に変わります' : '');
    $('nameMsg').className = 'register-msg';
    $('nameSaveBtn').disabled = false;
    $('nameModal').classList.remove('hidden');
    setTimeout(() => $('nameInput').focus(), 50);
}

async function submitName() {
    const name = $('nameInput').value.trim();
    const msg = $('nameMsg');
    if (!name) { msg.textContent = '名前を入れてください'; msg.className = 'register-msg error'; return; }
    $('nameSaveBtn').disabled = true;
    msg.textContent = '保存しています…'; msg.className = 'register-msg';
    let r;
    try { r = await saveName(name); } catch { r = { error: 'network' }; }
    $('nameSaveBtn').disabled = false;
    if (r.error) {
        msg.textContent = {
            invalid_name: '使えない名前です（1〜16文字）',
            name_taken: 'その名前はほかの人が使っています。別の名前にしてください'
        }[r.error] || '保存できませんでした。通信を確認してください';
        msg.className = 'register-msg error';
        return;
    }
    setProfile(r);
    clearRankingCache();
    $('nameModal').classList.add('hidden');
    if (!$('homeScreen').classList.contains('hidden')) renderRanking();
}

// 段位ごとの人数の棒グラフ（自分の段位を強調）
let danStats = null;
async function renderDanChart(force = false) {
    const el = $('danChart');
    if (!danStats || force || Date.now() - danStats.at > 60000) {
        try {
            const r = await fetchDanStats();
            if (Array.isArray(r.counts)) danStats = { counts: r.counts, at: Date.now() };
        } catch { /* オフライン */ }
    }
    el.replaceChildren();
    if (!danStats) {
        el.append(Object.assign(document.createElement('p'), { className: 'dan-chart-empty', textContent: 'オンラインのときに人数が表示されます' }));
        return;
    }
    const counts = danStats.counts;
    const max = Math.max(1, ...counts);
    const total = counts.reduce((a, b) => a + b, 0);
    DAN_LEVELS.forEach((lv, i) => {
        const col = document.createElement('div');
        col.className = 'dan-col' + (profile.dan === i ? ' me' : '');
        col.style.setProperty('--c', lv.color);
        const count = document.createElement('div');
        count.className = 'dan-count num';
        count.textContent = counts[i];
        const track = document.createElement('div');
        track.className = 'dan-track';
        const bar = document.createElement('div');
        bar.className = 'dan-bar';
        bar.style.height = `${counts[i] ? Math.max(4, (counts[i] / max) * 100) : 0}%`;
        track.append(bar);
        const label = document.createElement('div');
        label.className = 'dan-label';
        label.textContent = lv.short;
        col.append(count, track, label);
        if (profile.dan === i) {
            const you = document.createElement('div');
            you.className = 'dan-you';
            you.textContent = 'あなた';
            col.append(you);
        }
        el.append(col);
    });
    el.setAttribute('aria-label', `段位ごとの人数（合計${total}人）: ` + DAN_LEVELS.map((lv, i) => `${lv.name} ${counts[i]}人`).join('、'));
}

// ===========================================
// 段位認定
// ===========================================
function startDan() {
    teardown();
    leaveRoom();
    closeAllOverlays();
    dan = new DanFlow({
        startMatch: startDanMatch,
        goHome,
        restart: startDan,
        onFinish: (best) => {
            if (best !== null && best !== undefined) setProfile({ ...profile, dan: Math.max(best, profile.dan ?? -1) });
            danStats = null;
            clearRankingCache();
        }
    });
    dan.begin();
}

// ===========================================
// 一時停止
// ===========================================
function togglePause(force) {
    if (online) {
        // オンラインは止められないので、メニューを出すだけ
        const show = force === undefined ? $('pauseOverlay').classList.contains('hidden') : force;
        configurePauseMenu(true);
        $('pauseOverlay').classList.toggle('hidden', !show);
        return;
    }
    configurePauseMenu(false);
    if (dan) {
        $('restartButton').classList.add('hidden');      // 段位認定ではやり直しできない
        $('pauseHomeButton').textContent = 'やめる（ここまでの段位で記録）';
    }
    if (battle && battle.isRunning) battle.togglePause(force);
    else if (game && !game.isGameOver) game.togglePause(force);
}

function configurePauseMenu(isOnline) {
    $('pauseTitle').textContent = isOnline ? 'メニュー' : '一時停止';
    $('pauseNote').classList.toggle('hidden', !isOnline);
    $('resumeButton').textContent = isOnline ? '続ける' : '再開';
    $('restartButton').classList.toggle('hidden', isOnline);
    $('pauseHomeButton').textContent = isOnline ? '退出する' : 'ホームに戻る';
}

function restart() {
    if (room) {
        if (!room.opponentId) return;
        room.requestRematch();
        $('retryButton').disabled = true;
        $('retryButton').textContent = '相手を待っています…';
        return;
    }
    if (battle || lastBattle && !game) {
        if (lastBattle) { aiMode = lastBattle.aiVsAi; startBattle(lastBattle.difficulty); syncAiToggle(); }
    } else {
        startGame(currentMode);
    }
}

function syncAiToggle() {
    $('aiModeToggle').checked = aiMode;
    $('aiModeDesc').textContent = aiMode ? 'ON：AIがプレイします' : 'OFF：自分でプレイ';
}

// ===========================================
// オンライン対戦
// ===========================================
function setOpponentLabel(text) {
    $('opponentLabel').textContent = text;
    $('opponentLabel').style.color = '';
    $('gaugeLabel').textContent = text;
}

const ONLINE_STATUS = {
    connecting: { text: '接続しています…', busy: true },
    waiting: { text: '相手を待っています。相手にも同じ部屋番号を入れてもらってください', busy: true },
    full: { text: 'この部屋は満員です（2人まで）。別の番号を使ってください', busy: false },
    error: { text: '接続できませんでした。通信環境を確認して、もう一度お試しください', busy: false }
};

function setOnlineStatus(status) {
    const st = ONLINE_STATUS[status];
    if (!st) return;
    $('onlineStatus').textContent = st.text;
    $('onlineSpinner').classList.toggle('hidden', !st.busy);
    if (status === 'full' || status === 'error') {
        if (room) { room.leave(); room = null; }
        $('leaveRoomBtn').textContent = '閉じる';
    } else {
        $('leaveRoomBtn').textContent = 'やめる';
    }
}

async function joinRoom(code) {
    leaveRoom();
    $('onlineModal').classList.add('hidden');
    $('onlineRoomTitle').textContent = `部屋 ${code}`;
    $('onlineWaitOverlay').classList.remove('hidden');
    localStorage.setItem('lastRoom', code);
    room = new OnlineRoom(code, {
        onStatus: setOnlineStatus,
        onStart: startOnlineMatch,
        onMessage: (msg) => online && online.onMessage(msg),
        onOpponentLeft: (was) => {
            if (online && was === 'playing') online.opponentLeft();
            else if (was === 'ended') {
                $('resultBest').textContent = '相手が退出しました。新しい相手が来たら始まります';
                $('retryButton').disabled = true;
                $('retryButton').textContent = '相手を待っています…';
            }
        }
    }, { name: profile.name, dan: profile.dan });
    await room.join();
}

function leaveRoom() {
    if (online) { online.cleanup(); online = null; }
    if (room) { room.leave(); room = null; }
}

// 開始画面（二人の名前と段位を見せて、カウントダウンが終わったら消える）
let vsShownFor = null;      // もう名前を見せた相手（再戦ではカウントダウンだけにする）

function showVersus() {
    const put = (prefix, p) => {
        const info = danInfo(p.dan);
        $(prefix + 'Name').textContent = p.name;
        $(prefix + 'Name').style.color = info.color;
        $(prefix + 'Dan').textContent = info.name;
        $(prefix + 'Dan').style.color = info.color;
    };
    put('vsMe', profile);
    put('vsOpp', room.opponent || { name: '相手', dan: null });
    $('vsCount').textContent = '';
    $('vsOverlay').classList.toggle('calm', settings.reducedMotion);
    $('vsOverlay').classList.remove('hidden');
}

function startOnlineMatch() {
    // 前の試合だけ片付ける（部屋からは出ない）
    if (online) { online.cleanup(); online = null; }
    if (game) { game.cleanup(); game = null; }
    if (battle) { battle.cleanup(); battle = null; }
    inputCtl && inputCtl.releaseAll();
    updateLayout();
    prepareAudio();
    showGameScreen();

    $('aiGamePanel').classList.remove('hidden');
    $('aiGaugePanel').classList.remove('hidden');
    setOpponentLabel('相手');
    if (room.opponent) {
        $('opponentLabel').textContent = room.opponent.name;
        $('opponentLabel').style.color = danInfo(room.opponent.dan).color;
    }
    $('undoButton').classList.add('hidden');
    $('scoreStat').classList.remove('hidden');
    $('levelStat').classList.add('hidden');
    $('remainStat').classList.add('hidden');
    $('timeDisplay').textContent = '';
    $('modeInfo').textContent = `オンライン ・ 部屋 ${room.code}`;
    updateControlsVisibility(false);

    online = new OnlineBattle(room, {
        blockSizeFn,
        compact: isCompact(),
        popupEl: $('boardPopup'),
        onStats(pg, rv) {
            $('scoreDisplay').textContent = pg.score.toLocaleString();
            $('linesDisplay').textContent = pg.linesCleared;
            $('aiScoreDisplay').textContent = rv.score.toLocaleString();
            $('aiLinesDisplay').textContent = rv.lines;
            $('aiGaugeBar').style.height = `${(rv.stackHeight() / BOARD_HEIGHT) * 100}%`;
            $('aiGaugeLines').textContent = rv.lines;
        },
        onCountdown(n) {
            if (n === 0) $('vsOverlay').classList.add('hidden');
            const versus = !$('vsOverlay').classList.contains('hidden');
            const el = $(versus ? 'vsCount' : 'countdown');
            el.textContent = n > 0 ? n : 'GO!';
            const base = versus ? 'vs-count num' : 'countdown';
            el.className = base;
            void el.offsetWidth;
            el.classList.add('anim');
            if (n === 0) setTimeout(() => { el.className = base; }, 700);
        },
        onEnd(title, kind, reason) {
            $('vsOverlay').classList.add('hidden');
            setTimeout(() => showOnlineResult(title, kind, reason), 600);
        }
    });
    if (vsShownFor !== room.opponentId) {
        vsShownFor = room.opponentId;
        showVersus();
    }
    online.start(3);
}

function showOnlineResult(title, kind, reason) {
    if (!online) return;
    resetResultButtons();
    const t = $('resultTitle');
    t.textContent = title;
    t.className = 'sheet-title' + (kind === 'win' ? ' win' : kind === 'lose' ? ' lose' : '');
    $('resultMode').textContent = `オンライン対戦 ・ 部屋 ${room ? room.code : ''}`;
    $('resultValue').textContent = `${online.playerGame.linesCleared} ライン`;
    $('resultBest').className = 'result-best';
    const reasons = {
        left: '相手が退出しました',
        timeout: '相手からのデータが8秒以上届きませんでした（圏外・アプリの切り替えなど）。勝敗はつきません'
    };
    $('resultBest').textContent = reasons[reason] || '';
    $('registerArea').classList.add('hidden');
    $('homeButton').textContent = '退出';
    if (!room || !room.opponentId) {
        $('retryButton').disabled = true;
        $('retryButton').textContent = '相手を待っています…';
    }
    $('pauseOverlay').classList.add('hidden');
    $('resultOverlay').classList.remove('hidden');
}

// ===========================================
// 設定
// ===========================================
function syncSettingsUI() {
    document.querySelectorAll('#controlSeg button').forEach(b => b.classList.toggle('active', b.dataset.control === settings.control));
    $('reducedToggle').checked = settings.reducedMotion;
    $('sfxToggle').checked = settings.sfx;
    $('bgmToggle').checked = settings.bgm;
}

function applyControlChange() {
    updateLayout();
    if ($('gameScreen').classList.contains('hidden')) return;
    const aiPlaying = online ? false : battle ? battle.aiVsAi : game ? game.isAIMode : false;
    updateControlsVisibility(aiPlaying);
    requestAnimationFrame(resizeActive);
}

function resizeActive() {
    updateLayout();
    if (game) game.resize();
    if (online && online.playerGame) online.playerGame.resize();
    if (battle && battle.playerGame) battle.playerGame.resize();
}

// ===========================================
// 初期化
// ===========================================
let inputCtl = null;

export function initUI() {
    document.querySelectorAll('[data-app-name]').forEach(el => { el.textContent = APP_NAME; });

    inputCtl = setupInput(activeGame, { pause: () => togglePause() });

    // モーダルの開閉
    document.querySelectorAll('[data-open]').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.dataset.open === 'settingsModal') syncSettingsUI();
            $(btn.dataset.open).classList.remove('hidden');
        });
    });
    document.querySelectorAll('.modal').forEach(m => {
        m.addEventListener('click', (e) => {
            if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden');
        });
    });

    // モード選択
    document.querySelectorAll('.mode-card[data-mode]').forEach(card => {
        card.addEventListener('click', () => startGame(card.dataset.mode));
    });
    document.querySelectorAll('[data-difficulty]').forEach(b => {
        b.addEventListener('click', () => startBattle(b.dataset.difficulty));
    });
    $('aiModeToggle').addEventListener('change', (e) => { aiMode = e.target.checked; syncAiToggle(); });

    // ランキング
    $('scopeSeg').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        rankState.scope = b.dataset.scope; syncRankingTabs(); renderRanking();
    });
    $('rankModeChips').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        rankState.mode = b.dataset.mode; syncRankingTabs(); renderRanking();
    });
    $('filterBtn').addEventListener('click', () => {
        rankState.filterOpen = !rankState.filterOpen; syncRankingTabs();
    });
    $('periodChips').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        rankState.period = b.dataset.period; syncRankingTabs(); renderRanking();
    });

    // ゲーム画面のボタン
    $('pauseButton').addEventListener('click', () => togglePause(true));
    $('resumeButton').addEventListener('click', () => togglePause(false));
    $('restartButton').addEventListener('click', restart);
    $('pauseHomeButton').addEventListener('click', goHome);
    $('retryButton').addEventListener('click', restart);
    $('homeButton').addEventListener('click', goHome);
    // 名前
    document.querySelectorAll('[data-open-name]').forEach(b => b.addEventListener('click', () => openNameModal()));
    $('nameSaveBtn').addEventListener('click', submitName);
    $('nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitName(); });

    // アカウント
    initAccount({
        getProfile: () => profile,
        // この端末の匿名アカウントに、引き継がれなくなるものがあるか
        hasGuestData: () => !profile.registered && (profile.name !== DEFAULT_PLAYER_NAME || profile.dan !== null || hasWeekBest()),
        waitForSubmit: () => Promise.race([Promise.resolve(submitting).catch(() => {}), new Promise(r => setTimeout(r, 10000))]),
        onRegistered: (p) => { setProfile(p); clearRankingCache(); refreshHome(); },
        onSwitched: switchAccount,
        reload: loadProfile,
        // ログインが切れた: 匿名の表示に戻す。ゲーム中なら、ホームに戻ったときに知らせる
        onLost: () => {
            clearWeekBest();
            clearRankingCache();
            setProfile({ name: DEFAULT_PLAYER_NAME, dan: null, registered: false });
            if (!$('homeScreen').classList.contains('hidden')) notifyIfLost();
        },
        openName: () => openNameModal()
    });
    $('accountBtn').addEventListener('click', () => openAccount());

    // 段位認定
    $('danStartBtn').addEventListener('click', startDan);
    $('danNextBtn').addEventListener('click', () => dan && dan.onNext());
    $('danQuitBtn').addEventListener('click', () => { if (dan) dan.onQuit(); else { $('danOverlay').classList.add('hidden'); goHome(); } });

    // オンライン対戦
    const codeInput = $('roomCode');
    const tryJoin = () => {
        const code = codeInput.value.trim();
        if (!/^\d{4,8}$/.test(code)) {
            $('onlineMsg').textContent = '4〜8桁の数字を入れてください';
            codeInput.focus();
            return;
        }
        $('onlineMsg').textContent = '';
        joinRoom(code);
    };
    $('joinRoomBtn').addEventListener('click', tryJoin);
    codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryJoin(); });
    codeInput.addEventListener('input', () => { $('onlineMsg').textContent = ''; });
    $('randomRoomBtn').addEventListener('click', () => {
        codeInput.value = String(Math.floor(1000 + Math.random() * 9000));
        $('onlineMsg').textContent = 'この番号を相手に伝えて、同じ番号で入ってもらってください';
    });
    document.querySelector('[data-open="onlineModal"]').addEventListener('click', () => {
        if (!codeInput.value) codeInput.value = localStorage.getItem('lastRoom') || '';
    });
    // ページを閉じる・アプリを終了するときは、相手にすぐ知らせて部屋から出る
    window.addEventListener('pagehide', () => { if (room) leaveRoom(); });

    $('leaveRoomBtn').addEventListener('click', () => {
        leaveRoom();
        $('onlineWaitOverlay').classList.add('hidden');
    });

    // 設定
    $('controlSeg').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        setSetting('control', b.dataset.control); syncSettingsUI(); applyControlChange();
    });
    $('reducedToggle').addEventListener('change', (e) => setSetting('reducedMotion', e.target.checked));
    $('sfxToggle').addEventListener('change', (e) => { setSetting('sfx', e.target.checked); soundManager.enabled = e.target.checked; });
    $('bgmToggle').addEventListener('change', (e) => {
        setSetting('bgm', e.target.checked);
        if (!e.target.checked) bgmManager.stop();
        else if (!$('gameScreen').classList.contains('hidden')) { bgmManager.init(); bgmManager.play(); if (activeGame() === null) bgmManager.pause(); }
    });

    // 画面サイズが変わったら盤面も合わせる
    let rt = null;
    window.addEventListener('resize', () => {
        clearTimeout(rt);
        rt = setTimeout(resizeActive, 120);
    });

    // アプリを離れたら自動で一時停止
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && !online) togglePause(true);
    });

    updateLayout();
    syncAiToggle();
    refreshHome();
    loadProfile();   // 初回はここで匿名IDが作られる

    // ローカルで動かしているときだけ、デバッグ用に触れるようにする
    if (location.hostname === 'localhost') window.__tl = { get game() { return game; }, get battle() { return battle; }, get online() { return online; }, get room() { return room; }, get dan() { return dan; }, get profile() { return profile; } };
}
