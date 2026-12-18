// ===========================================
// 端末ごとの匿名ログイン（Supabase Auth の Anonymous Sign-In）
// ログイン画面は出さない。初回に自動でIDを作り、localStorage に保存して使い続ける
// supabase-js は読み込まず、Auth の REST API を直接呼ぶ（普段のプレイを軽くするため）
// ===========================================
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const KEY = 'tetrisAuth';
const AUTH = `${SUPABASE_URL}/auth/v1`;
const HEADERS = { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY };

let session = load();
let pending = null;      // 同時に呼ばれても通信は1回だけにする

function load() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}

function save(s) {
    session = {
        access_token: s.access_token,
        refresh_token: s.refresh_token,
        expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600),
        user_id: s.user?.id || session?.user_id || null
    };
    try { localStorage.setItem(KEY, JSON.stringify(session)); } catch { /* ignore */ }
    return session;
}

async function signUpAnonymously() {
    const res = await fetch(`${AUTH}/signup`, { method: 'POST', headers: HEADERS, body: JSON.stringify({}) });
    if (!res.ok) throw new Error(`signup ${res.status}`);
    return save(await res.json());
}

async function refresh() {
    const res = await fetch(`${AUTH}/token?grant_type=refresh_token`, {
        method: 'POST', headers: HEADERS, body: JSON.stringify({ refresh_token: session.refresh_token })
    });
    if (res.status === 400 || res.status === 401) {
        // 更新用トークンが無効（ほぼ起きない）。新しいIDで作り直す
        return signUpAnonymously();
    }
    if (!res.ok) throw new Error(`refresh ${res.status}`);
    return save(await res.json());
}

// 有効なアクセストークンを返す（通信できなければ例外）
export async function getAccessToken() {
    if (session && session.expires_at - 60 > Date.now() / 1000) return session.access_token;
    if (!pending) {
        pending = (session?.refresh_token ? refresh() : signUpAnonymously())
            .finally(() => { pending = null; });
    }
    return (await pending).access_token;
}

export function getUserId() {
    return session?.user_id || null;
}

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
