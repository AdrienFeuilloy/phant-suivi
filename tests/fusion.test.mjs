// node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const fusionner = new Function(readFileSync(new URL('../fusion.js', import.meta.url), 'utf8') + ';return fusionner;')();
const B = () => ({ updatedAt: '1', projects: [{ id: 'p', name: 'Chope', status: 'En cours', steps: [{ id: 'a', label: 'A', done: false }, { id: 'b', label: 'B', done: false }] }], sessions: [{ id: 's1', d: 60 }], rdvNotes: { r: 'x' } });

test('étape et heures ajoutées ailleurs + changement ici : tout est gardé', () => {
    const ici = B(), la = B();
    ici.projects[0].status = 'Livré'; ici.updatedAt = '3';
    la.projects[0].steps.push({ id: 'c', label: 'C', done: false }); la.sessions.push({ id: 's2', d: 30 }); la.updatedAt = '2';
    const r = fusionner(B(), ici, la);
    assert.equal(r.projects[0].status, 'Livré'); assert.deepEqual(r.projects[0].steps.map(s => s.id), ['a', 'b', 'c']);
    assert.deepEqual(r.sessions.map(s => s.id), ['s1', 's2']); assert.equal(r.updatedAt, '3');
});
test('même étape : coche ici, date ailleurs', () => {
    const ici = B(), la = B(); ici.projects[0].steps[0].done = true; la.projects[0].steps[0].date = '2027-01-04';
    assert.deepEqual(fusionner(B(), ici, la).projects[0].steps[0], { id: 'a', label: 'A', done: true, date: '2027-01-04' });
});
test('suppression ici ou ailleurs : respectée', () => {
    const ici = B(), la = B(); ici.sessions = []; la.projects[0].steps.splice(0, 1);
    const r = fusionner(B(), ici, la); assert.equal(r.sessions.length, 0); assert.deepEqual(r.projects[0].steps.map(s => s.id), ['b']);
});
test('supprimé ici mais modifié ailleurs : gardé', () => {
    const ici = B(), la = B(); ici.sessions = []; la.sessions[0].d = 90; assert.deepEqual(fusionner(B(), ici, la).sessions, [{ id: 's1', d: 90 }]);
});
test('ordre des étapes changé ici : gardé, l’ajout distant reste à sa place', () => {
    const ici = B(), la = B(); ici.projects[0].steps.reverse(); la.projects[0].steps.push({ id: 'c' });
    assert.deepEqual(fusionner(B(), ici, la).projects[0].steps.map(s => s.id), ['b', 'c', 'a']);
});
test('sans base : rien ne se perd', () => {
    const ici = B(), la = B(); ici.sessions = [{ id: 's9' }]; assert.deepEqual(fusionner(undefined, ici, la).sessions.map(s => s.id).sort(), ['s1', 's9']);
});
test('valeur changée des deux côtés : cet appareil gagne ; note de RDV distante reprise', () => {
    const ici = B(), la = B(); ici.projects[0].name = 'Ici'; la.projects[0].name = 'Là'; la.rdvNotes.z = 'y';
    const r = fusionner(B(), ici, la); assert.equal(r.projects[0].name, 'Ici'); assert.deepEqual(r.rdvNotes, { r: 'x', z: 'y' });
});
