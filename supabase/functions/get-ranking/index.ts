import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { CORS, json, adminClient } from '../_shared/common.ts';

const VALID_MODES = ['normal', 'sprint1m', 'time10', 'time20', 'time40', 'time100'];
const VALID_PERIODS = ['all', 'week', 'month'];

// 期間内の自己ベストで1人1行（SQL関数 get_ranking）
serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

    const url = new URL(req.url);
    const mode = url.searchParams.get('mode') || 'normal';
    const period = url.searchParams.get('period') || 'all';
    const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') || '50') || 50, 100));

    if (!VALID_MODES.includes(mode) || !VALID_PERIODS.includes(period)) {
        return json({ error: 'invalid_params' }, 400);
    }

    try {
        const supabase = adminClient();
        const { data, error } = await supabase.rpc('get_ranking', { p_mode: mode, p_period: period, p_limit: limit });
        if (error) throw error;
        return json(data ?? []);
    } catch (e) {
        return json({ error: String(e) }, 500);
    }
});
