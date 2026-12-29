// Page d'accueil de l'ancien suivi : prévient s'il reste quelque chose de non envoyé sur cet appareil.
if (location.hash) document.getElementById('ancien').href = 'ancien.html' + location.hash; // anciens liens #rdv=…
try {
    const t = JSON.parse(localStorage.getItem('phant_timer') || '{}');
    if (localStorage.getItem('phant_dirty') === '1' || t.startedAt || t.accumulated > 0) document.getElementById('reste').hidden = false;
} catch (e) { /* stockage bloqué : rien à signaler */ }
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
