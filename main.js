// Point d'entrée unique du pipeline : lit un fichier de config (secteur, zones,
// nombre de pages, recherche site web/email) et enchaîne automatiquement les
// étapes de pipeline/ dans l'ordre de leur préfixe :
//   step01 (scraping) → step02 (consolidation) → step03 (déduplication)
//   → opt04 (site web, si findWebsite) → opt05 (email, si findEmail)
// opt04 et opt05 sont déclenchés indépendamment l'un de l'autre.
//
// Usage :
//   node main.js                          # utilise config/pipeline.config.json
//   node main.js config/autre-config.json  # utilise un autre fichier de config
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PIPELINE_DIR = path.join(__dirname, 'pipeline');

function runStep(scriptName, args) {
  return new Promise((resolve, reject) => {
    console.log(`\n▶️  node pipeline/${scriptName} ${args.join(' ')}`);

    const child = spawn('node', [path.join(PIPELINE_DIR, scriptName), ...args], {
      stdio: 'inherit'
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${scriptName} a échoué (code ${code})`));
      }
    });

    child.on('error', reject);
  });
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function loadConfig(configPath) {
  const raw = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(raw);

  if (!config.searchTerm) throw new Error('Config invalide : "searchTerm" manquant');
  if (!Array.isArray(config.zones) || config.zones.length === 0) {
    throw new Error('Config invalide : "zones" doit être un tableau non vide');
  }

  return {
    searchTerm: config.searchTerm,
    zones: config.zones,
    maxPages: config.maxPages || 5,
    findWebsite: config.findWebsite || false,
    findEmail: config.findEmail || false
  };
}

async function main() {
  const configPath = process.argv[2] || path.join(__dirname, 'config', 'pipeline.config.json');

  if (!fs.existsSync(configPath)) {
    console.error(`❌ Fichier de config introuvable: ${configPath}`);
    process.exit(1);
  }

  const config = loadConfig(configPath);
  const cleanSearchTerm = config.searchTerm.replace(/[^a-zA-Z0-9\-]/g, '_');

  console.log('🚀 Démarrage du pipeline');
  console.log(`📋 Config: ${configPath}`);
  console.log(`🔍 Terme: "${config.searchTerm}"`);
  console.log(`📍 Zones: ${config.zones.join(', ')}`);
  console.log(`📄 Pages max par zone: ${config.maxPages}`);
  console.log(`🌐 Recherche site web: ${config.findWebsite ? 'oui' : 'non'}`);
  console.log(`📧 Recherche email: ${config.findEmail ? 'oui' : 'non'}`);

  try {
    // step01 : scraper chaque zone (pause entre chaque pour éviter la surcharge)
    for (let i = 0; i < config.zones.length; i++) {
      const zone = config.zones[i];
      await runStep('step01-scraper-pagesjaunes.js', [config.searchTerm, zone, String(config.maxPages)]);

      if (i < config.zones.length - 1) {
        console.log('⏸️  Pause de 30 secondes avant la prochaine zone...');
        await delay(30000);
      }
    }

    // step02 : consolider tous les fichiers de ce run
    await runStep('step02-consolidate-tsv.js', [cleanSearchTerm]);

    // step03 : dédupliquer
    await runStep('step03-deduplicate-tsv.js', [cleanSearchTerm]);

    // opt04 et opt05 sont indépendants : opt05 peut tourner sans opt04 (il
    // recherchera un email seulement pour les entreprises qui ont déjà un Site),
    // ou les deux peuvent s'enchaîner.
    let emailInputFile = `${cleanSearchTerm}_consolidated_deduplicated.tsv`;

    if (config.findWebsite) {
      await runStep('opt04-find-website.js', [emailInputFile]);
      emailInputFile = `${cleanSearchTerm}_consolidated_deduplicated_with_website.tsv`;
    }

    if (config.findEmail) {
      await runStep('opt05-find-email.js', [emailInputFile]);
    }

    console.log('\n🎉 Pipeline terminé. Résultats dans outputs/.');
  } catch (error) {
    console.error(`\n❌ Pipeline interrompu: ${error.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { loadConfig, runStep };
