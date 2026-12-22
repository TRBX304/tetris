// ===========================================
// アカウント画面（新規登録・ログイン・パスワード変更・ログアウト）
// 匿名のまま遊んでいる人は「登録」で今の記録と段位を引き継げる
// ===========================================
import { danInfo, DEFAULT_PLAYER_NAME } from './config.js';
import { accountRegister, accountLogin, accountChangePassword } from './ranking.js';
import { useSession, signOut, setAuthLostHandler } from './auth.js';

const $ = (id) => document.getElementById(id);
const VIEWS = ['authForm', 'accountConfirm', 'accountMenu', 'passwordForm'];
const PASSWORD_MIN = 8;

let deps = null;
let tab = 'register';       // 'register' | 'login'
let busy = false;
let lost = false;           // ログインが切れたことを、まだ知らせていない
let logoutArmed = null;

const ERRORS = {
    wrong_login: '名前かパスワードが違います',
    wrong_password: '今のパスワードが違います',
    invalid_password: 'パスワードは8文字以上にしてください（長すぎるものも使えません）',
    invalid_name: '名前を決めてください（1〜16文字。「名無し」は使えません）',
    name_taken: 'その名前はほかの人が使っています。別の名前にしてください',
    already_registered: 'このアカウントは登録済みです。ログインしてください',
    too_many: '試した回数が多すぎます。15分ほど待ってから、もう一度お試しください',
    network: '通信できませんでした。電波を確認して、もう一度お試しください'
};
const errorText = (e) => ERRORS[e] || 'うまくいきませんでした。少し待ってから、もう一度お試しください';

function show(view, title) {
    VIEWS.forEach(v => $(v).classList.toggle('hidden', v !== view));
    $('accountTitle').textContent = title;
    disarmLogout();
}

function say(text = '', isError = false) {
    $('accountMsg').textContent = text;
    $('accountMsg').className = 'register-msg' + (isError ? ' error' : '');
}

function setBusy(on, text) {
    busy = on;
    $('accountModal').querySelectorAll('button:not([data-close]), input').forEach(el => { el.disabled = on; });
    if (text) say(text);
}

async function call(fn) {
    try { return await fn(); } catch { return { error: 'network' }; }
}

function resetPasswords() {
    for (const id of ['authPass', 'pwCurrent', 'pwNew']) { $(id).value = ''; $(id).type = 'password'; }
    document.querySelectorAll('[data-toggle-pw]').forEach(b => { b.textContent = '表示'; b.setAttribute('aria-pressed', 'false'); });
}

// ---------- 登録・ログイン ----------
function setTab(next) {
    tab = next;
    const reg = tab === 'register';
    document.querySelectorAll('#authSeg button').forEach(b => {
        b.classList.toggle('active', b.dataset.auth === tab);
        b.setAttribute('aria-selected', String(b.dataset.auth === tab));
    });
    $('authDesc').textContent = reg
        ? '今の記録と段位をそのまま引き継いで、ほかの端末でも遊べるようになります。'
        : '登録した名前とパスワードを入れてください。';
    $('authHint').classList.toggle('hidden', !reg);
    $('authPassNote').textContent = reg ? '8文字以上' : '';
    $('authPass').autocomplete = reg ? 'new-password' : 'current-password';
    $('authSubmit').textContent = reg ? '登録する' : 'ログイン';
    say();
}

function openAuth(which, note) {
    const p = deps.getProfile();
    show('authForm', 'アカウント');
    setTab(which);
    $('authName').value = which === 'register' && p.name !== DEFAULT_PLAYER_NAME ? p.name : '';
    if (note) say(note);
}

async function submitAuth() {
    if (busy) return;
    const name = $('authName').value.trim();
    const password = $('authPass').value;
    if (!name || (tab === 'register' && name === DEFAULT_PLAYER_NAME)) { say(errorText('invalid_name'), true); $('authName').focus(); return; }
    if (!password) { say('パスワードを入れてください', true); $('authPass').focus(); return; }
    if (tab === 'register') {
        if ([...password].length < PASSWORD_MIN) { say(errorText('invalid_password'), true); $('authPass').focus(); return; }
        return register(name, password);
    }
    // この端末の匿名の記録が使えなくなるときは、先に確かめる
    if (deps.hasGuestData()) {
        show('accountConfirm', '確認');
        say();
        return;
    }
    return login();
}

async function register(name, password) {
    setBusy(true, '登録しています…');
    await deps.waitForSubmit();
    const r = await call(() => accountRegister(name, password));
    setBusy(false);
    if (r.error) {
        // 登録は終わったのに返事だけ届かなかった可能性もある
        say(r.error === 'network' ? '通信が切れました。登録できているかもしれないので、一度「ログイン」も試してみてください' : errorText(r.error), true);
        return;
    }
    resetPasswords();
    if (!r.session) {
        // 登録はできたが、続けてログインできなかった（混雑など）
        openAuth('login', '登録できました。続けて、同じ名前とパスワードでログインしてください');
        $('authName').value = r.name;
        return;
    }
    useSession(r.session);
    deps.onRegistered(r);
    openMenu('登録できました。ほかの端末でも、この名前とパスワードでログインできます');
}

async function login() {
    const name = $('authName').value.trim();
    const password = $('authPass').value;
    show('authForm', 'アカウント');
    setBusy(true, 'ログインしています…');
    await deps.waitForSubmit();
    const r = await call(() => accountLogin(name, password));
    setBusy(false);
    if (r.error || !r.session) { say(errorText(r.error), true); return; }
    resetPasswords();
    useSession(r.session);
    deps.onSwitched(r);
    $('accountModal').classList.add('hidden');
}

// ---------- ログイン中のメニュー ----------
function openMenu(note) {
    const p = deps.getProfile();
    const info = danInfo(p.dan);
    show('accountMenu', 'アカウント');
    $('accountName').textContent = p.name;
    $('accountName').style.color = info.color;
    $('accountDan').textContent = info.name;
    $('accountDan').style.color = info.color;
    say(note);
}

function disarmLogout() {
    clearTimeout(logoutArmed);
    logoutArmed = null;
    $('logoutBtn').textContent = 'ログアウト';
}

async function logout() {
    if (busy) return;
    if (!logoutArmed) {           // 押し間違い防止に2回押してもらう
        $('logoutBtn').textContent = 'もう一度押すとログアウトします';
        logoutArmed = setTimeout(disarmLogout, 4000);
        return;
    }
    disarmLogout();
    setBusy(true, 'ログアウトしています…');
    await deps.waitForSubmit();
    await signOut();
    setBusy(false);
    deps.onSwitched({ name: DEFAULT_PLAYER_NAME });
    $('accountModal').classList.add('hidden');
    deps.reload();
}

async function submitPassword() {
    if (busy) return;
    const current = $('pwCurrent').value;
    const next = $('pwNew').value;
    if (!current) { say('今のパスワードを入れてください', true); $('pwCurrent').focus(); return; }
    if ([...next].length < PASSWORD_MIN) { say('新しいパスワードは8文字以上にしてください', true); $('pwNew').focus(); return; }
    setBusy(true, '変更しています…');
    await deps.waitForSubmit();
    const r = await call(() => accountChangePassword(current, next));
    setBusy(false);
    if (r.error) { say(errorText(r.error), true); return; }
    resetPasswords();
    if (r.session) useSession(r.session);
    openMenu('パスワードを変更しました。ほかの端末では、もう一度ログインが必要です');
}

// ===========================================
export function openAccount() {
    resetPasswords();
    $('accountModal').classList.remove('hidden');
    if (deps.getProfile().registered) openMenu();
    // 引き継げる記録がある端末なら登録、まっさらな端末ならログインを先に見せる
    else openAuth(deps.hasGuestData() ? 'register' : 'login');
}

// ログインが切れていたら、ホームを開いたときに知らせる
export function notifyIfLost() {
    if (!lost) return;
    lost = false;
    resetPasswords();
    $('accountModal').classList.remove('hidden');
    openAuth('login', 'ログインが切れました（ほかの端末でパスワードを変えたときなど）。もう一度ログインしてください');
}

/**
 * d: { getProfile, hasGuestData, waitForSubmit, onRegistered(p), onSwitched(p), reload(), openName(), onLost() }
 */
export function initAccount(d) {
    deps = d;
    setAuthLostHandler(() => { lost = true; deps.onLost(); });

    $('authSeg').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (b && !busy) setTab(b.dataset.auth);
    });
    $('authForm').addEventListener('submit', (e) => { e.preventDefault(); submitAuth(); });
    $('passwordForm').addEventListener('submit', (e) => { e.preventDefault(); submitPassword(); });
    $('confirmBackBtn').addEventListener('click', () => show('authForm', 'アカウント'));
    $('confirmLoginBtn').addEventListener('click', login);

    $('accountNameBtn').addEventListener('click', () => { $('accountModal').classList.add('hidden'); deps.openName(); });
    $('accountPwBtn').addEventListener('click', () => {
        resetPasswords();
        $('pwUser').value = deps.getProfile().name;
        show('passwordForm', 'パスワードを変更');
        say();
    });
    $('pwBackBtn').addEventListener('click', () => openMenu());
    $('logoutBtn').addEventListener('click', logout);

    document.querySelectorAll('[data-toggle-pw]').forEach(b => b.addEventListener('click', () => {
        const input = $(b.dataset.togglePw);
        const visible = input.type === 'password';
        input.type = visible ? 'text' : 'password';
        b.textContent = visible ? '隠す' : '表示';
        b.setAttribute('aria-pressed', String(visible));
    }));
}
