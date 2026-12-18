// ===========================================
// 段位認定の進行
//   Easy → … → Inferno を、それぞれ2本先取で勝ち抜く
//   勝敗はサーバー（dan 関数）に送り、段位はサーバーが記録した勝敗から決まる
//   試合そのものは普段のAI対戦（BattleManager）を使う。ここは試合の合間の画面と通信だけ
// ===========================================
import { DAN_STAGES, DAN_LEVELS, danInfo } from './config.js';
import { DIFFICULTY_LABELS } from './battle.js';
import { danStart, danMatchStart, danMatchResult } from './ranking.js';

const $ = (id) => document.getElementById(id);

const ERRORS = {
    network: '通信できませんでした。電波のよいところでもう一度お試しください',
    unauthorized: 'ログインに失敗しました。もう一度お試しください',
    too_fast: 'この試合は記録できませんでした（試合時間が短すぎます）。もう一度戦ってください',
    expired: '時間がたちすぎたので、この挑戦は終了しました。段位はここまでの結果で記録されています',
    invalid_challenge: 'この挑戦はもう終わっています。段位はここまでの結果で記録されています'
};

export class DanFlow {
    /**
     * deps: {
     *   startMatch(difficulty, label, onEnd(kind))  試合を始める（kind: 'win' | 'lose' | 'draw'）
     *   goHome()                                   ホームに戻る
     *   onFinish(best)                             挑戦が終わった（段位の表示を更新する）
     *   restart()                                  もう一度挑戦する
     * }
     */
    constructor(deps) {
        this.deps = deps;
        this.state = null;       // サーバーから返ってきた挑戦の状態
        this.startBest = null;   // 挑戦を始めたときの最高段位
        this.busy = false;
        this.ended = false;
        this.pendingResult = null;   // 送れなかった試合結果
    }

    get stageLabel() {
        return DIFFICULTY_LABELS[DAN_STAGES[this.state.stage]] || '';
    }

    // ---------- 挑戦を始める ----------
    async begin() {
        this.show({ step: '段位認定', title: '接続しています…', busy: true });
        const r = await safe(() => danStart());
        if (r.error) {
            this.show({
                step: '段位認定', title: '始められませんでした',
                desc: r.error === 'network' || r.error.startsWith('http_')
                    ? '段位認定はオンラインのときだけ受けられます。通信を確認してください'
                    : ERRORS[r.error] || ERRORS.network,
                next: null, quit: '閉じる'
            });
            return;
        }
        this.state = r;
        this.startBest = r.best;
        this.showBetween({ title: '段位認定', desc: `まずは ${this.stageLabel} から。各難易度2本先取で勝ち抜いてください` });
    }

    // ---------- 試合の合間 ----------
    // score を渡すと、その試合数を表示する（突破したときに、突破した難易度の最終スコアを見せる）
    showBetween({ title, desc, tone, score, scoreTone }) {
        const s = this.state;
        const game = s.wins + s.losses + 1;
        this.show({
            step: `${this.stageLabel} 戦 ・ 第${game}試合`,
            title, tone, desc, scoreTone,
            score: score ?? `${s.wins} - ${s.losses}`,
            next: '試合開始', quit: 'やめる'
        });
    }

    async nextMatch() {
        if (this.busy || !this.state) return;
        this.busy = true;
        this.show({ step: `${this.stageLabel} 戦`, title: '準備しています…', busy: true });
        const r = await safe(() => danMatchStart(this.state.id));
        this.busy = false;
        if (r.error) return this.showError(r.error);
        this.state = r;
        this.hide();
        const s = this.state;
        this.deps.startMatch(DAN_STAGES[s.stage], `段位認定 ・ ${this.stageLabel} 戦 ${s.wins}-${s.losses}`, (kind) => this.onMatchEnd(kind));
    }

    // ---------- 1試合の結果 ----------
    async onMatchEnd(kind) {
        if (this.ended) return;
        const before = this.state;
        this.show({ step: `${this.stageLabel} 戦`, title: '結果を送っています…', busy: true });

        // 通信が切れたときは少し待って2回まで送り直す
        let r = null;
        for (let i = 0; i < 3; i++) {
            r = await safe(() => danMatchResult(before.id, kind));
            if (r.error !== 'network' && !String(r.error).startsWith('http_5')) break;
            await new Promise(res => setTimeout(res, 1500));
        }
        if (r.error) {
            // 送れなかった結果は、「もう一度」で送り直す（too_fast はサーバーが試合を取り消したので、戦い直し）
            if (r.error !== 'too_fast') this.pendingResult = kind;
            return this.showError(r.error);
        }
        this.pendingResult = null;
        this.state = r;

        if (r.status === 'finished') return this.showFinal(r);

        if (kind === 'draw') {
            this.showBetween({ title: '引き分け', desc: 'この試合はなかったことにして、もう一度戦います' });
        } else if (r.stage > before.stage) {
            const cleared = DIFFICULTY_LABELS[DAN_STAGES[before.stage]];
            const now = DAN_LEVELS[r.stage];   // Easy を突破 → 少なくとも「初段」
            this.showBetween({
                title: `${cleared} 突破！`, tone: 'win',
                score: `${before.wins + 1} - ${before.losses}`, scoreTone: 'cleared',
                desc: `「${now.name}」確定。次は ${this.stageLabel} です`
            });
        } else if (kind === 'win') {
            this.showBetween({ title: '勝ち！', tone: 'win', desc: 'あと1勝で次の難易度へ' });
        } else {
            this.showBetween({
                title: '負け…', tone: 'lose',
                desc: r.wins === 1 ? '1勝1敗。次の試合で決まります' : 'あと1敗で認定終了。ここが踏ん張りどころ'
            });
        }
    }

    showFinal(r) {
        this.ended = true;
        const info = danInfo(r.result);
        const improved = r.best !== null && (this.startBest === null || this.startBest === undefined || r.best > this.startBest);
        const best = danInfo(r.best);
        this.show({
            step: '段位認定 結果',
            title: info.name, titleColor: info.color,
            ladderFinal: r.result,
            desc: improved
                ? '最高段位を更新しました！'
                : `最高段位は「${best.name}」のままです`,
            next: 'もう一度挑戦', quit: 'ホーム'
        });
        this.deps.onFinish(r.best);
    }

    showError(code) {
        const fatal = code === 'expired' || code === 'invalid_challenge';
        this.show({
            step: '段位認定', title: 'うまくいきませんでした',
            desc: ERRORS[code] || ERRORS.network,
            next: fatal ? null : 'もう一度', quit: fatal ? 'ホーム' : 'やめる'
        });
        if (fatal) { this.ended = true; this.deps.onFinish(null); }
    }

    // ---------- 画面 ----------
    show({ step, title, titleColor, tone, desc = '', score = '', scoreTone = '', busy = false, next = null, quit = null, ladderFinal }) {
        $('danStep').textContent = step || '';
        const t = $('danTitle');
        t.textContent = title || '';
        t.className = 'sheet-title' + (tone ? ` ${tone}` : '');
        t.style.color = titleColor || '';
        $('danScore').textContent = score;
        $('danScore').className = 'dan-score num' + (scoreTone ? ` ${scoreTone}` : '');
        $('danDesc').textContent = desc;
        this.renderLadder(ladderFinal);
        $('danNextBtn').classList.toggle('hidden', !next);
        $('danNextBtn').textContent = next || '';
        $('danQuitBtn').classList.toggle('hidden', !quit);
        $('danQuitBtn').textContent = quit || '';
        $('danActions').classList.toggle('busy', busy);
        $('danOverlay').classList.remove('hidden');
    }

    hide() {
        $('danOverlay').classList.add('hidden');
    }

    // Easy〜Inferno の進み具合。突破した難易度は、その段位の色で塗る
    renderLadder(finalResult) {
        const el = $('danLadder');
        el.replaceChildren();
        const stage = this.state ? this.state.stage : 0;
        DAN_STAGES.forEach((d, i) => {
            const item = document.createElement('div');
            item.className = 'dan-rung';
            if (i < stage) {
                item.classList.add('cleared');
                item.style.setProperty('--rung', DAN_LEVELS[i + 1].color);
            } else if (i === stage && finalResult === undefined) {
                item.classList.add('current');
            } else if (i === stage) {
                item.classList.add('lost');
            }
            item.textContent = DIFFICULTY_LABELS[d];
            el.append(item);
        });
    }

    // ボタン
    onNext() {
        if (this.ended) { this.deps.restart(); return; }
        if (this.pendingResult) { this.onMatchEnd(this.pendingResult); return; }
        this.nextMatch();
    }

    onQuit() {
        this.hide();
        this.deps.goHome();
    }
}

async function safe(fn) {
    try {
        const r = await fn();
        return r && typeof r === 'object' ? r : { error: 'network' };
    } catch {
        return { error: 'network' };
    }
}
