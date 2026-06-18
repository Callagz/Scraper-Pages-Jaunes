# Scraper Pages Jaunes

Pipeline Node.js/Puppeteer pour collecter des données d'entreprises sur [Pages Jaunes](https://www.pagesjaunes.fr) à partir d'un secteur d'activité et d'une zone géographique, puis consolider, dédupliquer et enrichir ces données (site web + email) via des moteurs de recherche.

> ⚠️ Projet à but éducatif. Voir l'[avertissement légal](#-avertissement-légal) avant toute utilisation.

---

## 📋 Sommaire

- [Fonctionnement du pipeline](#-fonctionnement-du-pipeline)
- [Installation](#-installation)
- [Utilisation](#-utilisation)
- [Format des données](#-format-des-données-tsv)
- [Performance actuelle](#-performance-actuelle)
- [Avertissement légal](#-avertissement-légal)

---

## 🔧 Fonctionnement du pipeline

```
Input: config/pipeline.config.json (secteur, zones, nombre de pages, findWebsite, findEmail)
   ↓
main.js
   ├─→ Scraping Pages Jaunes (une fois par zone listée dans la config)
   │      → nom, téléphone, adresse, SIRET, code NAF, effectif
   ├─→ Consolidation       → fusionne tous les TSV bruts en un seul fichier
   ├─→ Déduplication       → supprime les doublons (clé : Entreprise + Adresse)
   ├─→ Recherche de site web   (si findWebsite=true)
   └─→ Recherche d'email       (si findEmail=true, à partir du site trouvé)
```

`findWebsite` et `findEmail` sont deux options indépendantes : on peut chercher uniquement les sites web, uniquement les emails (si une colonne `Site` est déjà renseignée), ou les deux à la suite.

`main.js` lit `config/pipeline.config.json` et enchaîne automatiquement toutes les étapes dans l'ordre. Chaque étape reste aussi un script indépendant qu'on peut relancer séparément — utile pour reprendre le pipeline à une étape précise sans tout relancer (voir [Utilisation](#-utilisation)).

Le scraper implémente plusieurs techniques pour limiter le risque de blocage par les systèmes anti-bot : délais aléatoires entre les requêtes, navigation en mode visible, sélecteurs CSS de secours en cas de changement du DOM cible.

---

## 🚀 Installation

```bash
git clone <url-du-repo>
cd scrapper-page-jaune
npm install
```

Dépendance principale : [Puppeteer](https://pptr.dev/) (pilote un Chrome headless/visible).

---

## ⚡ Utilisation

Toutes les commandes ci-dessous sont à lancer depuis la racine du repo. Les fichiers TSV générés atterrissent dans `outputs/` (non versionné).

### Pipeline complet, piloté par la config (recommandé)

Éditer `config/pipeline.config.json` :
```json
{
  "searchTerm": "plombier",
  "zones": ["Ain-01","Paris],
  "maxPages": 5,
  "findWebsite": false,
  "findEmail": false
}
```
- `searchTerm` (obligatoire) : terme recherché sur Pages Jaunes
- `zones` (obligatoire) : villes (`"Paris"`) ou départements (`"Nom-XX"`, ex. `"Ain-01"`)
- `maxPages` (optionnel, défaut 5) : pages de résultats scrapées par zone
- `findWebsite` / `findEmail` (optionnels, défaut `false`) : enrichissement, indépendants l'un de l'autre — étapes les plus longues car elles effectuent de vraies recherches web par entreprise

Puis lancer :
```bash
node main.js
# ou avec un autre fichier de config :
node main.js config/un-autre-run.json
```

### Étape par étape (équivalent manuel)

```bash
# Scraper une zone spécifique pour un secteur donné (3e argument maxPages optionnel)
node pipeline/step01-scraper-pagesjaunes.js "plombier" "Ain-01" 5

# Alternative : scraper les 101 départements français pour un même secteur
node scrape-all-regions.js "plombier"
node scrape-all-regions.js "plombier" "Aisne-02"   # reprendre à partir d'une zone précise

# Consolider tous les TSV bruts d'un même secteur (cherche dans outputs/)
node pipeline/step02-consolidate-tsv.js plombier

# Dédupliquer (clé : Entreprise + Adresse)
node pipeline/step03-deduplicate-tsv.js plombier

# Trouver le site web de chaque entreprise
node pipeline/opt04-find-website.js plombier_consolidated_deduplicated.tsv

# Trouver l'email de contact à partir du site web trouvé
node pipeline/opt05-find-email.js plombier_consolidated_deduplicated_with_website.tsv

# (Optionnel, indépendant) Vérifier la correspondance avec un code NAF cible
node pipeline/opt06-verify-naf.js plombier_consolidated_deduplicated.tsv 4322A
```

---

## 📋 Format des données (TSV)

Colonnes produites par le pipeline :

| Colonne | Description |
|---|---|
| `Entreprise` | Nom de l'entreprise |
| `Pappers` | Vide — à compléter séparément |
| `SIRET` | Numéro SIRET |
| `NAF` | Code NAF/APE |
| `Email` | Rempli par la recherche d'email |
| `Site` | Rempli par la recherche de site web |
| `Effectif` | Tranche d'effectif |
| `Téléphone` | Numéro de téléphone |
| `Adresse` | Adresse complète |
| `Departement` | Zone scrapée |

---

## 📊 Performance actuelle

Bilan d'un run réel du pipeline complet (`main.js`) sur un secteur et une zone : `searchTerm="plombier"`, `zones=["Ain-01"]`.

| Étape | Résultat | Temps mesuré |
|---|---|---|
| Scraping + consolidation + déduplication | 20 entreprises extraites → **19 uniques** (1 doublon supprimé) | variable (dépend des délais anti-détection) |
| Recherche de site web | **7 / 19** entreprises avec un site trouvé (37 %) | ~4 min 17 s (~13,5 s/entreprise) |
| Recherche d'email | **4 / 7** entreprises avec site → email trouvé (57 %) | ~48 s (~7 s/entreprise) |

À retenir :
- Le taux de réussite de la recherche de site web (~37 %) dépend beaucoup du secteur et de la présence en ligne des entreprises locales (beaucoup d'artisans n'ont pas de site).
- Une fois un site trouvé, le taux de réussite de la recherche d'email (~57 %) est correct, mais reste limité par la vérification d'adresse (un site dont le code postal ne correspond pas à celui de l'entreprise est rejeté pour éviter les faux positifs).
- Le temps de scraping initial (step01) dépend fortement des délais aléatoires anti-blocage et n'a pas été mesuré précisément sur ce run ; les étapes d'enrichissement (recherche de site/email), elles, tournent en headless et sont plus rapides et plus prévisibles.

---

## 🔐 Avertissement Légal

Ce scraper est conçu à des fins éducatives et de recherche. L'utilisation de scrapers peut violer les conditions d'utilisation de Pages Jaunes. Utilisez ce code de manière responsable et éthique :

- ✅ Respectez les délais entre requêtes
- ✅ Limitez le volume de données collectées
- ✅ Ne saturez pas les serveurs cibles
- ✅ Utilisez les données de manière éthique (RGPD : les données collectées concernent des tiers)
- ❌ Ne contournez pas les captchas de manière automatisée
- ❌ Ne revendez pas les données scrapées

**L'utilisateur est seul responsable de l'usage de ce code.**
