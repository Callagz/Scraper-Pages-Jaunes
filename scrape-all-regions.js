const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

class RegionIterator {
  constructor(searchTerm) {
    this.regionsFile = path.join(__dirname, 'data', 'regions-france.json');
    this.scraperScript = path.join(__dirname, 'pipeline', 'step01-scraper-pagesjaunes.js');
    this.currentRegionIndex = 0;
    this.regions = [];
    this.searchTerm = searchTerm;
  }

  async loadRegions() {
    try {
      const data = fs.readFileSync(this.regionsFile, 'utf8');
      const regionsData = JSON.parse(data);
      this.regions = regionsData.regions;
      console.log(`${this.regions.length} régions chargées`);
    } catch (error) {
      console.error('Erreur lors du chargement des régions:', error.message);
      throw error;
    }
  }

  async runScraperForRegion(region) {
    return new Promise((resolve, reject) => {
      console.log(`\n🚀 Démarrage du scraper pour "${this.searchTerm}" dans: ${region}`);

      const scraperProcess = spawn('node', [this.scraperScript, this.searchTerm, region], {
        stdio: 'inherit',
        cwd: process.cwd()
      });

      scraperProcess.on('close', (code) => {
        if (code === 0) {
          console.log(`✅ Scraper terminé avec succès pour: ${region}`);
          resolve();
        } else {
          console.error(`❌ Erreur du scraper pour ${region} (code: ${code})`);
          reject(new Error(`Scraper failed with code ${code}`));
        }
      });

      scraperProcess.on('error', (error) => {
        console.error(`❌ Erreur lors du lancement du scraper pour ${region}:`, error.message);
        reject(error);
      });
    });
  }

  async startIteration() {
    try {
      await this.loadRegions();

      console.log(`📋 Début de l'itération sur ${this.regions.length} régions`);

      for (let i = 0; i < this.regions.length; i++) {
        const region = this.regions[i];
        this.currentRegionIndex = i;

        console.log(`\n📍 Région ${i + 1}/${this.regions.length}: ${region}`);

        try {
          await this.runScraperForRegion(region);

          // Pause entre les régions pour éviter la surcharge
          if (i < this.regions.length - 1) {
            console.log('⏸️  Pause de 30 secondes avant la prochaine région...');
            await this.delay(30000);
          }

        } catch (error) {
          console.error(`❌ Erreur pour la région ${region}:`, error.message);
          console.log('🔄 Continuation avec la région suivante...');
        }
      }

      console.log('\n🎉 Itération terminée pour toutes les régions !');

    } catch (error) {
      console.error('❌ Erreur fatale:', error.message);
      process.exit(1);
    }
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Méthode pour reprendre à partir d'une région spécifique
  async resumeFromRegion(regionName) {
    await this.loadRegions();
    const startIndex = this.regions.findIndex(region => region === regionName);

    if (startIndex === -1) {
      throw new Error(`Région "${regionName}" non trouvée`);
    }

    console.log(`🔄 Reprise à partir de: ${regionName} (index ${startIndex})`);
    this.regions = this.regions.slice(startIndex);
    await this.startIteration();
  }
}

// Utilisation
if (require.main === module) {
  const searchTerm = process.argv[2];
  const resumeRegion = process.argv[3];

  if (!searchTerm) {
    console.error('❌ Terme de recherche manquant');
    console.error('Usage: node scrape-all-regions.js "terme-recherche" ["Nom-Region-XX"]');
    console.error('Exemples:');
    console.error('  node scrape-all-regions.js plombier                    # Toutes les régions');
    console.error('  node scrape-all-regions.js plombier "Aisne-02"        # Reprise depuis Aisne-02');
    process.exit(1);
  }

  const iterator = new RegionIterator(searchTerm);

  if (resumeRegion) {
    iterator.resumeFromRegion(resumeRegion).catch(console.error);
  } else {
    iterator.startIteration().catch(console.error);
  }
}

module.exports = RegionIterator;