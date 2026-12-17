'use strict';

// Builds the template at every shape of address a fork can actually be served from,
// and runs the full generated-site, config and feed checks against each one.
//
// This replaces a single hardcoded subpath run. The template is meant to work at
// `you.github.io`, at `you.github.io/blog`, at `yourdomain.com` and at
// `yourdomain.org/blog`, and the difference between those is two settings — `url`
// and `baseurl` — that every absolute link, canonical tag, feed entry and sitemap
// URL depends on. Checking one of the four proved one of the four.
//
// The check the single run could not make is the last one here: after each build,
// the output is scanned for URLs leaking other fixture hosts. A hardcoded host does
// not announce itself — the site still builds, still passes its own link checks,
// and simply points a fork's readers at somebody else's domain. The placeholder in
// _config.yml is the likeliest one to leak, so it is in the list even though no
// shape below uses it.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, jekyllBuild } = require('./run.cjs');

const ROOT = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'quiet-origins-'));

// Check the template placeholder, host overlay and fixture hosts. Authors
// can still link to unrelated sites in their posts.
const KNOWN_HOSTS = [
  'username.github.io',
  'reader.example',
  'someone.github.io',
  'example.org',
  'example.com'
];

const SHAPES = [
  { slug: 'gh-user', name: 'a user site at a github.io root', url: 'https://someone.github.io', baseurl: '' },
  { slug: 'gh-project', name: 'a project site in a github.io subfolder', url: 'https://someone.github.io', baseurl: '/blog' },
  { slug: 'domain-root', name: 'a custom domain at the root', url: 'https://example.org', baseurl: '' },
  { slug: 'domain-sub', name: 'a custom domain in a subfolder', url: 'https://example.org', baseurl: '/blog' }
];

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
}

function node(script, env) {
  return run(process.execPath, [script], { cwd: ROOT, env });
}

function checkOrigins(destination, shape) {
  // A hostname in an email, a path or a longer hostname is not a leaked origin.
  // Resolve //host against this build's scheme. JSON can escape its slashes.
  const links = /(?:\bhttps?:|(?<![\w+.:/-]))\/\/[^\s<>"'&()]+/gi;
  const leaks = new Set();
  let ownHits = 0;
  for (const file of walk(destination).filter((f) => /\.(?:html|xml|txt|json)$/.test(f))) {
    const source = fs.readFileSync(file, 'utf8').replaceAll('\\/', '/');
    for (const [link] of source.matchAll(links)) {
      let url;
      try {
        url = new URL(link, shape.url);
      } catch {
        continue; // Prose and code samples can also contain double slashes.
      }
      if (url.origin === shape.url) {
        if (!link.startsWith('//') && /\.(?:html|xml)$/.test(file)) ownHits++;
      } else if (KNOWN_HOSTS.includes(url.hostname)) {
        leaks.add(`${path.relative(destination, file)} → ${url.origin}`);
      }
    }
  }
  assert.equal(leaks.size, 0,
    `${shape.name}: the build points at an origin it was never given.\n${[...leaks].join('\n')}`);

  // A scan that finds nothing proves nothing. The same files must carry this
  // build's own origin, or the check above was reading pages with no absolute
  // URLs in them and would have passed a hardcoded host just as quietly.
  assert.ok(ownHits > 0,
    `${shape.name}: no absolute URL anywhere in the output uses this build's own ` +
    'origin, so the foreign-origin scan above had nothing to find either.');
  return ownHits;
}

// Exercise the same file scan as the builds. An email can share a hostname
// with a fixture and a real foreign link can occur in the very same file.
function testOriginScan() {
  const dir = path.join(temporary, 'origin-samples');
  fs.mkdirSync(dir);
  const shape = { name: 'origin samples', url: 'https://someone.github.io' };
  const email = '<email>casey@example.org</email>';
  fs.writeFileSync(path.join(dir, 'feed.xml'), email);
  fs.writeFileSync(path.join(dir, 'index.html'), [
    '<p>Example domain: example.org</p>',
    '<a href="mailto:casey@example.org">Email</a>',
    '<a href="https://notexample.org/">Unrelated host</a>',
    '<a href="https://someone.github.io/example.org/">Local path</a>'
  ].join('\n'));
  assert.equal(checkOrigins(dir, shape), 1);

  for (const [file, content, expected] of [
    ['feed.xml', email + '<id>https://example.org/post</id>', /feed\.xml → https:\/\/example\.org/],
    ['index.html', '<a href="//username.github.io/post">Post</a>', /index\.html → https:\/\/username\.github\.io/],
    ['robots.txt', 'Sitemap: http://EXAMPLE.COM:8080/map.xml', /robots\.txt → http:\/\/example\.com:8080/],
    ['index.html', '<link href="http://someone.github.io/">', /index\.html → http:\/\/someone\.github\.io/],
    ['site.json', '{"url":"https:\\/\\/reader.example\\/"}', /site\.json → https:\/\/reader\.example/]
  ]) {
    const sample = path.join(dir, file);
    const original = fs.existsSync(sample) ? fs.readFileSync(sample) : '';
    fs.writeFileSync(sample, content);
    assert.throws(() => checkOrigins(dir, shape), expected);
    fs.writeFileSync(sample, original);
  }

  fs.writeFileSync(path.join(dir, 'index.html'),
    'contact@someone.github.io <a href="//someone.github.io/">Home</a>');
  assert.throws(() => checkOrigins(dir, shape), /no absolute URL/);
}

try {
  testOriginScan();
  for (const shape of SHAPES) {
    const overlay = path.join(temporary, `${shape.slug}.yml`);
    // baseurl is quoted so an empty value stays a string rather than becoming nil,
    // which is the difference between "/" and "//" in front of every link.
    fs.writeFileSync(overlay, `url: "${shape.url}"\nbaseurl: "${shape.baseurl}"\n`);
    const destination = path.join(temporary, shape.slug);

    jekyllBuild({
      cwd: ROOT,
      destination,
      config: ['_config.yml', overlay]
    });

    const env = {
      SITE_ROOT: destination,
      SITE_URL: shape.url,
      SITE_BASEURL: shape.baseurl,
      EXPECT_DEMO: '0',
      EXPECT_CLOUDFLARE: '0',
      // The shipped config still carries the template's placeholder author, which
      // /site-check/ reports on purpose. Overriding url does not change that.
      QUIET_EXPECT_PLACEHOLDER: '1'
    };

    node(path.join(ROOT, 'tests', 'site-smoke.cjs'), env);
    // `npm run verify` supplies neither URL setting. Exercise that same inference
    // path; explicit fixture settings previously hid failures on project sites.
    node(path.join(ROOT, 'tests', 'site-smoke.cjs'), {
      ...env, SITE_URL: undefined, SITE_BASEURL: undefined
    });
    if (shape.slug === 'gh-project') {
      assert.throws(
        () => node(path.join(ROOT, 'tests', 'site-smoke.cjs'), { ...env, SITE_BASEURL: '' }),
        /generated home canonical path is \/blog\/, expected \//,
        'an explicitly expected root must not be replaced with the inferred subfolder'
      );
      assert.throws(
        () => node(path.join(ROOT, 'tests', 'site-smoke.cjs'), { ...env, SITE_URL: 'https://wrong.example' }),
        /expected https:\/\/wrong\.example/,
        'an explicit expected origin must still be checked'
      );
    }
    node(path.join(ROOT, 'tests', 'config-lint.cjs'), env);
    run('bundle', ['exec', 'ruby', path.join(ROOT, 'tests', 'feed-smoke.rb')], { cwd: ROOT, env });

    const ownHits = checkOrigins(destination, shape);
    process.stdout.write(`  ${shape.name.padEnd(42)} ${(shape.url + shape.baseurl).padEnd(32)} ${ownHits} own-origin URLs, 0 foreign\n`);
  }

  process.stdout.write(
    `PASS origins: ${SHAPES.length} address shapes build, link, canonicalise and ` +
    'syndicate correctly, and none leaks a foreign origin\n'
  );
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
