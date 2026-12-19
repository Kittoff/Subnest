# Subnest – Organisez vos abonnements YouTube

Extension gratuite pour Chrome et Firefox (même code, Manifest V3). Elle sert à :

- récupérer la liste de vos abonnements YouTube ;
- les ranger dans des groupes (une chaîne peut être dans plusieurs groupes), avec couleurs, ordre, glisser-déposer et recherche ;
- voir les dernières vidéos d'un groupe (avec ou sans les Shorts) ;
- exporter une sauvegarde complète avec les groupes (.json), ou une liste au format Google Takeout (.csv, compatible NewPipe, FreeTube…) ;
- importer un fichier .json de l'extension, un CSV Google Takeout, ou un simple fichier texte avec une URL ou un @pseudo par ligne ;
- **directement dans YouTube** : une section « Mes groupes » dans la barre latérale ; cliquer sur un groupe affiche ses dernières vidéos sans quitter YouTube, et « Ranger … » range la chaîne de la page affichée (page de chaîne ou vidéo) ;
- s'abonner (ou se désabonner) en lot, par exemple pour transférer ses abonnements vers un autre compte.

Toutes les données restent dans votre navigateur. Rien n'est envoyé ailleurs que vers youtube.com.

## Installation
Il y a deux fichiers, un par famille de navigateurs. Chrome et Firefox n'acceptent pas la même façon de déclarer les tâches de fond.
- `subnest-chrome-….zip` : Chrome, Edge, Brave, Opera.
- `subnest-firefox-….zip` : Firefox.

Si vous modifiez le code, relancez `python3 build.py` pour refaire les deux versions dans `dist/`.

### Chrome, Edge, Brave, Opera
1. Dézippez `subnest-chrome-….zip` dans un dossier qui restera en place, par exemple dans Documents.
2. Ouvrez `chrome://extensions`, puis activez le **Mode développeur** (en haut à droite).
3. Cliquez sur **Charger l'extension non empaquetée** et choisissez ce dossier. Si l'ancienne version est installée, supprimez-la d'abord.
4. Épinglez l'icône via la pièce de puzzle.

### Firefox
- **Pour tester** : ouvrez `about:debugging#/runtime/this-firefox`, cliquez sur **Charger un module complémentaire temporaire…** et choisissez le fichier `subnest-firefox-….zip` (ou le `manifest.json` du dossier dézippé). L'extension disparaît au redémarrage de Firefox.
- **Pour l'installer définitivement** : Firefox n'accepte que les extensions signées. La signature est gratuite. Créez un compte sur addons.mozilla.org, puis allez dans *Developer Hub → Submit a New Add-on* et choisissez **On your own** (non listée, pour vous seul). Envoyez `subnest-firefox-….zip` ; vous recevez un fichier .xpi signé à installer.
  En ligne de commande : `npx web-ext sign --channel=unlisted --api-key=… --api-secret=…`.
- Si Firefox affiche le bandeau « L'extension a besoin de l'accès à youtube.com », cliquez sur **Autoriser**.

## Utilisation
1. Connectez-vous à YouTube dans ce navigateur.
2. Cliquez sur l'icône de l'extension, puis sur **Ouvrir le gestionnaire**, puis sur **Synchroniser avec YouTube**. Un onglet YouTube s'ouvre en arrière-plan s'il le faut.
3. Créez des groupes à gauche. Pour y ranger des chaînes, glissez-les dessus, utilisez le menu « ＋ groupe » de chaque chaîne, ou cochez plusieurs chaînes puis choisissez « Ajouter au groupe… ».
4. Sur YouTube, la section **Mes groupes** apparaît dans la barre latérale de gauche, quand celle-ci est dépliée (bouton ☰). Cliquez sur un groupe pour voir ses vidéos, et appuyez sur Échap ou ✕ pour fermer. Sur une vidéo ou une page de chaîne, **Ranger …** ajoute la chaîne à vos groupes. Vous pouvez masquer cette section depuis le menu de l'icône.
5. Dans le gestionnaire, l'onglet **Dernières vidéos** affiche les vidéos récentes du groupe sélectionné.

### Transférer ses abonnements vers un autre compte
1. Sur l'ancien compte, faites **Exporter → Sauvegarde complète (.json)**.
2. Connectez-vous au nouveau compte sur YouTube, puis faites **Synchroniser**.
3. Faites **Importer…** et choisissez le fichier, puis cliquez sur **M'abonner à N chaînes**.
   L'extension s'abonne à une chaîne toutes les 2 à 3 secondes, pour éviter d'être bloquée par YouTube. Laissez l'onglet YouTube ouvert ; vous pouvez annuler à tout moment.

## Thème clair / sombre
- Dans YouTube, la section « Mes groupes », le panneau des vidéos et la fenêtre « Ranger » suivent automatiquement le thème de YouTube, y compris si vous en changez en cours de route.
- La page de gestion et le menu de l'icône suivent le thème que YouTube avait la dernière fois que vous l'avez ouvert (option « Thème : comme YouTube »). Vous pouvez aussi forcer « clair » ou « sombre » avec le menu en haut de la page de gestion.

## Fonctions dans YouTube (v1.3)
- **Nouvelles vidéos** : à côté de chaque groupe, une pastille rouge indique combien de vidéos sont sorties depuis votre dernière ouverture du groupe, sans compter celles que vous avez déjà vues. Les flux sont mis à jour toutes les 15 minutes tant qu'un onglet YouTube est ouvert.
- **Vidéos vues** : toute vidéo que vous ouvrez sur YouTube est mémorisée comme vue. Dans le panneau d'un groupe, vous pouvez masquer les vidéos vues, marquer une vidéo comme vue ou non vue (bouton ✓ au survol de la miniature), ou cliquer sur **Tout marquer comme vu**.
- **▶ Tout lire** lance une playlist temporaire avec les 50 dernières vidéos non vues du groupe, de la plus ancienne à la plus récente. Rien n'est créé sur votre compte.
- **Bouton « Ranger »** à côté de S'abonner (sous une vidéo ou sur une page de chaîne). Il affiche les groupes de la chaîne.
- **Après un abonnement**, une petite fenêtre propose de ranger la chaîne tout de suite.
- **Barre latérale réduite** : une entrée « Groupes » avec le total de nouvelles vidéos.
- **Recherche** dans la liste des groupes quand vous en avez plus de 8.
- **Synchronisation automatique** : une fois par jour, à l'ouverture de YouTube.

Chaque fonction peut être désactivée dans **⚙ Réglages** (page de gestion).

## Nouveautés v1.4
**Dans YouTube**
- **Filtres sur la page Abonnements** : des boutons par groupe (plus « Tous » et « Sans groupe ») en haut de la vraie page Abonnements, avec les options « Masquer les vues » et « Masquer les Shorts ».
- **Playlists** : le bouton ＋ sur une miniature, ou « ＋ Playlist » pour tout le groupe, ajoute les vidéos à « À regarder plus tard » ou à l'une de vos playlists.
- **Raccourcis clavier** : Alt+G ouvre ou ferme les groupes. Dans le panneau : 1 à 9 ou ←/→ pour changer de groupe, P pour tout lire, M pour tout marquer comme vu, Échap pour fermer.
- **Emojis** pour les groupes, à la place de la pastille de couleur.
- **Rangement automatique à l'abonnement** : les groupes dont les règles correspondent sont cochés tout seuls (étiquette « auto »).

**Dans la page de gestion**
- **Chaînes inactives** : analyse de tous vos abonnements, puis liste des chaînes sans vidéo depuis 3 mois, 6 mois, 1 an ou 2 ans. Sélectionnez-les puis cliquez sur « Me désabonner ».
- **Étiquettes automatiques** : bouton ✎ d'un groupe, puis des mots-clés (par exemple « cuisine, recette »). Les chaînes correspondantes sont rangées à chaque synchronisation et à chaque abonnement. Une chaîne retirée à la main n'est jamais remise.
- **Vue en colonnes** : une colonne de vidéos par groupe, côte à côte.
- **Statistiques** : chaînes et vidéos de la semaine par groupe, et les chaînes les plus actives.
- **Partager un groupe** : bouton ✎, puis « Partager ce groupe ». La personne qui reçoit le fichier l'importe et peut s'abonner à tout le groupe d'un coup.
- **Notifications** : bouton ✎, puis « Me prévenir des nouvelles vidéos ». Vous êtes prévenu même quand YouTube est fermé, tant que le navigateur est ouvert. La fréquence se règle dans ⚙ Réglages.
- **Synchronisation entre appareils** (⚙ Réglages) : vos groupes passent par le compte de votre navigateur, Chrome ↔ Chrome ou Firefox ↔ Firefox.
- **Sauvegarde automatique** (⚙ Réglages) : un fichier par semaine dans Téléchargements/Subnest. Le navigateur demande l'autorisation la première fois.

## Nouveautés v1.5 : la fiche de chaîne au survol
Partout sur YouTube (page Abonnements, accueil, recherche, sous les vidéos…), gardez la souris une demi-seconde sur le nom ou l'avatar d'une chaîne pour afficher sa fiche :
- photo, nom, @pseudo, nombre d'abonnés et de vidéos, début de la description ;
- ses vidéos dans une liste qui défile, triables en **Récentes**, **Populaires** ou **Anciennes**, plus un onglet **Lives** (direct en cours, lives programmés avec leur date, lives passés). Un indicateur 🔴 EN DIRECT apparaît si la chaîne est en direct. Les vidéos ont leur durée et nombre de vues. La suite se charge quand vous descendez dans la liste ;
- vos groupes : un clic ajoute la chaîne à un groupe ou l'en retire ;
- un bouton **S'abonner**, qui applique aussi les règles de rangement automatique. Quand vous êtes déjà abonné, le bouton propose de se désabonner, avec une confirmation en deux clics.

La fiche se désactive dans ⚙ Réglages.

## Recherche intelligente (v1.10)
La recherche de la page de gestion regarde le nom de la chaîne, son @pseudo, sa description, les titres de ses vidéos récentes, sa **langue** et ses **sujets** :
- « japon », « japonais », « japan » ou « 日本 » trouvent les chaînes en japonais. Ça marche aussi pour le coréen, le chinois, l'anglais, l'espagnol…
- « sport » trouve le foot, la F1, la NBA… ; « cuisine », « voyage », « tech », « musique », « jeux vidéo », « anime »… : 27 sujets reconnus en plusieurs langues.
- Plusieurs mots se combinent : « cuisine japon ».
- Sous la recherche, des **filtres rapides** proposent les langues et sujets présents dans vos abonnements, avec leur nombre.
- Pour une recherche plus précise, cliquez sur **« ✨ Améliorer la recherche »** : l'extension lit les vidéos récentes de toutes vos chaînes. La description des chaînes est enregistrée à la prochaine synchronisation.

## Sauvegarde automatique (v1.9)
Vos groupes sont protégés de deux façons :
1. **Dans le compte du navigateur**, automatiquement et sans rien faire : une copie compressée des groupes, de la liste des chaînes, des règles et des réglages est mise à jour à chaque changement. Si l'extension est supprimée puis réinstallée, la page de gestion propose **« Restaurer »**. Il faut que la synchronisation du navigateur soit activée : compte Google connecté dans Chrome, compte Firefox avec la synchronisation des modules.
2. **Dans un fichier** (`Téléchargements/Subnest/sauvegarde-auto.json`), si vous l'activez : la page de gestion le propose une fois, et c'est aussi dans ⚙ Réglages. Le fichier est mis à jour quand vos groupes changent, avec en plus une copie datée chaque semaine. C'est la protection la plus sûre, car elle ne dépend de rien d'autre. Pour restaurer : **Importer…** ou **« Restaurer depuis un fichier… »**.

Pour Chrome, l'identifiant de l'extension est maintenant fixe (`mheggpolbjegonlgdccbcilacpkijahb`), quel que soit le dossier où elle est installée. C'est ce qui permet de retrouver la sauvegarde du compte après une réinstallation.

## Nouveautés v1.8
**Faire le tri**
- **Dernière fois regardée :** chaque chaîne indique quand vous l'avez regardée pour la dernière fois, son rythme de publication (vidéos par mois) et la date de sa dernière vidéo. Cliquez sur **« Importer mon historique YouTube »** (bandeau au-dessus de la liste, ou ⚙ Réglages → Lecture) pour partir de votre historique YouTube. Sinon, le suivi ne commence qu'à l'installation.
- **« Abonnements les plus récents » :** YouTube ne donne pas la date d'abonnement. Ce tri ne classe donc que les chaînes auxquelles vous vous abonnez après la première synchronisation.
- **Nouveaux tris :** « regardées il y a le plus longtemps », « dernière vidéo la plus ancienne », « publient le plus souvent ».
- **Filtre « Regardées » :** jamais, ou pas depuis 1 mois, 3 mois, 6 mois ou 1 an.
- **Sélection rapide :** toutes les chaînes affichées, inverser, jamais regardées, pas regardées depuis 6 mois, sans vidéo depuis 6 mois, ou tout sauf certains groupes.
- **Annuler un désabonnement en masse :** bouton « Me réabonner à ces N chaînes », à la fin de l'opération et dans « Hors abonnements ».

**YouTube plus agréable**
- **Mode concentration** (menu de l'icône ou ⚙ Réglages) : l'accueil est remplacé par la page Abonnements, et vous choisissez ce qui disparaît (suggestions à côté des vidéos, vignettes de fin, Shorts, commentaires).
- **Masquer partout :** bouton « 🚫 Masquer » dans la fiche d'une chaîne, et mots-clés à masquer dans ⚙ Réglages. Ils disparaissent de l'accueil, de la recherche et des suggestions.
- **Durée des vidéos** dans le panneau des groupes, avec les filtres < 10 min, 10–30 min et > 30 min.
- **« J'ai 20 minutes » :** indiquez votre temps, et l'extension compose une suite de vidéos non vues qui tient dedans.
- **Vitesse par chaîne :** changez la vitesse une fois, elle est réappliquée aux prochaines vidéos de cette chaîne.
- **En cours :** la liste des vidéos commencées et pas finies, à reprendre là où vous vous êtes arrêté. Elle est dans « Mes groupes » sur YouTube et dans la page de gestion.

## Langues (v1.7)
L'extension s'affiche dans la langue du navigateur, qui est en général celle du système : **français, anglais, italien, espagnol ou japonais**. Pour toute autre langue, elle s'affiche en anglais.
- Les textes sont dans `_locales/<langue>/messages.json`. Pour ajouter une langue, copiez le dossier `en` sous le code de la langue (`de`, `pt_BR`…) et traduisez les valeurs `message`. Les `$1`, `$2`… sont remplacés par des nombres ou des noms.
- Ce qui vient de YouTube (titres, descriptions, nombre d'abonnés, « il y a 3 jours » dans la fiche de survol) reste dans la langue de votre compte YouTube.
- Le rapport de diagnostic reste en français.

## En cas de problème : le diagnostic
Ouvrez **⚙ Réglages** dans la page de gestion, cliquez sur **Tester la connexion à YouTube**, puis sur **Copier le rapport**, et envoyez le texte copié. Le rapport ne contient ni mot de passe ni cookie : seulement des compteurs, vos réglages et le journal des erreurs.

## Bon à savoir
- L'extension utilise l'API interne du site YouTube, c'est-à-dire la même que la page web. Si YouTube change son site, la synchronisation ou l'abonnement en lot peuvent cesser de marcher. Dans ce cas, c'est `content.js` qu'il faut adapter. Si la section « Mes groupes » n'apparaît plus, c'est `sidebar.js` (fonction `injectSection`).
- Si la synchronisation ne renvoie rien, l'extension ne modifie pas vos données.
- Pour faire beaucoup d'abonnements d'un coup (plusieurs centaines), procédez en plusieurs fois. Pour un premier essai de l'abonnement en lot, testez avec une seule chaîne.
- Les flux de YouTube ne donnent que les 15 dernières vidéos de chaque chaîne.
- « Tout lire » repose sur une adresse YouTube (`watch_videos`) qui n'est pas officiellement documentée.
- « Hors abonnements » regroupe les chaînes importées ou désabonnées. Elles restent dans vos groupes tant que vous ne les retirez pas de la liste.

## Fichiers
- `manifest.json` : déclaration de l'extension, commune à Chrome et Firefox.
- `content.js` : s'exécute sur youtube.com (lecture des abonnements, abonnement/désabonnement, recherche des @pseudos).
- `manager.html/.css/.js` : la page de gestion.
- `background.js` : notifications, synchronisation entre appareils, sauvegarde automatique.
- `sidebar.js/.css` : la section « Mes groupes » et le panneau des vidéos dans YouTube.
- `popup.html/.js` : le petit menu de l'icône.
- `common.js` : stockage, lecture et écriture des CSV et JSON.
