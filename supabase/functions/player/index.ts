import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { CORS, json, adminClient, getUserId, ensurePlayer, cleanName } from '../_shared/common.ts';

// プレイヤー情報
//   { action: 'me' }               … 自分の名前と段位（なければ作る）
//   { action: 'set_name', name }   … 名前を変える（ほかの人が使っている名前はだめ）
//   { action: 'stats' }            … 段位ごとの人数（ログイン不要）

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
            return json({ name: player.name, dan: player.dan, registered: player.registered });
        }

        if (action === 'set_name') {
            const name = cleanName(body.name);
            if (!name) return json({ error: 'invalid_name' }, 400);
            const { data: result, error } = await supabase.rpc('set_player_name', { p_id: userId, p_name: name });
            if (error) throw error;
            if (result === 'taken') return json({ error: 'name_taken' }, 409);
            if (result !== 'ok') return json({ error: 'invalid_name' }, 400);
            return json({ name, dan: player.dan, registered: player.registered });
        }

        return json({ error: 'invalid_action' }, 400);
    } catch (e) {
        return json({ error: String(e) }, 500);
    }
});
