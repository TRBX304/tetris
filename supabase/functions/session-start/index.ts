import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { CORS, json, adminClient, getUserId, ensurePlayer, sha256 } from '../_shared/common.ts';

const VALID_MODES = ['normal', 'sprint1m', 'time10', 'time20', 'time40', 'time100'];

serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

    try {
        const supabase = adminClient();
        const { seed, mode } = await req.json();

        if (!VALID_MODES.includes(mode)) return json({ error: 'invalid_mode' }, 400);
        if (typeof seed !== 'number' || !Number.isFinite(seed)) return json({ error: 'invalid_seed' }, 400);

        // 匿名ログインしていればプレイヤーに結びつける（していなければランキング対象外）
        const userId = await getUserId(req, supabase);
        if (userId) await ensurePlayer(supabase, userId);

        const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
        const ipHash = await sha256(ip);

        const { data, error } = await supabase
            .from('sessions')
            .insert({ mode, seed: Number(seed), ip_hash: ipHash, player_id: userId })
            .select('session_token')
            .single();
        if (error) throw error;

        return json({ session_token: data.session_token, ranked: !!userId });
    } catch (e) {
        return json({ error: String(e) }, 500);
    }
});
