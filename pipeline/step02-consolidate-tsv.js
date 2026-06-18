const fs = require('fs');
const path = require('path');
const { ensureOutputsDir, resolveOutputPath, OUTPUTS_DIR } = require('./shared/tsv-utils');

// Récupérer le préfixe depuis les arguments
const prefix = process.argv[2];

if (!prefix) {
    console.error('Usage: node step02-consolidate-tsv.js <prefix>');
    console.error('Example: node step02-consolidate-tsv.js plombier');
    process.exit(1);
}

ensureOutputsDir();

// Trouver tous les fichiers TSV bruts avec le préfixe dans outputs/ — exclut les
// fichiers déjà produits par le pipeline lui-même (sinon un second run absorbe ses
// propres sorties et corrompt les données).
const EXCLUDED_SUFFIXES = ['progress', 'consolidated', 'with_website', 'with_contacts', 'naf_verification', 'interrupted', 'emergency'];
const files = fs.readdirSync(OUTPUTS_DIR)
    .filter(file => file.startsWith(`${prefix}_`) && file.endsWith('.tsv') &&
        !EXCLUDED_SUFFIXES.some(suffix => file.includes(suffix)))
    .sort();

console.log(`Found ${files.length} files to consolidate`);

if (files.length === 0) {
    console.error(`No files found with prefix "${prefix}_" in ${OUTPUTS_DIR}`);
    process.exit(1);
}

// Lire l'en-tête du premier fichier
const firstFile = files[0];
const header = fs.readFileSync(path.join(OUTPUTS_DIR, firstFile), 'utf8').split('\n')[0];

// Créer le fichier consolidé avec l'en-tête
const outputFile = resolveOutputPath(`${prefix}_consolidated.tsv`);
fs.writeFileSync(outputFile, header + '\n', 'utf8');

let totalLines = 0;

// Ajouter les données de chaque fichier (sans l'en-tête)
files.forEach((file, index) => {
    console.log(`Processing ${file} (${index + 1}/${files.length})`);

    const content = fs.readFileSync(path.join(OUTPUTS_DIR, file), 'utf8');
    const lines = content.split('\n');

    // Ignorer l'en-tête (première ligne) et la dernière ligne vide
    const dataLines = lines.slice(1).filter(line => line.trim() !== '');

    if (dataLines.length > 0) {
        fs.appendFileSync(outputFile, dataLines.join('\n') + '\n', 'utf8');
        totalLines += dataLines.length;
    }
});

console.log(`Consolidation completed! Total data lines: ${totalLines}`);
console.log(`Output file: ${outputFile}`);
