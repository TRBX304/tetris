// ===========================================
// 自分の記録（localStorage）
// ===========================================
const KEY = 'tetrisRecords';

export function getRecords() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
}

export function saveRecord(game) {
    const records = getRecords();
    const key = game.isAIMode ? `${game.mode}_ai` : game.mode;
    if (!records[key]) records[key] = [];

    const record = { mode: game.mode, isAI: game.isAIMode, date: new Date().toISOString() };
    if (game.mode === 'normal') record.score = game.score;
    else if (game.mode === 'sprint1m') record.lines = game.linesCleared;
    else record.time = game.elapsedTime;

    records[key].push(record);
    records[key].sort((a, b) => {
        if (game.mode === 'normal') return b.score - a.score;
        if (game.mode === 'sprint1m') return b.lines - a.lines;
        return a.time - b.time;
    });
    records[key] = records[key].slice(0, 10);
    try { localStorage.setItem(KEY, JSON.stringify(records)); } catch { /* ignore */ }
}

export function formatTime(ms, withMs = true) {
    const total = ms / 1000;
    const m = Math.floor(total / 60);
    const s = Math.floor(total % 60);
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    if (!withMs) return `${mm}:${ss}`;
    return `${mm}:${ss}.${String(Math.floor((total % 1) * 1000)).padStart(3, '0')}`;
}

// 記録 → 表示文字列（value: score / lines / time_ms）
export function formatValue(mode, value) {
    if (value === undefined || value === null) return '—';
    if (mode === 'normal') return `${Number(value).toLocaleString()} 点`;
    if (mode === 'sprint1m') return `${value} ライン`;
    return formatTime(value);
}

export function bestValue(mode) {
    const list = getRecords()[mode];
    if (!list || list.length === 0) return null;
    const r = list[0];
    return mode === 'normal' ? r.score : mode === 'sprint1m' ? r.lines : r.time;
}

// ===========================================
// 今週の自己ベスト（世界ランキングに自動で送るかの判定用）
// 今週のベストを更新した記録だけ送れば、今月・全期間のベストも必ず含まれる
// 週は月曜0時（日本時間）で切り替える。サーバーの get_ranking と同じ区切り
// ===========================================
const WEEK_KEY = 'tetrisWeekBest';

export function weekKey(now = Date.now()) {
    const jst = new Date(now + 9 * 3600 * 1000);          // UTCの関数で読むと日本時間になる
    const back = (jst.getUTCDay() + 6) % 7;               // 月曜からの日数
    const monday = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - back));
    return monday.toISOString().slice(0, 10);
}

function better(mode, a, b) {
    if (mode === 'normal' || mode === 'sprint1m') return a > b;
    return a < b;
}

export function beatsWeekBest(mode, value) {
    let all = {};
    try { all = JSON.parse(localStorage.getItem(WEEK_KEY) || '{}'); } catch { /* ignore */ }
    const rec = all[mode];
    if (!rec || rec.week !== weekKey()) return true;
    return better(mode, value, rec.value);
}

export function saveWeekBest(mode, value) {
    let all = {};
    try { all = JSON.parse(localStorage.getItem(WEEK_KEY) || '{}'); } catch { /* ignore */ }
    all[mode] = { week: weekKey(), value };
    try { localStorage.setItem(WEEK_KEY, JSON.stringify(all)); } catch { /* ignore */ }
}

// 別のアカウントに切り替えたとき（前のアカウントの自己ベストで判定しないように）
export function clearWeekBest() {
    try { localStorage.removeItem(WEEK_KEY); } catch { /* ignore */ }
}

export function hasWeekBest() {
    try { return !!localStorage.getItem(WEEK_KEY); } catch { return false; }
}
