// Étape optionnelle (déclenchée par "findWebsite" dans la config) : pour chaque
// entreprise d'un TSV, recherche son site web officiel et remplit la colonne "Site".
// Ne cherche aucun email — c'est le rôle de opt05-find-email.js, qui s'enchaîne après.
// Module autonome : aucune dépendance à un "email-scraper" partagé avec opt05.
const path = require('path');
const { launchHeadlessBrowser, configureLightweightPage, sleep } = require('./shared/browser-utils');
const { readTsvFile, writeTsvFile } = require('./shared/tsv-utils');

// Domaines à exclure des résultats de recherche : moteurs de recherche, annuaires
// d'entreprises, réseaux sociaux, sites d'avis... ce ne sont jamais le site officiel
// de l'entreprise recherchée.
const EXCLUDED_SITES = [
    'duckduckgo.com', 'google.com', 'bing.com', 'yahoo.com', 'search.brave.com', 'brave.com',
    'pagesjaunes.fr', 'pappers.fr', 'societe.com', 'verif.com', 'infogreffe.com',
    'sirene.fr', 'annuaire-entreprises.data.gouv.fr', 'data.gouv.fr',
    'linkedin.com', 'facebook.com', 'twitter.com', 'instagram.com', 'youtube.com',
    'mappy.com', 'autour-de-moi.com', 'nosavis.com', 'cylex-locale.fr', 'cybo.com',
    '118712.fr', 'trouver-ouvert.fr', 'kompass.com', 'europages.fr',
    'petitfute.com', 'firmania.fr', 'agricultureetliberte.fr', 'rubypayeur.com',
    'findglocal.com', 'justacote.com', 'ouvrirlemagazine.com', 'lesartisans.com',
    'avis.fr', 'tripadvisor.fr', 'yelp.com', 'foursquare.com',
    'apple.com', 'play.google.com', 'apps.apple.com',
    'reddit.com', 'quora.com', 'wikipedia.org',
    // Sites professionnels mais pas d'entreprises spécifiques
    'huissiers-', 'avocats-', 'notaires-', 'experts-comptables-'
];

// Mapping code département (2 premiers chiffres du code postal) -> nom, dérivé de
// data/regions-france.json (référence immuable) pour ne pas dupliquer cette liste.
// Chaque entrée est au format "Nom-Code" (ex: "Bouches-du-Rhône-13") : le code est
// tout ce qui suit le dernier tiret.
// La Corse (20) est ajoutée à part : les codes 2A/2B ne sont pas distingués depuis
// un code postal à 2 chiffres seul.
function buildDepartmentsMap() {
    const { regions } = require(path.join(__dirname, '..', 'data', 'regions-france.json'));
    const map = { '20': 'Corse' };

    for (const entry of regions) {
        const lastHyphen = entry.lastIndexOf('-');
        const code = entry.slice(lastHyphen + 1);
        const name = entry.slice(0, lastHyphen);
        map[code] = name;
    }

    return map;
}

const DEPARTMENTS = buildDepartmentsMap();

class WebsiteFinder {
    constructor(filePath = null) {
        this.filePath = filePath;
        this.browser = null;
        this.searchDelay = 2000;
        this.processedCount = 0;
        this.foundWebsites = 0;
    }

    async init() {
        this.browser = await launchHeadlessBrowser();
    }

    async close() {
        if (this.browser) {
            await this.browser.close();
        }
    }

    // Récupère le(s) site(s) web candidats d'une entreprise (jusqu'à 5), via
    // recherche DuckDuckGo/Brave/Bing filtrée.
    async findWebsite(companyName, address) {
        const page = await this.browser.newPage();

        try {
            await configureLightweightPage(page, 10000);

            const city = this.extractCityFromAddress(address);
            const results = new Set();

            // 1. Recherche nom + ville sur DuckDuckGo
            try {
                const basicQuery = `"${companyName}" "${city}"`;
                const basicUrl = `https://duckduckgo.com/?q=${encodeURIComponent(basicQuery)}&t=h_`;

                console.log(`🔍 Recherche DuckDuckGo: "${companyName}" + "${city}"`);
                await page.goto(basicUrl, { waitUntil: 'domcontentloaded' });
                await sleep(this.searchDelay);

                const basicResults = await this.extractDuckDuckGoResultsWithMatching(page, companyName);
                basicResults.forEach(url => results.add(url));

            } catch (error) {
                console.log(`⚠️ Recherche basique échouée: ${error.message}`);
            }

            // 2. Recherche nom + ville sur Brave
            try {
                const braveQuery = `"${companyName}" "${city}"`;
                const braveUrl = `https://search.brave.com/search?q=${encodeURIComponent(braveQuery)}`;

                await sleep(1000);
                console.log(`🔍 Recherche Brave: "${companyName}" + "${city}"`);
                await page.goto(braveUrl, { waitUntil: 'domcontentloaded' });
                await sleep(this.searchDelay);

                const braveResults = await this.extractBraveResultsWithMatching(page, companyName);
                braveResults.forEach(url => results.add(url));

            } catch (error) {
                console.log(`⚠️ Recherche Brave échouée: ${error.message}`);
            }

            // 3. Recherche nom + ville + contact sur Bing
            try {
                const locationQuery = `"${companyName}" "${city}" contact`;
                const locationUrl = `https://www.bing.com/search?q=${encodeURIComponent(locationQuery)}`;

                await sleep(1000);
                console.log(`🔍 Recherche Bing: "${companyName}" + "${city}" + contact`);
                await page.goto(locationUrl, { waitUntil: 'domcontentloaded' });
                await sleep(this.searchDelay);

                const locationResults = await this.extractBingResultsWithMatching(page, companyName);
                locationResults.forEach(url => results.add(url));

            } catch (error) {
                console.log(`⚠️ Recherche locale échouée: ${error.message}`);
            }

            // 4. Si aucun site trouvé, recherche élargie nom + secteur géographique
            if (results.size === 0) {
                try {
                    const department = this.extractDepartmentFromAddress(address);
                    const expandedQuery = `"${companyName}" "${department}" site:*.fr OR site:*.com`;
                    const expandedUrl = `https://duckduckgo.com/?q=${encodeURIComponent(expandedQuery)}&t=h_`;

                    await sleep(1000);
                    console.log(`🔍 Recherche élargie: "${companyName}" + "${department}"`);
                    await page.goto(expandedUrl, { waitUntil: 'domcontentloaded' });
                    await sleep(this.searchDelay);

                    const expandedResults = await this.extractDuckDuckGoResultsWithMatching(page, companyName);
                    expandedResults.forEach(url => results.add(url));

                } catch (error) {
                    console.log(`⚠️ Recherche élargie échouée: ${error.message}`);
                }
            }

            await page.close();
            return Array.from(results).slice(0, 5);

        } catch (error) {
            console.log(`❌ Erreur recherche ${companyName}: ${error.message}`);
            await page.close();
            return [];
        }
    }

    // Vérifie qu'une URL est un site officiel d'entreprise (pas un annuaire/réseau
    // social/moteur de recherche) et retourne son score de correspondance : le nombre
    // de mots-clés de l'entreprise trouvés dans le nom de domaine (0 = exclu ou aucune
    // correspondance). Utilisé pour classer les candidats entre eux, pas juste les
    // accepter/rejeter — un domaine qui matche 2 mots-clés est préféré à un domaine
    // qui n'en matche qu'1, même si ce dernier est apparu avant dans les résultats.
    matchScore(url, companyKeywords) {
        if (!url) return 0;
        const lowerUrl = url.toLowerCase();

        for (const excluded of EXCLUDED_SITES) {
            if (lowerUrl.includes(excluded)) return 0;
        }

        if (!(lowerUrl.includes('.fr') || lowerUrl.includes('.com') ||
              lowerUrl.includes('.net') || lowerUrl.includes('.org') || lowerUrl.includes('.eu'))) {
            return 0;
        }

        if (lowerUrl.includes('/search') || lowerUrl.includes('/annuaire') ||
            lowerUrl.includes('/directory') || lowerUrl.includes('/listing') ||
            lowerUrl.includes('annuaire') || lowerUrl.includes('directory')) {
            return 0;
        }

        try {
            const hostname = new URL(url).hostname.replace('www.', '').toLowerCase();
            const matchedKeywords = companyKeywords.filter(keyword => hostname.includes(keyword));

            if (matchedKeywords.length > 0) {
                console.log(`✓ ${matchedKeywords.length} mot(s)-clé(s) trouvé(s) [${matchedKeywords.join(', ')}] dans "${hostname}"`);
            } else {
                console.log(`✗ Aucune correspondance entre [${companyKeywords.join(', ')}] et "${hostname}"`);
            }

            return matchedKeywords.length;
        } catch (e) {
            return 0;
        }
    }

    // Classe une liste de hrefs par score de correspondance décroissant et garde les
    // meilleurs (au lieu de garder les premiers dans l'ordre brut du moteur de recherche).
    rankByMatchScore(hrefs, companyKeywords, limit = 3) {
        return hrefs
            .map(href => ({ href, score: this.matchScore(href, companyKeywords) }))
            .filter(c => c.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map(c => c.href);
    }

    async extractDuckDuckGoResultsWithMatching(page, companyName) {
        const companyKeywords = this.extractCompanyKeywords(companyName);

        // Essaie plusieurs sélecteurs (DuckDuckGo change régulièrement son DOM) et
        // garde les résultats classés du premier sélecteur dont au moins un résultat correspond.
        const selectorGroups = await page.evaluate(() => {
            const selectors = [
                '[data-result] h2 a[href*="://"]',
                '[data-result] .result__title a[href*="://"]',
                '[data-result] a[data-testid="result-title-a"]',
                'a[href*="://"]:not([href*="duckduckgo.com"])'
            ];

            return selectors
                .map(selector => ({
                    selector,
                    hrefs: [...new Set(Array.from(document.querySelectorAll(selector)).map(el => el.href))]
                }))
                .filter(group => group.hrefs.length > 0);
        });

        for (const group of selectorGroups) {
            const ranked = this.rankByMatchScore(group.hrefs, companyKeywords);
            if (ranked.length > 0) {
                console.log(`DuckDuckGo - Utilisé sélecteur: ${group.selector} (${ranked.length} résultats)`);
                return ranked;
            }
        }

        return [];
    }

    async extractBingResultsWithMatching(page, companyName) {
        const companyKeywords = this.extractCompanyKeywords(companyName);

        const hrefs = await page.evaluate(() => {
            const elements = document.querySelectorAll('#b_results .b_algo h2 a[href*="://"]');
            return [...new Set(Array.from(elements).map(el => el.href))];
        });

        return this.rankByMatchScore(hrefs, companyKeywords);
    }

    async extractBraveResultsWithMatching(page, companyName) {
        const companyKeywords = this.extractCompanyKeywords(companyName);

        const hrefs = await page.evaluate(() => {
            const elements = document.querySelectorAll('#results a[href*="://"]');
            return [...new Set(Array.from(elements).map(el => el.href))];
        });

        return this.rankByMatchScore(hrefs, companyKeywords);
    }

    extractCompanyKeywords(companyName) {
        // Nettoyer et extraire les mots-clés significatifs du nom de l'entreprise.
        // Normaliser les accents avant de retirer la ponctuation : sans ça, "è" (qui
        // n'est pas \w) coupe le mot en deux au lieu de devenir "e" (ex: "Frères"
        // devenait "fr"/"res" au lieu de "freres").
        const cleaned = companyName
            .normalize('NFD').replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .replace(/[^\w\s-]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        const words = cleaned.split(' ');
        const keywords = [];

        const skipWords = [
            'sarl', 'sas', 'sa', 'eurl', 'sca', 'scop', 'sci',
            'entreprise', 'societe', 'société', 'compagnie', 'cie',
            'cooperative', 'coopérative', 'coop', 'groupe', 'holding',
            'concept', 'creation', 'création',
            'travaux', 'service', 'services', 'multi', 'general', 'générale',
            'du', 'de', 'des', 'le', 'la', 'les', 'et', 'ou', 'en', 'sur',
            'avec', 'dans', 'par', 'pour', 'sans', 'sous'
        ];

        for (let word of words) {
            if (word.length >= 3 && !skipWords.includes(word) && !word.match(/^\d+$/)) {
                keywords.push(word);
            }

            if (word.length === 2 && companyName.includes(word.toUpperCase())) {
                keywords.push(word);
            }
        }

        if (keywords.length === 0 && words.length > 0) {
            keywords.push(words[0]);
        }

        console.log(`🔤 Mots-clés extraits de "${companyName}": [${keywords.join(', ')}]`);
        return keywords;
    }

    extractCityFromAddress(address) {
        // Format typique: "123 rue Example 12345 Ville Name"
        if (!address) return '';

        const parts = address.trim().split(' ');

        let cityStartIndex = -1;
        for (let i = 0; i < parts.length; i++) {
            if (parts[i].match(/^\d{5}$/)) {
                cityStartIndex = i + 1;
                break;
            }
        }

        if (cityStartIndex > 0 && cityStartIndex < parts.length) {
            return parts.slice(cityStartIndex).join(' ');
        }

        if (parts.length >= 2) {
            return parts.slice(-2).join(' ');
        }

        return parts.length > 0 ? parts[parts.length - 1] : '';
    }

    extractDepartmentFromAddress(address) {
        if (!address) return '';

        const parts = address.trim().split(' ');

        for (let part of parts) {
            if (part.match(/^\d{5}$/)) {
                const deptCode = part.substring(0, 2);
                return DEPARTMENTS[deptCode] || `département ${deptCode}`;
            }
        }

        return parts.slice(-2).join(' ');
    }

    async processFile() {
        console.log('🚀 Démarrage de la recherche de sites web...');

        const { headers, rows: data } = readTsvFile(this.filePath);

        if (!headers.includes('Site')) {
            headers.push('Site');
        }

        console.log(`📊 ${data.length} entreprises trouvées\n`);

        await this.init();

        for (const company of data) {
            this.processedCount++;
            console.log(`\n[${this.processedCount}/${data.length}] 🏢 ${company.Entreprise}`);
            console.log(`📍 Adresse: ${company.Adresse}`);

            if (company.Site && company.Site.trim() !== '') {
                console.log(`🌐 Site déjà présent: ${company.Site}`);
                continue;
            }

            const websites = await this.findWebsite(company.Entreprise, company.Adresse);
            company.Site = websites[0] || '';

            if (company.Site) {
                this.foundWebsites++;
                console.log(`🌐 Site trouvé: ${company.Site}`);
            } else {
                console.log(`🚫 Aucun site trouvé`);
            }

            await sleep(1000);
        }

        await this.close();
        await this.saveResults(headers, data);

        console.log('\n' + '='.repeat(50));
        console.log('📈 BILAN — Recherche de sites web');
        console.log('='.repeat(50));
        console.log(`🏢 Entreprises traitées: ${this.processedCount}`);
        console.log(`🌐 Sites trouvés: ${this.foundWebsites}`);
        console.log(`📊 Taux de succès: ${((this.foundWebsites / this.processedCount) * 100).toFixed(1)}%`);
        console.log('='.repeat(50));

        return this.outputFilename;
    }

    async saveResults(headers, data) {
        const nameWithoutExt = path.basename(this.filePath).replace('.tsv', '');
        this.outputFilename = `${nameWithoutExt}_with_website.tsv`;

        writeTsvFile(this.outputFilename, headers, data);
        console.log(`\n💾 Résultats sauvegardés: outputs/${this.outputFilename}`);
    }
}

if (require.main === module) {
    const filePath = process.argv[2];

    if (!filePath) {
        console.error('❌ Usage: node opt04-find-website.js <fichier.tsv>');
        console.error('Exemple: node opt04-find-website.js plombier_consolidated_deduplicated.tsv');
        process.exit(1);
    }

    const finder = new WebsiteFinder(filePath);
    finder.processFile().catch(console.error);
}

module.exports = WebsiteFinder;
