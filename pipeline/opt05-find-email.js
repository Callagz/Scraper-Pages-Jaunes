// Étape optionnelle (déclenchée par "findEmail" dans la config) : pour chaque
// entreprise d'un TSV qui a déjà un site web (colonne "Site", remplie par
// opt04-find-website.js), recherche un email de contact sur ce site.
// Module autonome : aucune dépendance à un "email-scraper" partagé avec opt04.
const path = require('path');
const { launchHeadlessBrowser, configureLightweightPage, sleep } = require('./shared/browser-utils');
const { readTsvFile, writeTsvFile } = require('./shared/tsv-utils');

const EMAIL_REGEX = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;

const PERSONAL_EMAIL_SERVICES = [
    'gmail.com', 'yahoo.com', 'yahoo.fr', 'hotmail.com', 'hotmail.fr',
    'outlook.com', 'live.com', 'laposte.net', 'orange.fr', 'free.fr',
    'sfr.fr', 'wanadoo.fr', 'protonmail.com'
];

class EmailFinder {
    constructor(filePath = null) {
        this.filePath = filePath;
        this.browser = null;
        this.pageDelay = 1500;
        this.requestDelay = 500;
        this.processedCount = 0;
        this.foundEmails = 0;
        this.rejectedSites = 0;
    }

    async init() {
        this.browser = await launchHeadlessBrowser();
    }

    async close() {
        if (this.browser) {
            await this.browser.close();
        }
    }

    // Visite une page et en extrait à la fois les emails et les codes postaux
    // mentionnés (utilisés ensuite pour vérifier que le site correspond bien à
    // l'adresse Pages Jaunes de l'entreprise).
    async extractPageData(url) {
        const page = await this.browser.newPage();
        const emails = new Set();
        const postalCodes = new Set();

        try {
            await configureLightweightPage(page, 8000);

            console.log(`📄 Analyse: ${url}`);
            await page.goto(url, { waitUntil: 'domcontentloaded' });
            await sleep(this.pageDelay);

            const pageText = await page.evaluate(() => document.body ? document.body.innerText : '');

            const foundEmails = pageText.match(EMAIL_REGEX);
            if (foundEmails) {
                foundEmails.forEach(email => {
                    if (!email.includes('example.com') &&
                        !email.includes('test.com') &&
                        !email.includes('noreply') &&
                        !email.includes('no-reply')) {
                        emails.add(email.toLowerCase());
                    }
                });
            }

            const mailtoLinks = await page.evaluate(() => {
                const links = document.querySelectorAll('a[href^="mailto:"]');
                return Array.from(links).map(link => link.href.replace('mailto:', ''));
            });

            mailtoLinks.forEach(email => emails.add(email.toLowerCase()));

            const foundPostalCodes = pageText.match(/\b\d{5}\b/g);
            if (foundPostalCodes) {
                foundPostalCodes.forEach(code => postalCodes.add(code));
            }

            await page.close();
            return { emails: Array.from(emails), postalCodes: Array.from(postalCodes) };

        } catch (error) {
            console.log(`⚠️ Erreur extraction ${url}: ${error.message}`);
            await page.close();
            return { emails: [], postalCodes: [] };
        }
    }

    // Premier code postal à 5 chiffres trouvé dans l'adresse Pages Jaunes.
    extractPostalCode(address) {
        if (!address) return null;
        const match = address.match(/\b\d{5}\b/);
        return match ? match[0] : null;
    }

    // Récupère le meilleur email de contact à partir d'un ou plusieurs sites web
    // candidats (typiquement le résultat de opt04-find-website.js). Visite chaque
    // site (+ ses pages /contact, /nous-contacter), puis priorise les emails trouvés.
    //
    // Si expectedPostalCode est fourni et qu'un code postal *différent* est trouvé
    // sur les pages visitées (et qu'aucun ne correspond), on considère que le site
    // appartient probablement à une autre entreprise et on annule (addressMismatch).
    // L'absence totale de code postal sur le site n'est PAS un signal de rejet — beaucoup
    // de sites pros n'affichent simplement pas leur adresse.
    async findEmailFromWebsites(websites, companyName, expectedPostalCode = null) {
        if (!websites || websites.length === 0) return { email: null, addressMismatch: false };

        const allEmails = new Set();
        const allPostalCodes = new Set();
        let companyDomain = null;

        for (const website of websites) {
            await sleep(this.requestDelay);

            if (!companyDomain) {
                try {
                    companyDomain = new URL(website).hostname.replace('www.', '');
                } catch (e) {}
            }

            const { emails, postalCodes } = await this.extractPageData(website);
            emails.forEach(email => allEmails.add(email));
            postalCodes.forEach(code => allPostalCodes.add(code));

            if (emails.length > 0) {
                const contactUrl = website.replace(/\/$/, '') + '/contact';
                const contactData = await this.extractPageData(contactUrl);
                contactData.emails.forEach(email => allEmails.add(email));
                contactData.postalCodes.forEach(code => allPostalCodes.add(code));

                const contactUrl2 = website.replace(/\/$/, '') + '/nous-contacter';
                const contactData2 = await this.extractPageData(contactUrl2);
                contactData2.emails.forEach(email => allEmails.add(email));
                contactData2.postalCodes.forEach(code => allPostalCodes.add(code));
            }
        }

        if (expectedPostalCode && allPostalCodes.size > 0 && !allPostalCodes.has(expectedPostalCode)) {
            console.log(`⚠️ Code(s) postal(aux) trouvé(s) sur le site [${Array.from(allPostalCodes).join(', ')}] ne correspond(ent) pas à l'adresse Pages Jaunes (${expectedPostalCode}) — site probablement incorrect`);
            return { email: null, addressMismatch: true };
        }

        if (allEmails.size === 0) {
            console.log(`📭 Aucun email trouvé pour: ${companyName}`);
            return { email: null, addressMismatch: false };
        }

        const bestEmail = this.selectBestEmail(Array.from(allEmails), companyDomain, companyName);
        console.log(bestEmail
            ? `✅ Email trouvé pour ${companyName}: ${bestEmail}`
            : `📭 Aucun email fiable pour: ${companyName}`);

        return { email: bestEmail, addressMismatch: false };
    }

    selectBestEmail(emails, companyDomain, companyName) {
        console.log(`📧 Emails trouvés: [${emails.join(', ')}]`);
        console.log(`🌐 Domaine entreprise: ${companyDomain}`);

        const cleanedEmails = emails.filter(email => {
            const lowerEmail = email.toLowerCase();
            return !lowerEmail.includes('android@duckduckgo.com') &&
                   !lowerEmail.includes('noreply') &&
                   !lowerEmail.includes('no-reply') &&
                   !lowerEmail.includes('mailer-daemon') &&
                   !lowerEmail.includes('postmaster') &&
                   !lowerEmail.includes('example.com') &&
                   !lowerEmail.includes('test.com') &&
                   !email.includes('©') &&
                   email.includes('@') &&
                   email.includes('.') &&
                   email.length > 5 &&
                   email.length < 100;
        });

        if (cleanedEmails.length === 0) {
            console.log(`⚠️ Aucun email valide après filtrage`);
            return null;
        }

        console.log(`✅ Emails après nettoyage: [${cleanedEmails.join(', ')}]`);

        // 1. Prioriser emails du même domaine que le site
        if (companyDomain) {
            const domainEmails = cleanedEmails.filter(email => {
                const emailDomain = email.split('@')[1]?.toLowerCase();
                return emailDomain === companyDomain.toLowerCase();
            });

            if (domainEmails.length > 0) {
                console.log(`🎯 Email domaine trouvé: ${domainEmails[0]}`);
                const priorityEmails = domainEmails.filter(email =>
                    email.toLowerCase().startsWith('contact@') ||
                    email.toLowerCase().startsWith('info@') ||
                    email.toLowerCase().startsWith('admin@')
                );
                if (priorityEmails.length > 0) return priorityEmails[0];
                return domainEmails[0];
            }
        }

        // 2. Prioriser les emails professionnels génériques
        const professionalEmails = cleanedEmails.filter(email => {
            const lowerEmail = email.toLowerCase();
            const emailDomain = email.split('@')[1]?.toLowerCase();

            const professionalDomains = ['.fr', '.com', '.net', '.org', '.biz', '.pro'];
            const isProfessionalDomain = professionalDomains.some(domain =>
                emailDomain && emailDomain.endsWith(domain)
            );

            const professionalPrefixes = ['contact@', 'info@', 'admin@', 'commercial@', 'service@'];
            const hasProfessionalPrefix = professionalPrefixes.some(prefix =>
                lowerEmail.startsWith(prefix)
            );

            return isProfessionalDomain && (hasProfessionalPrefix || !this.isPersonalEmailService(emailDomain));
        });

        if (professionalEmails.length > 0) {
            console.log(`💼 Email professionnel trouvé: ${professionalEmails[0]}`);
            return professionalEmails[0];
        }

        // 3. Accepter Gmail/Yahoo seulement si le nom d'entreprise correspond
        const personalEmails = cleanedEmails.filter(email => {
            const emailDomain = email.split('@')[1]?.toLowerCase();
            const emailPrefix = email.split('@')[0]?.toLowerCase();
            const companyNameWords = companyName.toLowerCase().split(/[\s\-_\.]+/);

            if (this.isPersonalEmailService(emailDomain)) {
                const prefixWords = emailPrefix.split(/[\._\-]+/);

                const matchingWords = companyNameWords.filter(word =>
                    word.length > 2 && prefixWords.some(pWord =>
                        pWord.includes(word) || word.includes(pWord)
                    )
                );

                return matchingWords.length >= 1 &&
                       (matchingWords.length >= 2 || matchingWords[0].length > 4);
            }
            return false;
        });

        if (personalEmails.length > 0) {
            console.log(`👤 Email personnel mais correspondant: ${personalEmails[0]}`);
            return personalEmails[0];
        }

        // 4. Si aucun email ne passe les filtres, retourner null plutôt qu'un email suspect
        console.log(`❌ Aucun email fiable trouvé parmi: [${cleanedEmails.join(', ')}]`);
        return null;
    }

    isPersonalEmailService(domain) {
        if (!domain) return false;
        return PERSONAL_EMAIL_SERVICES.includes(domain.toLowerCase());
    }

    async processFile() {
        console.log('🚀 Démarrage de la recherche d\'emails...');

        const { headers, rows: data } = readTsvFile(this.filePath);

        if (!headers.includes('Email')) {
            headers.push('Email');
        }

        console.log(`📊 ${data.length} entreprises trouvées\n`);

        await this.init();

        for (const company of data) {
            this.processedCount++;
            console.log(`\n[${this.processedCount}/${data.length}] 🏢 ${company.Entreprise}`);

            if (company.Email && company.Email.trim() !== '') {
                console.log(`📧 Email déjà présent: ${company.Email}`);
                continue;
            }

            if (!company.Site || company.Site.trim() === '') {
                console.log(`🚫 Aucun site web connu, recherche d'email impossible`);
                continue;
            }

            const expectedPostalCode = this.extractPostalCode(company.Adresse);
            const result = await this.findEmailFromWebsites([company.Site], company.Entreprise, expectedPostalCode);

            if (result.addressMismatch) {
                console.log(`🚫 Site annulé pour ${company.Entreprise} (adresse incohérente)`);
                company.Site = '';
                company.Email = '';
                this.rejectedSites++;
            } else {
                company.Email = result.email || '';
                if (result.email) {
                    this.foundEmails++;
                }
            }

            await sleep(1000);
        }

        await this.close();
        await this.saveResults(headers, data);

        console.log('\n' + '='.repeat(50));
        console.log('📈 BILAN — Recherche d\'emails');
        console.log('='.repeat(50));
        console.log(`🏢 Entreprises traitées: ${this.processedCount}`);
        console.log(`✅ Emails trouvés: ${this.foundEmails}`);
        console.log(`🚫 Sites annulés (adresse incohérente): ${this.rejectedSites}`);
        console.log(`📊 Taux de succès: ${((this.foundEmails / this.processedCount) * 100).toFixed(1)}%`);
        console.log('='.repeat(50));
    }

    async saveResults(headers, data) {
        const nameWithoutExt = path.basename(this.filePath).replace('.tsv', '');
        const outputFilename = `${nameWithoutExt}_with_contacts.tsv`;

        writeTsvFile(outputFilename, headers, data);
        console.log(`\n💾 Résultats sauvegardés: outputs/${outputFilename}`);
    }
}

if (require.main === module) {
    const filePath = process.argv[2];

    if (!filePath) {
        console.error('❌ Usage: node opt05-find-email.js <fichier.tsv>');
        console.error('Exemple: node opt05-find-email.js plombier_consolidated_deduplicated_with_website.tsv');
        process.exit(1);
    }

    const finder = new EmailFinder(filePath);
    finder.processFile().catch(console.error);
}

module.exports = EmailFinder;
