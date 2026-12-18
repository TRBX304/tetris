import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { CORS, json, adminClient, getUserId, ensurePlayer } from '../_shared/common.ts';

// プレイヤー情報
//   { action: 'me' }               … 自分の名前と段位（なければ作る）
//   { action: 'set_name', name }   … 名前を変える
//   { action: 'stats' }            … 段位ごとの人数（ログイン不要）

// 制御文字・見えない文字・向きを変える文字を消す
const BAD_CHARS = /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;

export function cleanName(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const name = raw.replace(BAD_CHARS, '').trim();
    const chars = [...name];
    if (chars.length < 1 || chars.length > 16) return null;
    return name;
}

serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

    try {
        const supabase = adminClient();
        const body = await req.json().catch(() => ({}));
        const action = body.action;

        if (action === 'stats') {
            const { data, error } = await supabase.rpc('dan_distribution');
            if (error) throw error;
            const counts = [0, 0, 0, 0, 0, 0, 0];
            for (const row of data ?? []) {
                if (row.dan >= 0 && row.dan <= 6) counts[row.dan] = Number(row.count);
            }
            return json({ counts });
        }

        const userId = await getUserId(req, supabase);
        if (!userId) return json({ error: 'unauthorized' }, 401);
        const player = await ensurePlayer(supabase, userId);

        if (action === 'me') {
            return json({ name: player.name, dan: player.dan });
        }

        if (action === 'set_name') {
            const name = cleanName(body.name);
            if (!name) return json({ error: 'invalid_name' }, 400);
            const { error } = await supabase.from('players').update({ name }).eq('id', userId);
            if (error) throw error;
            return json({ name, dan: player.dan });
        }

        return json({ error: 'invalid_action' }, 400);
    } catch (e) {
        return json({ error: String(e) }, 500);
    }
});
