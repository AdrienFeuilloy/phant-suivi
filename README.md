# phant-suivi

Appli web installable (téléphone et ordinateur) pour suivre les projets de PhantStudio : clients, projets, chrono, planning, statistiques, et l'état du site PhantStudio.

Site statique (HTML, CSS, JavaScript), sans outil de compilation, hébergé sur GitHub Pages : https://adrienfeuilloy.github.io/phant-suivi/

## Les onglets
Tableau de bord, Chrono & notes, Projets, Planning, Clients, Stats, Gabarits (grilles de composition à télécharger en SVG), Site (pages en ligne ou en travail, liste « Avant le lancement », derniers changements ; lecture seule).

## Où sont les données
Sur l'appareil (stockage du navigateur) et dans `data.json` du dépôt privé `donnees-privees`, synchronisé par l'API GitHub à chaque modification. Ce dépôt public ne contient que le code : aucune donnée, aucun jeton en clair.

## Rendez-vous Google Agenda
Les RDV de l'agenda Google « Phant » arrivent dans le Planning et dans la fiche du projet concerné, avec leur description, leurs documents Google et un champ « Notes de réunion » (enregistré dans `data.json`). Ils sont lus dans `JSON_RDV.json` (dépôt privé), écrit par l'automate « Agenda Phant » de `donnees-privees`. Rattachement : `#Nom du projet` dans le titre ou la description, sinon le nom du client dans le titre ; sinon le RDV est proposé « à rattacher ». « Copier le lien » donne une adresse (`#rdv=…`) à coller dans l'événement Google pour revenir sur la note en un clic. Les deadlines et dates d'étapes partent vers un agenda Google « PhantStudio » par le même automate (l'export .ics reste disponible).

## Connexion
Identifiant + mot de passe propres à cette appli. Le jeton GitHub est chiffré dans `acces.json` de ce dépôt. Ne jamais le partager avec une autre appli. Si un dépôt est renommé, changer son nom dans les réglages de l'appli et refaire « Activer le login ».

## Fichiers
| Fichier | Rôle |
|---|---|
| `index.html`, `style.css`, `tailwind.css` | Pages et styles (charte PhantStudio v2.0) |
| `script.js` | Toute la logique de l'appli |
| `sw.js`, `manifest.webmanifest` | Fonctionnement hors connexion et installation |
| `accueil/` | Page « Nouvel onglet » PHANT. (extension Chrome) |
| `gabarits/` | Gabarits de grille SVG (affiches, carte, faire-part, web) |
| `fonts/`, `vendor/` | Polices et bibliothèque d'icônes hébergées ici (aucun script extérieur) |
| `acces.json` | Jeton chiffré (ne pas régénérer sans raison) |

## Règles
Aucune mention d'IA dans ce dépôt public. Politique de sécurité du contenu stricte : aucun script extérieur, connexions seulement vers api.github.com.
