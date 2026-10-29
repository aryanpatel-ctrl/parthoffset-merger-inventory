const fs = require('fs');
const path = require('path');

const modelsDir = 'c:/Users/Divya/Desktop/ErpFinal/erp-software/backend';

function findModelFiles(dir, fileList = []) {
  const files = fs.readdirSync(dir);
  files.forEach((file) => {
    const filePath = path.join(dir, file);
    if (fs.statSync(filePath).isDirectory()) {
      if (file !== 'node_modules' && file !== '.git') {
        findModelFiles(filePath, fileList);
      }
    } else if (file.endsWith('.model.js')) {
      fileList.push(filePath);
    }
  });
  return fileList;
}

const modelFiles = findModelFiles(modelsDir);
console.log(`Found ${modelFiles.length} model files.\n`);

const missingCreatedBy = [];

modelFiles.forEach((file) => {
  const content = fs.readFileSync(file, 'utf8');
  const relPath = path.relative(modelsDir, file);
  
  const hasCreatedBySchema = /createdBy\s*:\s*\{[^}]*ref\s*:\s*["']User["']/i.test(content) || /createdBy\s*:\s*\{[^}]*type\s*:\s*mongoose\.Schema\.Types\.ObjectId/i.test(content);
  
  if (!hasCreatedBySchema) {
    missingCreatedBy.push({ relPath, file, content });
    console.log(`❌ MISSING/INVALID createdBy in model: ${relPath}`);
  } else {
    console.log(`✅ OK: ${relPath}`);
  }
});

console.log(`\nTOTAL MODELS MISSING createdBy IN SCHEMA: ${missingCreatedBy.length}`);
