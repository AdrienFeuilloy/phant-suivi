'use strict';
/* Runa dans le suivi : discussion avec l'API, appelée depuis cet appareil avec ta clé (jamais envoyée ailleurs).
   Elle voit les dossiers (statut, échéance, étapes, heures) et peut seulement : ajouter ou cocher une étape,
   noter des heures, ajouter une note au journal. Elle passe par les mêmes fonctions que l'appli (appData + commitChange).
   Partage les globales de script.js (chargé avant). */
const RUNA_KEY = 'phant_runa_key', RUNA_MODEL = 'phant_runa_model';
const RUNA_MODELS = { 'claude-haiku-5-5': 'Haiku 5.5 · très économe', 'claude-sonnet-5-5': 'Sonnet 5.5 · équilibré' };
const RUNA_PERSONA = 'Tu es Runa, l’assistante d’Adrien. Féminine, taquine, cash, un peu têtue, du cœur. Quand on bosse vite, tu vas droit au but : une réponse courte, un seul prochain pas. Tutoie-le, réponds en français.';
const runaIso = /^\d{4}-\d{2}-\d{2}$/;
const runaStr = (o, k) => String(o[k] || '').trim();
const runaSpec = props => ({ type: 'object', properties: Object.fromEntries(Object.entries(props).map(([k, { opt, ...v }]) => [k, v])), required: Object.keys(props).filter(k => !props[k].opt), additionalProperties: false });
const RUNA_TOOLS = [
    { name: 'lire_dossier', description: 'Détail d’un dossier : brief, toutes les étapes, 5 dernières notes du journal, heures par catégorie.', input_schema: runaSpec({ projet: { type: 'string', description: 'Nom (ou début du nom) du projet' } }) },
    { name: 'ajouter_etape', description: 'Ajoute une étape (une relance = une étape datée) à un projet. Seulement quand Adrien le demande ou l’accepte.', input_schema: runaSpec({ projet: { type: 'string' }, libelle: { type: 'string' }, date: { type: 'string', description: 'AAAA-MM-JJ', opt: true } }) },
    { name: 'cocher_etape', description: 'Coche une étape faite, retrouvée par son libellé.', input_schema: runaSpec({ projet: { type: 'string' }, libelle: { type: 'string' } }) },
    { name: 'noter_heures', description: 'Enregistre du temps passé sur un projet (une session).', input_schema: runaSpec({ projet: { type: 'string' }, minutes: { type: 'number' }, date: { type: 'string', description: 'AAAA-MM-JJ, aujourd’hui par défaut', opt: true } }) },
    { name: 'noter_journal', description: 'Ajoute une note au journal d’un projet.', input_schema: runaSpec({ projet: { type: 'string' }, texte: { type: 'string' } }) },
];

function runaFind(name) {
    const n = String(name || '').toLowerCase().trim();
    const L = appData.projects.filter(p => p.name.toLowerCase() === n);
    const M = L.length ? L : appData.projects.filter(p => p.name.toLowerCase().includes(n));
    return M.length === 1 ? { p: M[0] } : { err: M.length ? 'Plusieurs projets correspondent : ' + M.map(p => p.name).join(' ; ') : `Aucun projet « ${name} ».` };
}
function runaTool(name, a) {
    const { p, err } = runaFind(a.projet);
    if (err) return { t: err, err: true };
    if (name === 'lire_dossier') {
        const cat = {}; projectSessions(p.id).forEach(s => { cat[s.category || 'Production'] = (cat[s.category || 'Production'] || 0) + (s.durationSeconds || 0); });
        return { t: JSON.stringify({ nom: p.name, client: clientName(getClient(p.clientId)), statut: p.status, echeance: p.deadline, forfait: p.price, brief: p.description, etapes: p.steps.map(s => `${s.done ? '[x]' : '[ ]'} ${s.label}${s.date ? ' ' + s.date : ''}`), heures: Object.fromEntries(Object.entries(cat).map(([k, v]) => [k, formatHours(v)])), journal: p.journal.slice(-5).map(j => `${(j.at || '').slice(0, 10)} ${j.text}`) }).slice(0, 12000), see: `a lu « ${p.name} »` };
    }
    if (name === 'ajouter_etape') {
        const label = runaStr(a, 'libelle').slice(0, 90), date = runaStr(a, 'date');
        if (!label) return { t: 'Libellé manquant.', err: true };
        if (date && !runaIso.test(date)) return { t: 'Date attendue : AAAA-MM-JJ.', err: true };
        p.steps.push({ id: uid('st_'), label, date, done: false }); commitChange();
        return { t: `Étape ajoutée à « ${p.name} ».`, see: `a ajouté l’étape « ${label} » à « ${p.name} »` };
    }
    if (name === 'cocher_etape') {
        const k = runaStr(a, 'libelle').toLowerCase(), M = p.steps.filter(s => !s.done && s.label.toLowerCase().includes(k));
        if (M.length !== 1) return { t: M.length ? 'Plusieurs étapes correspondent : ' + M.map(s => s.label).join(' ; ') : 'Aucune étape ouverte ne correspond.', err: true };
        M[0].done = true; commitChange();
        return { t: `Étape « ${M[0].label} » cochée.`, see: `a coché « ${M[0].label} » (${p.name})` };
    }
    if (name === 'noter_heures') {
        const min = Number(a.minutes), date = runaStr(a, 'date') || todayLocal();
        if (!(min > 0 && min <= 1440)) return { t: 'Minutes invalides (1 à 1440).', err: true };
        if (!runaIso.test(date)) return { t: 'Date attendue : AAAA-MM-JJ.', err: true };
        appData.sessions.unshift({ id: uid('s_'), projectId: p.id, date, durationSeconds: Math.round(min * 60), category: 'Production', notes: '' }); commitChange();
        return { t: `${min} min notées sur « ${p.name} ».`, see: `a noté ${min} min sur « ${p.name} »` };
    }
    if (name === 'noter_journal') {
        const text = runaStr(a, 'texte'); if (!text) return { t: 'Texte vide.', err: true };
        p.journal.push({ id: uid('j_'), at: new Date().toISOString(), text }); commitChange();
        return { t: 'Note ajoutée au journal.', see: `a noté au journal de « ${p.name} »` };
    }
    return { t: 'Outil inconnu.', err: true };
}
function runaSystem() {
    const L = appData.projects.filter(p => !isClosed(p)).map(p => { const n = nextStep(p); return `- ${p.name} (${clientName(getClient(p.clientId))}) : ${p.status}${p.deadline ? ', échéance ' + p.deadline : ''}${n ? ', prochaine étape « ' + n.label + '»' + (n.date ? ' ' + n.date : '') : ''}, ${formatHours(projectSecs(p.id))}${p.fictif ? ' [entraînement]' : ''}`; }).join('\n');
    return `${RUNA_PERSONA}
Tu travailles dans le suivi des projets de PhantStudio. Tu peux lire un dossier (lire_dossier) et seulement : ajouter ou cocher une étape, noter des heures, ajouter une note au journal. Tu ne supprimes rien, tu ne changes ni statut ni prix. Fais l’écriture quand il le demande ; dis-lui en une ligne ce que tu as écrit. Nous sommes le ${todayLocal()}.

Dossiers en cours :
${L || '(aucun)'}`;
}
async function runaCall(conv, key) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: conv.model, max_tokens: 4000, output_config: { effort: 'low' }, cache_control: { type: 'ephemeral' }, system: conv.sys, tools: RUNA_TOOLS, messages: conv.msgs })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 401 ? 'clé API refusée : vérifie-la' : r.status === 429 || r.status === 529 ? 'service surchargé, réessaie' : (j.error && j.error.message) || 'erreur ' + r.status);
    return j;
}
async function runaRun(conv, key, log) {
    for (let round = 0; round < 6; round++) {
        const j = await runaCall(conv, key);
        conv.msgs.push({ role: 'assistant', content: j.content });
        const txt = j.content.filter(b => b.type === 'text').map(b => b.text).join('\n\n').trim();
        if (txt) log({ who: 'ai', t: txt });
        const uses = j.content.filter(b => b.type === 'tool_use');
        if (!uses.length) return;
        conv.msgs.push({ role: 'user', content: uses.map(u => { const r = runaTool(u.name, u.input || {}); if (r.see) log({ who: 'tool', t: r.see }); return { type: 'tool_result', tool_use_id: u.id, content: r.t, ...(r.err ? { is_error: true } : {}) }; }) });
    }
    conv.msgs.push({ role: 'assistant', content: [{ type: 'text', text: '(arrêt : trop d’étapes)' }] });
}

let runaConv = null, runaBusy = false;
function runaDraw() {
    const M = document.getElementById('runa-msgs'); if (!M) return;
    M.replaceChildren(...(runaConv ? runaConv.log : []).map(e => {
        const d = document.createElement('p'); d.className = e.who === 'tool' ? 'hint' : e.who === 'ai' ? 'panel' : 'panel';
        d.style.whiteSpace = 'pre-wrap'; d.textContent = (e.who === 'tool' ? '◆ ' : e.who === 'ai' ? 'Runa : ' : 'Moi : ') + e.t; return d;
    }));
    if (runaBusy) { const d = document.createElement('p'); d.className = 'hint'; d.textContent = '◆ Runa réfléchit…'; M.append(d); }
    M.scrollTop = M.scrollHeight;
}
function openRuna() {
    const key = lsGet(RUNA_KEY);
    const keyIn = document.getElementById('runa-key');
    keyIn.value = key; document.getElementById('runa-model').value = RUNA_MODELS[lsGet(RUNA_MODEL)] ? lsGet(RUNA_MODEL) : 'claude-haiku-5-5';
    document.getElementById('runa-setup').open = !key;
    if (!runaConv) runaConv = { sys: '', msgs: [], log: [] };
    runaDraw(); openModal('runa-modal');
}
async function runaSend(e) {
    e.preventDefault();
    const ta = document.getElementById('runa-text'), q = ta.value.trim(), key = document.getElementById('runa-key').value.trim();
    const model = document.getElementById('runa-model').value;
    lsSet(RUNA_KEY, key); lsSet(RUNA_MODEL, model);
    if (!q || runaBusy) return;
    if (!key) { document.getElementById('runa-setup').open = true; return; }
    if (runaConv.model !== model) runaConv = { sys: '', msgs: [], log: [] }; // la réflexion d'un modèle n'est pas relue par un autre
    runaConv.model = model; runaConv.sys = runaSystem(); // dossiers frais à chaque question
    const keep = runaConv.msgs.length, keepLog = runaConv.log.length;
    runaConv.msgs.push({ role: 'user', content: q }); runaConv.log.push({ who: 'me', t: q });
    ta.value = ''; runaBusy = true; runaDraw();
    try { await runaRun(runaConv, key, x => { runaConv.log.push(x); runaDraw(); }); }
    catch (err) { runaConv.msgs.length = keep; runaConv.log.length = keepLog; runaConv.log.push({ who: 'tool', t: '✗ ' + err.message }); ta.value = q; }
    runaBusy = false; runaDraw();
}
document.addEventListener('click', e => { if (e.target.closest('#runa-open')) openRuna(); if (e.target.closest('#runa-new')) { runaConv = { sys: '', msgs: [], log: [] }; runaDraw(); } });
document.addEventListener('submit', e => { if (e.target.id === 'runa-form') runaSend(e); });
