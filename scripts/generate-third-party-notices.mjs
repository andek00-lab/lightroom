import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const out = path.join(root, 'dist-electron', 'licenses');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const name of ['LICENSE', 'COPYRIGHT.md', 'THIRD_PARTY_NOTICES.md']) {
  fs.copyFileSync(path.join(root, name), path.join(out, name));
}
fs.cpSync(path.join(root, 'licenses'), path.join(out, 'models'), { recursive: true });
const inventory = [];
for (const [location, meta] of Object.entries(lock.packages)) {
  if (!location || meta.dev) continue;
  const dir = path.join(root, location);
  if (!fs.existsSync(dir)) continue; // platform-specific optional packages
  const files = fs.readdirSync(dir).filter(name => /^(licen[cs]e|copying|notice|thirdpartynotices|thirdpartylicenses|copyright)([._-]|$)/i.test(name));
  const licenseDir = path.join(out, 'npm', location.replaceAll('/', '__'));
  for (const file of files) {
    const source = path.join(dir, file);
    if (!fs.statSync(source).isFile()) continue;
    fs.mkdirSync(licenseDir, { recursive: true });
    fs.copyFileSync(source, path.join(licenseDir, file));
  }
  inventory.push({ location, version: meta.version, license: meta.license ?? 'SEE UPSTREAM',
    resolved: meta.resolved, notices: files });
}
fs.writeFileSync(path.join(out, 'npm-inventory.json'), JSON.stringify(inventory, null, 2) + '\n');
console.log(`Collected notices for ${inventory.length} installed runtime dependencies.`);
