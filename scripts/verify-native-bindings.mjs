import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';

const rootDir = process.cwd();
const lockPath = path.join(rootDir, 'package-lock.json');

if (!fs.existsSync(lockPath)) {
  console.error('[verify-native-bindings] Brak pliku package-lock.json');
  process.exit(1);
}

const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const lockPackages = lock.packages || {};

const NATIVE_MATRIX = [
  {
    parent: 'rolldown',
    win32x64: '@rolldown/binding-win32-x64-msvc',
    linuxX64: '@rolldown/binding-linux-x64-gnu',
    runtimeImport: 'rolldown',
  },
  {
    parent: 'esbuild',
    win32x64: '@esbuild/win32-x64',
    linuxX64: '@esbuild/linux-x64',
    runtimeImport: 'esbuild',
  },
  {
    parent: '@tailwindcss/oxide',
    win32x64: '@tailwindcss/oxide-win32-x64-msvc',
    linuxX64: '@tailwindcss/oxide-linux-x64-gnu',
    runtimeImport: '@tailwindcss/oxide',
  },
  {
    parent: 'lightningcss',
    win32x64: 'lightningcss-win32-x64-msvc',
    linuxX64: 'lightningcss-linux-x64-gnu',
    runtimeImport: 'lightningcss',
  },
  {
    parent: 'typescript',
    win32x64: '@typescript/typescript-win32-x64',
    linuxX64: '@typescript/typescript-linux-x64',
    runtimeImport: null,
  },
];

let failed = false;

console.log('=== 1. Weryfikacja package-lock.json (Windows x64 + Linux x64) ===');
for (const entry of NATIVE_MATRIX) {
  const parentInfo = lockPackages[`node_modules/${entry.parent}`];
  if (!parentInfo) {
    console.error(`[FAIL] Brak pakietu nadrzednego w lockfile: ${entry.parent}`);
    failed = true;
    continue;
  }

  for (const bindingName of [entry.win32x64, entry.linuxX64]) {
    const bindingInfo = lockPackages[`node_modules/${bindingName}`];
    if (!bindingInfo) {
      console.error(`[FAIL] Brak wpisu w package-lock.json: ${bindingName} (dla ${entry.parent}@${parentInfo.version})`);
      failed = true;
      continue;
    }
    if (bindingInfo.version !== parentInfo.version) {
      console.error(
        `[FAIL] Niezgodnosc wersji w lockfile: ${bindingName}@${bindingInfo.version} != ${entry.parent}@${parentInfo.version}`
      );
      failed = true;
      continue;
    }
    console.log(`[OK] lockfile ${bindingName}@${bindingInfo.version}`);
  }
}

console.log(`\n=== 2. Weryfikacja natywnych bindingow na biezacej platformie (${process.platform}-${process.arch}) ===`);
const rootRequire = createRequire(path.join(rootDir, 'package.json'));

function findPackageJson(pkgName, searchDirs) {
  for (const base of searchDirs) {
    const candidate = path.join(base, 'node_modules', ...pkgName.split('/'), 'package.json');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

for (const toolPkg of ['electron', 'electron-builder']) {
  const pkgJsonPath = findPackageJson(toolPkg, [rootDir]);
  if (!pkgJsonPath) {
    console.error(`[FAIL] Brak zainstalowanego narzedzia ${toolPkg}`);
    failed = true;
  } else {
    const meta = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    console.log(`[OK] installed ${toolPkg}@${meta.version}`);
  }
}

if (process.arch === 'x64' && (process.platform === 'win32' || process.platform === 'linux')) {
  for (const entry of NATIVE_MATRIX) {
    const targetBinding = process.platform === 'win32' ? entry.win32x64 : entry.linuxX64;
    const parentPkgPath = findPackageJson(entry.parent, [rootDir]);
    if (!parentPkgPath) {
      console.error(`[FAIL] Brak zainstalowanego pakietu ${entry.parent}`);
      failed = true;
      continue;
    }

    const parentDir = path.dirname(parentPkgPath);
    const parentMeta = JSON.parse(fs.readFileSync(parentPkgPath, 'utf8'));
    const bindingPkgPath = findPackageJson(targetBinding, [parentDir, rootDir]);
    if (!bindingPkgPath) {
      console.error(`[FAIL] Brak natywnego bindingu ${targetBinding} dla ${entry.parent}@${parentMeta.version}`);
      failed = true;
      continue;
    }

    const bindingMeta = JSON.parse(fs.readFileSync(bindingPkgPath, 'utf8'));
    if (bindingMeta.version !== parentMeta.version) {
      console.error(
        `[FAIL] Niezgodna wersja zainstalowanego bindingu: ${targetBinding}@${bindingMeta.version} != ${entry.parent}@${parentMeta.version}`
      );
      failed = true;
      continue;
    }

    if (entry.runtimeImport) {
      try {
        await import(entry.runtimeImport);
      } catch {
        try {
          rootRequire(entry.runtimeImport);
        } catch (err) {
          console.error(
            `[FAIL] Nie udalo sie zaladowac modulu natywnego ${entry.runtimeImport}:`,
            err instanceof Error ? err.message : err
          );
          failed = true;
          continue;
        }
      }
    }

    console.log(`[OK] runtime ${targetBinding}@${bindingMeta.version}`);
  }
} else {
  console.log(`[INFO] Pominieto test runtime dla niestandardowej platformy ${process.platform}-${process.arch}`);
}

if (failed) {
  process.exit(1);
}

console.log('\nWszystkie wieloplatformowe bindingi natywne i narzedzia budowania sa kompletne i zgodne.');
