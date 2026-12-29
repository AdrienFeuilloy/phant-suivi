# phant-suivi

> **À la retraite depuis le 29/12/2026.** Projets, clients, chrono, facturation et journal sont dans Cerveau (mêmes données, `data.json`). `index.html` renvoie vers Cerveau ; l'ancienne appli complète reste dans `ancien.html` (gabarits, stats, site). Les dossiers `accueil/` et `gmail/` servent toujours.

Appli web installable (téléphone et ordinateur) pour suivre les projets de PhantStudio : clients, projets, chrono, planning, statistiques, et l'état du site PhantStudio.

Site statique (HTML, CSS, JavaScript), sans outil de compilation, hébergé sur GitHub Pages : https://adrienfeuilloy.github.io/phant-suivi/

## Les onglets
Tableau de bord (avec le chrono), Projets, Planning, Clients, Stats, Gabarits (grilles de composition à télécharger en SVG, plus un générateur sur mesure : format, fond perdu, marges, colonnes, rangées, gouttière → SVG aux mêmes calques), Site (pages en ligne ou en travail, liste « Avant le lancement », derniers changements ; lecture seule).

## La fiche projet
Trois zones : **Brief** (ce que veut le client ; boutons pour insérer le questionnaire de chaque type), **Étapes** (une liste par type coché, tuiles à glisser par la poignée, au clavier avec les flèches) et **Journal** (une seule chronologie : notes libres `journal`, notes de RDV `rdvNotes`, notes de session). Un projet peut avoir plusieurs types (`types` ; `type` garde le premier pour les automates). L'ancien carnet (`notes`) est repris une fois comme première note du journal et reste dans `data.json`. « Démarrer le RDV » lance le chrono et ouvre la note du RDV.

## Condensé
« Condensé » en haut de la fiche projet résume le projet en quelques lignes, prêtes à copier : client, statut, forfait, heures, deadline, prochain RDV, réponses remplies du Brief (sans les questions vides ni les règles), avancement des étapes et 3 dernières notes du journal.

## Fiches techniques
Dans le Brief, « Fiche technique… » ajoute la fiche d'un support (affiche, flyer ou dépliant, carte de visite, faire-part, logo et identité, pochette ou couverture), à remplir seul après le RDV : « À décider » (les vrais choix) puis « Règles » (repères solides, le gabarit de l'imprimeur prime) et le piège typique. Les règles vivent ici, plus dans Cerveau.
Le Brief reste un seul texte mais s'affiche en blocs : les notes libres, puis un bloc repliable par questionnaire ou fiche, avec son compteur de réponses (« 3/11 remplis »). Seul le bloc qu'on vient d'ajouter s'ouvre. Dans une fiche, les règles et le piège sont rangés sous « Règles à garder en tête », en lecture seule, hors du champ à remplir.

## Facturation et chrono
Fiche projet, section **Facturation** : acompte (40 % du forfait) et solde, cases « Acompte reçu » / « Solde reçu » (`depositPaidAt`, `balancePaidAt`), lien du devis ou de la facture. Cocher « Solde reçu » passe un projet « Livré » en « Terminé » et coupe l'alerte « Solde à vérifier ». Chrono : le choix du projet propose l'étape en cours et la catégorie avant de lancer ; à l'arrêt, la session est déjà enregistrée, la fenêtre sert seulement à ajouter une note. Les sections Liens et Sessions de la fiche sont repliées.

## Statuts et entraînement
7 statuts : Premier contact, Devis envoyé, En cours, En pause, Livré (fichiers envoyés, solde pas encore vu dans Qonto : alerte « Solde à vérifier » après 15 jours), Terminé, Sans suite. Un client ou un projet coché « Entraînement » s'affiche partout avec son badge pointillé, et n'est exclu que des Stats et du chiffre d'affaires.

## Bouton Gmail
Le dossier `gmail/` contient un module Gmail (Google Apps Script) : depuis un mail, « Ajouter au suivi » crée le projet en « Premier contact », avec le client et une note de journal (extrait + lien du mail). Installation : `gmail/LISEZMOI.md`. Si l'appli a des changements non envoyés au même moment, elle les fusionne avec ceux faits ailleurs (`fusion.js`, voir « Où sont les données »).

## Où sont les données
Sur l'appareil (stockage du navigateur) et dans `data.json` du dépôt privé `donnees-privees`, synchronisé par l'API GitHub à chaque modification. Si le fichier a changé ailleurs (Cerveau, bouton Gmail, autre appareil), `fusion.js` compare les deux versions à la dernière synchro et garde les changements des deux côtés ; pour une même valeur changée des deux côtés, l'appareil gagne. Test : `node --test tests/*.test.mjs`. Au retour sur l'appli, elle se recharge si rien n'est en cours de saisie. Ce dépôt public ne contient que le code : aucune donnée, aucun jeton en clair.

## Rendez-vous Google Agenda
Les RDV de l'agenda Google « Phant » arrivent dans le Planning et dans la fiche du projet concerné, avec leur description, leurs documents Google et leur note de réunion dans le journal du projet (enregistrée dans `data.json`). Ils sont lus dans `JSON_RDV.json` (dépôt privé), écrit par l'automate « Agenda Phant » de `donnees-privees`. Rattachement : `#Nom du projet` dans le titre ou la description, sinon le nom du client dans le titre ; sinon le RDV est proposé « à rattacher ». On peut aussi rattacher à la main dans les deux sens : « Rattacher un RDV… » dans le journal du projet, ou le choix du projet dans le Planning (RDV des 30 derniers jours compris) ; « Détacher » retire un RDV d'un projet. Les RDV d'aujourd'hui et de demain sont en tête de « À surveiller » ; un clic ouvre leur note. « Copier le lien » donne une adresse (`#rdv=…`) à coller dans l'événement Google pour revenir sur la note en un clic. Les deadlines et dates d'étapes partent vers un agenda Google « PhantStudio » par le même automate (l'export .ics reste disponible).

## Connexion
Identifiant + mot de passe propres à cette appli. Le jeton GitHub est chiffré dans `acces.json` de ce dépôt. Ne jamais le partager avec une autre appli. Si un dépôt est renommé, changer son nom dans les réglages de l'appli et refaire « Activer le login ».

## Fichiers
| Fichier | Rôle |
|---|---|
| `index.html`, `retraite.js`, `retraite.css` | Page « le suivi a déménagé » |
| `ancien.html`, `style.css`, `tailwind.css` | Pages et styles (charte PhantStudio v2.0) |
| `script.js` | Toute la logique de l'appli |
| `sw.js`, `manifest.webmanifest` | Fonctionnement hors connexion et installation |
| `accueil/` | Page « Nouvel onglet » PHANT. (extension Chrome) |
| `gabarits/` | Gabarits de grille SVG (affiches, carte, faire-part, web) |
| `fonts/`, `vendor/` | Polices et bibliothèque d'icônes hébergées ici (aucun script extérieur) |
| `acces.json` | Jeton chiffré (ne pas régénérer sans raison) |

## Règles
Aucune mention d'IA dans ce dépôt public. Politique de sécurité du contenu stricte : aucun script extérieur, connexions seulement vers api.github.com.
