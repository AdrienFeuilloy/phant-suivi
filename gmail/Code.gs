// Bouton « PHANT. suivi » dans Gmail : ajoute le mail ouvert au suivi comme projet « Premier contact ».
// Le client est retrouvé par son e-mail, sinon créé. Le mail (extrait + lien Gmail) devient la première note du journal.
// Le jeton GitHub vit dans les propriétés du script (GH_TOKEN), jamais dans ce fichier.
var REPO = 'AdrienFeuilloy/donnees-privees';
var FILE = 'data.json';

function onMail(e) {
  GmailApp.setCurrentMessageAccessToken(e.gmail.accessToken);
  var m = GmailApp.getMessageById(e.gmail.messageId);
  var from = parseFrom(m.getFrom());
  var card = CardService.newCardBuilder().setHeader(CardService.newCardHeader().setTitle('Ajouter au suivi PHANT.'));
  var s = CardService.newCardSection()
    .addWidget(CardService.newTextInput().setFieldName('name').setTitle('Nom du projet').setValue(m.getSubject() || 'Nouveau projet'))
    .addWidget(CardService.newTextParagraph().setText('Client : ' + (from.name || from.email) + '<br>Statut : Premier contact'))
    .addWidget(CardService.newTextButton().setText('AJOUTER AU SUIVI')
      .setOnClickAction(CardService.newAction().setFunctionName('addToSuivi').setParameters({ id: e.gmail.messageId })));
  return card.addSection(s).build();
}

function addToSuivi(e) {
  GmailApp.setCurrentMessageAccessToken(e.gmail.accessToken);
  var m = GmailApp.getMessageById(e.parameters.id);
  var name = (e.formInput && e.formInput.name || m.getSubject() || 'Nouveau projet').trim();
  var msg;
  for (var i = 0; i < 3; i++) { // si l'appli a enregistré entre-temps, on relit et on recommence
    msg = tryAdd(m, name);
    if (msg !== 'conflit') break;
  }
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(msg === 'conflit' ? 'Suivi occupé, réessaie dans un instant.' : msg)).build();
}

function tryAdd(m, name) {
  var token = PropertiesService.getScriptProperties().getProperty('GH_TOKEN');
  if (!token) return 'Jeton GitHub manquant (propriété GH_TOKEN).';
  var url = 'https://api.github.com/repos/' + REPO + '/contents/' + FILE;
  var headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' };
  var res = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return 'Lecture du suivi impossible (' + res.getResponseCode() + ').';
  var meta = JSON.parse(res.getContentText());
  var data = JSON.parse(Utilities.newBlob(Utilities.base64Decode(meta.content.replace(/\n/g, ''))).getDataAsString('UTF-8'));
  var link = 'https://mail.google.com/mail/u/0/#all/' + m.getThread().getId();
  data.projects = data.projects || []; data.clients = data.clients || [];
  if (data.projects.some(function (p) { return (p.journal || []).some(function (j) { return j.text.indexOf(link) !== -1; }); })) return 'Ce mail est déjà dans le suivi.';

  var from = parseFrom(m.getFrom()), now = new Date().toISOString();
  var client = data.clients.filter(function (c) { return from.email && (c.email || '').toLowerCase() === from.email; })[0];
  if (!client) {
    var parts = (from.name || from.email.split('@')[0]).split(' ');
    client = { id: uid('c_'), firstname: parts.shift(), lastname: parts.join(' '), company: '', email: from.email, phone: '', address: '', deliveryAddress: '', fictif: false };
    data.clients.push(client);
  }
  var body = m.getPlainBody().replace(/\r/g, '').trim();
  data.projects.push({
    id: uid('p_'), createdAt: now, name: name, clientId: client.id, type: 'autre', types: ['autre'],
    hasBudget: false, hourBudget: null, hourlyRate: 45, price: null, status: 'Premier contact', statusChangedAt: now,
    deadline: '', invoiceUrl: '', description: '', fictif: false, steps: [], links: [], notes: '',
    journal: [{ id: uid('j_'), at: now, text: 'Mail du ' + Utilities.formatDate(m.getDate(), 'Europe/Paris', 'dd/MM/yyyy') + ' : ' + m.getSubject() + '\n' + link + '\n\n' + (body.length > 1500 ? body.slice(0, 1500) + '…' : body) }]
  });
  data.updatedAt = now;
  var put = UrlFetchApp.fetch(url, {
    method: 'put', headers: headers, contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ message: 'Suivi : projet ajouté depuis Gmail', sha: meta.sha,
      content: Utilities.base64Encode(JSON.stringify(data, null, 2), Utilities.Charset.UTF_8) })
  });
  var code = put.getResponseCode();
  if (code === 409 || code === 422) return 'conflit';
  return code === 200 || code === 201 ? '« ' + name + ' » ajouté au suivi.' : 'Enregistrement impossible (' + code + ').';
}

function parseFrom(s) {
  var m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>/.exec(s || '');
  return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: '', email: (s || '').trim().toLowerCase() };
}
function uid(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
