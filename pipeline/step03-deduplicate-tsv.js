const fs = require('fs');
const { resolveOutputPath, ensureOutputsDir } = require('./shared/tsv-utils');

// Récupérer le préfixe depuis les arguments
const prefix = process.argv[2];

if (!prefix) {
    console.error('Usage: node step03-deduplicate-tsv.js <prefix>');
    console.error('Example: node step03-deduplicate-tsv.js plombier');
    process.exit(1);
}

console.log('Starting deduplication process...');

ensureOutputsDir();

// Lire le fichier consolidé (dans outputs/)
const inputFile = resolveOutputPath(`${prefix}_consolidated.tsv`);

if (!fs.existsSync(inputFile)) {
    console.error(`File not found: ${inputFile}`);
    process.exit(1);
}

const content = fs.readFileSync(inputFile, 'utf8');
const lines = content.split('\n').filter(line => line.trim() !== '');

console.log(`Total lines in file: ${lines.length}`);

// Extraire l'en-tête
const header = lines[0];
const dataLines = lines.slice(1);

console.log(`Header: ${header}`);
console.log(`Data lines: ${dataLines.length}`);

// Créer un Set pour suivre les combinaisons Entreprise + Adresse déjà vues
const seen = new Set();
const uniqueLines = [];
let duplicatesCount = 0;

dataLines.forEach((line, index) => {
    const columns = line.split('\t');

    if (columns.length >= 7) {
        const entreprise = columns[0] || '';
        const adresse = columns[6] || '';

        // Créer une clé unique basée sur Entreprise + Adresse (en normalisant)
        const key = `${entreprise.trim().toLowerCase()}|${adresse.trim().toLowerCase()}`;

        if (!seen.has(key)) {
            seen.add(key);
            uniqueLines.push(line);
        } else {
            duplicatesCount++;
            if (duplicatesCount <= 5) {
                console.log(`Duplicate found: ${entreprise} - ${adresse}`);
            }
        }
    } else {
        console.log(`Malformed line ${index + 2}: ${line}`);
    }
});

console.log(`\nDeduplication summary:`);
console.log(`- Original entries: ${dataLines.length}`);
console.log(`- Unique entries: ${uniqueLines.length}`);
console.log(`- Duplicates removed: ${duplicatesCount}`);

// Créer le fichier dédupliqué (dans outputs/)
const outputFile = resolveOutputPath(`${prefix}_consolidated_deduplicated.tsv`);
const deduplicatedContent = [header, ...uniqueLines].join('\n');
fs.writeFileSync(outputFile, deduplicatedContent, 'utf8');

console.log(`\nDeduplication completed!`);
console.log(`Output file: ${outputFile}`);