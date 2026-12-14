# Bouton PHANT. dans Gmail

Ouvre un mail, clique sur PHANT. (barre de droite sur ordinateur, bas du mail sur téléphone), vérifie le nom du projet, puis clique sur « Ajouter au suivi ». Le suivi reçoit alors :
- un projet au statut « Premier contact » ;
- le client, retrouvé par son adresse e-mail ou créé s'il n'existe pas ;
- une note dans le journal du projet, avec un extrait du mail et le lien pour le rouvrir dans Gmail.

Un même mail n'est jamais ajouté deux fois.

## Installation (une fois, 10 minutes)
1. Sur GitHub, va dans Settings → Developer settings → Fine-grained tokens → Generate new token. Choisis le dépôt `donnees-privees` seulement, avec la permission Contents en lecture et écriture. Copie le jeton.
2. Sur script.google.com, crée un nouveau projet et nomme-le « PHANT. suivi ».
3. Dans Paramètres du projet (roue dentée) :
   - coche « Afficher le fichier manifeste appsscript.json » ;
   - plus bas, dans « Propriétés du script », ajoute une propriété `GH_TOKEN` et colle le jeton comme valeur.
4. Dans l'éditeur, remplace le contenu de `appsscript.json` et de `Code.gs` par ceux de ce dossier, puis enregistre.
5. Va dans Déployer → Tester les déploiements → Gmail → Installer. Accepte ensuite les autorisations à la première ouverture dans Gmail.

Le jeton reste dans les propriétés du script : il n'est jamais écrit dans un fichier. Si l'appli de suivi a des changements pas encore envoyés, elle garde quand même le projet ajouté depuis Gmail.
