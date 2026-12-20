const SEO_DESCRIPTION =
  'ShipDrop is a self-hosted, zero-server-state static site publisher for Cloudflare R2, AWS S3, and MinIO with instant versioning, PR previews, SPA routing, and GitHub Actions CI/CD.';

const OG_TITLE = 'ShipDrop — Static Site Publisher for R2, S3 & MinIO';
const OG_IMAGE_ALT = 'ShipDrop — Drop static sites straight to your own cloud bucket';

const FAQ_ENTRIES: Array<{ question: string; answer: string }> = [
  {
    question: 'What is ShipDrop?',
    answer:
      'ShipDrop is a self-hosted static site publisher. You drop HTML, a folder, or a ZIP archive into the browser and ShipDrop uploads it to your own S3-compatible bucket, such as Cloudflare R2, AWS S3, or MinIO.',
  },
  {
    question: 'How does ShipDrop keep credentials private?',
    answer:
      'ShipDrop has no server-side database or credential store. Storage profiles and S3 keys stay in your browser in IndexedDB, and each request forwards the storage config directly to the bucket. GitHub OAuth tokens stay in an encrypted HttpOnly session cookie.',
  },
  {
    question: 'Does ShipDrop support versioning and rollbacks?',
    answer:
      'Yes. Every deploy writes an immutable version under sites/<slug>/versions/, keeps metadata in _shipdrop.json, and lets you activate any earlier version to roll back instantly. Pull request previews are stored under sites/<slug>/previews/.',
  },
  {
    question: 'How does GitHub import and CI/CD work?',
    answer:
      'Connect GitHub, choose a repository, and ShipDrop detects the framework and build commands, reserves the site slug, and generates a .github/workflows/shipdrop.yml workflow. The workflow builds the site and syncs versions, live files, and PR previews to your bucket with the AWS CLI.',
  },
  {
    question: 'Which storage providers work with ShipDrop?',
    answer:
      'Any S3-compatible object storage works, including Cloudflare R2, AWS S3, and MinIO. You configure the endpoint, region, bucket, access key ID, and secret access key in a browser storage profile.',
  },
];

function normalizeOrigin(origin: string): string {
  return String(origin || '').trim().replace(/\/+$/, '');
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function injectSeoMetadata(html: string, origin: string): string {
  const siteOrigin = normalizeOrigin(origin);
  const canonical = `${siteOrigin}/`;
  const ogImage = `${siteOrigin}/og-image.png`;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebApplication',
        name: 'ShipDrop',
        url: canonical,
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Web',
        isAccessibleForFree: true,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
        featureList: [
          'Static site publishing to Cloudflare R2, AWS S3, and MinIO',
          'Zero server-side state and browser-held storage credentials',
          'Instant versioning and one-click rollbacks',
          'Pull request preview deployments with SPA routing',
          'GitHub import with framework detection and GitHub Actions CI/CD',
          'ZIP, folder, and single-file uploads with automatic normalization',
        ],
        description: SEO_DESCRIPTION,
      },
      {
        '@type': 'FAQPage',
        mainEntity: FAQ_ENTRIES.map((entry) => ({
          '@type': 'Question',
          name: entry.question,
          acceptedAnswer: {
            '@type': 'Answer',
            text: entry.answer,
          },
        })),
      },
    ],
  };
  const jsonLdText = JSON.stringify(jsonLd).replace(/</g, '\\u003c');

  const meta = (name: string, content: string, attr: 'name' | 'property' = 'name') =>
    `<meta ${attr}="${escapeHtmlAttr(name)}" content="${escapeHtmlAttr(content)}" />`;

  const seoBlock = [
    '<!-- shipdrop-seo:start -->',
    `<meta name="description" content="${escapeHtmlAttr(SEO_DESCRIPTION)}" />`,
    `<link rel="canonical" href="${escapeHtmlAttr(canonical)}" />`,
    '<meta name="theme-color" content="#060a10" />',
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />',
    '<link rel="icon" href="/favicon.ico" sizes="any" />',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
    meta('og:type', 'website', 'property'),
    meta('og:site_name', 'ShipDrop', 'property'),
    meta('og:title', OG_TITLE, 'property'),
    meta('og:description', SEO_DESCRIPTION, 'property'),
    meta('og:url', canonical, 'property'),
    meta('og:image', ogImage, 'property'),
    meta('og:image:width', '1200', 'property'),
    meta('og:image:height', '630', 'property'),
    meta('og:image:alt', OG_IMAGE_ALT, 'property'),
    meta('twitter:card', 'summary_large_image'),
    meta('twitter:title', OG_TITLE),
    meta('twitter:description', SEO_DESCRIPTION),
    meta('twitter:image', ogImage),
    `<script type="application/ld+json">${jsonLdText}</script>`,
    '<!-- shipdrop-seo:end -->',
  ].join('\n');

  let cleaned = html.replace(
    /<!--\s*shipdrop-seo:start\s*-->[\s\S]*?<!--\s*shipdrop-seo:end\s*-->\s*/gi,
    ''
  );
  const managedPatterns = [
    /<meta\s+name=["']description["'][^>]*>\s*/gi,
    /<link\s+rel=["']canonical["'][^>]*>\s*/gi,
    /<meta\s+name=["']theme-color["'][^>]*>\s*/gi,
    /<link\s+rel=["'](?:icon|apple-touch-icon)["'][^>]*>\s*/gi,
    /<meta\s+property=["']og:[^"']+["'][^>]*>\s*/gi,
    /<meta\s+name=["']twitter:[^"']+["'][^>]*>\s*/gi,
    /<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>\s*/gi,
  ];
  for (const pattern of managedPatterns) cleaned = cleaned.replace(pattern, '');

  if (/<\/title>/i.test(cleaned)) {
    return cleaned.replace(/<\/title>/i, `</title>\n${seoBlock}`);
  }
  if (/<\/head>/i.test(cleaned)) {
    return cleaned.replace(/<\/head>/i, `${seoBlock}\n</head>`);
  }
  return `${seoBlock}\n${cleaned}`;
}

export function buildRobotsTxt(origin: string): string {
  const siteOrigin = normalizeOrigin(origin);
  const aiBots = ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended'];
  const lines = ['User-agent: *', 'Allow: /', ''];
  for (const bot of aiBots) {
    lines.push(`User-agent: ${bot}`, 'Allow: /', '');
  }
  lines.push(`Sitemap: ${siteOrigin}/sitemap.xml`, '');
  return lines.join('\n');
}

export function buildSitemapXml(origin: string): string {
  const siteOrigin = normalizeOrigin(origin);
  const urls = [`${siteOrigin}/`, `${siteOrigin}/llms.txt`];
  const entries = urls
    .map((loc) => `  <url><loc>${escapeHtmlAttr(loc)}</loc></url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

export function buildLlmsTxt(origin: string): string {
  const siteOrigin = normalizeOrigin(origin);
  return [
    '# ShipDrop',
    '',
    '> ShipDrop is a self-hosted, zero-server-state static site publisher for Cloudflare R2, AWS S3, and MinIO with instant versioning, PR previews, SPA routing, and GitHub Actions CI/CD.',
    '',
    '## What it is',
    '- A browser app plus Hono API that publishes static sites directly to your own S3-compatible bucket.',
    '- Storage credentials and profiles stay in the browser (IndexedDB); the server keeps no database or credential store.',
    '- Upload a single HTML file, a folder, or a ZIP archive. Files are normalized and deployed as a versioned site.',
    '',
    '## Key features',
    '- Versioning and rollbacks: every deploy writes sites/<slug>/versions/<version>/ and updates the live site.',
    '- Pull request previews: sites/<slug>/previews/pr-<number>/ with preview links commented on GitHub PRs.',
    '- SPA routing and per-site environment injection.',
    '- Built-in site proxy at /sites/<slug>/ and public bucket URLs when configured.',
    '- GitHub import with framework detection for Next.js static export, Astro, SvelteKit, Nuxt, Create React App, Vite, and plain HTML.',
    '- Generated GitHub Actions workflow (.github/workflows/shipdrop.yml) builds the repo and syncs versions, live files, and PR previews to S3, R2, or MinIO.',
    '',
    '## BYO storage architecture',
    '- Works with any S3-compatible object storage: Cloudflare R2, AWS S3, and MinIO.',
    '- Configure endpoint, region, bucket, access key ID, secret access key, path-style addressing, and optional public base URL.',
    '- The API forwards client-supplied storage config per request; nothing is persisted on the server.',
    '',
    '## API endpoints',
    '- GET /health — service health check.',
    '- POST /api/test-connection — validate an S3-compatible bucket configuration.',
    '- POST /api/deploy — upload and deploy a static site (multipart form data).',
    '- POST /api/sites — list deployed sites for a storage config.',
    '- POST /api/sites/:slug/delete — delete a site.',
    '- POST /api/sites/:slug/versions/list — list site versions.',
    '- POST /api/sites/:slug/versions/:versionId/activate — roll back to a version.',
    '- POST /api/sites/:slug/previews/list — list PR previews.',
    '- POST /api/github/import — import a GitHub repository and generate its workflow.',
    '- POST /api/github/repos/:owner/:repo/workflow — commit .github/workflows/shipdrop.yml.',
    '- GET /api/github/repos/:owner/:repo/workflow-status — check whether the workflow file exists.',
    '- POST /api/github/repos/:owner/:repo/verify-and-deploy — verify the workflow and dispatch a run.',
    '',
    '## Links',
    `- App: ${siteOrigin}/`,
    `- Sitemap: ${siteOrigin}/sitemap.xml`,
    `- Robots: ${siteOrigin}/robots.txt`,
    `- Open Graph image: ${siteOrigin}/og-image.png`,
    '',
  ].join('\n');
}

export const SEO = {
  description: SEO_DESCRIPTION,
  title: OG_TITLE,
  imageAlt: OG_IMAGE_ALT,
};
