const fs = require('fs');
const path = require('path');

// Tous les fichiers TSV générés par le pipeline (scraping, consolidation,
// déduplication, enrichissement) vivent dans outputs/, jamais à la racine du repo.
const OUTPUTS_DIR = path.join(__dirname, '..', '..', 'outputs');

function ensureOutputsDir() {
  fs.mkdirSync(OUTPUTS_DIR, { recursive: true });
}

// Résout un nom de fichier dans outputs/, sauf si un chemin absolu est fourni.
function resolveOutputPath(filename) {
  return path.isAbsolute(filename) ? filename : path.join(OUTPUTS_DIR, filename);
}

// Parse un contenu TSV (en-tête + lignes tabulées) en { headers, rows }.
// Les lignes vides sont ignorées.
function parseTsv(content) {
  const lines = content.split('\n').filter(line => line.trim() !== '');
  if (lines.length === 0) return { headers: [], rows: [] };

  const headers = lines[0].split('\t');
  const rows = lines.slice(1).map(line => {
    const values = line.split('\t');
    const row = {};
    headers.forEach((header, index) => {
      row[header] = values[index] || '';
    });
    return row;
  });

  return { headers, rows };
}

function writeTsv(headers, rows) {
  return [
    headers.join('\t'),
    ...rows.map(row => headers.map(header => row[header] || '').join('\t'))
  ].join('\n');
}

// Écrit dans outputs/<filename> (ou un chemin absolu si fourni).
function writeTsvFile(filename, headers, rows) {
  ensureOutputsDir();
  fs.writeFileSync(resolveOutputPath(filename), writeTsv(headers, rows), 'utf8');
}

// Lit depuis outputs/<filename> (ou un chemin absolu si fourni).
function readTsvFile(filename) {
  return parseTsv(fs.readFileSync(resolveOutputPath(filename), 'utf8'));
}

module.exports = {
  parseTsv,
  writeTsv,
  writeTsvFile,
  readTsvFile,
  resolveOutputPath,
  ensureOutputsDir,
  OUTPUTS_DIR
};
