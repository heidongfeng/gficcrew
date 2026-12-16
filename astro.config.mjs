import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Shared with src/pages/rss.xml.ts, which stamps the same date onto each feed item as
// <pubDate>. The reasoning behind it lives in that file.
import { lastmodFor } from './scripts/lastmod.mjs';

/**
 * Astro loads .env.<mode> into import.meta.env but not into process.env, so read the
 * mode-specific file here. An empty PUBLIC_ICP must stay empty — shipping the
 * placeholder filing number is worse than shipping none.
 */
function readModeEnv(variant) {
  const file = path.resolve(process.cwd(), `.env.${variant}`);
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
  }
  return out;
}

/**
 * Two builds from one codebase:
 *   --mode global  → gficcrew.com   (Cloudflare Pages, no ICP filing, global CDN)
 *   --mode cn      → gficcrew.cn    (Tencent Cloud, ICP filing required)
 * The variant can also be forced with the SITE_VARIANT env var (used by CI).
 */
function resolveVariant(mode) {
  if (process.env.SITE_VARIANT === 'cn' || process.env.SITE_VARIANT === 'global') {
    return process.env.SITE_VARIANT;
  }
  const argv = process.argv || [];
  const dashIndex = argv.indexOf('--mode');
  const fromArg =
    dashIndex >= 0
      ? argv[dashIndex + 1]
      : (argv.find((a) => typeof a === 'string' && a.startsWith('--mode=')) || '').replace('--mode=', '');
  return (mode || fromArg) === 'cn' ? 'cn' : 'global';
}

const VARIANT = resolveVariant();
const SITE_URL = VARIANT === 'cn' ? 'https://gficcrew.cn' : 'https://gficcrew.com';
const OUT_DIR = VARIANT === 'cn' ? 'dist-cn' : 'dist-global';
const MODE_ENV = readModeEnv(VARIANT);
const ICP = VARIANT === 'cn' ? process.env.PUBLIC_ICP || MODE_ENV.PUBLIC_ICP || '' : '';

/**
 * 国内站后台的静态资源名。
 *
 * .cn 的 /admin/index.html 由服务器上的发布脚本从 dist-cn/admin 原样拷进站点，
 * 页面里的资源引用是 Astro 生成的 /_astro/admin.<hash>.js|css。麻烦在于国内站的兜底同步
 * （scripts/server-pull.sh）按内容包覆盖站点，而内容包（scripts/package-cn.mjs）会过滤掉
 * /_astro/admin.*，于是每次整点同步都会把它们删掉，后台只剩一张打不开的空页面
 * （2026-12-16 线上就是这个状态）。
 *
 * 构建完把后台引用的资源改名成 gfic-admin-assets.<...>：它仍留在 /_astro/ 下（双变体
 * 资源一致性检查只比非哈希文件，改名不会被判成「两个变体不一致」），但不再命中内容包的
 * 过滤规则，因此发布和兜底同步都会带上它；路径里仍含 "admin-assets" 字样，
 * server-pull.sh 里那句后台资源路径校验照旧通过。
 *
 * 双变体都改名：gh-pages 上挂着公开的 .com 站点，它的 /admin/ 页面（虽然被 .htaccess 拦成
 * 404）引用的资源若还叫 admin.*，会因为「公开包含后台文件」守卫而拦住整个发布流程；
 * 两边的后台资源同名，国内站从 .com 的 cn-bundle.txt 拉包时也只需要一份文件。
 */
function cnAdminAssets() {
  return {
    name: 'gfic-cn-admin-assets',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        const root = dir instanceof URL ? fileURLToPath(dir) : String(dir);
        const adminHtml = path.join(root, 'admin', 'index.html');
        if (!fs.existsSync(adminHtml)) return;

        let html = fs.readFileSync(adminHtml, 'utf8');
        const refs = new Set([...html.matchAll(/\/_astro\/(admin[.-][^"')\s]+)/g)].map((m) => m[1]));
        const renamed = new Map();
        for (const name of refs) {
          const from = path.join(root, '_astro', name);
          if (!fs.existsSync(from)) continue;
          const to = name.replace(/^admin[.-]/, 'gfic-admin-assets.');
          fs.renameSync(from, path.join(root, '_astro', to));
          renamed.set(name, to);
        }
        if (!renamed.size) return;
        html = html.replace(/\/_astro\/([^"')\s]+)/g, (whole, name) =>
          renamed.has(name) ? `/_astro/${renamed.get(name)}` : whole,
        );
        fs.writeFileSync(adminHtml, html);
        console.log(`后台资源已改为 gfic-admin-assets.*（${renamed.size} 个文件）`);
      },
    },
  };
}

export default defineConfig({
  site: SITE_URL,
  outDir: OUT_DIR,
  integrations: [
    sitemap({
      // Retired/redirect pages stay out of the sitemap.
      filter: (page) =>
        !/\/join\//.test(page) &&
        !/\/account\//.test(page) &&
        !/\/admin\//.test(page) &&
        !/\/guangzhou-guide\//.test(page) &&
        !/404/.test(page),
      serialize: (item) => {
        const lastmod = lastmodFor(item.url);
        return lastmod ? { ...item, lastmod } : item;
      },
    }),
    cnAdminAssets(),
  ],
  markdown: {
    shikiConfig: { theme: 'github-light', wrap: true },
  },
  // Injected so every page agrees on which domain and variant it was built for,
  // even when the .env file for the mode is not picked up (some CI runners).
  vite: {
    define: {
      __GFIC_SITE_URL__: JSON.stringify(SITE_URL),
      __GFIC_VARIANT__: JSON.stringify(VARIANT),
      __GFIC_ICP__: JSON.stringify(ICP),
    },
  },
});
