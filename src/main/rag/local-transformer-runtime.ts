import { availableParallelism } from "node:os";
import path from "node:path";
import type { TextClassificationPipeline } from "@xenova/transformers";

export type LocalTask = "feature-extraction" | "text-classification";
export type LocalInput = { texts: string | string[] } | { query: string; documents: string[] };
export interface InferenceOutput { data: Float32Array; dims: number[] }

// Both models share one serial worker. Keep small machines to a single inference
// thread and leave most cores free on larger ones. A user can opt down to one.
export function localSessionOptions(cores = availableParallelism(), requested = process.env.CYRENE_LOCAL_INFERENCE_THREADS) {
  return {
    executionProviders: ["cpu"],
    executionMode: "sequential" as const,
    intraOpNumThreads: cores >= 8 && requested !== "1" ? 2 : 1,
    interOpNumThreads: 1,
  };
}

// Both the Electron build and the server bundle are CommonJS. Import Transformers.js
// v2 and the very same backend it uses for Tensor and InferenceSession objects.
const importEsm = new Function("specifier", "return import(specifier)") as <T>(specifier: string) => Promise<T>;

export async function classifyPairs(
  pipeline: Pick<TextClassificationPipeline, "tokenizer" | "model">, query: string, documents: string[],
): Promise<InferenceOutput> {
  // The generic pipeline doesn't pass text_pair or handle BGE's single logit.
  const inputs = pipeline.tokenizer(documents.map(() => query), {
    text_pair: documents, padding: true, truncation: true,
  });
  const { logits } = await pipeline.model(inputs);
  return { dims: logits.dims, data: logits.data as Float32Array };
}

/** Runs only in the dedicated inference worker. No main-process ONNX fallback. */
export async function openLocalModel(task: LocalTask, modelDir: string) {
  const { AutoConfig, AutoTokenizer, XLMRobertaModel, XLMRobertaForSequenceClassification, FeatureExtractionPipeline, env } =
    await importEsm<typeof import("@xenova/transformers")>("@xenova/transformers");
  const { ONNX } = await importEsm<typeof import("@xenova/transformers/types/backends/onnx.js")>("@xenova/transformers/src/backends/onnx.js");
  Object.assign(env, { localModelPath: path.dirname(modelDir), allowLocalModels: true, allowRemoteModels: false,
    useFSCache: false, useBrowserCache: false, useCustomCache: false });
  const name = path.basename(modelDir);
  const options = { local_files_only: true };
  const tokenizer = await AutoTokenizer.from_pretrained(name, options);
  const config = await AutoConfig.from_pretrained(name, options);
  // pipeline() in Transformers.js v2 does not forward ONNX session options.
  // The two supported quantized BGE models are both XLM-R encoder variants.
  const session = await ONNX.InferenceSession.create(path.join(modelDir, "onnx", "model_quantized.onnx"), localSessionOptions());
  if (task === "text-classification") {
    const model = new XLMRobertaForSequenceClassification(config, session);
    return {
      async run(input: LocalInput) {
        if (!("query" in input)) throw new Error("重排模型需要查询和候选文本");
        return classifyPairs({ tokenizer, model }, input.query, input.documents);
      },
      dispose: () => model.dispose(),
    };
  }
  const model = new XLMRobertaModel(config, session);
  const pipe = new FeatureExtractionPipeline({ task, model, tokenizer });
  return {
    async run(input: LocalInput) {
      if (!("texts" in input)) throw new Error("向量模型需要待编码文本");
      const result = await pipe(input.texts, { pooling: "mean", normalize: true });
      return { dims: result.dims, data: result.data as Float32Array };
    },
    dispose: () => pipe.dispose(),
  };
}
