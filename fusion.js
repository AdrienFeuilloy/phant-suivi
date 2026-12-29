'use strict';
/* Fusion à trois : base (dernière synchro de cet appareil), ici (cet appareil), la (le fichier sur GitHub).
   Seul ce qui a changé d'un côté est repris ; si les deux côtés ont changé la même valeur, cet appareil gagne.
   Un élément supprimé d'un côté ne revient que si l'autre côté l'a modifié entre-temps. Sans base, rien n'est supprimé. */
const fusionPareil = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fusionObjet = v => !!v && typeof v === 'object' && !Array.isArray(v);
const fusionListe = v => Array.isArray(v) && v.every(x => fusionObjet(x) && x.id);

function fusionner(base, ici, la) {
    if (fusionPareil(ici, la) || la === undefined) return ici;
    if (ici === undefined) return la;
    if (fusionListe(ici) && fusionListe(la) && (ici.length || la.length)) {
        const B = fusionListe(base) ? base : [], par = L => new Map(L.map(x => [x.id, x]));
        const b = par(B), i = par(ici), l = par(la);
        const garde = id => {
            if (i.has(id) && l.has(id)) return fusionner(b.get(id), i.get(id), l.get(id));
            const reste = i.get(id) || l.get(id);
            return b.has(id) && fusionPareil(b.get(id), reste) ? null : reste; // supprimé de l'autre côté
        };
        // Ordre : celui de GitHub si cet appareil n'a rien déplacé, sinon le sien
        const communs = L => L.map(x => x.id).filter(id => b.has(id) && i.has(id) && l.has(id));
        const [un, deux] = b.size && fusionPareil(communs(ici), communs(B)) ? [la, ici] : [ici, la];
        const ids = un.map(x => x.id);
        deux.forEach((x, k) => { if (!ids.includes(x.id)) { const av = k ? ids.indexOf(deux[k - 1].id) : -1; ids.splice(av + 1, 0, x.id); } });
        return ids.map(garde).filter(Boolean);
    }
    if (fusionObjet(ici) && fusionObjet(la)) {
        const b = fusionObjet(base) ? base : {}, out = {};
        for (const k of new Set([...Object.keys(ici), ...Object.keys(la)])) {
            const dansIci = k in ici, dansLa = k in la;
            if (dansIci && dansLa) out[k] = fusionner(b[k], ici[k], la[k]);
            else { const v = dansIci ? ici[k] : la[k]; if (!(k in b && fusionPareil(b[k], v))) out[k] = v; }
        }
        return out;
    }
    return base !== undefined && fusionPareil(ici, base) ? la : ici;
}
