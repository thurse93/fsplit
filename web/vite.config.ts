import fs from 'node:fs';
import path from 'node:path';
import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

interface BundledPackage {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly dir: string;
}

const LICENSE_FILE_PATTERN = /^(license|licence|notice|copying|patents)([._-].+)?$/i;

function resolveAppVersion(): string {
  const raw = process.env.FSPLIT_APP_VERSION?.trim();
  return raw && raw.length > 0 ? raw : 'dev';
}

function findBundledPackage(moduleId: string): BundledPackage | null {
  if (moduleId.startsWith('\0')) {
    return null;
  }

  const cleanPath = moduleId.split('?', 1)[0] ?? '';
  if (!cleanPath.includes('/node_modules/') && !cleanPath.includes('\\node_modules\\')) {
    return null;
  }

  let dir = path.dirname(cleanPath);
  let prev = '';
  while (dir !== prev && path.basename(dir) !== 'node_modules') {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          name?: unknown;
          version?: unknown;
          license?: unknown;
        };
        if (typeof raw.name === 'string' && typeof raw.version === 'string') {
          const license = typeof raw.license === 'string' ? raw.license : 'UNKNOWN';
          return { name: raw.name, version: raw.version, license, dir };
        }
      } catch {
        // Ignore malformed nested package.json and continue walking up.
      }
    }

    prev = dir;
    dir = path.dirname(dir);
  }

  return null;
}

function formatWebNotices(packages: ReadonlyMap<string, BundledPackage>): string {
  const sections: string[] = [
    'Third-Party Notices (Frontend Dependencies)',
    '===========================================',
  ];

  const sorted = [...packages.values()].sort((a, b) =>
    `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`, 'en'),
  );

  for (const pkg of sorted) {
    const files = fs
      .readdirSync(pkg.dir)
      .filter((entry) => LICENSE_FILE_PATTERN.test(entry))
      .filter((entry) => fs.statSync(path.join(pkg.dir, entry)).isFile())
      .sort((a, b) => a.localeCompare(b, 'en'));

    if (files.length === 0) {
      sections.push(
        `\n================================================================================\n` +
          `${pkg.name}@${pkg.version} (License: ${pkg.license})\n` +
          `================================================================================\n`,
      );
      continue;
    }

    for (const file of files) {
      const content = fs.readFileSync(path.join(pkg.dir, file), 'utf8').trimEnd();
      sections.push(
        `\n================================================================================\n` +
          `${pkg.name}@${pkg.version} (${file})\n` +
          `================================================================================\n\n` +
          `${content}\n`,
      );
    }
  }

  return `${sections.join('\n')}\n`;
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(resolveAppVersion()),
  },
  plugins: [
    preact(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: null,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'fsplit',
        short_name: 'fsplit',
        description: 'Privacy-first offline bill splitting',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#09090b',
        background_color: '#ffffff',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest}', 'THIRD_PARTY_NOTICES.txt'],
        cleanupOutdatedCaches: true,
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [
          /^\/api(?:\/|$)/,
          /^\/healthz(?:\/|$)/,
          /^\/THIRD_PARTY_NOTICES\.txt$/,
        ],
        clientsClaim: true,
        skipWaiting: true,
      },
      devOptions: {
        enabled: false,
      },
    }),
    {
      name: 'fsplit-third-party-notices',
      apply: 'build',
      generateBundle(options, bundle) {
        void options;
        const packages = new Map<string, BundledPackage>();

        for (const item of Object.values(bundle)) {
          if (item.type !== 'chunk') {
            continue;
          }
          for (const moduleId of Object.keys(item.modules)) {
            const pkg = findBundledPackage(moduleId);
            if (pkg) {
              packages.set(`${pkg.name}@${pkg.version}`, pkg);
            }
          }
        }

        this.emitFile({
          type: 'asset',
          fileName: 'THIRD_PARTY_NOTICES.txt',
          source: formatWebNotices(packages),
        });
      },
    },
  ],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/healthz': 'http://127.0.0.1:8080',
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
