// ===========================================
// ログイン状態の管理（Supabase Auth）
// 初回に自動で匿名IDを作り、localStorage に保存して使い続ける。
// パスワードを登録・ログインしたときは、サーバー（account 関数）からもらったセッションに入れ替える
// supabase-js は読み込まず、Auth の REST API を直接呼ぶ（普段のプレイを軽くするため）
// ===========================================
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const KEY = 'tetrisAuth';
const AUTH = `${SUPABASE_URL}/auth/v1`;
const HEADERS = { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY };

let session = load();
let pending = null;      // 同時に呼ばれても通信は1回だけにする
let onLost = null;       // 登録済みアカウントのログインが切れたときに呼ぶ

function load() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}

function save(s, registered = !!session?.registered) {
    session = {
        access_token: s.access_token,
        refresh_token: s.refresh_token,
        expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600),
        user_id: s.user?.id || session?.user_id || null,
        registered
    };
    try { localStorage.setItem(KEY, JSON.stringify(session)); } catch { /* ignore */ }
    return session;
}

async function signUpAnonymously() {
    const res = await fetch(`${AUTH}/signup`, { method: 'POST', headers: HEADERS, body: JSON.stringify({}) });
    if (!res.ok) throw new Error(`signup ${res.status}`);
    return save(await res.json(), false);
}

// 別のタブが先に更新していたら、そちらを使う
function syncFromStorage() {
    const stored = load();
    if (stored) session = stored;
}

async function refresh() {
    const used = session.refresh_token;
    const res = await fetch(`${AUTH}/token?grant_type=refresh_token`, {
        method: 'POST', headers: HEADERS, body: JSON.stringify({ refresh_token: used })
    });
    if (res.status === 400 || res.status === 401) {
        // 別のタブが同時に更新していたなら、新しいほうを使う
        syncFromStorage();
        if (session.refresh_token !== used) return session;
        // ログインが切れた（ほかの端末でパスワードを変えたなど）。匿名の状態に戻る
        const wasRegistered = session.registered;
        const s = await signUpAnonymously();
        if (wasRegistered) onLost?.();
        return s;
    }
    if (!res.ok) throw new Error(`refresh ${res.status}`);
    return save(await res.json());
}

// 有効なアクセストークンを返す（通信できなければ例外）
// force: まだ期限内でも更新する（サーバーに「無効」と言われたとき）
export async function getAccessToken(force = false) {
    if (!pending) syncFromStorage();
    if (!force && session && session.expires_at - 60 > Date.now() / 1000) return session.access_token;
    if (!pending) {
        pending = (session?.refresh_token ? refresh() : signUpAnonymously())
            .finally(() => { pending = null; });
    }
    return (await pending).access_token;
}

export function getUserId() {
    return session?.user_id || null;
}

// 登録・ログインでもらったセッションに入れ替える
export function useSession(s) {
    save(s, true);
}

// この端末だけログアウトする（ほかの端末はそのまま）。次の通信で新しい匿名IDが作られる
export async function signOut() {
    const token = session?.access_token;
    session = null;
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
    if (!token) return;
    try {
        await fetch(`${AUTH}/logout?scope=local`, { method: 'POST', headers: { ...HEADERS, 'Authorization': `Bearer ${token}` } });
    } catch { /* オフラインでも、この端末からは消えている */ }
}

export function setAuthLostHandler(fn) { onLost = fn; }

// ランキングの「自分の行」を見分けるためのID（サーバーと同じ: sha256(ユーザーID) の先頭12文字）
let pidCache = null;
export async function getMyPid() {
    const uid = getUserId();
    if (!uid || !crypto.subtle) return null;
    if (pidCache?.uid === uid) return pidCache.pid;
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(uid));
    const pid = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
    pidCache = { uid, pid };
    return pid;
}
