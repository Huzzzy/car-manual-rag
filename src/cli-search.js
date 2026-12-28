#!/usr/bin/env node
import { ManualRetriever } from './retrieval.js';

const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const query = args.filter((arg) => arg !== '--json').join(' ').trim();
if (!query) {
  console.error('Usage: npm run search -- [--json] "ваш вопрос"');
  process.exit(1);
}

const retriever = new ManualRetriever();
try {
  const result = await retriever.search(query, { limit: 5 });
  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const item of result.results) {
      console.log(`\n[${item.citation}] score=${item.score}, semantic=${item.semantic_score}, lexical_rank=${item.lexical_rank ?? '—'}`);
      console.log(`${item.section}\n${item.text}`);
    }
  }
} finally {
  retriever.close();
}
