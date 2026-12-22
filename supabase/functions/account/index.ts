import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CORS, json, adminClient, getUserId, ensurePlayer, cleanName, sha256, ipHash } from '../_shared/common.ts';

// アカウント（名前＋パスワード）
//   { action: 'register', name, password }          … 今の匿名アカウントにパスワードを付ける（IDは同じ＝記録も段位もそのまま）
//   { action: 'login', name, password }             … 名前とパスワードでログインする
//   { action: 'change_password', current, password } … パスワードを変える（ほかの端末はログアウトされる）
//
// Supabase のログインにはメールアドレスが必要なので、ユーザーIDから作った実在しないアドレスを使う。
// 名前ではなくIDから作るので、名前を変えてもアドレスは変わらない。

const PASSWORD_MIN = 8;
const PASSWORD_MAX_BYTES = 72;          // bcrypt の上限
const WINDOW_SEC = 15 * 60;
const LIMIT_PER_NAME = 20;              // 1つの名前に対して15分で20回まで
const LIMIT_PER_IP = 40;                // 1つの回線から15分で40回まで

const emailOf = (userId: string) => `${userId}@users.tetlike.invalid`;

function checkPassword(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    if ([...raw].length < PASSWORD_MIN) return null;
    if (new TextEncoder().encode(raw).length > PASSWORD_MAX_BYTES) return null;
    return raw;
}

// パスワードでログインして、ブラウザに渡すセッションを返す
// （管理用のクライアントでログインすると権限が変わってしまうので、別のクライアントを使う）
async function signIn(userId: string, password: string) {
    const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client.auth.signInWithPassword({ email: emailOf(userId), password });
    if (error || !data.session) {
        const status = error?.status ?? 500;
        // 400 = パスワードが違う。それ以外（混雑・障害）と区別する
        return { session: null, wrong: status === 400, error: error?.message ?? 'no_session' };
    }
    const s = data.session;
    return {
        session: {
            access_token: s.access_token, refresh_token: s.refresh_token,
            expires_in: s.expires_in, expires_at: s.expires_at, user: { id: userId },
        },
        wrong: false, error: null,
    };
}

serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

    try {
        const supabase = adminClient();
        const body = await req.json().catch(() => ({}));
        const action = body.action;

        const allow = async (key: string, limit: number) => {
            const { data, error } = await supabase.rpc('count_attempt', {
                p_key: key, p_limit: limit, p_window_sec: WINDOW_SEC,
            });
            if (error) throw error;
            return data === true;
        };

        // ---------- ログイン ----------
        if (action === 'login') {
            const name = cleanName(body.name);
            const password = body.password;
            if (!name || typeof password !== 'string' || !password) return json({ error: 'wrong_login' }, 400);

            const nameKey = 'n:' + await sha256(name.normalize('NFKC').toLowerCase());
            const okIp = await allow('i:' + await ipHash(req), LIMIT_PER_IP);
            const okName = await allow(nameKey, LIMIT_PER_NAME);
            if (!okIp || !okName) return json({ error: 'too_many' }, 429);

            const { data: id, error } = await supabase.rpc('find_login', { p_name: name });
            if (error) throw error;
            if (!id) return json({ error: 'wrong_login' }, 400);

            const r = await signIn(id, password);
            if (!r.session) {
                if (r.wrong) return json({ error: 'wrong_login' }, 400);
                console.error(`[ACCOUNT] login failed | ${r.error}`);
                return json({ error: 'server_error' }, 503);
            }
            await supabase.from('login_attempts').delete().eq('key', nameKey);
            const player = await ensurePlayer(supabase, id);
            console.log(`[ACCOUNT] login | player=${id}`);
            return json({ session: r.session, name: player.name, dan: player.dan, registered: true });
        }

        // ---------- ここから先は、今のアカウントが必要 ----------
        const userId = await getUserId(req, supabase);
        if (!userId) return json({ error: 'unauthorized' }, 401);
        const player = await ensurePlayer(supabase, userId);

        // ---------- パスワード登録 ----------
        if (action === 'register') {
            const name = cleanName(body.name);
            const password = checkPassword(body.password);
            if (!name) return json({ error: 'invalid_name' }, 400);
            if (!password) return json({ error: 'invalid_password' }, 400);
            if (player.registered) return json({ error: 'already_registered' }, 409);

            if (name !== player.name) {
                const { data: named, error } = await supabase.rpc('set_player_name', { p_id: userId, p_name: name });
                if (error) throw error;
                if (named === 'taken') return json({ error: 'name_taken' }, 409);
                if (named !== 'ok') return json({ error: 'invalid_name' }, 400);
            }
            const { data: claimed, error: cErr } = await supabase.rpc('claim_registration', { p_id: userId });
            if (cErr) throw cErr;
            if (claimed === 'taken') return json({ error: 'name_taken' }, 409);
            if (claimed === 'need_name') return json({ error: 'invalid_name' }, 400);
            if (claimed !== 'ok') return json({ error: 'already_registered' }, 409);

            const { error: uErr } = await supabase.auth.admin.updateUserById(userId, {
                email: emailOf(userId), password, email_confirm: true,
            });
            if (uErr) {
                // 失敗したら、名前の権利を返してやり直せるようにする
                await supabase.from('players').update({ registered: false }).eq('id', userId);
                console.error(`[ACCOUNT] register failed | ${uErr.message}`);
                return json({ error: uErr.code === 'weak_password' ? 'invalid_password' : 'server_error' }, uErr.code === 'weak_password' ? 400 : 503);
            }
            console.log(`[ACCOUNT] register | player=${userId}`);
            // パスワードを付けると今までのログイン状態は切れるので、新しいものを渡す
            const r = await signIn(userId, password);
            return json({ session: r.session, name, dan: player.dan, registered: true });
        }

        // ---------- パスワード変更 ----------
        if (action === 'change_password') {
            if (!player.registered) return json({ error: 'not_registered' }, 400);
            const password = checkPassword(body.password);
            if (!password) return json({ error: 'invalid_password' }, 400);
            if (typeof body.current !== 'string' || !body.current) return json({ error: 'wrong_password' }, 400);
            const key = 'p:' + await sha256(userId);
            if (!await allow(key, LIMIT_PER_NAME)) return json({ error: 'too_many' }, 429);

            const check = await signIn(userId, body.current);
            if (!check.session) return json({ error: check.wrong ? 'wrong_password' : 'server_error' }, check.wrong ? 400 : 503);

            const { error } = await supabase.auth.admin.updateUserById(userId, { password });
            if (error) {
                console.error(`[ACCOUNT] change_password failed | ${error.message}`);
                return json({ error: 'server_error' }, 503);
            }
            await supabase.from('login_attempts').delete().eq('key', key);
            const r = await signIn(userId, password);
            return json({ session: r.session, name: player.name, dan: player.dan, registered: true });
        }

        return json({ error: 'invalid_action' }, 400);
    } catch (e) {
        console.error(`[ACCOUNT] ${e instanceof Error ? e.message : JSON.stringify(e)}`);
        return json({ error: 'server_error' }, 500);
    }
});
