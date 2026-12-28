import { pipeline, env } from '@huggingface/transformers';
import { MODEL_CACHE_DIR, MODEL_NAME } from './config.js';

let extractorPromise = null;

function getExtractor() {
  if (!extractorPromise) {
    env.cacheDir = MODEL_CACHE_DIR;
    env.allowRemoteModels = true;
    extractorPromise = pipeline('feature-extraction', MODEL_NAME, {
      dtype: 'q8',
      device: 'cpu',
    });
  }
  return extractorPromise;
}

export async function embedBatch(texts, kind = 'passage') {
  if (!texts.length) return [];
  const extractor = await getExtractor();
  const prefixed = texts.map((text) => `${kind}: ${text}`);
  const output = await extractor(prefixed, { pooling: 'mean', normalize: true });
  const dims = output.dims[output.dims.length - 1];

  const vectors = [];
  for (let i = 0; i < texts.length; i += 1) {
    const values = Float32Array.from(output.data.subarray(i * dims, (i + 1) * dims));
    vectors.push(values);
  }
  return vectors;
}

export async function embedOne(text, kind = 'query') {
  const [vector] = await embedBatch([text], kind);
  return vector;
}
