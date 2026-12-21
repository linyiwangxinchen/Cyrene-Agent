// Exercise the shipped native binding without a model download or user data.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(process.argv[2] || '.');
const rag = path.join(root, 'dist/server/main/rag');
const { LocalInferenceClient, startInferenceWorker } = require(path.join(rag, 'local-transformer-pipeline.js'));
const { localSessionOptions } = require(path.join(rag, 'local-transformer-runtime.js'));

// ONNX opset 11 test graphs. The encoder casts input_ids to floats and adds
// a hidden axis. The classifier returns their row mean as a single logit.
const graphs = [
  'CAc6sQEKJAoJaW5wdXRfaWRzEgZ2YWx1ZXMiBENhc3QqCQoCdG8YAaABAgo0CgZ2YWx1ZXMSEWxhc3RfaGlkZGVuX3N0YXRlIglVbnNxdWVlemUqDAoEYXhlc0IBAqABBxIJU3ludGhldGljWh0KCWlucHV0X2lkcxIQCg4IBxIKCgMSAUIKAxIBU2IpChFsYXN0X2hpZGRlbl9zdGF0ZRIUChIIARIOCgMSAUIKAxIBUwoCCAFCAhAL',
  'CAc6lwEKJAoJaW5wdXRfaWRzEgZ2YWx1ZXMiBENhc3QqCQoCdG8YAaABAgoqCgZ2YWx1ZXMSBmxvZ2l0cyIKUmVkdWNlTWVhbioMCgRheGVzQgEBoAEHEglTeW50aGV0aWNaHQoJaW5wdXRfaWRzEhAKDggHEgoKAxIBQgoDEgFTYhkKBmxvZ2l0cxIPCg0IARIJCgMSAUIKAggBQgIQCw==',
];

function fixture(dir, index) {
  const classifier = index === 1;
  const modelDir = path.join(dir, '本地模型 ' + index);
  fs.mkdirSync(path.join(modelDir, 'onnx'), { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(modelDir, name), JSON.stringify(value));
  const names = ['[PAD]', '[UNK]', '[CLS]', '[SEP]', '[MASK]', 'alpha', 'beta', 'gamma', 'hello'];
  write('config.json', {
    model_type: 'xlm-roberta', max_position_embeddings: 128, num_labels: 1,
    architectures: [classifier ? 'XLMRobertaForSequenceClassification' : 'XLMRobertaModel'],
  });
  write('tokenizer_config.json', {
    tokenizer_class: 'BertTokenizer', model_max_length: 64,
    pad_token: '[PAD]', cls_token: '[CLS]', sep_token: '[SEP]', mask_token: '[MASK]', unk_token: '[UNK]',
  });
  write('tokenizer.json', {
    version: '1.0', truncation: null, padding: null,
    added_tokens: names.slice(0, 5).map((content, id) => ({
      id, content, special: true, single_word: false, lstrip: false, rstrip: false, normalized: false,
    })),
    normalizer: { type: 'BertNormalizer', clean_text: true, handle_chinese_chars: true, strip_accents: null, lowercase: true },
    pre_tokenizer: { type: 'BertPreTokenizer' },
    post_processor: { type: 'BertProcessing', sep: ['[SEP]', 3], cls: ['[CLS]', 2] },
    decoder: { type: 'WordPiece', prefix: '##', cleanup: true },
    model: {
      type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100,
      vocab: Object.fromEntries(names.map((token, i) => [token, i])),
    },
  });
  fs.writeFileSync(path.join(modelDir, 'onnx/model_quantized.onnx'), Buffer.from(graphs[index], 'base64'));
  return { id: index + 1, task: classifier ? 'text-classification' : 'feature-extraction', modelDir };
}

async function exercise(file, embed, rank) {
  const exits = [];
  const client = new LocalInferenceClient(() => {
    const worker = startInferenceWorker(file);
    exits.push(once(worker, 'exit'));
    return worker;
  });
  const run = (model, input) => client.request({ ...model, op: 'run', input });
  const dispose = model => client.request({ ...model, op: 'dispose' });
  const [vectors, scores] = await Promise.all([
    run(embed, { texts: ['alpha', 'beta gamma'] }),
    run(rank, { query: 'hello', documents: ['alpha', 'beta'] }),
  ]);
  assert.equal(exits.length, 1);
  assert.deepEqual(vectors.dims, [2, 1]);
  assert.deepEqual(vectors.data, Float32Array.of(1, 1));
  assert.deepEqual(scores.dims, [2, 1]);
  assert(scores.data instanceof Float32Array && scores.data[1] > scores.data[0]);
  await dispose(embed);
  const single = await run(rank, { query: 'hello', documents: ['beta'] });
  assert.equal(single.data[0], scores.data[1]);
  await dispose(rank);

  // Registration of the native binding used to fail on this second load.
  const again = await run(embed, { texts: 'alpha' });
  assert.deepEqual(again.data, Float32Array.of(1));
  await dispose(embed);
  assert.equal(exits.length, 2);
  for (const [code] of await Promise.all(exits)) {
    if (process.platform === 'linux') assert.equal(code, 0);
  }
}

async function checkRecovery(embed) {
  let starts = 0;
  const client = new LocalInferenceClient(() => {
    const worker = startInferenceWorker();
    if (++starts === 1) worker.kill();
    return worker;
  });
  const run = () => client.request({ ...embed, op: 'run', input: { texts: 'alpha' } });
  const interrupted = run();
  const queued = run();
  await assert.rejects(interrupted);
  assert.deepEqual((await queued).data, Float32Array.of(1));
  assert.equal(starts, 2);
  await client.request({ ...embed, op: 'dispose' });
}

async function main() {
  const options = localSessionOptions();
  assert([1, 2].includes(options.intraOpNumThreads));
  assert.equal(options.interOpNumThreads, 1);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cyrene-local-model-'));
  // Disposed workers are unreferenced. Keep the probe alive until both exit.
  const timer = setTimeout(() => { throw new Error('Local inference did not shut down'); }, 30_000);
  try {
    const embed = fixture(tmp, 0);
    const rank = fixture(tmp, 1);
    for (const base of [rag, path.join(root, 'dist/headless')]) {
      await exercise(path.join(base, 'local-transformer-worker.js'), embed, rank);
    }
    if (process.platform === 'linux') await checkRecovery(embed);
    console.log('Native inference and reload passed');
  } finally {
    clearTimeout(timer);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
