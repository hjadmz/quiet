'use strict';

const entities = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"',
  '&apos;': "'", '&#39;': "'", '&#8217;': '’'
};

// Decode the spellings used by Quiet once. Literal entity text such as
// &amp;lt; must remain &lt; after reading the generated page.
function decode(text) {
  return text.replace(/&(?:[a-z]+|#\d+);/g, (entity) => entities[entity] ?? entity);
}

// Read Quiet's site-check.html lists for diagnostics and assertions only.
// Decode each text segment before joining it so an inline tag cannot turn
// two adjacent fragments into an entity.
function readProblems(report) {
  const problems = [];
  for (const [, list] of report.matchAll(/<ol class="config-problems">([\s\S]*?)<\/ol>/g)) {
    for (const [, item] of list.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
      const text = item.split(/<\/?(?:em|code)>/).map(decode).join('');
      problems.push(text.replace(/\s+/g, ' ').trim());
    }
  }
  return problems;
}

module.exports = { decode, readProblems };
