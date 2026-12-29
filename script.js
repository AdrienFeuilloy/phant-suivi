'use strict';

/* =====================================================================
   PHANT STUDIO — Suivi & Gestion Projets  (v3.16.0)
   Données : localStorage (cet appareil) + data.json dans un dépôt
   GitHub PRIVÉ (synchronisation entre appareils).
   ===================================================================== */

const LS = {
    data: 'phant_data_v2',
    dirty: 'phant_dirty',
    lastSynced: 'phant_last_synced',
    timer: 'phant_timer',
    ghUser: 'phant_gh_user',
    ghRepo: 'phant_gh_repo',
    ghToken: 'phant_gh_token',
    acces: 'phant_acces',
    kept: 'phant_kept'
};
const DEFAULT_RATE = 45;
const FORGOTTEN_TIMER_SECS = 4 * 3600;
const QUOTE_FOLLOWUP_DAYS = 10;

const STATUSES = ['Premier contact', 'Devis envoyé', 'En cours', 'En pause', 'Livré', 'Terminé', 'Sans suite'];
const CLOSED = ['Terminé', 'Sans suite'];            // hors des projets actifs
const DELIVERED = ['Livré', 'Terminé', 'Sans suite']; // plus d'alerte de deadline ni d'étape en retard
const PAYMENT_FOLLOWUP_DAYS = 15;
const DEPOSIT_PCT = 40;
// Libellé affiché (la valeur enregistrée ne change pas : des automates la lisent)
const STATUS_LABEL = { 'Livré': 'Livré · solde attendu', 'Terminé': 'Terminé · payé' };
const statusLabel = s => STATUS_LABEL[s] || s;

const PROJECT_TYPES = {
    mariage: {
        label: 'Mariage & papeterie',
        steps: ['Brief & questionnaire', 'Moodboard / croquis', 'Proposition V1', 'Retours client', 'Textes validés', 'BAT', 'Impression', 'Livraison']
    },
    logo: {
        label: 'Logo & identité',
        steps: ['Brief', 'Recherches & croquis', 'Propositions', 'Retours client', 'Finalisation', 'Charte graphique', 'Livraison des fichiers']
    },
    affiche: {
        label: 'Affiche & événementiel',
        steps: ['Brief', 'Proposition V1', 'Retours client', 'Déclinaisons', 'BAT', 'Impression / diffusion']
    },
    illustration: {
        label: 'Illustration',
        steps: ['Brief', 'Croquis', 'Validation croquis', 'Encrage & couleur', 'Retours client', 'Livraison']
    },
    autre: {
        label: 'Autre',
        steps: ['Brief', 'Proposition V1', 'Retours client', 'Livraison']
    }
};

let appData = emptyData();
let ghConfig = { username: lsGet(LS.ghUser), repo: lsGet(LS.ghRepo), token: lsGet(LS.ghToken) };
let fileSha = null;
let repoPrivacyChecked = false;

let saveDebounce = null;
let saving = false;
let saveAgain = false;


let timerState = loadTimerState();
let editingJournal = ''; // entrée du journal ouverte en écriture : « note:id » ou « rdv:id »
let openProjectDetailId = null;
let projectStatusFilter = 'actifs';
let calCursor = firstOfMonth(new Date());

/* ---------------------------------------------------------------------
   OUTILS
   --------------------------------------------------------------------- */
function lsGet(key) { try { return localStorage.getItem(key) || ''; } catch (e) { return ''; } }
function lsSet(key, val) { try { localStorage.setItem(key, val); } catch (e) { console.error('Stockage local impossible', e); } }
function lsDel(key) { try { localStorage.removeItem(key); } catch (e) { /* rien */ } }
function safeParse(str, fallback) { try { return str ? JSON.parse(str) : fallback; } catch (e) { return fallback; } }

function emptyData() {
    return { clients: [], projects: [], sessions: [], notes: '', settings: { monthlyGoalHours: null }, siteTodo: [], rdvNotes: {}, rdvLinks: {}, updatedAt: null };
}

// Texte brut d'un ancien carnet HTML (DOMParser : rien n'est exécuté ni chargé)
function htmlToText(html) {
    const doc = new DOMParser().parseFromString(String(html || '').replace(/<\/(p|h\d|li|div)>|<br\s*\/?>/gi, '$&\n'), 'text/html');
    return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

function normalizeProject(p) {
    const types = [...new Set((Array.isArray(p.types) ? p.types : [p.type]).filter(t => PROJECT_TYPES[t]))];
    if (!types.length) types.push('autre');
    const carnet = Array.isArray(p.journal) ? '' : htmlToText(p.notes);
    return {
        ...p,
        type: types[0], // gardé pour les automates qui lisent un seul type
        types,
        // L'ancien carnet (notes, gardé tel quel) devient la première note du journal
        journal: Array.isArray(p.journal) ? p.journal : carnet ? [{ id: uid('j_'), at: p.createdAt || '', text: carnet }] : [],
        status: STATUSES.includes(p.status) ? p.status : 'En cours',
        steps: Array.isArray(p.steps) ? p.steps : [],
        links: Array.isArray(p.links) ? p.links : [],
        notes: typeof p.notes === 'string' ? p.notes : ''
    };
}

function normalizeData(d) {
    d = d || {};
    return {
        clients: Array.isArray(d.clients) ? d.clients : [],
        projects: Array.isArray(d.projects) ? d.projects.map(normalizeProject) : [],
        sessions: Array.isArray(d.sessions) ? d.sessions : [],
        notes: typeof d.notes === 'string' ? d.notes : '',
        settings: { monthlyGoalHours: null, ...(d.settings || {}) },
        siteTodo: Array.isArray(d.siteTodo) ? d.siteTodo : [],
        rdvNotes: d.rdvNotes && typeof d.rdvNotes === 'object' ? d.rdvNotes : {},
        rdvLinks: d.rdvLinks && typeof d.rdvLinks === 'object' ? d.rdvLinks : {},
        updatedAt: d.updatedAt || null
    };
}

function hasContent(d) {
    return !!(d && (d.clients.length || d.projects.length || d.sessions.length || (d.notes && d.notes.trim())));
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function safeUrl(u) {
    try {
        const url = new URL(String(u || '').trim());
        return (url.protocol === 'https:' || url.protocol === 'http:') ? url.href : '';
    } catch (e) { return ''; }
}

function uid(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function isoLocal(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayLocal() { return isoLocal(new Date()); }
function firstOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
function parseIsoDate(iso) { return new Date(iso + 'T00:00:00'); }
function daysBetween(fromIso, toIso) { return Math.round((parseIsoDate(toIso) - parseIsoDate(fromIso)) / 86400000); }
function addDaysIso(iso, n) { const d = parseIsoDate(iso); d.setDate(d.getDate() + n); return isoLocal(d); }

function formatDateFr(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || '';
    const [y, m, d] = iso.slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
}
function formatDateShort(iso) {
    return parseIsoDate(iso).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
}
function monthLabel(key) {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' });
}

function formatHours(totalSecs) {
    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);
    return `${h}h${m.toString().padStart(2, '0')}`;
}
function formatEuro(n) { return (n || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }); }
function formatEuroRound(n) { return (n || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }); }

// Appelé après chaque rendu : icônes + largeurs des barres (pas d'attribut style, interdit par la CSP)
function refreshIcons() {
    if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
    document.querySelectorAll('[data-pct]').forEach(el => { el.style.width = Math.max(0, Math.min(100, Number(el.dataset.pct) || 0)) + '%'; });
    document.querySelectorAll('[data-left]').forEach(el => { el.style.left = Math.max(0, Math.min(100, Number(el.dataset.left) || 0)) + '%'; });
    document.querySelectorAll('[data-bg]').forEach(el => { if (/^#[0-9a-f]{6}$/i.test(el.dataset.bg)) el.style.background = el.dataset.bg; });
}

/* ---------------------------------------------------------------------
   ACTIONS : aucun code dans le HTML. Les boutons portent data-action
   (+ data-id, data-arg, data-arg2) ; seuls les noms listés ici répondent.
   --------------------------------------------------------------------- */
const ACTIONS = {
    grilleGenSubmit, grilleGenPreset, grilleGenRender,
    switchTab, openConfigModal, exportDataCSV, quickStartTimer, toggleTimerPause, stopTimer, pauseTimer,
    discardTimer, fixForgottenTimer, openSessionsModal, insertQuestionnaire, editJournal, cancelJournalEdit, deleteJournal, startRdv,
    openProjectModal, exportICS, openRdv, copyRdvLink, changeCalendarMonth, openClientModal, closeModal, clearSessionFilters,
    openManualSessionModal, onManualProjectChange, closeAndOpenConfig,
    editProject, deleteProject, cancelClientModal, cancelProjectModal, suggestBudgetFromPrice, openLoginSetup, openVersionsModal,
    exportBackupJSON, logout, logoutAll, restoreVersion, openProjectDetailModal, editSession, deleteSession, startTimerForProject,
    openManualSessionForProject, addStep, deleteStep, deleteLink, setProjectFilter,
    onQuickProjectChange, showActiveProjects, newClientFromProject, setPaid,
    editClient, deleteClient, loadSite, toggleSiteTodo, deleteSiteTodo,
    // champs (change / input)
    linkRdv, insertFiche, openCondense, copyCondense, attachRdv, unlinkRdv, saveBrief, saveBriefPart, renderProjects, renderClients, renderStats, renderSessions, saveMonthlyGoal,
    toggleBudgetInput, importBackupJSON, onProjectClientChange, toggleStep, renameStep, setStepDate,
    // formulaires (submit)
    saveManualSession, saveClient, saveProject, handleLoginSubmit, handleAuthSubmit, addLink, addSiteTodo, addJournal, saveJournalEdit
};

function actionArgs(el) {
    return ['id', 'arg', 'arg2'].map(k => el.dataset[k]).filter(v => v !== undefined);
}

function runAction(name, args) {
    const fn = Object.prototype.hasOwnProperty.call(ACTIONS, name) ? ACTIONS[name] : null;
    if (!fn) { console.warn('Action inconnue', name); return; }
    fn(...args);
}

function setupActions() {
    document.addEventListener('click', (e) => {
        const el = e.target.closest('[data-action]');
        if (!el || el.disabled) return;
        e.preventDefault();
        runAction(el.dataset.action, actionArgs(el));
    });
    const onField = (attr) => (e) => {
        const el = e.target.closest(`[data-${attr}]`);
        if (!el) return;
        const args = actionArgs(el);
        if ('withEvent' in el.dataset) args.unshift(e);
        else if ('withValue' in el.dataset || args.length) args.push(el.type === 'checkbox' ? el.checked : el.value);
        runAction(el.dataset[attr], args);
    };
    document.addEventListener('change', onField('change'));
    document.addEventListener('input', onField('input'));
    document.addEventListener('submit', (e) => {
        const form = e.target.closest('[data-submit]');
        if (!form) return;
        runAction(form.dataset.submit, [e, ...actionArgs(form)]);
    });
}

function closeAndOpenConfig(modalId) { closeModal(modalId); openConfigModal(); }

function downloadBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function b64EncodeUtf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}
function b64DecodeUtf8(b64) {
    const bin = atob(b64.replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

function getProject(id) { return appData.projects.find(p => p.id === id); }
// Entraînement (projet ou client fictif) : visible partout avec son badge, exclu seulement des Stats et des totaux
function isReal(p) { return !!p && !p.fictif; }
function isClosed(p) { return CLOSED.includes(p.status); }
function isDelivered(p) { return DELIVERED.includes(p.status); }
function fictifTag(p) { return p && p.fictif ? '<span class="st st-fictif">Entraînement</span>' : ''; }
function getClient(id) { return appData.clients.find(c => c.id === id); }
function clientName(c) { return c ? `${c.firstname || ''} ${c.lastname || ''}`.trim() || 'Sans nom' : 'Client inconnu'; }
// Lien WhatsApp avec message prérempli. Numéros français « 06… » convertis au format international 33…
function whatsappLink(phone, text) {
    let d = String(phone || '').replace(/[^\d+]/g, '');
    if (d.startsWith('+')) d = d.slice(1);
    else if (d.startsWith('00')) d = d.slice(2);
    else if (/^0\d{9}$/.test(d)) d = '33' + d.slice(1);
    return /^\d{8,15}$/.test(d) ? `https://wa.me/${d}?text=${encodeURIComponent(text)}` : '';
}
function relanceText(c, projectName) {
    const who = c && c.firstname ? ` ${c.firstname}` : '';
    return projectName ? `Bonjour${who}, je reviens vers vous au sujet de « ${projectName} ». ` : `Bonjour${who}, `;
}
function whatsappHtml(c, projectName) {
    const url = c && whatsappLink(c.phone, relanceText(c, projectName));
    return url ? ` · <a class="underline" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>` : '';
}
function projectSessions(pid) { return appData.sessions.filter(s => s.projectId === pid); }
// Étape liée à une session (champ facultatif stepId : les anciennes sessions n'en ont pas)
function sessionStep(s) { const p = getProject(s.projectId); return (p && s.stepId && p.steps.find(x => x.id === s.stepId)) || null; }
function sessionKind(s) { const st = sessionStep(s); return [s.category, st && st.label].filter(Boolean).join(' · '); }
// Remplit la liste « Étape » pour un projet ; cachée s'il n'a pas d'étape
function fillStepSelect(prefix, pid, value) {
    const p = getProject(pid);
    const steps = p ? p.steps : [];
    const sel = document.getElementById(`${prefix}-step-id`);
    sel.innerHTML = '<option value="">-- Aucune étape --</option>' + steps.map(st =>
        `<option value="${escapeHtml(st.id)}">${escapeHtml(st.label)}${st.done ? ' (faite)' : ''}</option>`).join('');
    sel.value = steps.some(st => st.id === value) ? value : '';
    document.getElementById(`${prefix}-step-wrap`).classList.toggle('hidden', !steps.length);
}
function sumSecs(list) { return list.reduce((acc, s) => acc + (Number(s.durationSeconds) || 0), 0); }
function projectSecs(pid) { return sumSecs(projectSessions(pid)); }
function typeLabel(t) { return (PROJECT_TYPES[t] || PROJECT_TYPES.autre).label; }
function typesLabel(p) { return p.types.map(typeLabel).join(' + '); }

/* ---------------------------------------------------------------------
   DÉMARRAGE
   --------------------------------------------------------------------- */
document.addEventListener('DOMContentLoaded', () => {
    setupActions();
    loadLocalData();
    fillStaticSelects();
    updateAllViews();
    refreshTimerDisplay();
    routeHash();
    setInterval(refreshTimerDisplay, 1000);
    setupStepDrag();
    // Ancienne clé Gemini : on l'efface de cet appareil
    lsDel('phant_gemini_key'); lsDel('phant_gemini_model');
    setupKeyboard();

    let outMsg = ''; try { outMsg = sessionStorage.getItem('phant_out') || ''; sessionStorage.removeItem('phant_out'); } catch (e) { /* rien */ }
    if (isConfigured()) { syncFromGitHub(); checkAcces(); }
    else {
        updateSyncBadge('warning', outMsg || 'Local uniquement');
        fetchLoginBlob().then(b => { loginBlob = b; if (b && !isConfigured()) { openLoginModal('login'); document.getElementById('login-msg').textContent = outMsg; } });
    }

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
        navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service worker non installé', err));
    }
    refreshIcons();
});

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && saveDebounce) {
        clearTimeout(saveDebounce);
        saveDebounce = null;
        pushToGitHub();
    }
    if (document.visibilityState === 'visible') renderDashboard();
});

window.addEventListener('beforeunload', (e) => {
    if (isConfigured() && (saving || saveDebounce)) {
        e.preventDefault();
        e.returnValue = '';
    }
});

function loadLocalData() {
    const stored = safeParse(lsGet(LS.data), null);
    if (stored) { appData = normalizeData(stored); return; }

    // Reprise des données de l'ancienne version (v2.0.0)
    const oldClients = safeParse(lsGet('phant_clients'), null);
    const oldProjects = safeParse(lsGet('phant_projects'), null);
    const oldSessions = safeParse(lsGet('phant_sessions'), null);
    if (oldClients || oldProjects || oldSessions) {
        appData = normalizeData({ clients: oldClients, projects: oldProjects, sessions: oldSessions });
        appData.updatedAt = new Date().toISOString();
        lsSet(LS.data, JSON.stringify(appData));
        lsSet(LS.dirty, '1');
    } else {
        appData = emptyData();
    }
}

function fillStaticSelects() {
    document.getElementById('project-types').innerHTML = Object.entries(PROJECT_TYPES)
        .map(([k, t]) => `<label class="flex items-center gap-2 cursor-pointer"><input type="checkbox" name="ptype" value="${k}" class="check"> ${escapeHtml(t.label)}</label>`).join('');
    document.getElementById('project-status').innerHTML = STATUSES
        .map(s => `<option value="${escapeHtml(s)}">${escapeHtml(statusLabel(s))}</option>`).join('');
}

/* ---------------------------------------------------------------------
   SYNCHRONISATION GITHUB
   --------------------------------------------------------------------- */
class GitHubError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function isConfigured() { return !!(ghConfig.token && ghConfig.username && ghConfig.repo); }
function repoUrl() { return `https://api.github.com/repos/${encodeURIComponent(ghConfig.username)}/${encodeURIComponent(ghConfig.repo)}`; }
function fileUrl() { return `${repoUrl()}/contents/data.json`; }
function ghHeaders(extra = {}) { return { 'Authorization': `Bearer ${ghConfig.token}`, 'Accept': 'application/vnd.github+json', ...extra }; }

function ghErrorText(status) {
    switch (status) {
        case 401: return 'Jeton invalide ou expiré';
        case 403: return 'Jeton sans droit d\'écriture (Contents)';
        case 404: return 'Dépôt introuvable ou non autorisé pour ce jeton';
        case 409:
        case 422: return 'Conflit de version, réessayez';
        default: return `Erreur GitHub (${status || 'réseau'})`;
    }
}

async function ghFetch(url, options = {}) {
    try {
        return await fetch(url, { cache: 'no-store', ...options, headers: ghHeaders(options.headers || {}) });
    } catch (e) {
        throw new GitHubError(0, 'Pas de connexion Internet');
    }
}

async function checkRepoPrivate() {
    const repoRes = await ghFetch(`${repoUrl()}?nocache=${Date.now()}`);
    if (!repoRes.ok) throw new GitHubError(repoRes.status, ghErrorText(repoRes.status));
    const repoInfo = await repoRes.json();
    if (repoInfo.private === false) throw new GitHubError(-1, 'Ce dépôt est PUBLIC ! Utilisez un dépôt privé');
    repoPrivacyChecked = true;
}

async function readFileJson(json, ref) {
    if (json.encoding === 'base64' && json.content) return b64DecodeUtf8(json.content);
    // Fichier > 1 Mo : récupération en brut
    const raw = await ghFetch(`${fileUrl()}?nocache=${Date.now()}${ref ? '&ref=' + encodeURIComponent(ref) : ''}`,
        { headers: { 'Accept': 'application/vnd.github.raw+json' } });
    if (!raw.ok) throw new GitHubError(raw.status, ghErrorText(raw.status));
    return raw.text();
}

async function fetchRemote() {
    const res = await ghFetch(`${fileUrl()}?nocache=${Date.now()}`);
    if (res.status === 404) {
        await checkRepoPrivate(); // distingue « fichier absent » de « dépôt inaccessible »
        return { exists: false, sha: null, data: null };
    }
    if (!res.ok) throw new GitHubError(res.status, ghErrorText(res.status));
    if (!repoPrivacyChecked) await checkRepoPrivate();

    const json = await res.json();
    const text = await readFileJson(json);
    return { exists: true, sha: json.sha, data: normalizeData(safeParse(text, {})) };
}

// Projets ajoutés ailleurs (bouton Gmail, Cerveau) depuis la dernière synchro : on les garde avant d'écraser le fichier
function addRemoteNew(remote) {
    const since = lsGet(LS.lastSynced) || '';
    if (!since || !remote) return;
    const have = new Set(appData.projects.map(p => p.id)), cids = new Set(appData.clients.map(c => c.id));
    const fresh = remote.projects.filter(p => !have.has(p.id) && (p.createdAt || '') > since);
    if (!fresh.length) return;
    appData.clients.push(...remote.clients.filter(c => !cids.has(c.id) && fresh.some(p => p.clientId === c.id)));
    appData.projects.push(...fresh);
    lsSet(LS.data, JSON.stringify(appData));
    updateAllViews();
}

async function syncFromGitHub() {
    if (!isConfigured()) { updateSyncBadge('warning', 'Local uniquement'); return; }
    updateSyncBadge('loading', 'Chargement...');
    loadRdv();

    try {
        const remote = await fetchRemote();
        fileSha = remote.sha;

        const dirty = lsGet(LS.dirty) === '1';
        const lastSynced = lsGet(LS.lastSynced);

        let keepLocal = false;
        if (!remote.exists) {
            keepLocal = true;
        } else if (!hasContent(remote.data) && hasContent(appData)) {
            keepLocal = true;
        } else if (dirty) {
            const remoteChangedElsewhere = remote.data.updatedAt && remote.data.updatedAt !== lastSynced;
            keepLocal = remoteChangedElsewhere
                ? confirm('Attention : des modifications existent à la fois sur CET appareil (pas encore envoyées) ' +
                    'et dans le cloud (faites depuis un autre appareil).\n\n' +
                    'OK = garder la version de CET appareil\nAnnuler = garder la version du CLOUD')
                : true;
        }

        if (keepLocal) {
            if (remote.exists) addRemoteNew(remote.data);
            if (!appData.updatedAt) appData.updatedAt = new Date().toISOString();
            lsSet(LS.data, JSON.stringify(appData));
            await pushToGitHub();
        } else {
            appData = remote.data;
            lsSet(LS.data, JSON.stringify(appData));
            lsDel(LS.dirty);
            lsSet(LS.lastSynced, appData.updatedAt || '');
            updateAllViews();
            updateSyncBadge('success', 'Synchronisé');
        }
    } catch (err) {
        if (err.status === 401) return lockOut();
        console.error('Échec synchronisation GitHub :', err);
        updateSyncBadge('error', err.message || 'Erreur de synchronisation');
    }
}

// À appeler après CHAQUE modification de données
function commitChange({ rerender = true, skipDetail = false, delay = 1200 } = {}) {
    appData.updatedAt = new Date().toISOString();
    lsSet(LS.data, JSON.stringify(appData));
    lsSet(LS.dirty, '1');
    if (rerender) updateAllViews({ skipDetail });

    if (!isConfigured()) { updateSyncBadge('warning', 'Local uniquement'); return; }
    updateSyncBadge('loading', 'Modifications en attente...');
    clearTimeout(saveDebounce);
    saveDebounce = setTimeout(() => { saveDebounce = null; pushToGitHub(); }, delay);
}

async function pushToGitHub() {
    if (!isConfigured()) return;
    if (saving) { saveAgain = true; return; }
    saving = true;
    try {
        do {
            saveAgain = false;
            await pushOnce();
        } while (saveAgain);
    } catch (err) {
        if (err.status === 401) return lockOut();
        console.error('Erreur enregistrement GitHub :', err);
        updateSyncBadge('error', `${err.message || 'Erreur'} — données gardées sur cet appareil`);
    } finally {
        saving = false;
    }
}

async function pushOnce() {
    updateSyncBadge('loading', 'Enregistrement...');
    let snapshot = JSON.stringify(appData, null, 2);
    const snapshotUpdatedAt = appData.updatedAt;

    for (let attempt = 0; attempt < 2; attempt++) {
        const body = {
            message: `Mise à jour ${new Date().toLocaleString('fr-FR')} — Phant Studio`,
            content: b64EncodeUtf8(snapshot)
        };
        if (fileSha) body.sha = fileSha;

        const res = await ghFetch(fileUrl(), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });

        if (res.ok) {
            const resData = await res.json();
            fileSha = resData.content.sha;
            lsSet(LS.lastSynced, snapshotUpdatedAt || '');
            if (appData.updatedAt === snapshotUpdatedAt) lsDel(LS.dirty);
            updateSyncBadge('success', 'Synchronisé');
            return;
        }
        if ((res.status === 409 || res.status === 422) && attempt === 0) {
            const remote = await fetchRemote();
            fileSha = remote.sha;
            addRemoteNew(remote.data);
            snapshot = JSON.stringify(appData, null, 2);
            continue;
        }
        throw new GitHubError(res.status, ghErrorText(res.status));
    }
}

function updateSyncBadge(status, message) {
    const badge = document.getElementById('sync-status-badge');
    if (!badge) return;
    badge.className = 'sync sync-' + (['success', 'loading', 'warning', 'error'].includes(status) ? status : 'error');
    badge.title = status === 'error' ? 'Ouvrez les Réglages pour vérifier vos informations' : '';
    badge.textContent = message;
}

/* ---------------------------------------------------------------------
   VERSIONS (historique GitHub)
   --------------------------------------------------------------------- */
async function openVersionsModal() {
    if (!isConfigured()) { alert('Connectez d\'abord GitHub (section 1).'); return; }
    const list = document.getElementById('versions-list');
    list.innerHTML = '<div class="pb grid gap-2" aria-label="Chargement"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>';
    openModal('versions-modal');
    try {
        const res = await ghFetch(`${repoUrl()}/commits?path=data.json&per_page=40&nocache=${Date.now()}`);
        if (!res.ok) throw new GitHubError(res.status, ghErrorText(res.status));
        const commits = await res.json();
        if (!commits.length) { list.innerHTML = '<p class="empty">Aucune version pour le moment.</p>'; return; }
        list.innerHTML = commits.map((c, i) => {
            const date = new Date(c.commit.author.date).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
            return `
                <div class="flex items-center justify-between gap-2 px-4 py-2 min-h-[56px] border-t border-dashed border-[#150C1B]/50 first:border-t-0">
                    <span class="font-semibold">${escapeHtml(date)}${i === 0 ? ' <span class="st st-cours ml-2">actuelle</span>' : ''}</span>
                    ${i === 0 ? '' : `<button type="button" data-action="restoreVersion" data-id="${escapeHtml(c.sha)}" data-arg="${escapeHtml(date)}" class="btn btn-sm">Restaurer</button>`}
                </div>`;
        }).join('');
    } catch (err) {
        list.innerHTML = `<p class="empty err">${escapeHtml(err.message)}<br><button type="button" data-action="openVersionsModal" class="link">Réessayer</button></p>`;
    }
}

async function restoreVersion(sha, label) {
    if (!confirm(`Remplacer toutes les données actuelles par la version du ${label} ?`)) return;
    try {
        const res = await ghFetch(`${fileUrl()}?ref=${encodeURIComponent(sha)}&nocache=${Date.now()}`);
        if (!res.ok) throw new GitHubError(res.status, ghErrorText(res.status));
        const json = await res.json();
        const data = normalizeData(safeParse(await readFileJson(json, sha), null));
        appData = data;
        commitChange({ delay: 0 });
        closeModal('versions-modal');
        closeModal('config-modal');
        alert('Version restaurée ✓');
    } catch (err) {
        alert('Restauration impossible : ' + err.message);
    }
}

/* ---------------------------------------------------------------------
   RÉGLAGES
   --------------------------------------------------------------------- */
function openConfigModal() {
    document.getElementById('gh-username-input').value = ghConfig.username;
    document.getElementById('gh-repo-input').value = ghConfig.repo;
    document.getElementById('gh-token-input').value = ghConfig.token;
    openModal('config-modal');
}

function handleAuthSubmit(e) {
    e.preventDefault();
    const username = document.getElementById('gh-username-input').value.trim();
    const repo = document.getElementById('gh-repo-input').value.trim().replace(/\.git$/, '');
    const token = document.getElementById('gh-token-input').value.trim();

    if (!token || !username || !repo) { alert('Veuillez remplir les 3 champs GitHub.'); return; }

    const repoChanged = username !== ghConfig.username || repo !== ghConfig.repo;
    ghConfig = { username, repo, token };
    if (repoChanged) { fileSha = null; repoPrivacyChecked = false; }

    lsSet(LS.ghToken, token);
    lsSet(LS.ghUser, username);
    lsSet(LS.ghRepo, repo);

    closeModal('config-modal');
    syncFromGitHub();
}

function logout() {
    if (!confirm('Oublier le jeton GitHub sur cet appareil ?\nVos données restent sur GitHub et sur cet appareil.')) return;
    lsDel(LS.ghToken);
    ghConfig.token = '';
    fileSha = null;
    document.getElementById('gh-token-input').value = '';
    updateSyncBadge('warning', 'Local uniquement');
    closeModal('config-modal');
}

/* ---------------------------------------------------------------------
   CONNEXION (identifiant + mot de passe, propre à Phant Studio)
   Le jeton est chiffré (PBKDF2 600 000 itérations + AES-GCM) avec un identifiant
   et un mot de passe choisis ici, puis publié dans acces.json à la racine de ce
   dépôt (seul le chiffré est public). Rien n'est partagé avec les autres applis.
   --------------------------------------------------------------------- */
const LOGIN_REPO = 'adrienfeuilloy/phant-suivi';
const LOGIN_FILE = 'acces.json';
const LOGIN_ITER = 600000;
let loginBlob = null;
let loginMode = 'login';
let freshLogin = false; // jeton venant d'être déchiffré : s'il est refusé, c'est celui du login qui est mort

/* Accès retiré (jeton refusé, ou login changé depuis un autre appareil) : on efface tout de cet appareil.
   Des modifications pas encore envoyées sont mises de côté, invisibles, et reviennent à la prochaine connexion. */
function lockOut(why = 'Jeton GitHub refusé (supprimé ou expiré) : reconnectez-vous.') {
    if (freshLogin) why = 'Le jeton enregistré dans le login a été supprimé sur GitHub : « Saisir un jeton », collez un nouveau jeton, puis « Activer le login ».';
    if (lsGet(LS.dirty) === '1') lsSet(LS.kept, lsGet(LS.data));
    Object.keys(localStorage).filter(k => k.startsWith('phant_') && k !== LS.kept).forEach(lsDel);
    try { sessionStorage.clear(); sessionStorage.setItem('phant_out', why); } catch (e) { /* rien */ }
    location.replace(location.pathname);
}
/* Lu par l'API (pas par le site, qui met une minute à se mettre à jour) : le login a-t-il changé ailleurs ? */
async function checkAcces() {
    let r; try { r = await ghFetch(`https://api.github.com/repos/${LOGIN_REPO}/contents/${LOGIN_FILE}?t=${Date.now()}`); } catch (e) { return; } // hors ligne : on ne déconnecte pas
    if (r.status === 401) return lockOut();
    if (!r.ok) return;
    let b; try { b = JSON.parse(b64DecodeUtf8((await r.json()).content)).data; } catch (e) { return; }
    freshLogin = false;
    const mine = lsGet(LS.acces);
    // shortcut: un appareil connecté avant la v3.3.0 adopte le login actuel, déconnecté seulement au prochain changement
    if (!mine) lsSet(LS.acces, b); else if (b !== mine) lockOut('Déconnecté depuis un autre appareil : reconnectez-vous.');
}

const u64 = b => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const d64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function loginKey(id, pw, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(id.trim().toLowerCase() + '|' + pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: LOGIN_ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function loginEncrypt(id, pw, data) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await loginKey(id, pw, salt), new TextEncoder().encode(JSON.stringify(data))));
    const all = new Uint8Array(28 + ct.length); all.set(salt); all.set(iv, 16); all.set(ct, 28);
    return u64(all);
}
async function loginDecrypt(id, pw, blob) {
    const all = d64(blob);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(16, 28) }, await loginKey(id, pw, all.slice(0, 16)), all.slice(28))));
}
async function fetchLoginBlob() {
    try {
        const r = await fetch(`${LOGIN_FILE}?t=${Date.now()}`, { cache: 'no-store' });
        if (!r.ok) return null;
        const j = await r.json();
        return /^[\w-]{40,}$/.test(j.data || '') ? j.data : null;
    } catch (e) { return null; }
}

function openLoginModal(mode) {
    loginMode = mode === 'all' ? 'setup' : mode;
    const setup = loginMode === 'setup';
    document.getElementById('login-title').textContent = mode === 'all' ? 'Déconnecter les autres appareils' : setup ? 'Activer le login' : 'Connexion';
    document.getElementById('login-intro').textContent = mode === 'all'
        ? 'Tous les autres appareils seront déconnectés et effacés. Cet appareil reste connecté. Retapez votre identifiant et votre mot de passe (ou choisissez-en de nouveaux).'
        : setup
        ? 'Choisissez un identifiant et un mot de passe propres à Phant Studio (pas ceux de GitHub). Sur un nouvel appareil, il suffira de les saisir.'
        : 'Votre identifiant et votre mot de passe Phant Studio pour retrouver vos projets sur cet appareil.';
    document.getElementById('login-confirm-wrap').classList.toggle('hidden', !setup);
    document.getElementById('login-token-link').classList.toggle('hidden', setup);
    document.getElementById('login-submit').textContent = setup ? 'Activer' : 'Se connecter';
    document.getElementById('login-password').setAttribute('autocomplete', setup ? 'new-password' : 'current-password');
    ['login-id', 'login-password', 'login-confirm'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('login-msg').textContent = '';
    openModal('login-modal');
    setTimeout(() => document.getElementById('login-id').focus(), 100);
}

function openLoginSetup(all) {
    if (!isConfigured()) { alert('Enregistrez d\'abord le jeton GitHub dans les réglages.'); return; }
    closeModal('config-modal');
    openLoginModal(all === true ? 'all' : 'setup');
}
function logoutAll() { openLoginSetup(true); }

async function handleLoginSubmit(e) {
    e.preventDefault();
    const id = document.getElementById('login-id').value.trim();
    const pw = document.getElementById('login-password').value;
    const msg = document.getElementById('login-msg');
    const btn = document.getElementById('login-submit');
    if (!id) { msg.textContent = 'Indiquez un identifiant.'; return; }

    if (loginMode === 'login') {
        btn.disabled = true; msg.textContent = 'Déchiffrement…';
        try {
            const d = await loginDecrypt(id, pw, loginBlob);
            ghConfig = { username: d.o, repo: d.r, token: d.k };
            lsSet(LS.ghToken, d.k); lsSet(LS.ghUser, d.o); lsSet(LS.ghRepo, d.r); lsSet(LS.acces, loginBlob);
            fileSha = null; repoPrivacyChecked = false; freshLogin = true;
            const kept = safeParse(lsGet(LS.kept), null);
            if (kept) { appData = normalizeData(kept); lsSet(LS.data, JSON.stringify(appData)); lsSet(LS.dirty, '1'); lsDel(LS.kept); updateAllViews(); }
            closeModal('login-modal');
            syncFromGitHub();
        } catch (err) { msg.textContent = '✗ Identifiant ou mot de passe incorrect'; }
        btn.disabled = false;
        return;
    }

    if (pw.length < 12) { msg.textContent = 'Mot de passe trop court (12 caractères minimum).'; return; }
    if (pw !== document.getElementById('login-confirm').value) { msg.textContent = 'Les deux mots de passe ne correspondent pas.'; return; }
    btn.disabled = true; msg.textContent = 'Chiffrement…';
    try {
        const blob = await loginEncrypt(id, pw, { o: ghConfig.username, r: ghConfig.repo, k: ghConfig.token });
        const url = `https://api.github.com/repos/${LOGIN_REPO}/contents/${LOGIN_FILE}`;
        let sha;
        const r0 = await ghFetch(url);
        if (r0.ok) sha = (await r0.json()).sha;
        const r = await ghFetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: 'Accès chiffré', content: b64EncodeUtf8(JSON.stringify({ v: 1, data: blob }) + '\n'), ...(sha ? { sha } : {}) })
        });
        if (!r.ok) throw new GitHubError(r.status, ghErrorText(r.status));
        lsSet(LS.acces, blob);
        msg.textContent = '✓ Activé. Les autres appareils seront déconnectés et effacés à leur prochaine ouverture. Pour les reconnecter, ouvrez adrienfeuilloy.github.io/phant-suivi et saisissez ces identifiant et mot de passe (disponible d\'ici une minute).';
    } catch (err) {
        msg.textContent = (err.status === 403 || err.status === 404)
            ? '✗ Le jeton n\'a pas accès au dépôt phant-suivi. Ajoutez-le à votre jeton GitHub (Repository access, Contents : lecture et écriture), puis réessayez.'
            : '✗ Échec de la publication (' + err.message + '). Réessayez.';
    }
    btn.disabled = false;
}

/* ---------------------------------------------------------------------
   SAUVEGARDES & EXPORTS
   --------------------------------------------------------------------- */
function exportBackupJSON() {
    downloadBlob(JSON.stringify(appData, null, 2), `phant_studio_sauvegarde_${todayLocal()}.json`, 'application/json');
}

function importBackupJSON(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
        const parsed = safeParse(reader.result, null);
        if (!parsed || !Array.isArray(parsed.clients) || !Array.isArray(parsed.projects)) {
            alert('Ce fichier n\'est pas une sauvegarde Phant Studio valide.');
            return;
        }
        if (!confirm('Remplacer TOUTES les données actuelles par celles de cette sauvegarde ?')) return;
        appData = normalizeData(parsed);
        commitChange({ delay: 0 });
        closeModal('config-modal');
    };
    reader.readAsText(file);
}

function exportDataCSV() {
    const cell = v => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
    const rows = [['Date', 'Projet', 'Type', 'Client', 'Catégorie', 'Étape', 'Durée (h)', 'Taux visé (€/h)', 'Valeur temps (€)', 'Notes']];
    sortedSessions(appData.sessions).forEach(s => {
        const p = getProject(s.projectId);
        const c = p ? getClient(p.clientId) : null;
        const hours = (Number(s.durationSeconds) || 0) / 3600;
        const rate = isReal(p) ? (Number(p.hourlyRate) || 0) : 0;
        rows.push([
            formatDateFr(s.date), p ? p.name + (p.fictif ? ' (entraînement)' : '') : 'Projet supprimé', p ? typesLabel(p) : '', c ? clientName(c) : '', s.category, (sessionStep(s) || {}).label || '',
            hours.toFixed(2).replace('.', ','), String(rate).replace('.', ','),
            (hours * rate).toFixed(2).replace('.', ','), s.notes || ''
        ]);
    });
    const csv = '\uFEFF' + rows.map(r => r.map(cell).join(';')).join('\r\n');
    downloadBlob(csv, `phant_studio_sessions_${todayLocal()}.csv`, 'text/csv;charset=utf-8');
}

function icsEscape(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
function icsFold(line) {
    const out = [];
    while (line.length > 73) { out.push(line.slice(0, 73)); line = ' ' + line.slice(73); }
    out.push(line);
    return out.join('\r\n');
}

function exportICS() {
    const events = allEvents();
    if (!events.length) { alert('Aucune date à exporter : ajoutez une deadline ou des dates d\'étapes à vos projets.'); return; }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Phant Studio//Suivi projets//FR', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Phant Studio'];
    events.forEach(ev => {
        const client = clientName(getClient(ev.project.clientId));
        const summary = ev.kind === 'deadline'
            ? `🔴 Deadline : ${ev.project.name} (${client})`
            : `${ev.done ? '✅' : '▫️'} ${ev.label} — ${ev.project.name}`;
        lines.push('BEGIN:VEVENT',
            `UID:${ev.uid}@phant-studio`,
            `DTSTAMP:${stamp}`,
            `DTSTART;VALUE=DATE:${ev.date.replace(/-/g, '')}`,
            `DTEND;VALUE=DATE:${addDaysIso(ev.date, 1).replace(/-/g, '')}`,
            icsFold(`SUMMARY:${icsEscape(summary)}`),
            icsFold(`DESCRIPTION:${icsEscape(`Client : ${client}\nStatut : ${ev.project.status}`)}`),
            'END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    downloadBlob(lines.join('\r\n'), `phant_studio_planning_${todayLocal()}.ics`, 'text/calendar;charset=utf-8');
}

/* ---------------------------------------------------------------------
   RENDEZ-VOUS GOOGLE AGENDA
   Lus dans JSON_RDV.json (dépôt privé, écrit par l'automate « Agenda Phant », lecture seule ici).
   Les notes de réunion sont écrites dans le suivi (data.json : rdvNotes) ; rdvLinks = rattachement fait à la main.
   --------------------------------------------------------------------- */
let rdvList = (() => { try { return JSON.parse(lsGet('phant_rdv') || '[]'); } catch (e) { return []; } })();
let pendingRdv = '';

async function loadRdv() {
    try {
        const res = await ghFetch(`${repoUrl()}/contents/JSON_RDV.json?nocache=${Date.now()}`, { headers: { 'Accept': 'application/vnd.github.raw+json' } });
        if (!res.ok) return; // fichier pas encore créé (automate non lancé) : on garde la copie locale
        const list = (safeParse(await res.text(), {}).rdv || []).filter(r => r && r.id && /^\d{4}-\d{2}-\d{2}/.test(r.s));
        rdvList = list;
        lsSet('phant_rdv', JSON.stringify(list));
        updateAllViews({ skipDetail: false });
        openPendingRdv();
    } catch (e) { console.warn('RDV non chargés', e); }
}

const rdvProjectId = r => { const id = appData.rdvLinks[r.id] || r.p; return id && getProject(id) ? id : ''; };
const rdvTime = r => r.ad ? 'Journée' : r.s.slice(11, 16).replace(':', 'h');
const rdvTitle = r => `${r.ad ? '' : rdvTime(r) + ' '}${r.t}`;
function rdvEvents() { return rdvList.map(r => ({ kind: 'rdv', date: r.s.slice(0, 10), r })); }
// Étape en cours = première étape non terminée du projet
function currentStep(p) { return p.steps.find(s => !s.done); }

function rdvRowHtml(e) {
    const r = e.r, p = getProject(rdvProjectId(r)), c = getClient(r.c);
    return alertRowHtml({ level: 'info', when: daysTag(daysBetween(todayLocal(), e.date)), title: rdvTitle(r),
        sub: p ? p.name : c ? `${clientName(c)} · à rattacher` : 'À rattacher', act: 'openRdv', id: r.id });
}

function rdvLinkHtml(r) {
    const opts = appData.projects.filter(p => !isClosed(p)).map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');
    return `<div class="row row-nowhen flex-wrap gap-2" id="rdv-${escapeHtml(r.id)}">
        <span class="what"><b>${escapeHtml(rdvTitle(r))}</b><span>${escapeHtml(formatDateShort(r.s.slice(0, 10)))}</span></span>
        <select data-change="linkRdv" data-id="${escapeHtml(r.id)}" class="field field-inline min-h-[40px] py-1" aria-label="Projet du rendez-vous ${escapeHtml(r.t)}"><option value="">Choisir un projet…</option>${opts}</select>
    </div>`;
}

function linkRdv(id, projectId) {
    if (!projectId) return;
    appData.rdvLinks[id] = projectId;
    commitChange();
}
function attachRdv(pid, rdvId) { linkRdv(rdvId, pid); }
// « - » : détaché à la main, même si l'automate avait trouvé un projet (#P123 dans l'événement)
function unlinkRdv(id) { appData.rdvLinks[id] = '-'; commitChange(); }
// RDV qu'on peut rattacher : 30 derniers jours (ce que garde l'automate) et à venir
const rdvLinkable = () => rdvList.filter(r => r.s.slice(0, 10) >= addDaysIso(todayLocal(), -30));
function rdvUrl(id) { return `${location.origin}${location.pathname}#rdv=${encodeURIComponent(id)}`; }
async function copyRdvLink(id) {
    try { await navigator.clipboard.writeText(rdvUrl(id)); alert('Lien copié : colle-le dans la description de l’événement Google.'); }
    catch (e) { prompt('Copie ce lien :', rdvUrl(id)); }
}
function openRdv(id) {
    const r = rdvList.find(x => x.id === id);
    if (!r) return;
    const pid = rdvProjectId(r);
    if (pid) { editingJournal = 'rdv:' + id; openProjectDetailModal(pid); }
    else { closeModal('project-detail-modal'); switchTab('planning'); }
    setTimeout(() => { const el = document.getElementById('rdv-' + id); if (el) { el.scrollIntoView({ block: 'center' }); el.querySelector('textarea, select')?.focus({ preventScroll: true }); } }, 80);
}
// Adresse #rdv=… (lien collé dans Google Agenda) : ouvre le rendez-vous une fois la liste chargée
function openPendingRdv() {
    if (!pendingRdv || !rdvList.some(r => r.id === pendingRdv)) return;
    const id = pendingRdv; pendingRdv = '';
    openRdv(id);
}
function routeHash() {
    const m = /^#rdv=([\w-]+)$/.exec(location.hash);
    if (!m) { switchTab(tabFromHash()); return; }
    pendingRdv = m[1];
    switchTab('dashboard'); // efface #rdv de l'adresse
    openPendingRdv();
}

/* ---------------------------------------------------------------------
   FENÊTRES & NAVIGATION
   --------------------------------------------------------------------- */
const modalOpeners = [];
function openModal(id) {
    const modal = document.getElementById(id);
    if (modal.classList.contains('hidden')) modalOpeners.push({ id, el: document.activeElement });
    modal.classList.remove('hidden');
    document.body.classList.add('overflow-hidden');
    refreshIcons();
    const first = modal.querySelector('.sheet-body input:not([type=hidden]):not(.hidden), .sheet-body select, .sheet-body textarea, .sheet-body button, .sheet-head button');
    if (first && !first.disabled) setTimeout(() => first.focus({ preventScroll: true }), 30);
}
function closeModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.classList.add('hidden');
    if (id === 'project-detail-modal') openProjectDetailId = null;
    if (!document.querySelector('.modal:not(.hidden)')) document.body.classList.remove('overflow-hidden');
    const i = modalOpeners.map(o => o.id).lastIndexOf(id);
    if (i !== -1) {
        const { el } = modalOpeners.splice(i, 1)[0];
        if (el && document.contains(el) && el.offsetParent !== null) el.focus({ preventScroll: true });
    }
}

function topModal() {
    const open = [...document.querySelectorAll('.modal')].filter(m => !m.classList.contains('hidden')).reverse();
    return open.sort((a, b) => (parseInt(getComputedStyle(b).zIndex) || 0) - (parseInt(getComputedStyle(a).zIndex) || 0))[0];
}

function setupKeyboard() {
    document.addEventListener('keydown', (e) => {
        const top = topModal();
        if (!top) return;
        if (e.key === 'Escape') {
            if (top.id === 'client-modal') cancelClientModal();
            else if (top.id === 'project-modal') cancelProjectModal();
            else closeModal(top.id);
            return;
        }
        if (e.key !== 'Tab') return;
        // Garder le clavier dans la fenêtre ouverte
        const items = [...top.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], summary')]
            .filter(el => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (!top.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    // Clic sur le fond sombre = fermer (sauf formulaires, pour ne rien perdre)
    document.addEventListener('mousedown', (e) => {
        const m = e.target.classList && e.target.classList.contains('modal') ? e.target : null;
        if (m && !m.querySelector('form')) closeModal(m.id);
    });
}

// Onglets : l'adresse garde l'onglet ouvert (#projets…), pour le rechargement et le bouton Retour
const TAB_SLUGS = { dashboard: '', projects: 'projets', planning: 'planning', clients: 'clients', stats: 'stats', site: 'site', gabarits: 'gabarits' };
function tabFromHash() {
    const slug = decodeURIComponent(location.hash.replace(/^#/, ''));
    return Object.keys(TAB_SLUGS).find(k => TAB_SLUGS[k] === slug) || 'dashboard';
}

// Générateur de grille : même structure que les SVG de gabarits/ (unités en mm, calques nommés).
let genUrl = '';
function grilleGenSubmit(e) { e.preventDefault(); }
function grilleGenPreset(v) {
    if (!v) return;
    ['w', 'h', 'margin', 'cols', 'rows', 'gutter'].forEach((k, i) => { document.getElementById('gen-' + k).value = v.split(',')[i]; });
    grilleGenRender();
}
function grilleGenRender() {
    const n = (k) => parseFloat(document.getElementById('gen-' + k).value);
    const [w, h, bl, m, cols, rows, g] = ['w', 'h', 'bleed', 'margin', 'cols', 'rows', 'gutter'].map(n);
    const info = document.getElementById('gen-info');
    const dl = document.getElementById('gen-dl');
    const uw = w - 2 * m, uh = h - 2 * m;
    const cw = (uw - (cols - 1) * g) / cols, rh = (uh - (rows - 1) * g) / rows;
    const ok = [w, h, cols, rows].every(x => x > 0) && [bl, m, g].every(x => x >= 0) && Number.isInteger(cols) && Number.isInteger(rows) && cw > 0 && rh > 0;
    if (!ok) { info.textContent = 'Valeurs impossibles : marges ou gouttières trop grandes pour ce format.'; dl.classList.add('hidden'); return; }
    dl.classList.remove('hidden');
    const f = (x) => +x.toFixed(3);
    const W = w + 2 * bl, H = h + 2 * bl, x0 = bl + m, y0 = bl + m;
    const col = Array.from({ length: cols }, (_, i) => `<rect x="${f(x0 + i * (cw + g))}" y="${f(y0)}" width="${f(cw)}" height="${f(uh)}"/>`).join('\n');
    const row = Array.from({ length: rows }, (_, i) => `<rect x="${f(x0)}" y="${f(y0 + i * (rh + g))}" width="${f(uw)}" height="${f(rh)}"/>`).join('\n');
    const desc = `Format fini ${f(w)} x ${f(h)} mm, fond perdu ${f(bl)} mm, marges ${f(m)} mm, ${cols} colonnes x ${rows} rangees, gouttiere ${f(g)} mm. Colonne ${cw.toFixed(2)} mm, rangee ${rh.toFixed(2)} mm.`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${f(W)}mm" height="${f(H)}mm" viewBox="0 0 ${f(W)} ${f(H)}">
<title>Gabarit de grille ${f(w)} x ${f(h)} mm</title>
<desc>${desc}</desc>
<g id="fond-perdu"><rect x="0" y="0" width="${f(W)}" height="${f(H)}" fill="none" stroke="#E8724C" stroke-width="0.2" stroke-dasharray="2 1"/></g>
<g id="format-fini"><rect x="${f(bl)}" y="${f(bl)}" width="${f(w)}" height="${f(h)}" fill="none" stroke="#150C1B" stroke-width="0.25"/></g>
<g id="marges"><rect x="${f(x0)}" y="${f(y0)}" width="${f(uw)}" height="${f(uh)}" fill="none" stroke="#A12950" stroke-width="0.25"/></g>
<g id="colonnes" fill="#02968A" fill-opacity="0.12" stroke="#02968A" stroke-width="0.15">
${col}
</g><g id="rangees" fill="none" stroke="#2B0263" stroke-width="0.15" stroke-dasharray="1.5 1">
${row}
</g></svg>`;
    if (genUrl) URL.revokeObjectURL(genUrl);
    genUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    document.getElementById('gen-prev').src = genUrl;
    dl.href = genUrl;
    dl.download = `gabarit-grille-${f(w)}x${f(h)}.svg`;
    info.textContent = `${desc} Zone utile ${f(uw)} × ${f(uh)} mm.`;
}

function switchTab(tabId) {
    if (!(tabId in TAB_SLUGS)) tabId = 'dashboard';
    const panel = document.getElementById(`tab-${tabId}`);
    const wasHidden = panel.classList.contains('hidden');
    document.querySelectorAll('.tab-content').forEach(el => el.classList.toggle('hidden', el !== panel));
    document.querySelectorAll('.tab').forEach(btn => {
        if (btn.id === `btn-tab-${tabId}`) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });
    const slug = TAB_SLUGS[tabId];
    if (tabFromHash() !== tabId) {
        if (slug) location.hash = slug;
        else history.pushState(null, '', location.pathname + location.search);
    }
    if (wasHidden) window.scrollTo({ top: 0 });
    if (tabId === 'site' && wasHidden) loadSite();
    if (tabId === 'gabarits' && wasHidden) grilleGenRender();
    refreshIcons();
}
window.addEventListener('hashchange', routeHash);
window.addEventListener('popstate', routeHash);

function updateAllViews({ skipDetail = false } = {}) {
    populateSelects();
    renderDashboard();
    renderProjects();
    renderClients();
    renderSessions();
    renderPlanning();
    renderStats();
    if (!skipDetail) refreshProjectDetailIfOpen();
    refreshIcons();
}

function projectOptionsHtml() {
    return sortedProjects().map(p => {
        const label = `${p.name} (${clientName(getClient(p.clientId))})${isClosed(p) ? ' — ' + p.status.toLowerCase() : ''}`;
        return `<option value="${escapeHtml(p.id)}">${escapeHtml(label)}</option>`;
    }).join('');
}

function populateSelects() {
    const options = projectOptionsHtml();
    ['quick-project-select', 'manual-project-id'].forEach(selId => {
        const el = document.getElementById(selId);
        if (!el) return;
        const currentVal = el.value;
        el.innerHTML = '<option value="">-- Sélectionner un projet --</option>' + options;
        el.value = getProject(currentVal) ? currentVal : '';
    });

    const filterSel = document.getElementById('sessions-filter-project');
    const fVal = filterSel.value;
    filterSel.innerHTML = '<option value="">Tous les projets</option><option value="fictif">Entraînement seulement</option>' + options;
    filterSel.value = getProject(fVal) || fVal === 'fictif' ? fVal : '';

    const clientSelect = document.getElementById('project-client-id');
    const currentClientVal = clientSelect.value;
    clientSelect.innerHTML = '<option value="">-- Sélectionner un client --</option>' +
        [...appData.clients].sort((a, b) => clientName(a).localeCompare(clientName(b), 'fr')).map(c =>
            `<option value="${escapeHtml(c.id)}">${escapeHtml(clientName(c))}${c.company ? ' (' + escapeHtml(c.company) + ')' : ''}</option>`
        ).join('');
    clientSelect.value = currentClientVal;
}

/* ---------------------------------------------------------------------
   CALCULS PROJETS (tri, deadlines, budgets, étapes)
   --------------------------------------------------------------------- */
function projectCreatedAt(p) {
    if (p.createdAt) return p.createdAt;
    const m = /^p_(\d{12,})$/.exec(p.id || '');
    return m ? new Date(Number(m[1])).toISOString() : '';
}

function projectLastActivity(p) {
    const dates = projectSessions(p.id).map(s => s.date || '');
    return [projectCreatedAt(p).slice(0, 10), (p.statusChangedAt || '').slice(0, 10), ...dates].sort().pop() || '';
}

function sortedProjects() {
    const order = { 'En cours': 0, 'Premier contact': 1, 'Devis envoyé': 2, 'Livré': 3, 'En pause': 4, 'Terminé': 5, 'Sans suite': 6 };
    return [...appData.projects].sort((a, b) =>
        (order[a.status] ?? 7) - (order[b.status] ?? 7) || projectLastActivity(b).localeCompare(projectLastActivity(a)));
}

function sortedSessions(list) {
    return [...list].sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)));
}

function budgetPct(p) {
    if (!p.hasBudget || !p.hourBudget) return null;
    return Math.round((projectSecs(p.id) / 3600 / p.hourBudget) * 100);
}

function stepsProgress(p) {
    const total = p.steps.length;
    const done = p.steps.filter(s => s.done).length;
    return { total, done };
}

function lateSteps(p) {
    const today = todayLocal();
    return isDelivered(p) ? [] : p.steps.filter(s => !s.done && s.date && s.date < today);
}

function nextStep(p) { return p.steps.find(s => !s.done); }

function deadlineInfo(p) {
    if (!p.deadline) return null;
    const days = daysBetween(todayLocal(), p.deadline);
    let level = 'normal';
    let txt = `Deadline : ${formatDateFr(p.deadline)}`;
    if (!isDelivered(p)) {
        if (days < 0) { level = 'late'; txt += ` (dépassée de ${-days} j)`; }
        else if (days === 0) { level = 'late'; txt += ' (aujourd\'hui !)'; }
        else if (days <= 7) { level = 'soon'; txt += ` (dans ${days} j)`; }
        else txt += ` (dans ${days} j)`;
    }
    return { days, level, txt };
}

function deadlineBadge(p) {
    const info = deadlineInfo(p);
    if (!info) return '';
    const cls = info.level === 'late' ? 'tag-late' : info.level === 'soon' ? 'tag-soon' : 'muted';
    return `<span class="tag ${cls}"><i data-lucide="calendar-clock" class="w-4 h-4" aria-hidden="true"></i> ${escapeHtml(info.txt)}</span>`;
}

const STATUS_CLASS = { 'Premier contact': 'st-contact', 'Devis envoyé': 'st-devis', 'En cours': 'st-cours', 'En pause': 'st-pause', 'Livré': 'st-livre', 'Terminé': 'st-fini', 'Sans suite': 'st-sans' };
function statusBadge(status) {
    return `<span class="st ${STATUS_CLASS[status] || 'st-pause'}">${escapeHtml(statusLabel(status))}</span>`;
}

/* ---------------------------------------------------------------------
   TABLEAU DE BORD
   --------------------------------------------------------------------- */
function monthSecs(key, withFictif = false) {
    return appData.sessions.filter(s => (s.date || '').startsWith(key) && (withFictif ? getProject(s.projectId) : isReal(getProject(s.projectId)))).reduce((a, s) => a + (Number(s.durationSeconds) || 0), 0);
}

// Durée courte pour la colonne « quand » : −2 j, Auj., 6 j
function daysTag(days) { return days === 0 ? 'Auj.' : days < 0 ? `−${-days} j` : `${days} j`; }

function computeAlerts() {
    const alerts = [];
    const today = todayLocal();

    if (timerState.startedAt && timerElapsed() > FORGOTTEN_TIMER_SECS) {
        alerts.push({ level: 'late', when: '4 h+', title: 'Chrono oublié ?', sub: `Il tourne depuis ${formatHours(timerElapsed())}`, act: 'switchTab', arg: 'dashboard' });
    }

    appData.projects.forEach(p => {
        if (p.status === 'Livré' && !p.balancePaidAt) {
            const since = (p.statusChangedAt || '').slice(0, 10), n = since ? daysBetween(since, today) : 0;
            if (n >= PAYMENT_FOLLOWUP_DAYS) alerts.push({ level: 'info', when: `${n} j`, title: 'Solde à vérifier', sub: `${p.name} · livré il y a ${n} j`, act: 'openProjectDetailModal', id: p.id, sort: 40 });
        }
        if (isDelivered(p)) return;
        const info = deadlineInfo(p);
        if (info && info.level !== 'normal') {
            alerts.push({ level: info.level, kind: 'deadline', pid: p.id, when: daysTag(info.days), title: info.days < 0 ? 'Deadline dépassée' : info.days === 0 ? 'Deadline aujourd’hui' : 'Deadline proche', sub: `${p.name} · ${formatDateShort(p.deadline)}`, act: 'openProjectDetailModal', id: p.id, sort: info.days });
        }
        const pct = budgetPct(p);
        if (pct !== null && pct >= 80) {
            alerts.push({ level: pct > 100 ? 'late' : 'soon', when: `${pct} %`, title: pct > 100 ? 'Budget d’heures dépassé' : 'Budget d’heures presque atteint', sub: `${p.name} · ${formatHours(projectSecs(p.id))} sur ${p.hourBudget} h`, act: 'openProjectDetailModal', id: p.id, sort: 100 - pct });
        }
        const late = lateSteps(p);
        if (late.length) {
            alerts.push({ level: 'soon', when: daysTag(daysBetween(today, late[0].date)), title: late.length > 1 ? `${late.length} étapes en retard` : 'Étape en retard', sub: `${p.name} · « ${late[0].label} »`, act: 'openProjectDetailModal', id: p.id, sort: 5 });
        }
        if (p.status === 'Devis envoyé') {
            const since = (p.statusChangedAt || projectCreatedAt(p) || '').slice(0, 10);
            const n = since ? daysBetween(since, today) : 0;
            if (since && n >= QUOTE_FOLLOWUP_DAYS) {
                alerts.push({ level: 'info', when: `${n} j`, title: 'Relancer le devis', sub: `${p.name} · devis envoyé il y a ${n} j`, act: 'openProjectDetailModal', id: p.id, sort: 50 });
            }
        }
    });
    const rank = { late: 0, soon: 1, info: 2 };
    return alerts.sort((a, b) => rank[a.level] - rank[b.level] || (a.sort ?? 0) - (b.sort ?? 0));
}

function actionAttrs(o) {
    return `data-action="${escapeHtml(o.act)}"${o.id !== undefined ? ` data-id="${escapeHtml(o.id)}"` : ''}${o.arg !== undefined ? ` data-arg="${escapeHtml(o.arg)}"` : ''}`;
}

function alertRowHtml(a) {
    return `
        <button type="button" class="row" ${actionAttrs(a)}>
            <span class="when ${a.level === 'late' ? 'late' : ''}">${escapeHtml(a.when)}</span>
            <span class="what"><b>${escapeHtml(a.title)}</b><span>${escapeHtml(a.sub)}</span></span>
        </button>`;
}

function renderDashboard() {
    let totalSecs = 0;
    let totalValue = 0;
    appData.sessions.forEach(s => {
        const p = getProject(s.projectId);
        if (!isReal(p)) return;
        const secs = Number(s.durationSeconds) || 0;
        totalSecs += secs;
        totalValue += (secs / 3600) * (Number(p.hourlyRate) || 0);
    });
    // Totaux « depuis le début » : affichés dans Stats
    document.getElementById('dash-total-hours').innerText = formatHours(totalSecs);
    document.getElementById('dash-total-revenue').innerText = formatEuro(totalValue);

    // Le mois en cours
    const thisMonth = todayLocal().slice(0, 7);
    const mSecs = monthSecs(thisMonth, true);
    const monthName = new Date().toLocaleDateString('fr-FR', { month: 'long' });
    document.getElementById('dash-month-title').innerText = monthName;
    document.getElementById('dash-month-hours').innerText = formatHours(mSecs);
    const goal = Number(appData.settings.monthlyGoalHours) || 0;
    const pct = goal ? Math.round((mSecs / 3600 / goal) * 100) : 0;
    document.getElementById('dash-month-goal-label').innerText = goal ? `objectif ${goal} h` : '';
    document.getElementById('dash-month-pct').innerText = goal ? `soit ${pct} %` : '';
    const on = Math.min(20, Math.floor(pct / 5));
    document.getElementById('dash-month-goal').innerHTML = goal ? `
        <div class="ruler ${pct > 100 ? 'over' : ''}" role="img" aria-label="${pct} % de l'objectif de ${goal} heures">${Array.from({ length: 20 }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('')}</div>
        <div class="ruler-scale" aria-hidden="true"><span>0 h</span><span>${Math.round(goal / 2)} h</span><span>${goal} h</span></div>`
        : `<button type="button" data-action="switchTab" data-arg="stats" class="link">Fixer un objectif mensuel</button>`;
    document.getElementById('dash-active-projects').innerText = appData.projects.filter(p => p.status === 'En cours').length;
    document.getElementById('dash-total-clients').innerText = appData.clients.length;

    // À surveiller : alertes + échéances des 14 prochains jours, dans un seul bloc
    const alerts = computeAlerts();
    const today = todayLocal();
    const limit = addDaysIso(today, 14);
    const flagged = new Set(alerts.filter(a => a.kind === 'deadline').map(a => a.pid));
    const upcoming = allEvents().filter(e => !e.done && e.date >= today && e.date <= limit && !isDelivered(e.project)
        && !(e.kind === 'deadline' && flagged.has(e.project.id))).slice(0, 6);
    // RDV d'aujourd'hui et de demain, en tête : un clic ouvre leur note
    const rdvNear = rdvEvents().filter(e => e.date >= today && e.date <= addDaysIso(today, 1)).sort((a, b) => a.r.s.localeCompare(b.r.s));
    document.getElementById('dash-alert-count').innerText = (alerts.length + rdvNear.length) || '';
    document.getElementById('dash-alerts').innerHTML =
        (rdvNear.length ? '<div class="row-sub border-t-0">Rendez-vous aujourd’hui et demain</div>' + rdvNear.map(rdvRowHtml).join('') : '') +
        (alerts.length ? (rdvNear.length ? '<div class="row-sub">À traiter</div>' : '') + alerts.map(alertRowHtml).join('') : rdvNear.length ? '' : '<p class="empty"><strong>Rien à signaler.</strong>Pas de retard, pas de devis à relancer.</p>') +
        (upcoming.length ? '<div class="row-sub">À venir</div>' + upcoming.map(e => alertRowHtml({
            level: 'info', when: daysTag(daysBetween(today, e.date)),
            title: e.kind === 'deadline' ? 'Deadline' : e.label,
            sub: `${e.project.name} · ${formatDateShort(e.date)}`, act: 'openProjectDetailModal', id: e.project.id
        })).join('') : '');

    // Projets récents
    const dashList = document.getElementById('dash-projects-list');
    if (appData.projects.length === 0) {
        dashList.innerHTML = `<div class="empty grid gap-3"><p class="m-0"><strong>Aucun projet pour l’instant.</strong>Créez d’abord un client, puis son projet.</p>
            <div class="flex flex-wrap gap-2"><button type="button" data-action="openClientModal" class="btn btn-sm">Nouveau client</button><button type="button" data-action="openProjectModal" class="btn btn-sm btn-primary">Nouveau projet</button></div></div>`;
    } else {
        dashList.innerHTML = [...appData.projects]
            .sort((a, b) => !!a.fictif - !!b.fictif || projectLastActivity(b).localeCompare(projectLastActivity(a)))
            .slice(0, 4).map(p => {
                const { total, done } = stepsProgress(p);
                const ns = nextStep(p);
                const sub = [clientName(getClient(p.clientId)), total ? `${done}/${total} étapes${ns ? ` · prochaine : ${ns.label}` : ''}` : ''].filter(Boolean).join(' · ');
                return `
                <button type="button" class="row row-nowhen" data-action="openProjectDetailModal" data-id="${escapeHtml(p.id)}">
                    <span class="what"><b>${escapeHtml(p.name)}</b><span>${escapeHtml(sub)}</span></span>
                    <span class="row-end flex items-center gap-4">${statusBadge(p.status)}${fictifTag(p)}<span class="hrs">${formatHours(projectSecs(p.id))}</span></span>
                </button>`;
            }).join('');
    }
    refreshTimerDisplay();
}

/* ---------------------------------------------------------------------
   PLANNING
   --------------------------------------------------------------------- */
function allEvents() {
    const events = [];
    appData.projects.forEach(p => {
        if (p.deadline) events.push({ uid: `dl-${p.id}`, kind: 'deadline', date: p.deadline, label: 'Deadline', project: p, done: isDelivered(p) });
        p.steps.forEach(s => {
            if (s.date) events.push({ uid: `st-${p.id}-${s.id}`, kind: 'step', date: s.date, label: s.label, project: p, done: !!s.done });
        });
    });
    return events.sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'deadline' ? -1 : 1));
}

function eventLineHtml(e) {
    const today = todayLocal();
    const days = daysBetween(today, e.date);
    return alertRowHtml({
        level: !e.done && days < 0 ? 'late' : 'info', when: daysTag(days),
        title: e.kind === 'deadline' ? 'Deadline' : e.label,
        sub: `${e.project.name} · ${formatDateShort(e.date)}`, act: 'openProjectDetailModal', id: e.project.id
    });
}

function changeCalendarMonth(delta) {
    delta = Number(delta) || 0;
    calCursor = delta === 0 ? firstOfMonth(new Date()) : new Date(calCursor.getFullYear(), calCursor.getMonth() + delta, 1);
    renderPlanning();
    refreshIcons();
}

function renderPlanning() {
    const grid = document.getElementById('calendar-grid');
    if (!grid) return;
    document.getElementById('cal-title').innerText = calCursor.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

    const events = allEvents();
    const rdvs = rdvEvents();
    const byDate = {};
    [...events, ...rdvs].forEach(e => { (byDate[e.date] = byDate[e.date] || []).push(e); });

    const start = new Date(calCursor);
    const offset = (start.getDay() + 6) % 7; // lundi = 0
    start.setDate(start.getDate() - offset);
    const today = todayLocal();
    const month = calCursor.getMonth();

    let html = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map(d => `<div class="cal-dow">${d}</div>`).join('');
    const cur = new Date(start);
    for (let i = 0; i < 42; i++) {
        const iso = isoLocal(cur);
        const inMonth = cur.getMonth() === month;
        if (i >= 35 && !inMonth) break;
        const evs = byDate[iso] || [];
        const chips = evs.slice(0, 3).map(e => {
            if (e.kind === 'rdv') return `<button type="button" data-action="openRdv" data-id="${escapeHtml(e.r.id)}" title="${escapeHtml(rdvTitle(e.r))}" class="cal-ev rdv">${escapeHtml(rdvTitle(e.r))}</button>`;
            const cls = e.kind === 'deadline' ? 'dl' : e.done ? 'done' : 'step';
            const label = e.kind === 'deadline' ? `Deadline · ${e.project.name}` : `${e.label} · ${e.project.name}`;
            return `<button type="button" data-action="openProjectDetailModal" data-id="${escapeHtml(e.project.id)}" title="${escapeHtml(label)}" class="cal-ev ${cls}">${escapeHtml(label)}</button>`;
        }).join('');
        const more = evs.length > 3 ? `<span class="text-[11px] font-semibold">+${evs.length - 3}</span>` : '';
        html += `
            <div class="cal-day ${inMonth ? '' : 'out'} ${iso === today ? 'today' : ''}"${iso === today ? ' aria-current="date"' : ''}>
                <span class="cal-num">${cur.getDate()}</span>
                ${chips}${more}
            </div>`;
        cur.setDate(cur.getDate() + 1);
    }
    grid.innerHTML = html;

    const limit = addDaysIso(today, 30);
    const upcoming = events.filter(e => !e.done && e.date >= today && e.date <= limit);
    const late = events.filter(e => !e.done && e.date < today && !isDelivered(e.project));
    const rdvSoon = rdvs.filter(e => e.date >= today && e.date <= limit);
    const rdvFree = rdvs.filter(e => e.date >= addDaysIso(today, -30) && !rdvProjectId(e.r));
    document.getElementById('planning-upcoming').innerHTML =
        (rdvFree.length ? `<div class="row-sub border-t-0">RDV à rattacher à un projet</div>${rdvFree.map(e => rdvLinkHtml(e.r)).join('')}<div class="row-sub">Les 30 prochains jours</div>` : '') +
        (rdvSoon.length ? `<div class="row-sub border-t-0">Rendez-vous</div>${rdvSoon.map(rdvRowHtml).join('')}${upcoming.length || late.length ? '<div class="row-sub">Étapes et deadlines</div>' : ''}` : '') +
        (late.length ? `<div class="row-sub border-t-0">En retard</div>${late.map(eventLineHtml).join('')}<div class="row-sub">À venir</div>` : '') +
        (upcoming.length ? upcoming.map(eventLineHtml).join('') : rdvSoon.length ? '' : '<p class="empty"><strong>Rien de prévu.</strong>Ajoutez des dates aux étapes depuis la fiche d’un projet.</p>') +
        '';
}

/* ---------------------------------------------------------------------
   STATISTIQUES
   --------------------------------------------------------------------- */
function lastMonthKeys(n) {
    const keys = [];
    const d = firstOfMonth(new Date());
    for (let i = 0; i < n; i++) {
        keys.unshift(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
        d.setMonth(d.getMonth() - 1);
    }
    return keys;
}

function sessionsForPeriod(period) {
    const valid = appData.sessions.filter(s => isReal(getProject(s.projectId)));
    const keys = lastMonthKeys(12);
    const thisMonth = keys[11];
    const lastMonth = keys[10];
    switch (period) {
        case 'month': return valid.filter(s => (s.date || '').startsWith(thisMonth));
        case 'lastmonth': return valid.filter(s => (s.date || '').startsWith(lastMonth));
        case '12m': return valid.filter(s => (s.date || '') >= keys[0]);
        default: return valid;
    }
}

function saveMonthlyGoal(v) {
    const n = parseFloat(v);
    appData.settings.monthlyGoalHours = Number.isFinite(n) && n > 0 ? n : null;
    commitChange();
}

function renderStats() {
    const monthsEl = document.getElementById('stats-months');
    if (!monthsEl) return;
    const goal = Number(appData.settings.monthlyGoalHours) || 0;
    const goalInput = document.getElementById('goal-input');
    if (document.activeElement !== goalInput) goalInput.value = goal || '';

    // Barres mensuelles
    const keys = lastMonthKeys(12);
    const hours = keys.map(k => monthSecs(k) / 3600);
    const max = Math.max(goal, ...hours, 1);
    monthsEl.innerHTML = keys.map((k, i) => {
        const h = hours[i];
        const reached = goal && h >= goal;
        return `
            <div class="grid grid-cols-[64px_1fr_64px] items-center gap-3 text-sm" title="${escapeHtml(monthLabel(k))} : ${formatHours(h * 3600)}">
                <span class="font-semibold capitalize">${escapeHtml(monthLabel(k))}</span>
                <div class="bar h-[18px]">
                    <div class="fill ${reached ? '' : 'red'}" data-pct="${(h / max) * 100}"></div>
                    ${goal ? `<div class="bar-goal" data-left="${(goal / max) * 100}" title="Objectif ${goal} h"></div>` : ''}
                </div>
                <span class="num text-right text-[17px]">${formatHours(h * 3600)}</span>
            </div>`;
    }).join('') + (goal ? `<p class="hint m-0 pt-2">Trait noir : objectif de ${goal} h · barre verte : objectif atteint</p>` : `<p class="hint m-0 pt-2">Fixez un objectif mensuel en haut de la page pour le voir ici.</p>`);

    // Catégories
    const period = document.getElementById('stats-period').value;
    const list = sessionsForPeriod(period);
    const total = sumSecs(list);
    const cats = {};
    list.forEach(s => {
        const name = (s.category || 'Sans catégorie').trim();
        const key = name.toLowerCase();
        cats[key] = cats[key] || { name, secs: 0 };
        cats[key].secs += Number(s.durationSeconds) || 0;
    });
    const catList = Object.values(cats).sort((a, b) => b.secs - a.secs);
    const palette = ['#A12950', '#02968A', '#F8AE53', '#2B0263', '#E8724C', '#150C1B', '#CEB694'];
    document.getElementById('stats-categories').innerHTML = catList.length ? catList.map((c, i) => {
        const pct = total ? Math.round((c.secs / total) * 100) : 0;
        return `
            <div class="grid gap-1">
                <div class="flex justify-between gap-3 text-sm font-semibold"><span>${escapeHtml(c.name)}</span><span class="whitespace-nowrap">${formatHours(c.secs)} · ${pct} %</span></div>
                <div class="bar"><div class="fill" data-pct="${pct}" data-bg="${palette[i % palette.length]}"></div></div>
            </div>`;
    }).join('') + `<p class="m-0 pt-2 font-semibold">Total : <span class="num text-[18px]">${formatHours(total)}</span></p>`
        : '<p class="empty p-0">Aucune session sur cette période.</p>';

    // Forfaits : taux réel
    const forfaits = appData.projects.filter(p => isReal(p) && Number(p.price) > 0);
    document.getElementById('stats-forfaits').innerHTML = forfaits.length ? `
        <table class="table">
            <thead><tr><th>Projet</th><th>Temps</th><th>Forfait</th><th>Taux réel</th><th>Visé</th></tr></thead>
            ${forfaits.map(p => {
                const h = projectSecs(p.id) / 3600;
                const real = h > 0 ? p.price / h : null;
                const target = Number(p.hourlyRate) || 0;
                const cls = real === null ? '' : real >= target ? 'text-[#150C1B]' : 'text-[#A12950]';
                return `<tr>
                    <td><button type="button" class="link text-left" data-action="openProjectDetailModal" data-id="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button></td>
                    <td class="whitespace-nowrap">${formatHours(h * 3600)}</td>
                    <td class="whitespace-nowrap">${formatEuroRound(p.price)}</td>
                    <td class="whitespace-nowrap font-bold ${cls}">${real === null ? '—' : formatEuroRound(real) + '/h'}${real === null ? '' : real >= target ? ' ✓' : ' ↓'}</td>
                    <td class="whitespace-nowrap">${target ? formatEuroRound(target) + '/h' : '—'}</td>
                </tr>`;
            }).join('')}
        </table>`
        : '<p class="empty p-0">Aucun projet avec un prix de forfait pour l’instant.</p>';
}

/* ---------------------------------------------------------------------
   CHRONO (lancé depuis le tableau de bord ou la fiche projet ; la pastille de l'en-tête le suit partout)
   --------------------------------------------------------------------- */
function loadTimerState() {
    const s = safeParse(lsGet(LS.timer), null) || {};
    return {
        projectId: s.projectId || '',
        stepId: s.stepId || '',
        category: s.category || 'Production',
        notes: s.notes || '',
        startedAt: typeof s.startedAt === 'number' ? s.startedAt : null,
        accumulated: Number(s.accumulated) || 0,
        sessionDate: s.sessionDate || ''
    };
}
function saveTimerState() { lsSet(LS.timer, JSON.stringify(timerState)); }

function timerElapsed() {
    const running = timerState.startedAt ? Math.max(0, Math.floor((Date.now() - timerState.startedAt) / 1000)) : 0;
    return timerState.accumulated + running;
}

function refreshTimerDisplay() {
    const total = timerElapsed();
    const hrs = Math.floor(total / 3600).toString().padStart(2, '0');
    const mins = Math.floor((total % 3600) / 60).toString().padStart(2, '0');
    const secs = (total % 60).toString().padStart(2, '0');
    const txt = `${hrs}:${mins}:${secs}`;

    const running = !!timerState.startedAt;
    const started = total > 0 || running;
    document.getElementById('timer-forgot-banner').classList.toggle('hidden', !(running && total > FORGOTTEN_TIMER_SECS));

    // Pastille de l'en-tête (h:mm, la mire tourne tant que le chrono tourne)
    const chip = document.getElementById('header-timer-chip');
    chip.classList.toggle('hidden', !started);
    chip.classList.toggle('is-running', running);
    chip.classList.toggle('is-paused', started && !running);
    document.getElementById('header-timer-text').innerText = `${Math.floor(total / 3600)}:${mins}${running ? '' : ' · pause'}`;

    // Bloc chrono du tableau de bord
    document.getElementById('dash-chrono-running').classList.toggle('hidden', !started);
    document.getElementById('dash-chrono-idle').classList.toggle('hidden', started);
    if (started) {
        const p = getProject(timerState.projectId);
        const c = p ? getClient(p.clientId) : null;
        document.getElementById('dash-timer-display').innerText = txt;
        document.getElementById('dash-timer-project').innerText = p ? p.name : 'Projet supprimé';
        document.getElementById('dash-timer-client').innerText = p ? [clientName(c), c && c.company, typesLabel(p)].filter(Boolean).join(' · ') : '';
        const pause = document.getElementById('dash-btn-pause');
        pause.querySelector('span').innerText = running ? 'Pause' : 'Reprendre';
        const slug = [
            running ? `Démarré à ${new Date(timerState.startedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : 'En pause',
            timerState.category || 'Production',
            p && (p.steps.find(st => st.id === timerState.stepId) || {}).label
        ].filter(Boolean);
        const slugEl = document.getElementById('dash-timer-slug');
        const slugHtml = slug.map(t => `<span>${escapeHtml(t)}</span>`).join('');
        if (slugEl.innerHTML !== slugHtml) slugEl.innerHTML = slugHtml;
    }

    document.title = running ? `${txt} — Phant Studio` : 'Phant Studio — Suivi & Gestion Projets';
}

function toggleTimerPause() { if (timerState.startedAt) pauseTimer(); else startTimer(); }

// Lance (ou reprend) le chrono. Étape = étape en cours du projet, modifiable à l'enregistrement.
function startTimer(projId = timerState.projectId, { category, stepId } = {}) {
    const p = getProject(projId);
    if (!p) { alert('Choisis d\'abord un projet.'); return false; }
    if (timerState.startedAt && timerState.projectId === projId) return true;
    if (timerElapsed() > 0 && timerState.projectId !== projId) {
        alert('Un chrono est déjà en cours sur un autre projet : enregistre-le ou annule-le d\'abord.');
        return false;
    }
    if (!timerElapsed()) {
        timerState.projectId = projId;
        timerState.stepId = stepId !== undefined ? stepId : (currentStep(p) || {}).id || '';
        timerState.category = category || 'Production';
        timerState.notes = '';
    }
    if (!timerState.sessionDate) timerState.sessionDate = todayLocal();
    timerState.startedAt = Date.now();
    saveTimerState();
    refreshTimerDisplay();
    return true;
}

function pauseTimer() {
    if (!timerState.startedAt) return;
    timerState.accumulated = timerElapsed();
    timerState.startedAt = null;
    saveTimerState();
    refreshTimerDisplay();
}

function fixForgottenTimer() {
    const answer = prompt('Combien d\'heures as-tu réellement travaillé sur cette session ? (ex : 2.5)');
    if (answer === null) return;
    const h = parseFloat(String(answer).replace(',', '.'));
    if (!Number.isFinite(h) || h < 0) { alert('Nombre invalide.'); return; }
    timerState.accumulated = Math.round(h * 3600);
    timerState.startedAt = null;
    saveTimerState();
    refreshTimerDisplay();
    renderDashboard();
}

// Enregistre la session puis l'ouvre : étape, catégorie et note se règlent là (la note va dans le journal du projet)
function stopTimer() {
    const secs = timerElapsed();
    if (secs <= 0) return;
    const p = getProject(timerState.projectId);
    if (!p) { alert('Le projet de ce chrono n\'existe plus : annule ce chrono.'); return; }
    if (secs < 60 && !confirm('Cette session dure moins d\'une minute. L\'enregistrer quand même ?')) return;

    const id = uid('s_');
    appData.sessions.unshift({
        id,
        projectId: p.id,
        date: timerState.sessionDate || todayLocal(),
        durationSeconds: secs,
        category: timerState.category || 'Production',
        ...(p.steps.some(st => st.id === timerState.stepId) ? { stepId: timerState.stepId } : {}),
        notes: timerState.notes || ''
    });
    commitChange();
    resetTimerState();
    openManualSessionModal(id);
    document.getElementById('manual-session-modal-title').innerText = 'Session enregistrée ✓ Une note ?';
    document.getElementById('manual-save-btn').innerText = 'Ajouter la note';
    document.getElementById('manual-cancel-btn').innerText = 'Fermer sans note';
}

function discardTimer() {
    if (!confirm('Supprimer ce chrono sans l\'enregistrer ?')) return;
    resetTimerState();
}

function resetTimerState() {
    timerState = { projectId: timerState.projectId, stepId: '', category: 'Production', notes: '', startedAt: null, accumulated: 0, sessionDate: '' };
    saveTimerState();
    refreshTimerDisplay();
    renderDashboard();
}

function quickStartTimer() {
    const projId = document.getElementById('quick-project-select').value;
    if (!projId) { alert('Choisis d\'abord un projet dans la liste.'); return; }
    startTimer(projId, { category: document.getElementById('quick-category').value.trim() || 'Production', stepId: document.getElementById('quick-step-id').value });
}

// Choix du projet : propose son étape en cours (modifiable) et la catégorie
function onQuickProjectChange() {
    const pid = document.getElementById('quick-project-select').value;
    const p = getProject(pid);
    document.getElementById('quick-extra').classList.toggle('hidden', !p);
    if (p) fillStepSelect('quick', pid, (currentStep(p) || {}).id);
}

/* ---------------------------------------------------------------------
   QUESTIONNAIRES : insérés dans le brief du projet (texte simple)
   --------------------------------------------------------------------- */
const QUESTIONNAIRES = {
    mariage: { label: 'Mariage', text: `QUESTIONNAIRE MARIAGE
1. Vision et univers
Date et lieu :
Ambiance (3 mots) :
Palette de couleurs :
Histoire du couple :
Inspirations / Pinterest :
2. Papeterie
Avant le jour J (save the date, faire-part, RSVP…) :
Le jour J (livrets, plan de table, menus, signalétique…) :
Après le jour J (remerciements) :
3. Technique
Quantités (foyers) et marge :
Textes et langues :
Formats, papiers, finitions :
4. Calendrier et budget
Planning d'envoi :
Budget global :` },
    affiche: { label: 'Affiche', text: `QUESTIONNAIRE AFFICHE
1. Message
Nom de l'événement / du produit :
Message principal :
Infos à afficher (date, lieu, site, QR code) :
2. Direction artistique
Style (illustré, photo, typo…) :
Couleurs et ton :
Logos obligatoires :
3. Formats
Formats print (A3, 40 × 60, A0…) :
Déclinaisons web (post, story, bannière) :
Imprimeur et contraintes :
4. Calendrier
Validation du BAT :
Lancement :` },
    logo: { label: 'Logo', text: `QUESTIONNAIRE LOGO
1. L'entreprise
Nom et activité :
Clients visés :
Valeurs (3 à 5 mots) :
2. Graphisme
Style (minimaliste, illustré, emblème…) :
Couleurs et typos aimées / à éviter :
Concurrents et inspirations :
3. Livrables
Déclinaisons (principal, secondaire, picto) :
Charte graphique :
Supports prévus :
4. Planning
Date de livraison :
Usages prévus (droits d'utilisation inclus) :` }
};

function insertQuestionnaire(pid, key) {
    const p = getProject(pid), q = QUESTIONNAIRES[key];
    if (!p || !q) return;
    p.description = [p.description, q.text].filter(Boolean).join('\n\n');
    briefJustAdded = `${pid}|${q.text.split('\n')[0]}`;
    commitChange();
}

// Fiches techniques à remplir seul après le RDV : « À décider » = vrais choix, « Règles » = repères solides.
// Chiffres : note « Règles de base par catégorie » (3/12/2026). Le gabarit de l'imprimeur prime toujours.
const FICHE_COMMUNE = {
    decide: ['Format fini (et ouvert si pli)', 'Gabarit de l’imprimeur reçu (fond perdu, sécurité, profil, PDF demandé)', 'Grille choisie', 'Niveaux de lecture, dans l’ordre', 'Polices et graisses retenues', 'Couleurs retenues', 'Épreuve prévue (imprimée, pliée ou montée)'],
    rules: ['Le gabarit de l’imprimeur prime sur tous les chiffres ci-dessous.', 'Sans gabarit : 3 mm de fond perdu, 5 mm de sécurité à l’intérieur.', 'Images à 300 ppp effectifs à la taille imprimée ; textes et traits fins en vectoriel.', 'Paragraphes : 45 à 70 caractères par ligne, interlignage 120 à 145 %.', 'Version écran : contraste 4,5:1 pour le texte courant, 3:1 pour le grand texte.', 'Faire valider cette version précise sur épreuve avant la production.']
};
const FICHES = {
    affiche: { label: 'Affiche',
        decide: ['Distance et temps de lecture', 'L’information qui doit rester en mémoire', 'Partie masquée par un cadre ou une fixation', 'Résolution demandée par l’imprimeur (grand format)'],
        rules: ['3 niveaux : accroche, information essentielle, détails.', '1 à 2 familles, 2 à 3 graisses au total.', 'Lecture à 2 m : capitale du titre d’environ 5 cm (≈ 200 pt).', 'Détails en 12 à 16 pt seulement s’ils se lisent de près (40 à 60 cm), sinon agrandir ou supprimer.', 'Accroche sur 1 à 2 lignes.', '2 à 3 couleurs, hors photographie.'],
        piege: 'Convaincante à l’écran, mais la date ou l’accroche disparaît à la vraie distance.' },
    flyer: { label: 'Flyer ou dépliant',
        decide: ['L’action attendue du lecteur', 'Où il trouvera le support', 'Recto-verso ou dépliant, et quel pli', 'Mentions, coordonnées ou dates obligatoires'],
        rules: ['3 niveaux : promesse, explication, action ; un seul appel à l’action prioritaire.', '1 à 2 familles, 2 à 3 graisses, mêmes styles sur chaque panneau.', 'Corps 10 à 12 pt ; 8 à 9 pt seulement pour des mentions secondaires testées.', 'Volet étroit : réécrire en blocs courts avant de réduire le corps.', 'Ne jamais distinguer des catégories par la couleur seule.', 'Dépliant roulé à 3 volets : le volet rentrant est plus étroit ; gabarit du façonnier et maquette papier pliée.', 'Vérifier recto et verso, format ouvert et fermé, orientation, QR code.'],
        piege: 'Pensé comme une page à plat : le pli coupe une information, ou le lecteur ouvre sur le mauvais panneau.' },
    carte: { label: 'Carte de visite',
        decide: ['Le moyen de contact à utiliser en premier', 'Remise en main propre ou libre-service', 'Papier et finitions', 'QR code : oui ou non'],
        rules: ['85 × 55 mm + 3 mm de fond perdu par côté (91 × 61 mm).', 'Informations à 3 mm minimum du trait de coupe ; pas de filet fin parallèle au bord.', '1 famille (2 au plus), 2 graisses.', 'Nom 11 à 14 pt, coordonnées 9 à 10 pt ; tester avant de descendre à 8 pt.', 'Interlignage du bloc contacts : 120 à 140 % ; l’e-mail tient sur une ligne.', 'Logo vectoriel ; dorure, gaufrage, vernis : vérifier les épaisseurs minimales.', 'QR code : garder sa marge blanche, le scanner sur épreuve, laisser une coordonnée lisible sans téléphone.'],
        piege: 'Réduire toutes les coordonnées pour tout faire tenir : mieux vaut en retirer une.' },
    fairepart: { label: 'Faire-part',
        decide: ['Noms, date, horaires, adresse et RSVP validés', 'Qui doit pouvoir le lire confortablement', 'Format d’enveloppe, pli et finitions imposés'],
        rules: ['3 niveaux : annonce, date et lieu, détails pratiques.', '2 familles au plus, 2 à 3 graisses ; écriture script réservée aux prénoms ou à une ligne courte.', 'Texte 10 à 12 pt, date et lieu 11 à 14 pt (lecture à 30-40 cm).', '2 à 3 couleurs, hors illustration ; jamais la date ni le RSVP en dorure seule sans épreuve.', 'Repérer les zones interdites autour du pli, de la découpe ou de la dorure.', 'Prototype à 100 %, plié et mis sous enveloppe : sens d’ouverture, ordre des faces, dates cohérentes.'],
        piege: 'Les informations pratiques dans la même écriture décorative que les prénoms.' },
    logo: { label: 'Logo et identité',
        decide: ['Les 3 usages prioritaires, dont le plus petit', 'Fonds, matériaux ou procédés imposés (broderie, gravure, tampon)', 'Éléments à garder reconnaissables sans couleur ni slogan', 'Compositions : principale et compacte'],
        rules: ['Taille minimale testée par version : symbole à 16, 24 et 32 px, signature à 20, 25 et 30 mm.', 'Zone de protection : 1 unité interne (hauteur d’une lettre) sur les 4 côtés.', '3 traitements : couleur, 1 couleur sombre, 1 couleur claire ; tient sans dégradé.', 'Identité : 1 à 2 familles, 2 à 3 graisses, 3 rôles (titre, texte, accent) ; vérifier accents et licences.', 'Palette : 1 à 2 couleurs principales, 1 accent, des neutres.', 'Master vectoriel : SVG pour le web, PDF vectoriel pour l’impression, PNG 256 et 512 px pour un avatar.', 'Procédés (broderie, gravure, tampon) : épaisseur minimale des traits et version simplifiée.'],
        piege: 'Valider le logo en grand sans jamais essayer le plus petit usage réel.' },
    couverture: { label: 'Pochette ou couverture',
        decide: ['Où elle doit convaincre : rayon, miniature en ligne, les deux', 'Fabricant ou éditeur qui fournit le gabarit définitif', 'Textes, codes, logos et finitions imposés', 'Livre : pagination définitive, papier, reliure'],
        rules: ['Partir du gabarit exact : 1re, dos, 4e, plus rabats ou zones de collage.', 'Ne jamais reprendre le fond perdu d’un autre fournisseur (KDP : 3,2 mm).', 'Zones de sécurité propres au dos, aux plis et au code-barres (KDP : texte sur le dos dès 79 pages).', 'Face avant : 2 à 3 niveaux ; tester à taille réelle puis à 120 px de large.', 'Titre sur image : contraste vérifié sur toutes les zones traversées.', '4e de couverture : 10 à 12 pt ; couper le résumé avant de réduire le texte.', '2 épreuves : maquette papier montée et vignette écran.'],
        piege: 'Finir la face avant sans connaître le dos, les plis et la place du code-barres.' }
};
// withCommon = false : le tronc commun est déjà dans le brief (2e fiche du même projet), on ne le répète pas
function ficheText(key, withCommon = true) {
    const f = FICHES[key], decide = [...(withCommon ? FICHE_COMMUNE.decide : []), ...f.decide], rules = [...(withCommon ? FICHE_COMMUNE.rules : []), ...f.rules];
    return `FICHE TECHNIQUE ${f.label.toUpperCase()}\nÀ décider\n${decide.map(d => d + ' :').join('\n')}\nRègles\n${rules.map(r => '• ' + r).join('\n')}\nPiège : ${f.piege}`;
}
function insertFiche(pid, key) {
    const p = getProject(pid);
    if (!p || !FICHES[key]) return;
    const t = ficheText(key, !(p.description || '').includes('FICHE TECHNIQUE'));
    p.description = [p.description, t].filter(Boolean).join('\n\n');
    briefJustAdded = `${pid}|${t.split('\n')[0]}`;
    commitChange();
}
function saveBrief(pid, value) {
    const p = getProject(pid);
    if (!p) return;
    p.description = value.trim();
    commitChange({ skipDetail: true });
}

/* ---------------------------------------------------------------------
   JOURNAL DU PROJET : notes libres (project.journal), notes de RDV (rdvNotes)
   et notes de session, réunies dans une seule chronologie
   --------------------------------------------------------------------- */
function journalEntries(p) {
    return [
        ...p.journal.map(j => ({ kind: 'note', at: j.at || '', j })),
        ...rdvList.filter(r => rdvProjectId(r) === p.id).map(r => ({ kind: 'rdv', at: r.s, r })),
        ...projectSessions(p.id).filter(s => (s.notes || '').trim()).map(s => ({ kind: 'session', at: s.date || '', s }))
    ].sort((a, b) => b.at.localeCompare(a.at));
}

function journalEditHtml(pid, key, text, placeholder) {
    return `<form data-submit="saveJournalEdit" data-id="${escapeHtml(pid)}" data-arg="${escapeHtml(key)}" class="grid gap-2">
        <textarea name="text" rows="${Math.min(16, Math.max(4, text.split('\n').length + 1))}" class="field" placeholder="${escapeHtml(placeholder)}" aria-label="${escapeHtml(placeholder)}">${escapeHtml(text)}</textarea>
        <span class="flex gap-2"><button type="submit" class="btn btn-sm btn-primary">Enregistrer</button><button type="button" data-action="cancelJournalEdit" class="btn btn-sm">Annuler</button></span>
    </form>`;
}

function journalEntryHtml(p, e) {
    const pid = escapeHtml(p.id);
    if (e.kind === 'note') {
        const key = 'note:' + e.j.id;
        return `<div class="journal-entry">
            <div class="journal-head"><span class="journal-kind">Note</span><span class="muted">${e.at ? escapeHtml(formatDateShort(e.at.slice(0, 10))) : 'Ancien carnet'}</span>
                ${editingJournal === key ? '' : `<span class="ml-auto flex gap-3"><button type="button" data-action="editJournal" data-id="${escapeHtml(key)}" class="link">Modifier</button><button type="button" data-action="deleteJournal" data-id="${pid}" data-arg="${escapeHtml(e.j.id)}" class="link link-danger">Supprimer</button></span>`}</div>
            ${editingJournal === key ? journalEditHtml(p.id, key, e.j.text, 'Note') : `<p class="m-0 whitespace-pre-line">${escapeHtml(e.j.text)}</p>`}
        </div>`;
    }
    if (e.kind === 'rdv') {
        const r = e.r, key = 'rdv:' + r.id, note = appData.rdvNotes[r.id] || '';
        const docs = (r.docs || []).map(d => { const u = safeUrl(d.u); return u ? `<a href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer" class="underline font-semibold">${escapeHtml(d.n || 'Document')}</a>` : ''; }).filter(Boolean).join(' · ');
        return `<div class="journal-entry" id="rdv-${escapeHtml(r.id)}">
            <div class="journal-head"><span class="journal-kind journal-rdv">RDV</span><strong>${escapeHtml(r.t)}</strong>
                <span class="muted">${escapeHtml(formatDateShort(r.s.slice(0, 10)))} · ${escapeHtml(rdvTime(r))}${r.loc ? ' · ' + escapeHtml(r.loc) : ''}</span>
                <span class="ml-auto flex gap-3"><button type="button" data-action="copyRdvLink" data-id="${escapeHtml(r.id)}" class="link">Copier le lien</button><button type="button" data-action="unlinkRdv" data-id="${escapeHtml(r.id)}" class="link">Détacher</button></span></div>
            ${r.d ? `<p class="m-0 text-sm muted whitespace-pre-line line-clamp-6">${escapeHtml(r.d)}</p>` : ''}
            ${docs ? `<p class="m-0 text-sm">${docs}</p>` : ''}
            ${editingJournal === key ? journalEditHtml(p.id, key, note, 'Notes de réunion')
                : `${note ? `<p class="m-0 whitespace-pre-line">${escapeHtml(note)}</p>` : ''}<span class="flex flex-wrap gap-2">${r.s.slice(0, 10) >= todayLocal() && !(timerState.startedAt && timerState.projectId === p.id) ? `<button type="button" data-action="startRdv" data-id="${escapeHtml(r.id)}" class="btn btn-sm btn-primary"><i data-lucide="play" aria-hidden="true"></i> Démarrer le RDV</button>` : ''}<button type="button" data-action="editJournal" data-id="${escapeHtml(key)}" class="btn btn-sm">${note ? 'Modifier la note' : 'Écrire la note'}</button></span>`}
        </div>`;
    }
    const s = e.s;
    return `<div class="journal-entry">
        <div class="journal-head"><span class="journal-kind journal-session">Session</span><span class="muted">${escapeHtml(formatDateShort(s.date))} · ${formatHours(Number(s.durationSeconds) || 0)}${sessionKind(s) ? ' · ' + escapeHtml(sessionKind(s)) : ''}</span>
            <span class="ml-auto"><button type="button" data-action="editSession" data-id="${escapeHtml(s.id)}" class="link">Modifier</button></span></div>
        <p class="m-0 whitespace-pre-line">${escapeHtml(s.notes)}</p>
    </div>`;
}

function journalHtml(p) {
    const list = journalEntries(p);
    const free = rdvLinkable().filter(r => rdvProjectId(r) !== p.id).sort((a, b) => b.s.localeCompare(a.s));
    const attach = free.length ? `<select data-change="attachRdv" data-id="${escapeHtml(p.id)}" data-with-value class="field field-inline min-h-[40px] py-1" aria-label="Rattacher un rendez-vous à ce projet"><option value="">Rattacher un RDV…</option>${free.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(formatDateShort(r.s.slice(0, 10)) + ' · ' + rdvTitle(r))}${rdvProjectId(r) ? ' (déjà sur ' + escapeHtml(getProject(rdvProjectId(r)).name) + ')' : ''}</option>`).join('')}</select>` : '';
    return `<section class="sheet-section">
        <h4 class="sheet-section-title">Journal ${list.length ? `<span class="muted">· ${list.length}</span>` : ''}</h4>
        <form data-submit="addJournal" data-id="${escapeHtml(p.id)}" class="grid gap-2">
            <textarea name="text" rows="2" class="field" placeholder="Une décision, un appel, une idée…" aria-label="Nouvelle note du journal"></textarea>
            <span class="flex flex-wrap gap-2 items-center"><button type="submit" class="btn btn-sm"><i data-lucide="plus" aria-hidden="true"></i> Ajouter au journal</button>${attach}</span>
        </form>
        <div class="journal">${list.map(e => journalEntryHtml(p, e)).join('') || '<p class="hint m-0">Les notes de RDV, de séance et tes notes libres arriveront ici, de la plus récente à la plus ancienne.</p>'}</div>
    </section>`;
}

function addJournal(e, pid) {
    e.preventDefault();
    const p = getProject(pid), text = e.target.text.value.trim();
    if (!p || !text) return;
    p.journal.push({ id: uid('j_'), at: new Date().toISOString(), text });
    commitChange();
}
function editJournal(key) { editingJournal = key; refreshProjectDetailIfOpen(); document.querySelector('#project-detail-modal form[data-submit="saveJournalEdit"] textarea')?.focus(); }
function cancelJournalEdit() { editingJournal = ''; refreshProjectDetailIfOpen(); }
function saveJournalEdit(e, pid, key) {
    e.preventDefault();
    const text = e.target.text.value.trim();
    const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'rdv') { if (text) appData.rdvNotes[id] = text; else delete appData.rdvNotes[id]; }
    else {
        const j = (getProject(pid) || { journal: [] }).journal.find(x => x.id === id);
        if (!j) return;
        if (!text) { alert('Note vide : utilise plutôt « Supprimer ».'); return; }
        j.text = text;
    }
    editingJournal = '';
    commitChange();
}
function deleteJournal(pid, jid) {
    const p = getProject(pid);
    if (!p || !confirm('Supprimer cette note du journal ?')) return;
    p.journal = p.journal.filter(j => j.id !== jid);
    commitChange();
}

/* ---------------------------------------------------------------------
   CONDENSÉ : la fiche projet en quelques lignes, prête à copier
   (réponses remplies seulement : pas de questions vides, pas de règles)
   --------------------------------------------------------------------- */
const isHeading = l => /^\d+\. /.test(l) || (/^[^a-zà-ÿ]+$/.test(l) && /[A-Z]/.test(l));
function condensedBrief(text) {
    const kept = (text || '').split('\n').map(l => l.trim()).filter(l => l && !/:\s*$/.test(l) && !l.startsWith('• ')
        && !/^(À décider|Règles)$/.test(l) && !/^Piège :/.test(l));
    return kept.filter((l, i) => !isHeading(l) || (kept[i + 1] && !isHeading(kept[i + 1]))).join('\n');
}
function condenseText(p) {
    const c = getClient(p.clientId), today = todayLocal();
    const done = p.steps.filter(s => s.done).length;
    const next = p.steps.filter(s => !s.done).slice(0, 3).map(s => `- ${s.label}${s.date ? ' (' + formatDateShort(s.date) + ')' : ''}`);
    const rdv = rdvList.filter(r => rdvProjectId(r) === p.id && r.s.slice(0, 10) >= today).sort((a, b) => a.s.localeCompare(b.s))[0];
    const recent = journalEntries(p).slice(0, 3).map(e => {
        const t = e.kind === 'note' ? e.j.text : e.kind === 'rdv' ? `RDV ${e.r.t} : ${appData.rdvNotes[e.r.id] || 'pas de note'}` : e.s.notes;
        const one = t.replace(/\s+/g, ' ').trim();
        return `- ${e.at ? formatDateShort(e.at.slice(0, 10)) + ' : ' : ''}${one.length > 140 ? one.slice(0, 140) + '…' : one}`;
    });
    const brief = condensedBrief(p.description);
    return [
        `${p.name.toUpperCase()}${p.fictif ? ' (entraînement)' : ''}`,
        `${clientName(c)} · ${p.status} · ${typesLabel(p)}`,
        [p.price ? `Forfait ${formatEuroRound(p.price)}` : '', `${formatHours(projectSecs(p.id))} passées`, p.deadline ? `deadline ${formatDateShort(p.deadline)}` : ''].filter(Boolean).join(' · '),
        rdv ? `Prochain RDV : ${formatDateShort(rdv.s.slice(0, 10))} ${rdvTime(rdv)}` : '',
        brief ? `\nBRIEF\n${brief}` : '',
        p.steps.length ? `\nÉTAPES ${done}/${p.steps.length}${next.length ? '\n' + next.join('\n') : ''}` : '',
        recent.length ? `\nDERNIÈRES NOTES\n${recent.join('\n')}` : ''
    ].filter(Boolean).join('\n');
}
function openCondense(pid) {
    const p = getProject(pid);
    if (!p) return;
    document.getElementById('condense-text').textContent = condenseText(p);
    openModal('condense-modal');
}
async function copyCondense() {
    const t = document.getElementById('condense-text').textContent;
    try { await navigator.clipboard.writeText(t); alert('Condensé copié.'); } catch (e) { prompt('Copie ce texte :', t); }
}

// Mode RDV : chrono lancé (catégorie « Rendez-vous client »), fiche ouverte, note du RDV prête à écrire
function startRdv(id) {
    const r = rdvList.find(x => x.id === id);
    const pid = r && rdvProjectId(r);
    if (!pid) { alert('Rattache d\'abord ce rendez-vous à un projet.'); return; }
    if (!startTimer(pid, { category: 'Rendez-vous client' })) return;
    editingJournal = 'rdv:' + id;
    openRdv(id);
}

/* ---------------------------------------------------------------------
   HISTORIQUE DES SESSIONS
   --------------------------------------------------------------------- */
function openSessionsModal() { renderSessions(); openModal('sessions-modal'); }

function clearSessionFilters() {
    document.getElementById('sessions-filter-month').value = '';
    document.getElementById('sessions-filter-project').value = '';
    renderSessions();
}

function renderSessions() {
    const tbody = document.getElementById('sessions-table-body');
    const month = document.getElementById('sessions-filter-month').value;
    const proj = document.getElementById('sessions-filter-project').value;
    const list = sortedSessions(appData.sessions.filter(s =>
        (!month || (s.date || '').startsWith(month)) && (!proj || s.projectId === proj || (proj === 'fictif' && !isReal(getProject(s.projectId))))));
    const real = list.filter(s => isReal(getProject(s.projectId))), train = sumSecs(list) - sumSecs(real);

    document.getElementById('sessions-total').innerText = !list.length ? ''
        : proj === 'fictif' ? `${list.length} session(s) d'entraînement · ${formatHours(train)}`
        : `${real.length} session(s) · ${formatHours(sumSecs(real))} au total${train ? ` (+ ${formatHours(train)} d'entraînement, hors total)` : ''}`;

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="empty">${appData.sessions.length ? 'Aucune session pour ces filtres.' : 'Aucune session enregistrée. Lancez le chrono ou ajoutez une session manuelle.'}</td></tr>`;
        return;
    }
    tbody.innerHTML = list.map(s => {
        const p = getProject(s.projectId);
        return `
            <tr>
                <td class="whitespace-nowrap font-semibold">${escapeHtml(formatDateFr(s.date))}</td>
                <td class="t-num text-right sm:hidden">${formatHours(Number(s.durationSeconds) || 0)}</td>
                <td class="t-wide">${p ? `<button type="button" class="link text-left py-0" data-action="openProjectDetailModal" data-id="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button> ${fictifTag(p)}` : '<span class="err">Projet supprimé</span>'}</td>
                <td class="t-wide muted">${escapeHtml(sessionKind(s))}</td>
                <td class="t-num hidden sm:table-cell">${formatHours(Number(s.durationSeconds) || 0)}</td>
                <td class="t-wide">${escapeHtml(s.notes || '')}</td>
                <td class="t-actions text-right whitespace-nowrap">
                    <button type="button" data-action="editSession" data-id="${escapeHtml(s.id)}" class="link">Éditer</button>
                    <button type="button" data-action="deleteSession" data-id="${escapeHtml(s.id)}" class="link link-danger ml-3">Supprimer</button>
                </td>
            </tr>`;
    }).join('');
}

function deleteSession(id) {
    if (!confirm('Supprimer cette session ?')) return;
    appData.sessions = appData.sessions.filter(x => x.id !== id);
    commitChange();
}

function openManualSessionModal(sessionId = null) {
    populateSelects();
    document.getElementById('manual-save-btn').innerText = 'Enregistrer';
    document.getElementById('manual-cancel-btn').innerText = 'Annuler';
    if (sessionId) {
        const s = appData.sessions.find(item => item.id === sessionId);
        if (!s) return;
        document.getElementById('manual-session-modal-title').innerText = 'Éditer la session';
        document.getElementById('manual-session-id').value = s.id;
        document.getElementById('manual-project-id').value = s.projectId;
        fillStepSelect('manual', s.projectId, s.stepId);
        document.getElementById('manual-date').value = s.date;
        document.getElementById('manual-hours').value = ((Number(s.durationSeconds) || 0) / 3600).toFixed(2);
        document.getElementById('manual-category').value = s.category || '';
        document.getElementById('manual-notes').value = s.notes || '';
    } else {
        document.getElementById('manual-session-modal-title').innerText = 'Ajouter une session manuelle';
        document.getElementById('manual-session-form').reset();
        document.getElementById('manual-session-id').value = '';
        document.getElementById('manual-date').value = todayLocal();
        fillStepSelect('manual', '', '');
    }
    openModal('manual-session-modal');
}

function onManualProjectChange() { fillStepSelect('manual', document.getElementById('manual-project-id').value, ''); }

function editSession(id) { openManualSessionModal(id); }

function saveManualSession(e) {
    e.preventDefault();
    const id = document.getElementById('manual-session-id').value;
    const hours = parseFloat(String(document.getElementById('manual-hours').value).replace(',', '.')) || 0;
    if (hours <= 0) { alert('La durée doit être supérieure à 0.'); return; }

    const stepId = document.getElementById('manual-step-id').value;
    const sessionData = {
        id: id || uid('s_'),
        projectId: document.getElementById('manual-project-id').value,
        ...(stepId ? { stepId } : {}),
        date: document.getElementById('manual-date').value,
        durationSeconds: Math.round(hours * 3600),
        category: document.getElementById('manual-category').value.trim() || 'Production',
        notes: document.getElementById('manual-notes').value.trim()
    };
    const index = id ? appData.sessions.findIndex(s => s.id === id) : -1;
    if (index !== -1) appData.sessions[index] = sessionData;
    else appData.sessions.unshift(sessionData);

    commitChange();
    closeModal('manual-session-modal');
}

/* ---------------------------------------------------------------------
   FICHE PROJET (étapes, liens, notes, sessions)
   --------------------------------------------------------------------- */
function refreshProjectDetailIfOpen() {
    const modal = document.getElementById('project-detail-modal');
    if (modal.classList.contains('hidden') || !openProjectDetailId) return;
    if (!getProject(openProjectDetailId)) { closeModal('project-detail-modal'); return; }
    const scroller = document.getElementById('project-detail-scroll');
    const top = scroller.scrollTop;
    renderProjectDetail(openProjectDetailId);
    scroller.scrollTop = top;
}

function openProjectDetailModal(projectId) {
    if (!getProject(projectId)) return;
    const wasOpen = openProjectDetailId === projectId && !document.getElementById('project-detail-modal').classList.contains('hidden');
    openProjectDetailId = projectId;
    renderProjectDetail(projectId);
    if (!wasOpen) document.getElementById('project-detail-scroll').scrollTop = 0;
    openModal('project-detail-modal');
}

function renderProjectDetail(projectId) {
    const p = getProject(projectId);
    const pid = escapeHtml(p.id);
    const client = getClient(p.clientId);
    const projSessions = sortedSessions(projectSessions(p.id));
    const totalSecs = sumSecs(projSessions);
    const hours = totalSecs / 3600;
    const rate = Number(p.hourlyRate) || 0;
    const pct = budgetPct(p);
    const { total, done } = stepsProgress(p);
    const invoice = safeUrl(p.invoiceUrl);

    document.getElementById('modal-project-title').innerText = p.name;
    document.getElementById('detail-edit-btn').dataset.id = p.id;
    document.getElementById('detail-condense-btn').dataset.id = p.id;

    const stepsHtml = stepsListHtml(p, projSessions);

    const linksHtml = p.links.length ? p.links.map(l => {
        const url = safeUrl(l.url);
        return `
            <div class="flex items-center gap-2 py-1">
                <i data-lucide="link" class="w-4 h-4 text-[#150C1B] shrink-0" aria-hidden="true"></i>
                ${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="underline font-semibold truncate">${escapeHtml(l.label || url)}</a>` : `<span>${escapeHtml(l.label)}</span>`}
                <button type="button" data-action="deleteLink" data-id="${pid}" data-arg="${escapeHtml(l.id)}" class="btn btn-icon btn-ghost btn-sm btn-danger ml-auto" aria-label="Supprimer le lien"><i data-lucide="x" aria-hidden="true"></i></button>
            </div>`;
    }).join('') : '<p class="hint m-0">Aucun lien (Drive, WeTransfer, Canva, Pinterest…).</p>';

    const sessionRows = projSessions.length === 0
        ? `<tr><td colspan="4" class="empty">Aucune session enregistrée pour ce projet.</td></tr>`
        : projSessions.map(s => `
            <tr>
                <td class="whitespace-nowrap font-semibold">${escapeHtml(formatDateFr(s.date))}</td>
                <td class="t-num text-right">${formatHours(Number(s.durationSeconds) || 0)}</td>
                <td class="t-wide muted">${escapeHtml(sessionKind(s))}</td>
                <td class="t-actions text-right whitespace-nowrap">
                    <button type="button" data-action="editSession" data-id="${escapeHtml(s.id)}" class="link">Éditer</button>
                    <button type="button" data-action="deleteSession" data-id="${escapeHtml(s.id)}" class="link link-danger ml-3">Supprimer</button>
                </td>
            </tr>`).join('');

    const budgetCls = pct === null ? '' : pct > 100 ? 'over' : pct >= 80 ? 'warn' : '';
    document.getElementById('modal-project-content').innerHTML = `
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">${statusBadge(p.status)}${fictifTag(p)} <span class="muted text-sm font-semibold">${escapeHtml(typesLabel(p))}</span> ${p.deadline ? deadlineBadge(p) : ''}</div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div class="panel pb grid gap-2 content-start text-[15px] bg-[#F7F1E9]">
                <p class="m-0"><span class="label inline">Client</span><br>${client ? escapeHtml(clientName(client)) + (client.company ? ' · ' + escapeHtml(client.company) : '') : 'Inconnu'}</p>
                ${client && (client.email || client.phone) ? `<p class="m-0 text-sm">${client.email ? `<a class="underline" href="mailto:${escapeHtml(client.email)}">${escapeHtml(client.email)}</a>` : ''}${client.email && client.phone ? ' · ' : ''}${client.phone ? `<a class="underline" href="tel:${escapeHtml(client.phone.replace(/\s/g, ''))}">${escapeHtml(client.phone)}</a>${whatsappHtml(client, p.name)}` : ''}</p>` : ''}
            </div>
            <div class="panel pb grid gap-3 content-start text-[15px] bg-[#F7F1E9]">
                <div class="flex items-baseline gap-3 flex-wrap"><span class="num text-[40px] leading-none">${formatHours(totalSecs)}</span><span class="muted text-sm">${rate ? `${formatEuro(hours * rate)} à ${rate} €/h` : 'passées sur ce projet'}</span></div>
                ${pct !== null ? `
                    <div class="grid gap-1">
                        <p class="m-0 text-sm font-semibold">Budget : ${escapeHtml(p.hourBudget)} h · ${pct} % utilisé${pct > 100 ? ' (dépassé)' : ''}</p>
                        <div class="bar"><div class="fill ${budgetCls}" data-pct="${pct}"></div></div>
                    </div>` : ''}
                ${Number(p.price) > 0 ? `<p class="m-0 text-sm"><strong>Forfait :</strong> ${formatEuroRound(p.price)} → <strong class="${hours > 0 && p.price / hours < rate ? 'text-[#A12950]' : 'text-[#150C1B]'}">${hours > 0 ? formatEuroRound(p.price / hours) + '/h réels' : 'pas encore de temps'}</strong>${rate ? ` (visé : ${rate} €/h)` : ''}</p>` : ''}
                <div class="flex flex-wrap gap-2 pt-1">
                    <button type="button" data-action="startTimerForProject" data-id="${pid}" class="btn btn-primary"><i data-lucide="play" aria-hidden="true"></i> Lancer le chrono</button>
                    <button type="button" data-action="openManualSessionForProject" data-id="${pid}" class="btn"><i data-lucide="plus" aria-hidden="true"></i> Session</button>
                </div>
            </div>
        </div>

        ${billingHtml(p, hours, rate, invoice)}

        ${briefHtml(p)}

        <section class="sheet-section">
            <h4 class="sheet-section-title">Étapes ${total ? `<span class="muted">· ${done}/${total}</span>` : ''}</h4>
            ${total ? `<div class="bar"><div class="fill" data-pct="${Math.round((done / total) * 100)}"></div></div>` : ''}
            ${stepsHtml}
        </section>

        ${journalHtml(p)}

        <details class="sheet-section content-start fold" data-fold="links" ${foldOpen.has('links') ? 'open' : ''}>
                <summary class="sheet-section-title">Liens & fichiers${p.links.length ? ` · ${p.links.length}` : ''}</summary>
                <div>${linksHtml}</div>
                <form data-submit="addLink" data-id="${pid}" class="flex flex-wrap gap-2">
                    <input type="text" name="label" placeholder="Nom (ex : Moodboard)" aria-label="Nom du lien" class="field flex-1 min-w-[120px]">
                    <input type="url" name="url" required placeholder="https://…" aria-label="Adresse du lien" class="field flex-1 min-w-[160px]">
                    <button type="submit" class="btn">Ajouter</button>
                </form>
        </details>

        <details class="sheet-section fold" data-fold="sessions" ${foldOpen.has('sessions') ? 'open' : ''}>
            <summary class="sheet-section-title">Sessions de travail${projSessions.length ? ` · ${projSessions.length}` : ''}</summary>
            <div class="table-wrap">
                <table class="table table-stack">
                    <thead><tr><th>Date</th><th>Durée</th><th>Catégorie · étape</th><th class="text-right">Actions</th></tr></thead>
                    <tbody>${sessionRows}</tbody>
                </table>
            </div>
        </details>

        <div class="sheet-section justify-items-start">
            <button type="button" data-action="deleteProject" data-id="${pid}" class="btn btn-danger"><i data-lucide="trash-2" aria-hidden="true"></i> Supprimer ce projet</button>
        </div>`;
    refreshIcons();
}

function startTimerForProject(pid) { startTimer(pid); }

// Sections repliées de la fiche : on garde leur état quand la fiche se redessine
const foldOpen = new Set();
document.addEventListener('toggle', (e) => {
    const k = e.target.dataset && e.target.dataset.fold;
    if (k) { if (e.target.open) foldOpen.add(k); else foldOpen.delete(k); }
}, true);

// Facturation : acompte, solde, lien du devis ou de la facture
function billingHtml(p, hours, rate, invoice) {
    const pid = escapeHtml(p.id);
    const price = Number(p.price) || 0;
    const deposit = Math.round(price * DEPOSIT_PCT) / 100;
    const sum = price > 0
        ? `Forfait ${formatEuroRound(price)} : acompte ${DEPOSIT_PCT} % = <strong>${formatEuroRound(deposit)}</strong>, solde = <strong>${formatEuroRound(price - deposit)}</strong>.`
        : `Pas de forfait : facturé à l'heure, soit <strong>${formatEuroRound(hours * rate)}</strong> à ce jour (${rate} €/h). Ajoute un forfait avec « Éditer » pour calculer l'acompte.`;
    const paid = (kind, label) => {
        const at = p[kind + 'PaidAt'];
        return `<label><input type="checkbox" class="check" data-change="setPaid" data-id="${pid}" data-arg="${kind}" ${at ? 'checked' : ''}> ${label}${at ? ` <span class="muted text-sm">(${escapeHtml(formatDateShort(at))})</span>` : ''}</label>`;
    };
    return `<section class="sheet-section">
        <h4 class="sheet-section-title">Facturation</h4>
        <p class="m-0 text-[15px]">${sum}</p>
        <div class="pay-row">${paid('deposit', 'Acompte reçu')}${paid('balance', 'Solde reçu')}</div>
        <p class="hint m-0">« Livré » = fichiers envoyés, solde attendu. Quand tu coches « Solde reçu », le projet passe en « Terminé · payé ».</p>
        ${invoice ? `<a href="${escapeHtml(invoice)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm justify-self-start"><i data-lucide="receipt" aria-hidden="true"></i> Ouvrir le devis / la facture</a>` : '<p class="hint m-0">Pas de lien devis / facture : ajoute-le avec « Éditer ».</p>'}
    </section>`;
}

function setPaid(pid, kind, checked) {
    const p = getProject(pid);
    if (!p || !['deposit', 'balance'].includes(kind)) return;
    p[kind + 'PaidAt'] = checked ? todayLocal() : '';
    if (kind === 'balance' && checked && p.status === 'Livré') { p.status = 'Terminé'; p.statusChangedAt = new Date().toISOString(); }
    commitChange();
}

// Le Brief reste un seul texte (p.description), affiché en blocs : notes libres, puis un bloc repliable
// par questionnaire ou fiche. Les règles d'une fiche sont en lecture seule, hors du champ à remplir.
const BRIEF_HEAD = /^(QUESTIONNAIRE|FICHE TECHNIQUE) /;
function briefSections(text) {
    const secs = [{ head: '', lines: [] }];
    (text || '').split('\n').forEach(l => BRIEF_HEAD.test(l.trim()) ? secs.push({ head: l.trim(), lines: [] }) : secs[secs.length - 1].lines.push(l));
    return secs.map(x => {
        const r = x.head.startsWith('FICHE') ? x.lines.findIndex(l => l.trim() === 'Règles') : -1;
        return { head: x.head, body: (r < 0 ? x.lines : x.lines.slice(0, r)).join('\n').trim(), rules: r < 0 ? [] : x.lines.slice(r).map(l => l.trim()).filter(Boolean) };
    });
}
function joinBrief(secs) {
    return secs.map(x => [x.head, x.body, ...x.rules].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
}
function saveBriefPart(pid, i, value) {
    const p = getProject(pid);
    if (!p) return;
    const secs = briefSections(p.description);
    if (!secs[i]) return;
    secs[i].body = value.trim();
    p.description = joinBrief(secs);
    const c = document.querySelector(`[data-change="saveBriefPart"][data-id="${CSS.escape(pid)}"][data-arg="${i}"]`)?.parentElement.querySelector('.brief-count');
    if (c) c.textContent = briefCount(secs[i].body);
    commitChange({ skipDetail: true });
}
let briefJustAdded = '';
function briefCount(body) {
    const q = body.split('\n').filter(l => l.includes(':')), n = q.filter(l => !/:\s*$/.test(l)).length;
    return q.length ? `${n}/${q.length} rempli${n > 1 ? 's' : ''}` : '';
}
function briefRows(text) { return Math.min(24, Math.max(3, text.split('\n').reduce((n, l) => n + Math.ceil((l.length || 1) / 55), 1))); }
function briefHtml(p) {
    const pid = escapeHtml(p.id), text = p.description || '';
    const qs = p.types.filter(t => QUESTIONNAIRES[t] && !text.includes(QUESTIONNAIRES[t].text.split('\n')[0]));
    const secs = briefSections(text);
    const blocks = secs.map((x, i) => {
        if (!x.head) return `<textarea id="brief-${pid}" data-change="saveBriefPart" data-id="${pid}" data-arg="0" rows="${briefRows(x.body)}" class="field" aria-label="Notes libres du brief" placeholder="Ce que veut le client, ses contraintes, en quelques mots…">${escapeHtml(x.body)}</textarea>`;
        const key = `${p.id}|${x.head}`;
        const open = briefJustAdded ? briefJustAdded === key : document.querySelector(`details[data-brief-sec="${CSS.escape(key)}"]`)?.open;
        const title = x.head.charAt(0) + x.head.slice(1).toLowerCase();
        return `<details class="brief-block" data-brief-sec="${escapeHtml(key)}" ${open ? 'open' : ''}>
            <summary class="brief-summary"><span>${escapeHtml(title)}</span><span class="brief-count">${briefCount(x.body)}</span></summary>
            <textarea data-change="saveBriefPart" data-id="${pid}" data-arg="${i}" rows="${briefRows(x.body)}" class="field" aria-label="${escapeHtml(title)}">${escapeHtml(x.body)}</textarea>
            ${x.rules.length ? `<details class="brief-rules"><summary>Règles à garder en tête (${x.rules.filter(l => l.startsWith('• ')).length})</summary><ul>${x.rules.filter(l => l !== 'Règles').map(l => `<li>${escapeHtml(l.replace(/^• /, ''))}</li>`).join('')}</ul></details>` : ''}
        </details>`;
    });
    briefJustAdded = '';
    return `<section class="sheet-section">
        <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="sheet-section-title"><label for="brief-${pid}">Brief</label></h4>
            <span class="flex flex-wrap gap-2">${qs.map(t => `<button type="button" data-action="insertQuestionnaire" data-id="${pid}" data-arg="${t}" class="btn btn-sm"><i data-lucide="list-checks" aria-hidden="true"></i> Questionnaire ${escapeHtml(QUESTIONNAIRES[t].label)}</button>`).join('')}
                <select data-change="insertFiche" data-id="${pid}" data-with-value class="field field-inline min-h-[40px] py-1" aria-label="Ajouter une fiche technique au brief"><option value="">Fiche technique…</option>${Object.entries(FICHES).map(([k, f]) => `<option value="${k}">${escapeHtml(f.label)}</option>`).join('')}</select></span>
        </div>
        ${blocks.join('')}
    </section>`;
}

// Type d'une étape : celui qu'elle porte s'il est encore coché, sinon le premier type du projet
function stepType(p, s) { return p.types.includes(s.type) ? s.type : p.types[0]; }

function stepsListHtml(p, projSessions) {
    const pid = escapeHtml(p.id);
    const grouped = p.types.length > 1;
    const rows = p.types.map(t => {
        const steps = p.steps.filter(s => stepType(p, s) === t);
        return `${grouped ? `<div class="step-group" data-step-group="${t}">${escapeHtml(typeLabel(t))}</div>` : ''}
            ${steps.map(s => {
                const sid = escapeHtml(s.id);
                const late = !s.done && s.date && s.date < todayLocal();
                const stepSecs = sumSecs(projSessions.filter(x => x.stepId === s.id));
                return `
                <div class="step-tile" data-step-row="${sid}">
                    <button type="button" class="drag-handle" data-drag-step data-id="${pid}" data-arg="${sid}" aria-label="Déplacer l'étape ${escapeHtml(s.label)} (flèches haut et bas)"><i data-lucide="grip-vertical" aria-hidden="true"></i></button>
                    <input type="checkbox" ${s.done ? 'checked' : ''} data-change="toggleStep" data-id="${pid}" data-arg="${sid}" class="check" aria-label="Étape faite : ${escapeHtml(s.label)}">
                    <input type="text" value="${escapeHtml(s.label)}" data-change="renameStep" data-id="${pid}" data-arg="${sid}" aria-label="Nom de l'étape" class="field flex-1 min-w-[140px] min-h-[40px] py-1 bg-transparent border-transparent hover:border-[#150C1B]/40 ${s.done ? 'line-through text-[#4D3C58]' : 'font-semibold'}">
                    ${stepSecs ? `<span class="t-num muted text-sm whitespace-nowrap" title="Temps passé sur cette étape">${formatHours(stepSecs)}</span>` : ''}
                    <input type="date" value="${escapeHtml(s.date || '')}" data-change="setStepDate" data-id="${pid}" data-arg="${sid}" aria-label="Date de l'étape" class="field field-inline min-h-[40px] py-1 text-[15px] ${late ? 'border-[#A12950] text-[#A12950]' : ''}">
                    <button type="button" data-action="deleteStep" data-id="${pid}" data-arg="${sid}" class="btn btn-icon btn-ghost btn-sm btn-danger" aria-label="Supprimer l'étape"><i data-lucide="trash-2" aria-hidden="true"></i></button>
                </div>`;
            }).join('')}
            <button type="button" data-action="addStep" data-id="${pid}" data-arg="${t}" class="link justify-self-start step-add"><i data-lucide="plus" aria-hidden="true"></i> Étape${grouped ? ' ' + escapeHtml(typeLabel(t)) : ''}</button>`;
    }).join('');
    return `<div class="steps" data-steps="${pid}">${rows}</div>`;
}

function openManualSessionForProject(projectId) {
    openManualSessionModal();
    document.getElementById('manual-project-id').value = projectId;
    onManualProjectChange();
}

// Étapes
function findStep(pid, sid) { const p = getProject(pid); return p ? { p, s: p.steps.find(x => x.id === sid) } : {}; }
function toggleStep(pid, sid, checked) { const { s } = findStep(pid, sid); if (!s) return; s.done = checked; commitChange(); }
function renameStep(pid, sid, label) { const { s } = findStep(pid, sid); if (!s || !label.trim()) return; s.label = label.trim(); commitChange({ skipDetail: true }); }
function setStepDate(pid, sid, date) { const { s } = findStep(pid, sid); if (!s) return; s.date = date; commitChange(); }
function deleteStep(pid, sid) {
    const { p, s } = findStep(pid, sid);
    if (!s || !confirm(`Supprimer l'étape « ${s.label} » ?`)) return;
    p.steps = p.steps.filter(x => x.id !== sid);
    appData.sessions.forEach(x => { if (x.stepId === sid) delete x.stepId; });
    commitChange();
}
// Réordonne d'après la liste affichée : une étape lâchée sous un autre type prend ce type
function reorderStepsFromDom(pid, list) {
    const p = getProject(pid);
    if (!p) return;
    let type = p.types[0];
    const order = [];
    list.querySelectorAll('[data-step-group], [data-step-row]').forEach(el => {
        if (el.dataset.stepGroup) { type = el.dataset.stepGroup; return; }
        const st = p.steps.find(x => x.id === el.dataset.stepRow);
        if (st) { st.type = type; order.push(st); }
    });
    if (order.length !== p.steps.length) return;
    p.steps = order;
    commitChange();
}

function moveStepBy(pid, sid, dir) {
    const p = getProject(pid), s0 = p && p.steps.find(x => x.id === sid);
    if (!s0) return;
    const same = p.steps.filter(x => stepType(p, x) === stepType(p, s0));
    const other = same[same.indexOf(s0) + dir];
    if (!other) return;
    const i = p.steps.indexOf(s0), j = p.steps.indexOf(other);
    [p.steps[i], p.steps[j]] = [p.steps[j], p.steps[i]];
    commitChange();
    document.querySelector(`[data-drag-step][data-arg="${CSS.escape(sid)}"]`)?.focus();
}

// Glisser-déposer à la souris comme au doigt (pointer events) ; au clavier : flèches haut / bas sur la poignée
function setupStepDrag() {
    document.addEventListener('keydown', (e) => {
        const h = e.target.closest && e.target.closest('[data-drag-step]');
        if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        moveStepBy(h.dataset.id, h.dataset.arg, e.key === 'ArrowUp' ? -1 : 1);
    });
    document.addEventListener('pointerdown', (e) => {
        const h = e.target.closest('[data-drag-step]');
        if (!h || e.button > 0) return;
        const row = h.closest('[data-step-row]'), list = row.parentElement;
        e.preventDefault();
        row.classList.add('is-dragging');
        let moved = false;
        const onMove = (ev) => {
            const over = [...list.querySelectorAll('[data-step-row], [data-step-group]')].find(el => {
                const b = el.getBoundingClientRect();
                return el !== row && ev.clientY >= b.top && ev.clientY <= b.bottom;
            });
            if (!over) return;
            const b = over.getBoundingClientRect();
            const before = over.dataset.stepGroup ? false : ev.clientY < b.top + b.height / 2;
            const ref = before ? over : over.nextElementSibling;
            if (ref !== row && ref !== row.nextElementSibling) { list.insertBefore(row, ref); moved = true; }
        };
        // Écoute sur le document : déplacer la tuile dans la liste ferait perdre la capture du pointeur
        const onUp = () => {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            document.removeEventListener('pointercancel', onUp);
            row.classList.remove('is-dragging');
            if (moved) reorderStepsFromDom(h.dataset.id, list);
        };
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        document.addEventListener('pointercancel', onUp);
    });
}

function addStep(pid, type) {
    const p = getProject(pid);
    if (!p) return;
    const t = p.types.includes(type) ? type : p.types[0];
    const st = { id: uid('st_'), label: 'Nouvelle étape', date: '', done: false, type: t };
    const last = p.steps.map(x => stepType(p, x)).lastIndexOf(t);
    p.steps.splice(last + 1, 0, st);
    commitChange();
    const input = document.querySelector(`[data-step-row="${CSS.escape(st.id)}"] input[type=text]`);
    if (input) { input.focus(); input.select(); }
}

// Liens
function addLink(e, pid) {
    e.preventDefault();
    const form = e.target;
    const url = safeUrl(form.url.value);
    if (!url) { alert('Lien invalide : il doit commencer par https://'); return; }
    const label = form.label.value.trim() || new URL(url).hostname.replace(/^www\./, '');
    getProject(pid).links.push({ id: uid('l_'), label, url });
    commitChange();
}
function deleteLink(pid, lid) {
    const p = getProject(pid);
    if (!confirm('Supprimer ce lien ?')) return;
    p.links = p.links.filter(l => l.id !== lid);
    commitChange();
}

/* ---------------------------------------------------------------------
   PROJETS (liste & formulaire)
   --------------------------------------------------------------------- */
function setProjectFilter(f) { projectStatusFilter = f; renderProjects(); refreshIcons(); }

function renderProjects() {
    const filters = [['actifs', 'Actifs'], ...STATUSES.map(s => [s, statusLabel(s)]), ['fictif', 'Entraînement'], ['tous', 'Tous']];
    document.getElementById('project-status-filters').innerHTML = filters.map(([k, label]) => {
        const count = k === 'tous' ? appData.projects.length : k === 'actifs'
            ? appData.projects.filter(p => !isClosed(p)).length
            : k === 'fictif' ? appData.projects.filter(p => p.fictif).length
            : appData.projects.filter(p => p.status === k).length;
        return `<button type="button" data-action="setProjectFilter" data-id="${escapeHtml(k)}" class="chip" aria-pressed="${projectStatusFilter === k}">${escapeHtml(label)} <span class="n">${count}</span></button>`;
    }).join('');

    const q = (document.getElementById('project-search').value || '').trim().toLowerCase();
    const list = sortedProjects().filter(p => {
        if (projectStatusFilter === 'actifs' && isClosed(p)) return false;
        if (projectStatusFilter === 'fictif' && !p.fictif) return false;
        if (!['actifs', 'tous', 'fictif'].includes(projectStatusFilter) && p.status !== projectStatusFilter) return false;
        if (!q) return true;
        const c = getClient(p.clientId);
        return [p.name, p.description, clientName(c), c && c.company, typesLabel(p)].join(' ').toLowerCase().includes(q);
    });

    const grid = document.getElementById('projects-grid');
    if (list.length === 0) {
        grid.innerHTML = appData.projects.length
            ? `<p class="empty col-span-full"><strong>Aucun projet ne correspond.</strong>Changez la recherche ou le filtre de statut.</p>`
            : `<div class="empty col-span-full grid gap-3"><p class="m-0"><strong>Aucun projet pour l’instant.</strong>Un projet est rattaché à un client : créez d’abord le client.</p><div class="flex flex-wrap gap-2"><button type="button" data-action="openClientModal" class="btn">Nouveau client</button><button type="button" data-action="openProjectModal" class="btn btn-primary">Nouveau projet</button></div></div>`;
        return;
    }

    grid.innerHTML = list.map(p => {
        const secs = projectSecs(p.id);
        const pct = budgetPct(p);
        const { total, done } = stepsProgress(p);
        const ns = nextStep(p);
        const budgetHtml = pct !== null ? `
            <div class="grid gap-1 text-sm">
                <div class="flex justify-between gap-2"><span class="muted">Temps / budget</span><span class="font-semibold ${pct > 100 ? 'text-[#A12950]' : ''}">${formatHours(secs)} / ${escapeHtml(p.hourBudget)} h</span></div>
                <div class="bar"><div class="fill ${pct > 100 ? 'over' : pct >= 80 ? 'warn' : ''}" data-pct="${pct}"></div></div>
            </div>` : '';

        return `
            <article class="card ${isClosed(p) ? 'is-done' : ''}">
                <button type="button" class="card-main grid gap-2" data-action="openProjectDetailModal" data-id="${escapeHtml(p.id)}">
                    <span class="flex items-start justify-between gap-3">
                        <span class="card-title">${escapeHtml(p.name)}</span>
                        <span class="num text-[22px] leading-none whitespace-nowrap">${formatHours(secs)}</span>
                    </span>
                    <span class="card-meta">${escapeHtml(clientName(getClient(p.clientId)))} · ${escapeHtml(typesLabel(p))}</span>
                    <span class="flex flex-wrap items-center gap-x-4 gap-y-1">${statusBadge(p.status)}${fictifTag(p)}${deadlineBadge(p)}</span>
                    <span class="pc-only grid gap-2">
                        ${p.description ? `<span class="text-sm line-clamp-2">${escapeHtml(p.description)}</span>` : ''}
                        ${total ? `<span class="text-sm"><span class="muted">Étapes</span> <strong>${done}/${total}</strong>${ns ? ` · prochaine : ${escapeHtml(ns.label)}${ns.date ? ' (' + escapeHtml(formatDateShort(ns.date)) + ')' : ''}` : ''}</span>` : ''}
                        ${budgetHtml}
                    </span>
                </button>
                <div class="card-foot pc-only">
                    <button type="button" data-action="editProject" data-id="${escapeHtml(p.id)}" class="btn btn-sm">Éditer</button>
                </div>
            </article>`;
    }).join('');
    refreshIcons();
}

function toggleBudgetInput() {
    document.getElementById('budget-container').classList.toggle('hidden', !document.getElementById('project-has-budget').checked);
}

function suggestBudgetFromPrice() {
    const price = parseFloat(document.getElementById('project-price').value);
    const rate = parseFloat(document.getElementById('project-hourly-rate').value);
    if (!(price > 0) || !(rate > 0)) { alert('Renseignez d\'abord le prix du forfait et le taux horaire visé.'); return; }
    document.getElementById('project-hour-budget').value = Math.max(0.5, Math.round((price / rate) * 2) / 2);
}

function openProjectModal(id = null) {
    populateSelects();
    document.getElementById('project-no-client-hint').classList.toggle('hidden', appData.clients.length > 0);
    if (id) {
        const p = getProject(id);
        if (!p) return;
        document.getElementById('project-modal-title').innerText = 'Modifier le projet';
        document.getElementById('project-id').value = p.id;
        document.getElementById('project-name').value = p.name;
        document.getElementById('project-client-id').value = p.clientId;
        setFormTypes(p.types);
        document.getElementById('project-has-budget').checked = !!p.hasBudget;
        document.getElementById('project-hour-budget').value = p.hourBudget || 10;
        document.getElementById('project-hourly-rate').value = p.hourlyRate ?? DEFAULT_RATE;
        document.getElementById('project-price').value = p.price || '';
        document.getElementById('project-status').value = p.status;
        document.getElementById('project-deadline').value = p.deadline || '';
        document.getElementById('project-invoice-url').value = p.invoiceUrl || '';
        document.getElementById('project-description').value = p.description || '';
        document.getElementById('project-fictif').checked = !!p.fictif;
        document.getElementById('project-steps-hint').classList.add('hidden');
    } else {
        document.getElementById('project-modal-title').innerText = 'Nouveau projet';
        document.getElementById('project-form').reset();
        document.getElementById('project-id').value = '';
        document.getElementById('project-has-budget').checked = false;
        document.getElementById('project-status').value = 'En cours';
        setFormTypes([]);
        document.getElementById('project-steps-hint').classList.remove('hidden');
        document.getElementById('project-fictif').checked = false;
    }
    toggleBudgetInput();
    const pr = id ? getProject(id) : null;
    document.getElementById('project-money').open = !!(pr && (pr.price || pr.hasBudget));
    openModal('project-modal');
}

function cancelProjectModal() { closeModal('project-modal'); }
// Nouveau projet pour un client d'entraînement : coché « entraînement » d'office
function onProjectClientChange(cid) { if (!document.getElementById('project-id').value) document.getElementById('project-fictif').checked = !!(getClient(cid) || {}).fictif; }
function setFormTypes(types) { document.querySelectorAll('#project-types input').forEach(i => { i.checked = types.includes(i.value); }); }

function saveProject(e) {
    e.preventDefault();
    const id = document.getElementById('project-id').value;
    const existing = id ? getProject(id) : null;
    const hasBudget = document.getElementById('project-has-budget').checked;
    const rateRaw = parseFloat(document.getElementById('project-hourly-rate').value);
    const priceRaw = parseFloat(document.getElementById('project-price').value);
    const types = [...document.querySelectorAll('#project-types input:checked')].map(i => i.value);
    if (!types.length) types.push('autre');
    const typeSteps = t => (PROJECT_TYPES[t] || PROJECT_TYPES.autre).steps.map(label => ({ id: uid('st_'), label, date: '', done: false, type: t }));
    // Type ajouté à un projet existant : ses étapes viennent s'ajouter, les autres ne bougent pas
    const steps = existing ? [...existing.steps, ...types.filter(t => !existing.types.includes(t)).flatMap(typeSteps)] : types.flatMap(typeSteps);
    const status = document.getElementById('project-status').value;
    const invoiceRaw = document.getElementById('project-invoice-url').value.trim();
    if (invoiceRaw && !safeUrl(invoiceRaw)) { alert('Le lien devis / facture doit commencer par https://'); return; }

    const projData = {
        ...(existing || {}),
        id: id || uid('p_'),
        createdAt: existing ? (projectCreatedAt(existing) || new Date().toISOString()) : new Date().toISOString(),
        name: document.getElementById('project-name').value.trim(),
        clientId: document.getElementById('project-client-id').value,
        type: types[0],
        types,
        hasBudget,
        hourBudget: hasBudget ? (parseFloat(document.getElementById('project-hour-budget').value) || 10) : null,
        hourlyRate: Number.isFinite(rateRaw) ? rateRaw : DEFAULT_RATE,
        price: Number.isFinite(priceRaw) && priceRaw > 0 ? priceRaw : null,
        status,
        statusChangedAt: (!existing || existing.status !== status) ? new Date().toISOString() : (existing.statusChangedAt || ''),
        deadline: document.getElementById('project-deadline').value,
        invoiceUrl: invoiceRaw ? safeUrl(invoiceRaw) : '',
        description: document.getElementById('project-description').value.trim(),
        fictif: document.getElementById('project-fictif').checked,
        steps,
        links: existing ? existing.links : [],
        notes: existing ? existing.notes : '',
        journal: existing ? existing.journal : []
    };

    const index = existing ? appData.projects.findIndex(p => p.id === id) : -1;
    if (index !== -1) appData.projects[index] = normalizeProject(projData);
    else appData.projects.push(normalizeProject(projData));

    commitChange();
    closeModal('project-modal');
    if (!existing) openProjectDetailModal(projData.id);
}

function editProject(id) { openProjectModal(id); }

function deleteProject(id) {
    const p = getProject(id);
    if (!p) return;
    if (timerState.projectId === id && timerElapsed() > 0) {
        alert('Un chrono est en cours sur ce projet : enregistrez-le ou annulez-le d\'abord.');
        return;
    }
    const n = projectSessions(id).length;
    let msg = `Supprimer le projet « ${p.name} » ?`;
    if (n || p.journal.length) msg += `\n\nSes ${n} session(s), ses étapes, ses liens et son journal seront aussi supprimés.`;
    if (!confirm(msg)) return;
    appData.projects = appData.projects.filter(x => x.id !== id);
    appData.sessions = appData.sessions.filter(s => s.projectId !== id);
    closeModal('project-detail-modal');
    commitChange();
}

/* ---------------------------------------------------------------------
   CLIENTS
   --------------------------------------------------------------------- */
function renderClients() {
    const grid = document.getElementById('clients-grid');
    const q = (document.getElementById('client-search').value || '').trim().toLowerCase();
    const list = [...appData.clients]
        .filter(c => !q || [clientName(c), c.company, c.email, c.phone, c.address].join(' ').toLowerCase().includes(q))
        .sort((a, b) => clientName(a).localeCompare(clientName(b), 'fr'));

    if (list.length === 0) {
        grid.innerHTML = appData.clients.length
            ? `<p class="empty col-span-full"><strong>Aucun client ne correspond.</strong>Essayez un autre nom, une entreprise ou un email.</p>`
            : `<div class="empty col-span-full grid gap-3"><p class="m-0"><strong>Aucun client pour l’instant.</strong>Ajoutez votre premier client pour pouvoir créer ses projets.</p><div><button type="button" data-action="openClientModal" class="btn btn-primary">Nouveau client</button></div></div>`;
        return;
    }
    grid.innerHTML = list.map(c => {
        const projects = appData.projects.filter(p => p.clientId === c.id);
        const secs = projects.reduce((a, p) => a + projectSecs(p.id), 0);
        return `
            <article class="card">
                <div class="card-body">
                    <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                            <h3 class="card-title m-0">${escapeHtml(clientName(c))}</h3>
                            <p class="card-meta m-0">${escapeHtml(c.company || 'Particulier')} ${fictifTag(c)}</p>
                        </div>
                        ${projects.length ? `<span class="num text-[22px] leading-none whitespace-nowrap">${formatHours(secs)}</span>` : ''}
                    </div>
                    <p class="m-0 flex items-center gap-2"><i data-lucide="mail" class="w-4 h-4 shrink-0 text-[#4D3C58]" aria-hidden="true"></i> ${c.email ? `<a class="underline truncate" href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : '<span class="muted">Pas d’email</span>'}</p>
                    <p class="m-0 flex items-center gap-2"><i data-lucide="phone" class="w-4 h-4 shrink-0 text-[#4D3C58]" aria-hidden="true"></i> ${c.phone ? `<a class="underline" href="tel:${escapeHtml(c.phone.replace(/\s/g, ''))}">${escapeHtml(c.phone)}</a>${whatsappHtml(c)}` : '<span class="muted">Pas de téléphone</span>'}</p>
                    <div class="pc-only grid gap-1 pt-2 border-t border-dashed border-[#150C1B]/40">
                        <p class="m-0"><span class="muted">Facturation :</span> ${escapeHtml(c.address || '—')}</p>
                        ${c.deliveryAddress ? `<p class="m-0"><span class="muted">Livraison :</span> ${escapeHtml(c.deliveryAddress)}</p>` : ''}
                    </div>
                    ${projects.length ? `<div class="grid gap-1 pt-2 border-t border-dashed border-[#150C1B]/40">
                        <p class="m-0 label">${projects.length} projet${projects.length > 1 ? 's' : ''}</p>
                        ${projects.map(p => `<button type="button" data-action="openProjectDetailModal" data-id="${escapeHtml(p.id)}" class="flex items-center justify-between gap-3 w-full text-left py-1 min-h-[36px] hover:underline"><span class="truncate font-semibold">${escapeHtml(p.name)}</span>${fictifTag(p)}${statusBadge(p.status)}</button>`).join('')}
                    </div>` : '<p class="m-0 hint">Aucun projet</p>'}
                </div>
                <div class="card-foot">
                    <button type="button" data-action="editClient" data-id="${escapeHtml(c.id)}" class="btn btn-sm">Éditer</button>
                </div>
            </article>`;
    }).join('');
    refreshIcons();
}

function openClientModal(id = null, prefill = null) {
    const set = (field, v) => { document.getElementById(field).value = v || ''; };
    if (id) {
        const c = getClient(id);
        if (!c) return;
        document.getElementById('client-modal-title').innerText = 'Modifier le client';
        set('client-id', c.id);
        set('client-firstname', c.firstname); set('client-lastname', c.lastname); set('client-company', c.company);
        set('client-email', c.email); set('client-phone', c.phone); set('client-address', c.address);
        set('client-delivery-address', c.deliveryAddress);
        document.getElementById('client-fictif').checked = !!c.fictif;
        const del = document.getElementById('client-delete-btn');
        del.dataset.id = c.id; del.classList.remove('hidden');
    } else {
        document.getElementById('client-delete-btn').classList.add('hidden');
        document.getElementById('client-modal-title').innerText = 'Nouveau client';
        document.getElementById('client-form').reset();
        set('client-id', '');
        if (prefill) {
            set('client-firstname', prefill.firstname); set('client-lastname', prefill.lastname); set('client-company', prefill.company);
            set('client-email', prefill.email); set('client-phone', prefill.phone); set('client-address', prefill.address);
        }
    }
    openModal('client-modal');
}

function cancelClientModal() { clientForProject = false; closeModal('client-modal'); }

// « + Nouveau client » depuis le formulaire projet : le client créé est choisi d'office
let clientForProject = false;
function newClientFromProject() { clientForProject = true; openClientModal(); }
function showActiveProjects() { projectStatusFilter = 'actifs'; switchTab('projects'); renderProjects(); refreshIcons(); }

function saveClient(e) {
    e.preventDefault();
    const id = document.getElementById('client-id').value;
    const clientData = {
        id: id || uid('c_'),
        firstname: document.getElementById('client-firstname').value.trim(),
        lastname: document.getElementById('client-lastname').value.trim(),
        company: document.getElementById('client-company').value.trim(),
        email: document.getElementById('client-email').value.trim(),
        phone: document.getElementById('client-phone').value.trim(),
        address: document.getElementById('client-address').value.trim(),
        deliveryAddress: document.getElementById('client-delivery-address').value.trim(),
        fictif: document.getElementById('client-fictif').checked
    };
    const index = id ? appData.clients.findIndex(c => c.id === id) : -1;
    if (index !== -1) appData.clients[index] = clientData;
    else appData.clients.push(clientData);

    commitChange();
    closeModal('client-modal');
    if (clientForProject) {
        clientForProject = false;
        populateSelects();
        document.getElementById('project-client-id').value = clientData.id;
        onProjectClientChange(clientData.id);
    }
}

function editClient(id) { openClientModal(id); }

function deleteClient(id) {
    const c = getClient(id);
    if (!c) return;
    const projIds = appData.projects.filter(p => p.clientId === id).map(p => p.id);
    if (timerElapsed() > 0 && projIds.includes(timerState.projectId)) {
        alert('Un chrono est en cours sur un projet de ce client : enregistrez-le ou annulez-le d\'abord.');
        return;
    }
    const nbSessions = appData.sessions.filter(s => projIds.includes(s.projectId)).length;
    let msg = `Supprimer le client « ${clientName(c)} » ?`;
    if (projIds.length) msg += `\n\n⚠️ Cela supprimera aussi ses ${projIds.length} projet(s) (avec étapes, liens et notes) et ${nbSessions} session(s) de travail.`;
    if (!confirm(msg)) return;
    closeModal('client-modal');

    appData.clients = appData.clients.filter(x => x.id !== id);
    appData.projects = appData.projects.filter(p => p.clientId !== id);
    appData.sessions = appData.sessions.filter(s => !projIds.includes(s.projectId));
    commitChange();
}

/* ---------------------------------------------------------------------
   ONGLET SITE : état du site PhantStudio
   Lecture seule : uniquement des requêtes GET vers api.github.com, sur les 2 dépôts du site (liste fixe).
   La liste « Avant le lancement » est enregistrée dans data.json (siteTodo), comme le reste.
   --------------------------------------------------------------------- */
const SITE_REPOS = { pub: 'site-phantstudio', src: 'site-phantstudio-source' };
const SITE_PAGE_LABELS = { '': 'Accueil', apropos: 'À propos', contact: 'Contact', 'mentions-legales': 'Mentions légales', confidentialite: 'Confidentialité' };
const DEFAULT_SITE_TODO = [
    ['Page Contact', 1], ['Mentions légales', 1], ['Charte PhantStudio v2.0 appliquée', 1],
    ['Page Confidentialité (à vérifier)', 0], ['Image d’aperçu réseaux sociaux 1200×630 (og:image)', 0],
    ['Sitemap.xml + ligne Sitemap dans robots.txt', 0], ['Conditions générales (quand je vends)', 0],
    ['Changer le titre « Site en travaux »', 0], ['Mesurer vitesse, contrastes, liens cassés (Lighthouse)', 0],
    ['Un seul appel à action clair', 0], ['Formulaire de contact : validation + anti-spam sans script extérieur', 0],
    ['Mesure d’audience : décider (par défaut aucune)', 0]
].map(([label, done], i) => ({ id: 'sd' + (i + 1), label, done: !!done }));
let siteLoading = false;

function siteTodoList() { return appData.siteTodo.length ? appData.siteTodo : DEFAULT_SITE_TODO; }
// Au premier changement, la liste par défaut est copiée dans les données
function siteTodoEdit() { if (!appData.siteTodo.length) appData.siteTodo = DEFAULT_SITE_TODO.map(t => ({ ...t })); return appData.siteTodo; }

function renderSiteTodo() {
    const list = siteTodoList(), done = list.filter(t => t.done).length;
    document.getElementById('site-todo-count').textContent = `${done} sur ${list.length}`;
    const bar = document.getElementById('site-todo-bar');
    bar.dataset.pct = list.length ? Math.round(done / list.length * 100) : 0;
    document.getElementById('site-todo').innerHTML = list.map(t => `
        <div class="row row-nowhen">
            <label class="what flex items-center gap-3"><input type="checkbox" class="check" ${t.done ? 'checked' : ''} data-change="toggleSiteTodo" data-id="${escapeHtml(t.id)}" aria-label="Fait : ${escapeHtml(t.label)}"><span class="${t.done ? 'muted' : ''}">${escapeHtml(t.label)}</span></label>
            <button type="button" data-action="deleteSiteTodo" data-id="${escapeHtml(t.id)}" class="link link-danger" aria-label="Supprimer ${escapeHtml(t.label)}">Supprimer</button>
        </div>`).join('');
    refreshIcons();
}
function toggleSiteTodo(id, checked) {
    const t = siteTodoEdit().find(x => x.id === id);
    if (t) { t.done = !!checked; commitChange({ rerender: false }); renderSiteTodo(); }
}
function deleteSiteTodo(id) {
    appData.siteTodo = siteTodoEdit().filter(x => x.id !== id);
    commitChange({ rerender: false }); renderSiteTodo();
}
function addSiteTodo(e) {
    e.preventDefault();
    const input = document.getElementById('site-todo-new'), label = input.value.trim();
    if (!label) return;
    siteTodoEdit().push({ id: 'sd' + Date.now().toString(36), label, done: false });
    input.value = '';
    commitChange({ rerender: false }); renderSiteTodo();
}

// GET uniquement, dépôts de la liste fixe, jamais d'écriture
async function siteGet(key, path, raw = false) {
    const repo = SITE_REPOS[key];
    if (!repo) throw new GitHubError(0, 'Dépôt non autorisé');
    const url = `https://api.github.com/repos/${encodeURIComponent(ghConfig.username)}/${repo}/${path}`;
    const res = await ghFetch(url, { method: 'GET', headers: raw ? { 'Accept': 'application/vnd.github.raw+json' } : {} });
    if (res.status === 404 || res.status === 403) throw new GitHubError(res.status, 'Ce jeton n’a pas accès à ce dépôt (à ajouter dans les réglages du jeton GitHub, lecture suffit)');
    if (!res.ok) throw new GitHubError(res.status, ghErrorText(res.status));
    return raw ? res.text() : res.json();
}
function siteRoutes(js) {
    const m = /const ROUTES\s*=\s*\{([^}]*)\}/.exec(js);
    if (!m) return [];
    return [...m[1].matchAll(/(?:'([^']*)'|([A-Za-z0-9_-]+))\s*:/g)].map(x => x[1] ?? x[2]).filter(k => !k.startsWith('_'));
}
function siteDate(iso) { return iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }

async function loadSite() {
    if (siteLoading) return;
    renderSiteTodo();
    const set = (id, html) => { document.getElementById(id).innerHTML = html; };
    if (!isConfigured()) { set('site-pub', '<p class="empty">Connecte-toi pour lire les dépôts du site.</p>'); set('site-src', ''); set('site-log', ''); return; }
    siteLoading = true;
    ['site-pub', 'site-src', 'site-log'].forEach(id => set(id, '<p class="empty">Chargement…</p>'));
    const rd = (txt) => `<p class="empty err">${escapeHtml(txt)}</p>`;
    try {
        const out = {};
        for (const key of ['pub', 'src']) {
            try {
                const [commits, js] = await Promise.all([siteGet(key, 'commits?per_page=6'), siteGet(key, 'contents/js/app.js', true)]);
                out[key] = { commits, routes: siteRoutes(js) };
            } catch (err) { out[key] = { error: err.message || 'Erreur' }; }
        }
        const pubRoutes = out.pub.routes || [], srcRoutes = out.src.routes || [];
        const pageRow = (k, badge, cls) => `<div class="row row-nowhen"><span class="what"><b>${escapeHtml(SITE_PAGE_LABELS[k] || k)}</b></span><span class="st ${cls}">${badge}</span></div>`;
        const when = (o) => o.commits && o.commits[0] ? `Dernière modification : ${escapeHtml(siteDate(o.commits[0].commit.author.date))}` : '';
        set('site-pub', out.pub.error ? rd(out.pub.error) : pubRoutes.map(k => pageRow(k, 'En ligne', 'st-cours')).join('') + `<p class="empty muted">${when(out.pub)}</p>`);
        set('site-src', out.src.error ? rd(out.src.error) : srcRoutes.map(k => pageRow(k, pubRoutes.includes(k) ? 'En ligne' : 'En travail', pubRoutes.includes(k) ? 'st-cours' : 'st-devis')).join('') + `<p class="empty muted">${when(out.src)}</p>`);
        const log = ['pub', 'src'].flatMap(key => (out[key].commits || []).map(c => ({ d: c.commit.author.date, m: c.commit.message.split('\n')[0], key })))
            .sort((a, b) => b.d.localeCompare(a.d)).slice(0, 8);
        set('site-log', log.length ? log.map(c => `<div class="row row-nowhen"><span class="what"><b>${escapeHtml(c.m)}</b><span>${c.key === 'pub' ? 'site public' : 'site en travail'}</span></span><span class="muted text-sm">${escapeHtml(siteDate(c.d))}</span></div>`).join('') : '<p class="empty">Aucun changement lu.</p>');
        document.getElementById('site-sub').textContent = `Lecture seule · actualisé à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
    } finally { siteLoading = false; }
}
