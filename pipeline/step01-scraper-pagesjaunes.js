const { launchVisibleBrowser, randomDelay, isPageBlocked } = require('./shared/browser-utils');
const { writeTsvFile } = require('./shared/tsv-utils');

class PagesJaunesScraper {
  constructor(searchTerm) {
    this.browser = null;
    this.page = null;
    this.results = [];
    this.searchTerm = searchTerm;
    this.maxPages = 5;
    this.baseUrl = 'https://www.pagesjaunes.fr';
  }

  async init() {
    const { browser, page } = await launchVisibleBrowser();
    this.browser = browser;
    this.page = page;
  }

  randomDelay(min, max) {
    return randomDelay(min, max);
  }

  buildSearchUrl(region, page = 1) {
    const params = `quoiqui=${encodeURIComponent(this.searchTerm)}&ou=${encodeURIComponent(region)}`;
    const pageParam = page > 1 ? `&page=${page}` : '';
    return `${this.baseUrl}/annuaire/chercherlespros?${params}${pageParam}`;
  }

  async searchInRegion(region) {
    console.log(`Recherche dans la région: ${region}`);

    try {
      // Aller directement à l'URL de recherche pour éviter les cookies
      const searchUrl = this.buildSearchUrl(region);

      await this.page.goto(searchUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 60000
      });

      await this.randomDelay(3000, 5000);

      // Attendre que les résultats se chargent
      try {
        await this.page.waitForSelector('.bi-bloc, .bi, [data-pj-listing], .lvs-container .bi', { timeout: 10000 });
      } catch (e) {
        console.log('Pas de listings trouvés pour cette région');
        return;
      }

      // Vérifier si on est bloqué
      if (await isPageBlocked(this.page)) {
        console.log('Détection de blocage, arrêt du scraping');
        return;
      }

      await this.scrapeResultsPages(region);

    } catch (error) {
      console.error(`Erreur lors de la recherche dans ${region}:`, error.message);
    }
  }

  async scrapeResultsPages(region) {
    let currentPage = 1;

    while (currentPage <= this.maxPages) {
      console.log(`📄 [${currentPage}/${this.maxPages}] Scraping page ${currentPage} pour ${region}`);

      try {
        // Si ce n'est pas la première page, construire l'URL avec le numéro de page
        if (currentPage > 1) {
          const pageUrl = this.buildSearchUrl(region, currentPage);
          await this.page.goto(pageUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 60000
          });
          await this.randomDelay(3000, 5000);
        }

        // Extraire les données de la page actuelle
        const pageResults = await this.extractPageData();

        if (pageResults.length === 0) {
          console.log(`⚠️  Aucune entreprise trouvée sur la page ${currentPage}, arrêt de cette région`);
          break;
        }

        console.log(`📋 ${pageResults.length} entreprises trouvées sur la page ${currentPage}`);

        // Traiter chaque entreprise trouvée
        for (let i = 0; i < pageResults.length; i++) {
          const company = pageResults[i];
          console.log(`  🏢 [${i + 1}/${pageResults.length}] Traitement: ${company.name}`);

          const companyData = {
            Entreprise: company.name,
            Pappers: '',
            SIRET: '',
            NAF: '',
            Email: '',
            Effectif: '',
            Téléphone: company.phone,
            Adresse: company.address,
            Departement: region
          };

          // Si l'entreprise a un lien, aller chercher SIRET, effectif et téléphone
          if (company.link) {
            try {
              const additionalData = await this.scrapeCompanyDetails(company.link);
              companyData.SIRET = additionalData.siret;
              companyData.NAF = additionalData.naf;
              companyData.Effectif = additionalData.effectif;
              // Utiliser le téléphone de la page individuelle s'il est trouvé, sinon garder celui des résultats
              if (additionalData.phone) {
                companyData.Téléphone = additionalData.phone;
              }
            } catch (error) {
              console.log(`    ⚠️  Erreur détails pour ${company.name}: ${error.message}`);
            }
          }

          this.results.push(companyData);
          console.log(`  ✅ ${company.name} collecté (Total: ${this.results.length})`);

          // Délai entre entreprises
          await this.randomDelay(1500, 3000);
        }

        console.log(`✅ Page ${currentPage} terminée: ${pageResults.length} entreprises collectées`);
        currentPage++;
        await this.randomDelay(3000, 6000);

      } catch (error) {
        console.error(`❌ Erreur sur la page ${currentPage} de ${region}:`, error.message);
        console.log(`⏭️  Passage à la page suivante...`);
        currentPage++;
        await this.randomDelay(5000, 8000);
      }
    }
  }

  async extractPageData() {
    return await this.page.evaluate(() => {
      const results = [];

      // Sélecteurs multiples pour Pages Jaunes
      const possibleSelectors = [
        '.bi-bloc',
        '.bi',
        '[data-pj-listing]',
        '.lvs-container .bi',
        '.SEL-result',
        '.pj-lb'
      ];

      let listings = [];
      for (const selector of possibleSelectors) {
        listings = document.querySelectorAll(selector);
        if (listings.length > 0) {
          console.log(`Trouvé ${listings.length} éléments avec le sélecteur: ${selector}`);
          break;
        }
      }

      if (listings.length === 0) {
        // Essayer avec tous les éléments contenant des infos d'entreprise
        listings = document.querySelectorAll('[class*="bi"], [class*="pj"], [data-pj]');
        console.log(`Fallback: ${listings.length} éléments trouvés`);
      }

      listings.forEach((listing, index) => {
        try {
          // Nom de l'entreprise - sélecteurs multiples
          const nameSelectors = [
            '.bi-denomination', '.denomination-links', 'h3 a', '.bi-raison-sociale',
            '.pj-lb-denomination', '.SEL-result-title', '[data-pj-denomination]',
            'h2 a', 'h3', '.company-name', '.business-name'
          ];

          let name = '';
          let link = '';
          for (const sel of nameSelectors) {
            const el = listing.querySelector(sel);
            if (el && el.textContent.trim()) {
              name = el.textContent.trim();
              // Récupérer le lien si c'est un lien
              if (el.tagName === 'A') {
                link = el.href;
              } else {
                // Chercher un lien parent ou enfant
                const linkEl = el.querySelector('a') || el.closest('a') || listing.querySelector('h3 a, .bi-denomination a');
                if (linkEl) {
                  link = linkEl.href;
                }
              }
              break;
            }
          }

          // Téléphone - sélecteurs multiples
          const phoneSelectors = [
            '.bi-phone', '.num-tel', '[data-pj-phone]', '.pj-lb-phone',
            '.SEL-result-phone', '.phone', '[href^="tel:"]', '.numero'
          ];

          let phone = '';
          for (const sel of phoneSelectors) {
            const el = listing.querySelector(sel);
            if (el) {
              phone = el.textContent.trim().replace(/\s/g, '');
              if (phone.match(/\d{8,}/)) break; // Au moins 8 chiffres
            }
          }

          // Adresse - sélecteurs multiples
          const addressSelectors = [
            '.bi-address', '.adresse', '.bi-localisation', '.pj-lb-address',
            '.SEL-result-address', '.address', '.localisation', '.ville'
          ];

          let address = '';
          for (const sel of addressSelectors) {
            const el = listing.querySelector(sel);
            if (el && el.textContent.trim()) {
              address = el.textContent.trim()
                .replace(/\n/g, ' ')
                .replace(/\s+/g, ' ')
                .replace(/Voir le plan/gi, '')
                .replace(/Afficher le numéro/gi, '')
                .replace(/Contacter/gi, '')
                .replace(/Site web/gi, '')
                .replace(/\s+/g, ' ')
                .trim();
              if (address && address.length > 3) break;
            }
          }

          // Site web
          const websiteEl = listing.querySelector('a[href*="http"]:not([href*="pagesjaunes"]), .bi-website a, [data-pj-website] a');
          const website = websiteEl ? websiteEl.href : '';

          if (name && name.length > 2 && (phone || address)) {
            results.push({
              name: name,
              phone: phone,
              address: address,
              website: website,
              link: link
            });
          }
        } catch (e) {
          console.log(`Erreur extraction element ${index}:`, e.message);
        }
      });

      console.log(`${results.length} entreprises extraites de cette page`);
      return results;
    });
  }

  async scrapeCompanyDetails(companyUrl) {
    try {
      console.log(`  → Visite de la page entreprise...`);

      const currentUrl = this.page.url();

      await this.page.goto(companyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await this.randomDelay(1000, 2000);

      let siret = '';
      let naf = '';
      let effectif = '';
      let phone = '';

      // D'abord essayer de récupérer le téléphone depuis la page principale
      try {
        // Chercher et cliquer sur le bouton "Afficher le numéro" avec Puppeteer
        const showPhoneButton = await this.page.$('button[class*="phone"], .num-tel button, [class*="afficher"] button') ||
                               await this.page.evaluateHandle(() => {
                                 const buttons = Array.from(document.querySelectorAll('button, span, div, a'));
                                 return buttons.find(btn =>
                                   btn.textContent.toLowerCase().includes('afficher') &&
                                   btn.textContent.toLowerCase().includes('numéro')
                                 );
                               });

        if (showPhoneButton && showPhoneButton !== null) {
          try {
            if (showPhoneButton.asElement) {
              await showPhoneButton.asElement().click();
            } else {
              await showPhoneButton.click();
            }
            await this.randomDelay(1000, 2000);
          } catch (e) {
            // Ignorer les erreurs de clic, continuer avec la recherche par pattern
          }
        }

        // Maintenant extraire le téléphone
        phone = await this.page.evaluate(() => {
          const phoneSelectors = [
            '.num-tel', '.bi-phone', '[data-pj-phone]', '.pj-lb-phone',
            '.phone', '[href^="tel:"]', '.numero', '.telephone',
            'button[class*="phone"]', 'span[class*="phone"]',
            '.contact-phone', '.phone-number'
          ];

          for (const sel of phoneSelectors) {
            const el = document.querySelector(sel);
            if (el) {
              let phoneText = el.textContent.trim();
              // Nettoyer le numéro et chercher les patterns français
              phoneText = phoneText.replace(/[^\d\s\+\-\(\)\.]/g, '').trim();
              // Patterns pour numéros français : 0X XX XX XX XX ou +33 X XX XX XX XX
              if (phoneText.match(/^(0[1-9][\d\s\-\.]{8,}|\+33[\d\s\-\.]{9,})/) && phoneText.replace(/\D/g, '').length >= 10) {
                return phoneText.replace(/\s+/g, ' ').trim();
              }
            }
          }

          // Recherche dans tout le HTML pour les patterns de téléphone
          const allText = document.body.textContent;
          const phonePattern = /(0[1-9](?:[\s\-\.]?\d{2}){4}|\+33\s?[1-9](?:[\s\-\.]?\d{2}){4})/g;
          const phoneMatch = allText.match(phonePattern);
          if (phoneMatch && phoneMatch[0]) {
            return phoneMatch[0].replace(/\s+/g, ' ').trim();
          }

          return '';
        });
      } catch (e) {
        console.log(`    Erreur extraction téléphone: ${e.message}`);
      }

      // Chercher l'onglet INSEE
      try {
        // Essayer de cliquer sur l'onglet INSEE
        const inseeClicked = await this.page.evaluate(() => {
          // Chercher par texte avec XPath
          const xpath = '//a[contains(text(), "INSEE")] | //button[contains(text(), "INSEE")] | //div[contains(text(), "INSEE")] | //span[contains(text(), "INSEE")]';
          const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
          if (result.singleNodeValue) {
            result.singleNodeValue.click();
            return true;
          }
          return false;
        });

        if (inseeClicked) {
          await this.randomDelay(1500, 2500);

          // Extraire SIRET
          siret = await this.page.evaluate(() => {
            const siretSelectors = [
              'td:contains("SIRET") + td',
              '.siret-value',
              '[data-field="siret"]',
              'strong:contains("SIRET")',
              'span:contains("SIRET")'
            ];

            for (const selector of siretSelectors) {
              if (selector.includes(':contains')) {
                // Utiliser XPath pour :contains
                const xpath = selector.includes('SIRET') ? '//td[contains(text(), "SIRET")]/following-sibling::td[1] | //strong[contains(text(), "SIRET")]/following-sibling::text()[1] | //span[contains(text(), "SIRET")]/following-sibling::text()[1]' : null;
                if (xpath) {
                  const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
                  if (result.singleNodeValue) {
                    const text = result.singleNodeValue.textContent || result.singleNodeValue.nodeValue;
                    if (text && text.trim().match(/\d{14}/)) {
                      return text.trim();
                    }
                  }
                }
              } else {
                const el = document.querySelector(selector);
                if (el && el.textContent.trim().match(/\d{14}/)) {
                  return el.textContent.trim();
                }
              }
            }

            // Recherche générale de patterns SIRET
            const allText = document.body.textContent;
            const siretMatch = allText.match(/\b\d{14}\b/);
            return siretMatch ? siretMatch[0] : '';
          });

          // Extraire code NAF (juste après le SIRET)
          naf = await this.page.evaluate(() => {
            const nafXpaths = [
              '//td[contains(text(), "Code NAF")]/following-sibling::td[1]',
              '//th[contains(text(), "Code NAF")]/following-sibling::td[1]',
              '//td[contains(text(), "NAF")]/following-sibling::td[1]',
              '//th[contains(text(), "NAF")]/following-sibling::td[1]',
              '//strong[contains(text(), "Code NAF")]/following-sibling::text()[1]',
              '//span[contains(text(), "Code NAF")]/following-sibling::text()[1]'
            ];

            for (const xpath of nafXpaths) {
              try {
                const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
                if (result.singleNodeValue) {
                  const text = result.singleNodeValue.textContent || result.singleNodeValue.nodeValue;
                  if (text && text.trim()) {
                    return text.trim();
                  }
                }
              } catch (e) {
                continue;
              }
            }

            // Recherche générale de pattern NAF (format: 01.11Z ou 0111Z)
            const allText = document.body.textContent;
            const nafMatch = allText.match(/(?:Code\s+NAF\s*:?\s*)?(\d{2}\.?\d{2}[A-Z])/i);
            return nafMatch ? nafMatch[1] : '';
          });

          // Extraire effectif de l'établissement
          effectif = await this.page.evaluate(() => {
            // Chercher spécifiquement "Effectif de l'établissement"
            const effectifXpaths = [
              '//td[contains(text(), "Effectif de l\'établissement")]/following-sibling::td[1]',
              '//th[contains(text(), "Effectif de l\'établissement")]/following-sibling::td[1]',
              '//div[contains(text(), "Effectif de l\'établissement")]/following-sibling::div[1]',
              '//span[contains(text(), "Effectif de l\'établissement")]/following-sibling::span[1]',
              '//strong[contains(text(), "Effectif de l\'établissement")]/following-sibling::text()[1]',
              // Fallback vers "Effectif" simple
              '//td[contains(text(), "Effectif") and not(contains(text(), "entreprise"))]/following-sibling::td[1]',
              '//th[contains(text(), "Effectif") and not(contains(text(), "entreprise"))]/following-sibling::td[1]'
            ];

            for (const xpath of effectifXpaths) {
              try {
                const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
                if (result.singleNodeValue) {
                  const text = result.singleNodeValue.textContent || result.singleNodeValue.nodeValue;
                  if (text && text.trim()) {
                    const cleanText = text.trim();
                    // Vérifier que c'est bien un effectif (contient "salarié" ou des chiffres)
                    if (cleanText.includes('salarié') || cleanText.match(/\d+/)) {
                      return cleanText;
                    }
                  }
                }
              } catch (e) {
                continue;
              }
            }

            // Recherche plus générale dans le texte de la page
            const allText = document.body.textContent;
            const effectifMatch = allText.match(/Effectif de l'établissement[\s\S]*?(\d+\s*à\s*\d+\s*salariés?|\d+\s*salariés?|[0-9]+)/i);
            if (effectifMatch) {
              return effectifMatch[1];
            }

            return '';
          });
        }
      } catch (e) {
        console.log(`    Pas d'onglet INSEE ou erreur: ${e.message}`);
      }

      // Retourner à la page de listing
      await this.page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await this.randomDelay(1000, 2000);

      // Log des données trouvées
      if (siret || naf || effectif || phone) {
        console.log(`    SIRET: ${siret || 'non trouvé'}, NAF: ${naf || 'non trouvé'}, Effectif: ${effectif || 'non trouvé'}, Téléphone: ${phone || 'non trouvé'}`);
      }

      return { siret, naf, effectif, phone };

    } catch (error) {
      console.error(`    Erreur lors du scraping des détails: ${error.message}`);
      return { siret: '', naf: '', effectif: '', phone: '' };
    }
  }

  generateTSV(customFilename = null) {
    if (this.results.length === 0) {
      console.log('Aucune donnée à exporter');
      return;
    }

    const headers = ['Entreprise', 'Pappers', 'SIRET', 'NAF', 'Email', 'Effectif', 'Téléphone', 'Adresse', 'Departement'];
    const filename = customFilename || `${this.searchTerm}_${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.tsv`;

    writeTsvFile(filename, headers, this.results);
    console.log(`✓ Fichier TSV généré: ${filename}`);
    console.log(`✓ Nombre d'entreprises: ${this.results.length}`);
  }

  // Sauvegarde ce qui a été collecté jusqu'ici, pour une interruption manuelle
  // (Ctrl+C) en cours de scraping. Sans ça, les résultats ne vivent qu'en mémoire
  // tant que run() n'est pas terminé.
  saveProgress(region) {
    if (this.results.length === 0) {
      console.log('Aucune donnée collectée, rien à sauvegarder.');
      return;
    }
    const cleanRegionName = (region || 'unknown').replace(/[^a-zA-Z0-9\-]/g, '_');
    const cleanSearchTerm = this.searchTerm.replace(/[^a-zA-Z0-9\-]/g, '_');
    const timestamp = new Date().toISOString().slice(0, 10);
    this.generateTSV(`${cleanSearchTerm}_interrupted_${cleanRegionName}_${timestamp}.tsv`);
  }

  async run(region) {
    this.currentRegion = region;
    try {
      await this.init();
      console.log(`🚀 Démarrage du scraper pour "${this.searchTerm}" dans: ${region}`);
      console.log(`📄 Pages par région: ${this.maxPages}`);

      const initialCount = this.results.length;
      await this.searchInRegion(region);
      const regionCompanies = this.results.length - initialCount;

      console.log(`✅ Région ${region} terminée: ${regionCompanies} entreprises collectées`);

      // Sauvegarde pour cette région
      if (this.results.length > 0) {
        const cleanRegionName = region.replace(/[^a-zA-Z0-9\-]/g, '_');
        const cleanSearchTerm = this.searchTerm.replace(/[^a-zA-Z0-9\-]/g, '_');
        const timestamp = new Date().toISOString().slice(0, 10);
        this.generateTSV(`${cleanSearchTerm}_${cleanRegionName}_${timestamp}.tsv`);
      }

    } catch (error) {
      console.error('❌ Erreur générale:', error);
      // Sauvegarde de secours en cas d'erreur
      if (this.results.length > 0) {
        console.log(`💾 Sauvegarde d'urgence de ${this.results.length} entreprises...`);
        const cleanSearchTerm = this.searchTerm.replace(/[^a-zA-Z0-9\-]/g, '_');
        const timestamp = new Date().toISOString().slice(0, 10);
        this.generateTSV(`${cleanSearchTerm}_emergency_${region || 'unknown'}_${timestamp}.tsv`);
      }
    } finally {
      if (this.browser) {
        await this.browser.close();
      }
    }
  }
}

if (require.main === module) {
  const searchTerm = process.argv[2]; // Terme de recherche (ex: "plombier")
  const region = process.argv[3]; // Région Pages Jaunes (ex: "Ain-01")
  const maxPages = process.argv[4] ? parseInt(process.argv[4], 10) : undefined; // Optionnel, défaut: 5

  if (!searchTerm || !region) {
    console.error('❌ Paramètres manquants');
    console.error('Usage: node step01-scraper-pagesjaunes.js "terme-recherche" "Nom-Region-XX" [maxPages]');
    console.error('Exemple: node step01-scraper-pagesjaunes.js plombier "Ain-01" 3');
    process.exit(1);
  }

  const scraper = new PagesJaunesScraper(searchTerm);
  if (maxPages) {
    scraper.maxPages = maxPages;
  }

  const handleInterrupt = async (signal) => {
    console.log(`\n⏹️  Signal ${signal} reçu, sauvegarde des ${scraper.results.length} entreprises déjà collectées...`);
    scraper.saveProgress(scraper.currentRegion);
    if (scraper.browser) {
      await scraper.browser.close();
    }
    process.exit(0);
  };

  process.on('SIGINT', () => handleInterrupt('SIGINT'));
  process.on('SIGTERM', () => handleInterrupt('SIGTERM'));

  scraper.run(region).catch(console.error);
}

module.exports = PagesJaunesScraper;