const fs = require('fs');
const { launchVisibleBrowser, randomDelay, isPageBlocked } = require('./shared/browser-utils');
const { readTsvFile, writeTsvFile, resolveOutputPath } = require('./shared/tsv-utils');

class NAFCodeVerifier {
  constructor() {
    this.browser = null;
    this.page = null;
    this.results = [];
    this.targetNAF = '';
    this.processedCount = 0;
    this.totalCount = 0;
  }

  async init() {
    const { browser, page } = await launchVisibleBrowser();
    this.browser = browser;
    this.page = page;
  }

  randomDelay(min, max) {
    return randomDelay(min, max);
  }

  readTSVFile(filePath) {
    try {
      const { rows } = readTsvFile(filePath);
      const companies = rows.filter(company => company.Entreprise && company.Entreprise.trim());

      console.log(`📊 ${companies.length} entreprises trouvées dans ${filePath}`);
      return companies;
    } catch (error) {
      console.error(`❌ Erreur lecture fichier: ${error.message}`);
      throw error;
    }
  }

  async searchCompanyOnPagesJaunes(companyName, address) {
    try {
      console.log(`🔍 Recherche: ${companyName}`);

      // Construire la requête de recherche
      const searchQuery = `${companyName}${address ? ' ' + address.split(' ').slice(-2).join(' ') : ''}`;
      const searchUrl = `https://www.pagesjaunes.fr/annuaire/chercherlespros?quoiqui=${encodeURIComponent(searchQuery)}`;

      await this.page.goto(searchUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 60000
      });

      await this.randomDelay(2000, 4000);

      // Vérifier si on est bloqué
      if (await isPageBlocked(this.page)) {
        console.log('⚠️ Détection de blocage');
        return null;
      }

      // Chercher le premier résultat correspondant
      const companyLink = await this.page.evaluate((targetName) => {
        const results = document.querySelectorAll('.bi-bloc, .bi, [data-pj-listing]');

        for (const result of results) {
          const nameElement = result.querySelector('.bi-denomination, .denomination-links, h3 a, .bi-raison-sociale');
          if (nameElement) {
            const resultName = nameElement.textContent.trim();
            // Vérification approximative du nom
            if (resultName.toLowerCase().includes(targetName.toLowerCase().substring(0, 10))) {
              const linkElement = nameElement.closest('a') || nameElement.querySelector('a') || result.querySelector('h3 a');
              return linkElement ? linkElement.href : null;
            }
          }
        }
        return null;
      }, companyName);

      if (!companyLink) {
        console.log(`  ⚠️ Entreprise non trouvée sur Pages Jaunes`);
        return null;
      }

      return companyLink;

    } catch (error) {
      console.error(`❌ Erreur recherche: ${error.message}`);
      return null;
    }
  }

  async extractNAFFromCompanyPage(companyUrl) {
    try {
      console.log(`  📄 Visite de la page entreprise...`);

      await this.page.goto(companyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await this.randomDelay(1500, 3000);

      // Chercher l'onglet INSEE ou les informations financières
      const inseeClicked = await this.page.evaluate(() => {
        // Chercher l'onglet INSEE
        const inseeXpath = '//a[contains(text(), "INSEE")] | //button[contains(text(), "INSEE")] | //div[contains(text(), "INSEE")] | //span[contains(text(), "INSEE")]';
        const inseeResult = document.evaluate(inseeXpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
        if (inseeResult.singleNodeValue) {
          inseeResult.singleNodeValue.click();
          return true;
        }

        // Chercher "Informations financières"
        const financeXpath = '//a[contains(text(), "financière")] | //button[contains(text(), "financière")] | //div[contains(text(), "financière")] | //span[contains(text(), "financière")]';
        const financeResult = document.evaluate(financeXpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
        if (financeResult.singleNodeValue) {
          financeResult.singleNodeValue.click();
          return true;
        }

        return false;
      });

      if (inseeClicked) {
        await this.randomDelay(2000, 3000);
      }

      // Extraire le code NAF
      const nafCode = await this.page.evaluate(() => {
        // Chercher le code NAF dans différents formats
        const nafSelectors = [
          // Chercher après "Code NAF"
          '//td[contains(text(), "Code NAF")]/following-sibling::td[1]',
          '//th[contains(text(), "Code NAF")]/following-sibling::td[1]',
          '//span[contains(text(), "Code NAF")]/following-sibling::span[1]',
          '//strong[contains(text(), "Code NAF")]/following-sibling::text()[1]',
          // Chercher après "Activité"
          '//td[contains(text(), "Activité") and contains(text(), "principale")]/following-sibling::td[1]',
          '//th[contains(text(), "Activité") and contains(text(), "principale")]/following-sibling::td[1]',
          // Chercher après "APE"
          '//td[contains(text(), "APE")]/following-sibling::td[1]',
          '//th[contains(text(), "APE")]/following-sibling::td[1]',
        ];

        for (const xpath of nafSelectors) {
          try {
            const result = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
            if (result.singleNodeValue) {
              const text = result.singleNodeValue.textContent || result.singleNodeValue.nodeValue;
              if (text && text.trim()) {
                const cleanText = text.trim();
                // Chercher un pattern de code NAF (4 chiffres + 1 lettre, ex: 0161Z)
                const nafMatch = cleanText.match(/\b\d{4}[A-Z]\b/);
                if (nafMatch) {
                  return nafMatch[0];
                }
                // Ou juste retourner le texte s'il contient des codes
                if (cleanText.match(/\d{4}/)) {
                  return cleanText;
                }
              }
            }
          } catch (e) {
            continue;
          }
        }

        // Recherche générale dans tout le contenu
        const allText = document.body.textContent;
        const nafPattern = /(?:Code NAF|APE)[:\s]*(\d{4}[A-Z]?)/i;
        const nafMatch = allText.match(nafPattern);
        if (nafMatch) {
          return nafMatch[1];
        }

        // Recherche de patterns NAF isolés
        const isolatedNafMatch = allText.match(/\b\d{4}[A-Z]\b/);
        if (isolatedNafMatch) {
          return isolatedNafMatch[0];
        }

        return '';
      });

      if (nafCode) {
        console.log(`  ✅ Code NAF trouvé: ${nafCode}`);
      } else {
        console.log(`  ⚠️ Code NAF non trouvé`);
      }

      return nafCode;

    } catch (error) {
      console.error(`❌ Erreur extraction NAF: ${error.message}`);
      return '';
    }
  }

  async verifyCompanyNAF(company) {
    this.processedCount++;
    console.log(`\n[${this.processedCount}/${this.totalCount}] 🏢 ${company.Entreprise}`);

    try {
      // Rechercher l'entreprise sur Pages Jaunes
      const companyUrl = await this.searchCompanyOnPagesJaunes(company.Entreprise, company.Adresse);

      if (!companyUrl) {
        return {
          ...company,
          CodeNAFTrouve: '',
          CorrespondanceNAF: 'Non trouvé sur PJ',
          URLPagesJaunes: ''
        };
      }

      // Extraire le code NAF de la page entreprise
      const nafCode = await this.extractNAFFromCompanyPage(companyUrl);

      // Vérifier la correspondance
      let correspondance = 'Non vérifié';
      if (nafCode) {
        if (nafCode.includes(this.targetNAF) || this.targetNAF.includes(nafCode)) {
          correspondance = '✅ Correspond';
        } else {
          correspondance = '❌ Ne correspond pas';
        }
      } else {
        correspondance = 'Code NAF non trouvé';
      }

      console.log(`  📋 Résultat: ${correspondance}`);

      return {
        ...company,
        CodeNAFTrouve: nafCode,
        CorrespondanceNAF: correspondance,
        URLPagesJaunes: companyUrl
      };

    } catch (error) {
      console.error(`❌ Erreur pour ${company.Entreprise}: ${error.message}`);
      return {
        ...company,
        CodeNAFTrouve: '',
        CorrespondanceNAF: 'Erreur vérification',
        URLPagesJaunes: ''
      };
    }
  }

  generateTSV(outputPath) {
    if (this.results.length === 0) {
      console.log('❌ Aucune donnée à exporter');
      return;
    }

    // Prendre les headers de la première ligne et ajouter les nouvelles colonnes
    const firstResult = this.results[0];
    const originalHeaders = Object.keys(firstResult).filter(key =>
      !['CodeNAFTrouve', 'CorrespondanceNAF', 'URLPagesJaunes'].includes(key)
    );
    const headers = [...originalHeaders, 'CodeNAFTrouve', 'CorrespondanceNAF', 'URLPagesJaunes'];

    writeTsvFile(outputPath, headers, this.results);
    console.log(`\n✅ Fichier de vérification généré: ${outputPath}`);
    console.log(`📊 Entreprises traitées: ${this.results.length}`);

    // Statistiques
    const stats = {
      correspond: this.results.filter(r => r.CorrespondanceNAF === '✅ Correspond').length,
      correspondPas: this.results.filter(r => r.CorrespondanceNAF === '❌ Ne correspond pas').length,
      nonTrouve: this.results.filter(r => r.CorrespondanceNAF === 'Non trouvé sur PJ').length,
      nafNonTrouve: this.results.filter(r => r.CorrespondanceNAF === 'Code NAF non trouvé').length,
      erreur: this.results.filter(r => r.CorrespondanceNAF === 'Erreur vérification').length
    };

    console.log('\n📈 Statistiques:');
    console.log(`  ✅ Correspond au NAF: ${stats.correspond}`);
    console.log(`  ❌ Ne correspond pas: ${stats.correspondPas}`);
    console.log(`  🔍 Non trouvé sur PJ: ${stats.nonTrouve}`);
    console.log(`  📄 Code NAF non trouvé: ${stats.nafNonTrouve}`);
    console.log(`  ⚠️ Erreurs: ${stats.erreur}`);
  }

  async run(tsvFilePath, targetNAFCode) {
    try {
      this.targetNAF = targetNAFCode;
      console.log(`🚀 Démarrage de la vérification des codes NAF`);
      console.log(`📁 Fichier TSV: ${tsvFilePath}`);
      console.log(`🎯 Code NAF cible: ${targetNAFCode}`);

      await this.init();

      // Lire le fichier TSV
      const companies = this.readTSVFile(tsvFilePath);
      this.totalCount = companies.length;

      console.log(`\n🏢 ${companies.length} entreprises à vérifier`);

      // Traiter chaque entreprise
      for (const company of companies) {
        const result = await this.verifyCompanyNAF(company);
        this.results.push(result);

        // Délai entre entreprises pour éviter les blocages
        await this.randomDelay(3000, 6000);
      }

      // Générer le fichier de résultats
      const outputPath = tsvFilePath.replace('.tsv', `_naf_verification_${targetNAFCode}.tsv`);
      this.generateTSV(outputPath);

    } catch (error) {
      console.error('❌ Erreur générale:', error);
      // Sauvegarde d'urgence
      if (this.results.length > 0) {
        console.log(`💾 Sauvegarde d'urgence de ${this.results.length} résultats...`);
        const emergencyPath = tsvFilePath.replace('.tsv', '_naf_verification_emergency.tsv');
        this.generateTSV(emergencyPath);
      }
    } finally {
      if (this.browser) {
        await this.browser.close();
      }
    }
  }
}

// Point d'entrée
if (require.main === module) {
  const tsvFile = process.argv[2];
  const nafCode = process.argv[3];

  if (!tsvFile || !nafCode) {
    console.error('❌ Usage: node opt06-verify-naf.js <fichier.tsv> <code_naf>');
    console.error('Exemple: node opt06-verify-naf.js plombier_Ain-01_2025-09-30T07-52-44.tsv 4322A');
    process.exit(1);
  }

  if (!fs.existsSync(resolveOutputPath(tsvFile))) {
    console.error(`❌ Fichier non trouvé: ${resolveOutputPath(tsvFile)}`);
    process.exit(1);
  }

  const verifier = new NAFCodeVerifier();
  verifier.run(tsvFile, nafCode).catch(console.error);
}

module.exports = NAFCodeVerifier;