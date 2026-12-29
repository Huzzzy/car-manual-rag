import { AutoTokenizer, AutoProcessor, CLIPModel, RawImage, env } from '@huggingface/transformers';
import { MODEL_CACHE_DIR, VISION_MODEL_NAME, VISION_EMBEDDING_DIMS } from './config.js';

let clipPromise = null;

function normalize(values) {
  let sum = 0;
  for (const value of values) sum += value * value;
  const length = Math.sqrt(sum) || 1;
  return Float32Array.from(values, (value) => value / length);
}

async function getClip(dummyImagePath) {
  if (!clipPromise) {
    env.cacheDir = MODEL_CACHE_DIR;
    env.allowRemoteModels = true;
    clipPromise = (async () => {
      const [tokenizer, processor, model] = await Promise.all([
        AutoTokenizer.from_pretrained(VISION_MODEL_NAME),
        AutoProcessor.from_pretrained(VISION_MODEL_NAME),
        CLIPModel.from_pretrained(VISION_MODEL_NAME, { dtype: 'q8', device: 'cpu' }),
      ]);
      return { tokenizer, processor, model, dummyPixelValues: null, dummyImagePath: null };
    })();
  }
  const state = await clipPromise;
  if (!state.dummyPixelValues) {
    const dummy = await RawImage.read(dummyImagePath);
    state.dummyPixelValues = (await state.processor(dummy)).pixel_values;
    state.dummyImagePath = dummyImagePath;
  }
  return state;
}

export async function embedClipImages(imagePaths, dummyImagePath) {
  if (!imagePaths.length) return [];
  const state = await getClip(dummyImagePath || imagePaths[0]);
  const vectors = [];
  const batchSize = 8;

  for (let start = 0; start < imagePaths.length; start += batchSize) {
    const batchPaths = imagePaths.slice(start, start + batchSize);
    const images = await Promise.all(batchPaths.map((file) => RawImage.read(file)));
    const imageInputs = await state.processor(images);
    const textInputs = state.tokenizer(['an image'], { padding: true, truncation: true });
    const output = await state.model({ ...imageInputs, ...textInputs });
    const data = output.image_embeds.data;
    for (let i = 0; i < batchPaths.length; i += 1) {
      const vector = data.slice(i * VISION_EMBEDDING_DIMS, (i + 1) * VISION_EMBEDDING_DIMS);
      vectors.push(normalize(vector));
    }
  }
  return vectors;
}

export async function embedClipText(text, dummyImagePath) {
  const state = await getClip(dummyImagePath);
  const textInputs = state.tokenizer([text || 'a car manual diagram'], { padding: true, truncation: true });
  const output = await state.model({ pixel_values: state.dummyPixelValues, ...textInputs });
  return normalize(output.text_embeds.data.slice(0, VISION_EMBEDDING_DIMS));
}
