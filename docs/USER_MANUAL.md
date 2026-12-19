# User manual / Manuel d'utilisation

**[English](#english)** · **[Français](#français)**

Human Anatomy Visualizer, December 2026 / décembre 2026

## English

Human Anatomy Visualizer shows the human **heart** and **lungs** in 3D in your browser. You can turn
them, look inside, read what each part does and test yourself with a quiz. There is no account and
nothing to pay.

> **Educational use only.** This is not a medical tool. Do not use it for diagnosis or treatment. The
> texts have not yet been reviewed by a medical specialist.

### 1. Open the app

Go to <https://omar1538.github.io/human-anatomy-visualizer/>.

| Device                   | Browser                        |
| ------------------------ | ------------------------------ |
| Windows, Mac, Chromebook | Chrome or Edge, recent version |
| Android phone or tablet  | Chrome, recent version         |
| iPhone, iPad, Mac        | Safari 26 or later             |

![The app when it opens, with the heart and its layers](images/manual/overview-en.jpg)

- **Top bar:** the mode (Explore or Quiz), the organ (Heart or Lungs), search, share, About (ⓘ) and
  the language (EN or FR).
- **Left panel:** what the selected structure is and does. On a phone, it is at the bottom.
- **Over the 3D view:** the tools.

### 2. Move around the organ

| To do this           | Mouse or touchpad                       | Touch screen          |
| -------------------- | --------------------------------------- | --------------------- |
| Turn the organ       | Drag with the left button               | Drag with one finger  |
| Zoom                 | Mouse wheel, or scroll with two fingers | Pinch                 |
| Move it sideways     | Drag with the right button              | Drag with two fingers |
| Go back to the start | **⟲** button                            | **⟲** button          |

### 3. Learn about a structure

1. Click or tap a part of the organ. It turns orange.
2. Read its card: its function, its location and key facts.
3. Press **Fly to** to bring the camera to it, or **Isolate** to see it alone. **Show all** brings
   the rest back.
4. Close the card with **×** or the Escape key.

![The card of the left ventricle](images/manual/learn-en.jpg)

**Search by name:** press the magnifying glass, or the `/` key, and type a name such as "mitral". Pick
a result with the mouse, or with the arrow keys and Enter. Search looks in the organ on screen.

![Searching for "valve"](images/manual/search-en.jpg)

### 4. Look inside: the tools

| Tool           | What it does                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| **Layers**     | Shows or hides each group, such as the valves or the coronary arteries. Press a group's name to read about it |
| **Slice**      | Cuts the organ. Choose a direction, move the slider, and tick "Keep the other half" to see the other side     |
| **Isolate**    | Shows only the selected structure. Select one first                                                           |
| **X-ray**      | Makes everything see-through, so you see the inner parts                                                      |
| **Blood flow** | Shows the blood moving in time with the heartbeat. It can take a few seconds to appear the first time         |
| **Labels**     | Writes the names on the model                                                                                 |

Press a tool again to switch it off. To stop a cut, choose **Off** in the Slice panel.

![A cut through the heart, from front to back](images/manual/slice-en.jpg)

![The x-ray view](images/manual/xray-en.jpg)

With Blood flow, **blue** is blood poor in oxygen and **red** is blood rich in oxygen. These are the
usual colours in textbooks: real blood is never blue.

![The blood flow through the heart](images/manual/flow-en.jpg)

### 5. Test yourself: the quiz

Press **Quiz** in the top bar. A quiz has up to 10 questions about the organ on screen.

- **Find it:** click the structure on the model. You can turn and zoom first.
- **Name it:** a structure is highlighted; choose its name.
- **Questions:** choose the right answer about how the organ works.
- **Mixed:** all three kinds.

After each answer, the app shows the right one with a short explanation. At the end, you see your score
and what to review, and you can retry the questions you missed. Your best score is kept for each organ,
on this device only. Press **Explore** to leave the quiz.

![A quiz question](images/manual/quiz-en.jpg)

### 6. Share a view

Teachers can prepare a view (organ, angle, cut, hidden layers, selected structure), then press the share
button in the top bar. The link is copied. Anyone who opens it sees the same view.

### 7. Install it and use it offline

After your first visit with internet, the app also works without a connection. To install it like an app:

- **Computer (Chrome or Edge):** press the install icon at the right of the address bar.
- **Android (Chrome):** menu **⋮**, then "Install app" or "Add to Home screen".
- **iPhone or iPad (Safari):** Share button, then "Add to Home Screen".

![The app on a phone](images/manual/phone-en.jpg)

### 8. See the organ in your room (augmented reality)

> **Experimental.** This mode has not yet been tested on a real phone.

You need an Android phone with ARCore and a recent Chrome. In `chrome://flags`, turn on **WebXR
Projection Layers**, **WebXR/WebGPU Bindings** and **WebXR Incubations**, then restart Chrome. If your
phone can do it, **View in AR** appears in the top bar.

1. Select a structure to place it alone, or select nothing to place the whole organ.
2. Press **View in AR** and allow the camera.
3. Point at a table or the floor. Tap to place the organ; tap elsewhere to move it.
4. Drag with one finger to turn it, pinch to resize it, and walk around it.
5. Press **Exit AR** to finish.

**With the marker card:** press **ⓘ**, then **AR features and marker card**, then **Print the card**. It
must be 15 cm wide on paper. Put it on a table and point the phone at it: the organ stands on the card.

The same window lists the AR features and tells you why AR cannot start on your device.

![The AR features window](images/manual/ar-en.jpg)

### 9. If something goes wrong

| Problem                           | What to do                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| "WebGPU is required"              | Use one of the browsers in section 1, up to date, with graphics acceleration on in its settings |
| There is no **View in AR** button | Your device or browser does not support it. Everything else works                               |
| **Isolate** does nothing          | Select a structure first                                                                        |
| A part of the organ is missing    | Press **Show all** if it is displayed, turn on all the Layers, and set Slice to **Off**         |
| The organ is out of sight         | Press **⟲**                                                                                     |
| The app does not open offline     | Open it once with internet and wait until the organ appears                                     |

**Your privacy:** the app collects no personal data. Your language and quiz scores stay on your device.
The authors of the 3D models are credited in the About window (**ⓘ**).

## Français

Human Anatomy Visualizer montre le **cœur** et les **poumons** humains en 3D dans votre navigateur. Vous
pouvez les tourner, regarder à l'intérieur, lire le rôle de chaque partie et vous tester avec un quiz.
Il n'y a ni compte à créer, ni rien à payer.

> **Usage pédagogique uniquement.** Ce n'est pas un outil médical : ne l'utilisez pas pour un diagnostic
> ou un traitement. Les textes n'ont pas encore été relus par un spécialiste.

### 1. Ouvrir l'application

Allez sur <https://omar1538.github.io/human-anatomy-visualizer/>.

| Appareil                      | Navigateur                      |
| ----------------------------- | ------------------------------- |
| Windows, Mac, Chromebook      | Chrome ou Edge, version récente |
| Téléphone ou tablette Android | Chrome, version récente         |
| iPhone, iPad, Mac             | Safari 26 ou plus récent        |

![L'application à l'ouverture, avec le cœur et ses calques](images/manual/overview-fr.jpg)

- **Barre du haut :** le mode (Explorer ou Quiz), l'organe (Cœur ou Poumons), la recherche, le partage,
  À propos (ⓘ) et la langue (EN ou FR).
- **Panneau de gauche :** ce qu'est la structure sélectionnée et son rôle. Sur un téléphone, il est en
  bas.
- **Sur la vue 3D :** les outils.

### 2. Se déplacer autour de l'organe

| Pour              | Souris ou pavé tactile               | Écran tactile            |
| ----------------- | ------------------------------------ | ------------------------ |
| Tourner l'organe  | Glisser avec le bouton gauche        | Glisser avec un doigt    |
| Zoomer            | Molette, ou défilement à deux doigts | Pincer                   |
| Le déplacer       | Glisser avec le bouton droit         | Glisser avec deux doigts |
| Revenir au départ | Bouton **⟲**                         | Bouton **⟲**             |

### 3. Découvrir une structure

1. Cliquez ou touchez une partie de l'organe. Elle devient orange.
2. Lisez sa fiche : sa fonction, sa localisation et les points à retenir.
3. Appuyez sur **Y aller** pour amener la caméra dessus, ou sur **Isoler** pour la voir seule. **Tout
   afficher** fait revenir le reste.
4. Fermez la fiche avec **×** ou la touche Échap.

![La fiche du ventricule gauche](images/manual/learn-fr.jpg)

**Chercher par nom :** appuyez sur la loupe, ou sur la touche `/`, et tapez un nom, par exemple
« mitrale ». Choisissez un résultat à la souris, ou avec les flèches et Entrée. La recherche porte sur
l'organe affiché.

![Recherche du mot « valve »](images/manual/search-fr.jpg)

### 4. Regarder à l'intérieur : les outils

| Outil            | Ce qu'il fait                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Calques**      | Affiche ou masque chaque groupe, comme les valves ou les artères coronaires. Appuyez sur le nom d'un groupe pour lire sa fiche |
| **Coupe**        | Coupe l'organe. Choisissez une direction, déplacez le curseur, et cochez « Garder l'autre moitié » pour voir l'autre côté      |
| **Isoler**       | Affiche seulement la structure sélectionnée. Sélectionnez-en une d'abord                                                       |
| **Rayons X**     | Rend tout transparent, pour voir les parties internes                                                                          |
| **Flux sanguin** | Montre le sang qui circule au rythme du cœur. La première fois, il peut mettre quelques secondes à apparaître                  |
| **Étiquettes**   | Écrit les noms sur le modèle                                                                                                   |

Appuyez de nouveau sur un outil pour l'arrêter. Pour arrêter une coupe, choisissez **Aucune** dans le
panneau Coupe.

![Une coupe du cœur, d'avant en arrière](images/manual/slice-fr.jpg)

![La vue en rayons X](images/manual/xray-fr.jpg)

Avec Flux sanguin, le **bleu** est le sang pauvre en oxygène et le **rouge** le sang riche en oxygène. Ce
sont les couleurs habituelles des manuels : le sang réel n'est jamais bleu.

![Le flux sanguin dans le cœur](images/manual/flow-fr.jpg)

### 5. Se tester : le quiz

Appuyez sur **Quiz** dans la barre du haut. Un quiz compte jusqu'à 10 questions sur l'organe affiché.

- **Trouver :** cliquez sur la structure demandée. Vous pouvez tourner et zoomer avant.
- **Nommer :** une structure est en surbrillance ; choisissez son nom.
- **Questions :** choisissez la bonne réponse sur le fonctionnement de l'organe.
- **Mélange :** les trois types.

Après chaque réponse, l'application montre la bonne avec une courte explication. À la fin, vous voyez
votre score et ce qu'il faut revoir, et vous pouvez refaire les questions ratées. Votre meilleur score est
gardé pour chaque organe, sur cet appareil seulement. Appuyez sur **Explorer** pour quitter le quiz.

![Une question du quiz](images/manual/quiz-fr.jpg)

### 6. Partager une vue

Un enseignant peut préparer une vue (organe, angle, coupe, calques masqués, structure sélectionnée), puis
appuyer sur le bouton de partage dans la barre du haut. Le lien est copié. Toute personne qui l'ouvre voit
la même vue.

### 7. L'installer et l'utiliser hors ligne

Après une première visite avec internet, l'application fonctionne aussi sans connexion. Pour l'installer :

- **Ordinateur (Chrome ou Edge) :** appuyez sur l'icône d'installation à droite de la barre d'adresse.
- **Android (Chrome) :** menu **⋮**, puis « Installer l'application » ou « Ajouter à l'écran d'accueil ».
- **iPhone ou iPad (Safari) :** bouton Partager, puis « Sur l'écran d'accueil ».

![L'application sur un téléphone](images/manual/phone-fr.jpg)

### 8. Voir l'organe dans votre pièce (réalité augmentée)

> **Expérimental.** Ce mode n'a pas encore été testé sur un vrai téléphone.

Il faut un téléphone Android avec ARCore et un Chrome récent. Dans `chrome://flags`, activez **WebXR
Projection Layers**, **WebXR/WebGPU Bindings** et **WebXR Incubations**, puis redémarrez Chrome. Si votre
téléphone le permet, **Voir en RA** apparaît dans la barre du haut.

1. Sélectionnez une structure pour la placer seule, ou ne sélectionnez rien pour placer l'organe entier.
2. Appuyez sur **Voir en RA** et autorisez la caméra.
3. Visez une table ou le sol. Touchez l'écran pour placer l'organe ; touchez ailleurs pour le déplacer.
4. Glissez avec un doigt pour le tourner, pincez pour changer sa taille, et marchez autour.
5. Appuyez sur **Quitter la RA** pour terminer.

**Avec la carte marqueur :** appuyez sur **ⓘ**, puis **Fonctions de RA et carte marqueur**, puis
**Imprimer la carte**. Elle doit mesurer 15 cm de large sur le papier. Posez-la sur une table et visez-la
avec le téléphone : l'organe se pose sur la carte.

La même fenêtre liste les fonctions de RA et dit pourquoi la RA ne peut pas démarrer sur votre appareil.

![La fenêtre des fonctions de RA](images/manual/ar-fr.jpg)

### 9. En cas de problème

| Problème                                | Que faire                                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| « WebGPU est nécessaire »               | Utilisez un des navigateurs de la section 1, à jour, avec l'accélération graphique activée dans ses paramètres |
| Il n'y a pas de bouton **Voir en RA**   | Votre appareil ou votre navigateur ne le permet pas. Tout le reste fonctionne                                  |
| **Isoler** ne fait rien                 | Sélectionnez d'abord une structure                                                                             |
| Une partie de l'organe manque           | Appuyez sur **Tout afficher** s'il est affiché, activez tous les Calques, et mettez la Coupe sur **Aucune**    |
| L'organe n'est plus visible à l'écran   | Appuyez sur **⟲**                                                                                              |
| L'application ne s'ouvre pas hors ligne | Ouvrez-la une fois avec internet et attendez que l'organe apparaisse                                           |

**Vie privée :** l'application ne collecte aucune donnée personnelle. Votre langue et vos scores de quiz
restent sur votre appareil. Les auteurs des modèles 3D sont crédités dans la fenêtre À propos (**ⓘ**).
